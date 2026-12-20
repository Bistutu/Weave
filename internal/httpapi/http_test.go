package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"testing/fstest"

	"parallel/internal/workspace"
)

var testUISession, _ = NewUISession(strings.Repeat("a", tokenLength) + strings.Repeat("b", tokenLength))

func handler(t *testing.T) *Handler {
	t.Helper()
	s, err := workspace.Open(context.Background(), filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	h := New(s, fstest.MapFS{
		"index.html":     {Data: []byte("<h1>Weave</h1>")},
		"settings.html":  {Data: []byte("<h1>Weave 设置</h1>")},
		"assets/main.js": {Data: []byte("true")},
	}, "127.0.0.1:47631", AgentConnection{}, testUISession)
	t.Cleanup(h.Close)
	return h
}

func request(h http.Handler, method, path, origin, body string) *httptest.ResponseRecorder {
	return requestWithKeys(h, method, path, origin, body, testUISession.requestKey, "")
}

func requestWithKeys(h http.Handler, method, path, origin, body, uiKey, agentKey string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "http://127.0.0.1:47631"+path, strings.NewReader(body))
	if uiKey != "" {
		r.Header.Set(UISessionHeader, uiKey)
	}
	if agentKey != "" {
		r.Header.Set("Authorization", "Bearer "+agentKey)
	}
	if origin != "" {
		r.Header.Set("Origin", origin)
	}
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestStandaloneSettingsDocument(t *testing.T) {
	h := handler(t)
	for path, want := range map[string]string{
		"/?window=settings":               "<h1>Weave 设置</h1>",
		"/settings.html":                  "<h1>Weave 设置</h1>",
		"/?view=board":                    "<h1>Weave</h1>",
		"/?window=workspace":              "<h1>Weave</h1>",
		"/assets/main.js?window=settings": "true",
	} {
		got := request(h, http.MethodGet, path, "", "")
		if got.Code != http.StatusOK || got.Body.String() != want {
			t.Errorf("%s: %d %s, want %s", path, got.Code, got.Body.String(), want)
		}
	}
	head := request(h, http.MethodHead, "/?window=settings", "", "")
	if head.Code != http.StatusOK || head.Body.Len() != 0 || head.Header().Get("Cache-Control") != "no-cache" ||
		!strings.HasPrefix(head.Header().Get("Content-Type"), "text/html") {
		t.Errorf("HEAD settings document: %d %v %s", head.Code, head.Header(), head.Body.String())
	}
}

func TestWorkspaceResourceProofAppliesOnlyToPassiveReads(t *testing.T) {
	h := handler(t)
	get := func(path string) *httptest.ResponseRecorder {
		return requestWithKeys(h, "GET", path+"?resourceKey="+testUISession.resourceKey, "", "", "", "")
	}
	if w := get("/api/export"); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"projects":[]`) {
		t.Fatalf("protected resource download: %d %s", w.Code, w.Body.String())
	}
	for _, path := range []string{"/api/workspace", "/api/agent/v1/connection", "/api/trash", "/api/tasks/1/versions"} {
		if w := get(path); w.Code != http.StatusUnauthorized {
			t.Fatalf("%s accepted resource proof as App session: %d", path, w.Code)
		}
	}
	if w := requestWithKeys(h, "POST", "/api/projects?resourceKey="+testUISession.resourceKey, agentTestOrigin,
		`{"name":"测试","color":"blue"}`, "", ""); w.Code != http.StatusUnauthorized {
		t.Fatalf("write accepted resource proof: %d", w.Code)
	}
}

func TestAgentConnection(t *testing.T) {
	const host = "127.0.0.1:47631"
	path := "/api/agent/v1/connection"
	connection := AgentConnection{
		Name:    "parallel-demo",
		Command: "/Applications/Weave Demo.app/Contents/MacOS/parallel",
		Args:    []string{"agent", "-port", "47631"},
	}
	store, err := workspace.Open(context.Background(), filepath.Join(t.TempDir(), "agent.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	h := New(store, fstest.MapFS{}, host, connection, testUISession)
	t.Cleanup(h.Close)
	w := request(h, "GET", path, "", "")
	if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("connection: %d %v %s", w.Code, w.Header(), w.Body.String())
	}
	want, err := json.Marshal(struct {
		AgentConnection
		Enabled  bool                `json:"enabled"`
		Projects []workspace.Project `json:"projects"`
	}{AgentConnection: connection, Projects: []workspace.Project{}})
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(w.Body.String()) != string(want) {
		t.Fatalf("connection = %s, want %s", w.Body.Bytes(), want)
	}
	unavailable := New(nil, fstest.MapFS{}, host, AgentConnection{}, testUISession)
	t.Cleanup(unavailable.Close)
	if w := request(unavailable, "GET", path, "", ""); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("missing executable: %d %s", w.Code, w.Body.String())
	}
}

func TestOriginHostAndCache(t *testing.T) {
	h := handler(t)
	body := `{"name":"P","color":"violet"}`
	if w := request(h, "POST", "/api/projects", "https://example.com", body); w.Code != 403 {
		t.Fatalf("cross-origin write: %d %s", w.Code, w.Body.String())
	}
	if w := request(h, "POST", "/api/projects", "", body); w.Code != 403 {
		t.Fatalf("write without origin: %d %s", w.Code, w.Body.String())
	}
	r := httptest.NewRequest("GET", "http://example.com/api/workspace", nil)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 403 {
		t.Fatalf("unexpected Host succeeded: %d", w.Code)
	}

	w = request(h, "GET", "/", "", "")
	if w.Code != 200 || !strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") {
		t.Fatalf("index response: %d %+v", w.Code, w.Header())
	}
	w = request(h, "GET", "/assets/main.js", "", "")
	if w.Code != 200 || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("hashed asset response: %d %+v", w.Code, w.Header())
	}
	w = request(h, "GET", "/api/workspace", "", "")
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" || !strings.Contains(w.Body.String(), `"revision":0`) {
		t.Fatalf("snapshot response: %d %+v %s", w.Code, w.Header(), w.Body.String())
	}
}

func TestWorkspaceReadsOnlyChangedSnapshots(t *testing.T) {
	h := handler(t)
	const workspacePath = "/api/workspace"
	unchanged := request(h, "GET", workspacePath+"?knownRevision=0", "", "")
	if unchanged.Code != http.StatusNoContent || unchanged.Body.Len() != 0 ||
		unchanged.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unchanged workspace: %d %+v %s", unchanged.Code, unchanged.Header(), unchanged.Body.String())
	}
	for _, query := range []string{"", "?knownRevision=-1", "?knownRevision=invalid", "?knownRevision=1"} {
		w := request(h, "GET", workspacePath+query, "", "")
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"revision":0`) {
			t.Errorf("full workspace with %q: %d %s", query, w.Code, w.Body.String())
		}
	}

	created := request(h, "POST", "/api/projects", "http://127.0.0.1:47631", `{"name":"Example","color":"blue"}`)
	if created.Code != http.StatusCreated {
		t.Fatalf("create project: %d %s", created.Code, created.Body.String())
	}
	changed := request(h, "GET", workspacePath+"?knownRevision=0", "", "")
	if changed.Code != http.StatusOK || !strings.Contains(changed.Body.String(), `"revision":1`) ||
		!strings.Contains(changed.Body.String(), `"name":"Example"`) {
		t.Fatalf("changed workspace: %d %s", changed.Code, changed.Body.String())
	}
	export := request(h, "GET", "/api/export?knownRevision=1", "", "")
	if export.Code != http.StatusOK || !strings.HasPrefix(export.Header().Get("Content-Disposition"), "attachment;") ||
		!strings.Contains(export.Body.String(), `"revision":1`) {
		t.Fatalf("workspace export: %d %+v %s", export.Code, export.Header(), export.Body.String())
	}
}

func TestTaskCreationReceiptContract(t *testing.T) {
	h := handler(t)
	const origin = "http://127.0.0.1:47631"
	project := request(h, "POST", "/api/projects", origin, `{"name":"项目","color":"violet"}`)
	if project.Code != http.StatusCreated {
		t.Fatal(project.Body.String())
	}
	const payload = `{"projectId":1,"titles":["主题"],"status":"todo","requestId":"8ef36d57-38d9-4ca4-92c2-b4e4a0c32b7c"}`
	create := func(body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		w := request(h, "POST", "/api/tasks", origin, body)
		if w.Code != status {
			t.Fatalf("status %d, want %d: %s", w.Code, status, w.Body.String())
		}
		return w
	}
	decode := func(w *httptest.ResponseRecorder) workspace.Change {
		t.Helper()
		var change workspace.Change
		if err := json.Unmarshal(w.Body.Bytes(), &change); err != nil {
			t.Fatal(err)
		}
		return change
	}
	initial := decode(create(payload, http.StatusCreated))
	replayed := decode(create(payload, http.StatusOK))
	if initial.Replayed || !replayed.Replayed || !replayed.Reload || replayed.Revision != initial.Revision ||
		len(initial.Tasks) != 1 || len(replayed.Tasks) != 1 || replayed.Tasks[0].ID != initial.Tasks[0].ID {
		t.Fatalf("initial: %+v; replayed: %+v", initial, replayed)
	}
	conflict := create(strings.Replace(payload, "主题", "另一个主题", 1), http.StatusConflict)
	if !strings.Contains(conflict.Body.String(), `"code":"creation_conflict"`) {
		t.Fatal(conflict.Body.String())
	}
	create(strings.Replace(payload, "8ef36d57-38d9-4ca4-92c2-b4e4a0c32b7c", "invalid", 1), http.StatusUnprocessableEntity)

	const history = "/api/task-creations/8ef36d57-38d9-4ca4-92c2-b4e4a0c32b7c"
	const deleteBody = `{"tasks":[{"id":1,"version":1}]}`
	if rejected := request(h, "DELETE", history, "", deleteBody); rejected.Code != http.StatusForbidden {
		t.Fatalf("creation undo without a workspace origin: %d", rejected.Code)
	}
	if malformed := request(h, "POST", history+"/restore", origin, "{}"); malformed.Code != http.StatusUnprocessableEntity {
		t.Fatalf("restore accepted an empty task list: %d %s", malformed.Code, malformed.Body.String())
	}
	if missing := request(h, "DELETE", "/api/task-creations/ae7fb0ea-df74-4252-b7c0-0b2969466de9", origin, deleteBody); missing.Code != http.StatusNotFound {
		t.Fatalf("undo accepted an unknown receipt: %d %s", missing.Code, missing.Body.String())
	}
	removed := request(h, "DELETE", history, origin, deleteBody)
	deleted := decode(removed)
	if removed.Code != http.StatusOK || len(deleted.RemovedTasks) != 1 || deleted.RemovedTasks[0] != 1 || deleted.Revision != initial.Revision+1 {
		t.Fatalf("undo of creation: %d %+v", removed.Code, deleted)
	}
	restored := request(h, "POST", history+"/restore", origin, `{"tasks":[{"id":1,"version":2}]}`)
	redone := decode(restored)
	if restored.Code != http.StatusOK || len(redone.Tasks) != 1 || redone.Tasks[0].ID != 1 ||
		redone.Tasks[0].Version != 3 || redone.Revision != deleted.Revision+1 {
		t.Fatalf("redo of creation: %d %+v", restored.Code, redone)
	}
}

func TestTaskWriteReceiptContract(t *testing.T) {
	h := handler(t)
	const origin = "http://127.0.0.1:47631"
	for _, name := range []string{"原项目", "目标项目"} {
		created := request(h, "POST", "/api/projects", origin, `{"name":"`+name+`","color":"blue"}`)
		if created.Code != http.StatusCreated {
			t.Fatal(created.Body.String())
		}
	}
	created := request(h, "POST", "/api/tasks", origin, `{"projectId":1,"titles":["A","B"],"status":"todo"}`)
	if created.Code != http.StatusCreated {
		t.Fatal(created.Body.String())
	}

	for i, step := range []struct {
		method, path, fields string
	}{
		{"PATCH", "/api/tasks/1/status", `"status":"done","version":1`},
		{"PATCH", "/api/tasks/1/title", `"title":"新版标题","version":2`},
		{"PUT", "/api/tasks/1", `"title":"新版标题","status":"done","projectId":1,"notes":"保存备注","version":3`},
		{"PATCH", "/api/tasks/1/placement", `"projectId":2,"parentId":0,"version":4`},
		{"PATCH", "/api/tasks/placement", `"moves":[{"projectId":2,"tasks":[{"id":1,"version":5},{"id":2,"version":1}]}]`},
	} {
		id := fmt.Sprintf("8ef36d57-38d9-4ca4-92c2-%012d", i+1)
		path := "/api/task-writes/" + id
		missing := request(h, "GET", path, "", "")
		if missing.Code != http.StatusNoContent || missing.Body.Len() != 0 {
			t.Fatalf("pending write receipt: %d %s", missing.Code, missing.Body.String())
		}
		body := `{"requestId":"` + id + `",` + step.fields + `}`
		first := request(h, step.method, step.path, origin, body)
		var change workspace.Change
		if first.Code != http.StatusOK || json.Unmarshal(first.Body.Bytes(), &change) != nil ||
			change.Revision != int64(4+i) || len(change.Tasks) == 0 || change.Tasks[0].Version != 2+i {
			t.Fatalf("%s %s: %d %s", step.method, step.path, first.Code, first.Body.String())
		}
		replayed := request(h, step.method, step.path, origin, body)
		var replayedChange workspace.Change
		if replayed.Code != http.StatusOK || json.Unmarshal(replayed.Body.Bytes(), &replayedChange) != nil ||
			!replayedChange.Replayed || replayedChange.Revision != change.Revision ||
			replayed.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("replayed mutation %d does not match committed change %s: %s", replayed.Code, first.Body.String(), replayed.Body.String())
		}
		replayedChange.Replayed = false
		if !reflect.DeepEqual(replayedChange, change) {
			t.Fatalf("replayed mutation fields differ from committed change: got %+v, want %+v", replayedChange, change)
		}
		receipt := request(h, "GET", path, "", "")
		if receipt.Code != http.StatusOK || receipt.Body.String() != first.Body.String() ||
			receipt.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("receipt %d does not match committed change %s: %s", receipt.Code, first.Body.String(), receipt.Body.String())
		}
		reuse := request(h, "PATCH", "/api/tasks/2/title", origin, `{"title":"另一个操作","version":1,"requestId":"`+id+`"}`)
		if reuse.Code != http.StatusConflict {
			t.Fatalf("accepted request ID reuse on another mutation: %d %s", reuse.Code, reuse.Body.String())
		}
	}
	bad := request(h, "GET", "/api/task-writes/not-a-uuid", "", "")
	if bad.Code != http.StatusUnprocessableEntity {
		t.Fatalf("accepted invalid receipt ID: %d %s", bad.Code, bad.Body.String())
	}
	unchanged := request(h, "GET", "/api/workspace?knownRevision=8", "", "")
	if unchanged.Code != http.StatusNoContent {
		t.Fatalf("receipt checks changed the workspace: %d %s", unchanged.Code, unchanged.Body.String())
	}
}

func TestGroupPlacementIsAtomicAndReturnsTheUndoPlan(t *testing.T) {
	h := handler(t)
	const origin = "http://127.0.0.1:47631"
	for _, name := range []string{"来源", "目标"} {
		if response := request(h, "POST", "/api/projects", origin, `{"name":"`+name+`","color":"blue"}`); response.Code != 201 {
			t.Fatal(response.Body.String())
		}
	}
	if response := request(h, "POST", "/api/tasks", origin, `{"projectId":1,"status":"todo","titles":["A","B","C"]}`); response.Code != 201 {
		t.Fatal(response.Body.String())
	}
	const path = "/api/tasks/placement"
	const body = `{"moves":[{"projectId":2,"parentId":0,"tasks":[{"id":1,"version":1},{"id":3,"version":1}]}]}`
	move := request(h, "PATCH", path, origin, body)
	var change workspace.Change
	if move.Code != 200 || json.Unmarshal(move.Body.Bytes(), &change) != nil || change.Revision != 4 ||
		len(change.Tasks) != 2 || len(change.PreviousMoves) != 2 {
		t.Fatalf("move: %d %s", move.Code, move.Body.String())
	}
	if retry := request(h, "PATCH", path, origin, body); retry.Code != 409 {
		t.Fatalf("expected a version conflict: %d %s", retry.Code, retry.Body.String())
	}
	undoBody, err := json.Marshal(map[string]any{"moves": change.PreviousMoves})
	if err != nil {
		t.Fatal(err)
	}
	undo := request(h, "PATCH", path, origin, string(undoBody))
	if undo.Code != 200 || json.Unmarshal(undo.Body.Bytes(), &change) != nil || change.Revision != 5 ||
		len(change.Tasks) != 2 || change.Tasks[0].ProjectID != 1 || change.Tasks[1].ProjectID != 1 {
		t.Fatalf("undo: %d %s", undo.Code, undo.Body.String())
	}
}

func TestCRUDContract(t *testing.T) {
	h := handler(t)
	call := func(method, path, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		w := request(h, method, path, "http://127.0.0.1:47631", body)
		if w.Code != status {
			t.Fatalf("%s %s: %d want %d: %s", method, path, w.Code, status, w.Body.String())
		}
		return w
	}
	call("POST", "/api/projects", `{"name":"Q","color":"gray"}`, 422)
	call("POST", "/api/projects", `{"name":"Q","color":"blue","extra":1}`, 400)
	call("POST", "/api/projects", `{"name":"Q","color":"blue"} {}`, 400)
	call("POST", "/api/projects", `{"name":"Q","color":"blue"}`, 201)
	call("POST", "/api/tasks", `{"projectId":1,"titles":["一","二"],"status":"todo","notes":"记录","owner":"Codex"}`, 201)
	call("GET", "/api/tasks/1", "", 200)
	call("GET", "/api/tasks/unknown", "", 404)
	call("PATCH", "/api/tasks/1/status", `{"version":1,"status":"review"}`, 200)
	call("PATCH", "/api/tasks/1/status", `{"version":1,"status":"done"}`, 409)
	call("DELETE", "/api/projects/1", `{"version":1}`, 422)
	call("DELETE", "/api/tasks/1", `{"version":2}`, 200)
	call("GET", "/api/tasks/1", "", 404)
	call("POST", "/api/tasks/1/restore", `{"version":2}`, 409)
	restored := call("POST", "/api/tasks/1/restore", `{"version":3}`, 200)
	if !strings.Contains(restored.Body.String(), `"version":4`) {
		t.Fatalf("restored task should have a new version: %s", restored.Body.String())
	}
	call("POST", "/api/tasks/1/restore", `{"version":3}`, 404)
	call("PATCH", "/api/tasks/1/title", `{"version":2,"title":"过期草稿"}`, 409)
	export := call("GET", "/api/export", "", 200)
	if !strings.HasPrefix(export.Header().Get("Content-Disposition"), "attachment;") ||
		!strings.Contains(export.Body.String(), `"notes":"记录"`) {
		t.Fatalf("bad export: %+v %s", export.Header(), export.Body.String())
	}
}

func TestTaskArchiveRetryContract(t *testing.T) {
	h := handler(t)
	const origin = "http://127.0.0.1:47631"
	const task = "/api/tasks/1"
	if created := request(h, "POST", "/api/projects", origin, `{"name":"验收","color":"blue"}`); created.Code != 201 {
		t.Fatal(created.Body.String())
	}
	if created := request(h, "POST", "/api/tasks", origin, `{"titles":["待恢复"],"projectId":1,"status":"todo"}`); created.Code != 201 {
		t.Fatal(created.Body.String())
	}
	if rejected := request(h, "DELETE", task, origin, `{"version":1,"clientId":"invalid"}`); rejected.Code != 422 {
		t.Fatalf("invalid client ID: %d %s", rejected.Code, rejected.Body.String())
	}
	for _, action := range []struct {
		method, path, body string
		revision           int64
	}{
		{"DELETE", task, `{"version":1,"clientId":"79e1e4d5-2723-44d2-ac3e-9c1afe3c4015"}`, 3},
		{"POST", task + "/restore", `{"version":2,"clientId":"79e1e4d5-2723-44d2-ac3e-9c1afe3c4015"}`, 4},
	} {
		for _, replayed := range []bool{false, true} {
			response := request(h, action.method, action.path, origin, action.body)
			var change workspace.Change
			if err := json.Unmarshal(response.Body.Bytes(), &change); err != nil || response.Code != 200 ||
				change.Revision != action.revision || change.Replayed != replayed {
				t.Fatalf("%s %s (retry %v): %d %s (%v)", action.method, action.path, replayed, response.Code, response.Body.String(), err)
			}
		}
	}
}

func TestTopicEditsPersistAndRespectVersions(t *testing.T) {
	h := handler(t)
	call := func(method, path, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		w := request(h, method, path, "http://127.0.0.1:47631", body)
		if w.Code != status {
			t.Fatalf("%s %s: %d want %d: %s", method, path, w.Code, status, w.Body.String())
		}
		return w
	}
	call("POST", "/api/projects", `{"name":"Read","color":"violet"}`, 201)
	call("POST", "/api/tasks", `{"projectId":1,"titles":["原任务","子主题"],"status":"todo"}`, 201)
	call("PATCH", "/api/tasks/1/title", `{"version":1,"title":"调整标题"}`, 200)
	call("PATCH", "/api/tasks/1/title", `{"version":1,"title":"旧窗口提交"}`, 409)
	move := call("PATCH", "/api/tasks/2/placement", `{"version":1,"projectId":1,"parentId":1}`, 200)
	var change workspace.Change
	original := workspace.TopicPlacement{ProjectID: 1, Placement: workspace.Placement{AfterID: 1}}
	if err := json.Unmarshal(move.Body.Bytes(), &change); err != nil || change.PreviousPlacement == nil ||
		*change.PreviousPlacement != original || !strings.Contains(move.Body.String(), `"parentId":0`) {
		t.Fatalf("previous root placement: %s, %v", move.Body, err)
	}
	call("PUT", "/api/tasks/2", `{"version":2,"title":"子主题","projectId":1,"status":"review","notes":"阅读后复评","owner":"我"}`, 200)
	call("PATCH", "/api/tasks/2/placement", `{"version":2,"projectId":1,"parentId":0,"afterId":1}`, 409)
	child := call("GET", "/api/tasks/2", "", 200)
	for _, field := range []string{`"parentId":1`, `"status":"review"`, `"notes":"阅读后复评"`} {
		if !strings.Contains(child.Body.String(), field) {
			t.Errorf("missing %s in %s", field, child.Body.String())
		}
	}
	root := call("GET", "/api/tasks/1", "", 200)
	if !strings.Contains(root.Body.String(), `"title":"调整标题"`) {
		t.Errorf("rename was lost: %s", root.Body.String())
	}
}

func TestInvalidRequestMediaAndOversizedJSON(t *testing.T) {
	h := handler(t)
	const origin = "http://127.0.0.1:47631"
	r := httptest.NewRequest("POST", origin+"/api/projects", strings.NewReader(`{"name":"Example","color":"violet"}`))
	r.Header.Set("Origin", origin)
	r.Header.Set(UISessionHeader, testUISession.requestKey)
	r.Header.Set("Content-Type", "text/plain")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("unsupported media: %d", w.Code)
	}
	w = request(h, "POST", "/api/projects", origin, `{"name":"`+strings.Repeat("a", 513*1024)+`","color":"violet"}`)
	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized JSON: %d", w.Code)
	}
	snapshot := request(h, "GET", "/api/workspace", "", "")
	if !strings.Contains(snapshot.Body.String(), `"revision":0`) {
		t.Errorf("invalid request updated workspace: %s", snapshot.Body.String())
	}
}

func TestUnavailableStoreReturnsARecoverableApplicationError(t *testing.T) {
	store, err := workspace.Open(context.Background(), filepath.Join(t.TempDir(), "closed.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	h := New(store, fstest.MapFS{}, "127.0.0.1:47631", AgentConnection{}, testUISession)
	for _, path := range []string{"/api/workspace", "/api/workspace?knownRevision=0"} {
		w := request(h, "GET", path, "", "")
		if w.Code != http.StatusInternalServerError || !strings.Contains(w.Body.String(), "本地数据读写失败，请重试。") {
			t.Errorf("unexpected unavailable workspace response for %s: %d %s", path, w.Code, w.Body.String())
		}
	}
}
