package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"parallel/internal/agentcontract"
	"parallel/internal/workspace"
)

const agentRoot = "/api/agent/v1"
const agentTestOrigin = "http://127.0.0.1:47631"

func agentTestProject(t *testing.T, h http.Handler, name string) int64 {
	t.Helper()
	w := request(h, "POST", "/api/projects", agentTestOrigin, fmt.Sprintf(`{"name":%q,"color":"blue"}`, name))
	var change workspace.Change
	if json.Unmarshal(w.Body.Bytes(), &change) != nil || w.Code != http.StatusCreated || len(change.Projects) != 1 {
		t.Fatalf("could not create isolated project: %d %s", w.Code, w.Body.String())
	}
	return change.Projects[0].ID
}

func activateTestAgent(t *testing.T, h http.Handler, project int64, allowWrite bool) string {
	t.Helper()
	w := request(h, "PUT", agentRoot+"/access", agentTestOrigin,
		fmt.Sprintf(`{"enabled":true,"projectId":%d,"allowWrite":%t}`, project, allowWrite))
	var access agentAccess
	if json.Unmarshal(w.Body.Bytes(), &access) != nil || w.Code != http.StatusOK || len(access.Token) != tokenLength ||
		!access.Enabled || access.ProjectID != project || access.AllowWrite != allowWrite {
		t.Fatalf("could not activate scoped Agent: %d", w.Code)
	}
	return access.Token
}

func scopedRequest(h http.Handler, method, path, body, key string) *httptest.ResponseRecorder {
	return requestWithKeys(h, method, path, agentTestOrigin, body, "", key)
}

func TestAgentGrantScopesReadsWritesAndRevocation(t *testing.T) {
	h := handler(t)
	shared := agentTestProject(t, h, "共享计划")
	private := agentTestProject(t, h, "私人日程")
	create := func(project int64, name string, deps []int64) workspace.Task {
		t.Helper()
		body, err := json.Marshal(workspace.TaskBatch{
			Titles: []string{name}, TaskFields: workspace.TaskFields{ProjectID: project, Status: "todo", Notes: name, DependsOn: deps},
		})
		if err != nil {
			t.Fatal(err)
		}
		reply := request(h, "POST", "/api/tasks", agentTestOrigin, string(body))
		var change workspace.Change
		if json.Unmarshal(reply.Body.Bytes(), &change) != nil || reply.Code != http.StatusCreated || len(change.Tasks) != 1 {
			t.Fatalf("could not create isolated task: %d %s", reply.Code, reply.Body.String())
		}
		return change.Tasks[0]
	}
	outside := create(private, "私密事项", nil)
	inside := create(shared, "行李清单", []int64{outside.ID})
	path := fmt.Sprintf("%s/tasks/%d", agentRoot, inside.ID)
	foreign := fmt.Sprintf("%s/tasks/%d", agentRoot, outside.ID)
	check := func(method, path, body, key string, want int) string {
		t.Helper()
		w := scopedRequest(h, method, path, body, key)
		if w.Code != want {
			t.Fatalf("%s %s: got %d, want %d", method, path, w.Code, want)
		}
		return w.Body.String()
	}

	check("GET", path, "", "", http.StatusForbidden)
	read := activateTestAgent(t, h, shared, false)
	check("GET", path, "", "", http.StatusUnauthorized)
	check("GET", path, "", testUISession.requestKey, http.StatusUnauthorized)
	for _, privatePath := range []string{"/api/workspace", "/api/export", "/api/backup/key", "/api/trash",
		"/api/tasks/1", "/api/tasks/1/versions", "/api/tasks/1/images/1", agentRoot + "/revisions", agentRoot + "/connection"} {
		check("GET", privatePath, "", read, http.StatusUnauthorized)
	}
	check("PUT", agentRoot+"/access", `{"enabled":true,"projectId":2,"allowWrite":true}`, read, http.StatusUnauthorized)

	projects := check("GET", agentRoot+"/projects", "", read, http.StatusOK)
	if !strings.Contains(projects, "共享计划") || strings.Contains(projects, "私人日程") || strings.Contains(projects, "revision") {
		t.Fatalf("project scope: %s", projects)
	}
	for _, data := range []string{
		check("GET", path, "", read, http.StatusOK),
		check("GET", agentRoot+"/tasks", "", read, http.StatusOK),
	} {
		if !strings.Contains(data, "行李清单") || strings.Contains(data, "私密事项") || !strings.Contains(data, `"dependsOn":[]`) {
			t.Fatalf("task scope: %s", data)
		}
	}
	check("GET", foreign, "", read, http.StatusNotFound)
	check("GET", agentRoot+"/tasks?projectId="+strconv.FormatInt(private, 10), "", read, http.StatusNotFound)
	const patch = `{"version":1,"requestId":"64330ea2-80d9-4d2b-aeb4-8c40656f248f","status":"done","dependsOn":[]}`
	check("PATCH", path, patch, read, http.StatusForbidden)

	write := activateTestAgent(t, h, shared, true)
	check("GET", path, "", read, http.StatusUnauthorized)
	check("PATCH", foreign, patch, write, http.StatusNotFound)
	check("PATCH", path, strings.Replace(patch, "[]", fmt.Sprintf("[%d]", outside.ID), 1), write, http.StatusNotFound)
	plan := fmt.Sprintf(`{"projectId":%d,"requestId":"9f06e5ef-6dda-435a-90c2-f275443a9c9c",
		"items":[{"key":"task","title":"新增"}]}`, private)
	check("POST", agentRoot+"/plans", plan, write, http.StatusNotFound)
	reply := check("PATCH", path, patch, write, http.StatusOK)
	if !strings.Contains(reply, `"status":"done"`) || strings.Contains(reply, "dependsOn") || strings.Contains(reply, "revision") {
		t.Fatalf("mutation scope: %s", reply)
	}
	task := request(h, "GET", fmt.Sprintf("/api/tasks/%d", inside.ID), "", "")
	if !strings.Contains(task.Body.String(), fmt.Sprintf(`"dependsOn":[%d]`, outside.ID)) {
		t.Fatalf("Agent cleared a dependency outside the grant: %s", task.Body.String())
	}
	moved := request(h, "PATCH", fmt.Sprintf("/api/tasks/%d/placement", inside.ID), agentTestOrigin,
		fmt.Sprintf(`{"version":2,"projectId":%d,"parentId":0}`, private))
	if moved.Code != http.StatusOK {
		t.Fatalf("moving the task returned %d %s", moved.Code, moved.Body.String())
	}
	check("GET", path, "", write, http.StatusNotFound)
	check("PATCH", path, patch, write, http.StatusNotFound)
	if w := request(h, "PUT", agentRoot+"/access", agentTestOrigin, `{"enabled":false}`); w.Code != http.StatusOK {
		t.Fatalf("revoke returned %d", w.Code)
	}
	check("GET", path, "", write, http.StatusForbidden)
	activateTestAgent(t, h, shared, true)
	check("GET", path, "", write, http.StatusUnauthorized)
}

func TestAgentPlanCanBeCorrectedAndFoundAfterAnInvalidSubmission(t *testing.T) {
	h := handler(t)
	const root = "/api/agent/v1"
	const origin = "http://127.0.0.1:47631"
	if w := request(h, "GET", root+"/projects", "", ""); w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "启用 MCP") {
		t.Fatalf("Agent opened without opt-in: %d %s", w.Code, w.Body.String())
	}
	if w := request(h, "PUT", root+"/access", "", `{"enabled":true}`); w.Code != http.StatusForbidden {
		t.Fatalf("unexpected origin could opt in: %d %s", w.Code, w.Body.String())
	}
	if w := request(h, "PUT", root+"/access", origin, `{}`); w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("missing access choice accepted: %d %s", w.Code, w.Body.String())
	}
	if w := request(h, "PUT", root+"/access", origin, `{"enabled":true}`); w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("opt in without a chosen project: %d %s", w.Code, w.Body.String())
	}
	project := agentTestProject(t, h, "周末出游")
	key := activateTestAgent(t, h, project, true)
	for _, query := range []string{"afterId=bad", "projectId=bad", "limit=bad", "limit=0"} {
		w := scopedRequest(h, "GET", root+"/tasks?"+query, "", key)
		if w.Code != http.StatusUnprocessableEntity || !strings.Contains(w.Body.String(), `"error":`) {
			t.Fatalf("invalid task query %q: %d %s", query, w.Code, w.Body.String())
		}
	}
	if w := scopedRequest(h, "POST", root+"/plans", "{", key); w.Code != http.StatusBadRequest {
		t.Fatalf("malformed plan: %d %s", w.Code, w.Body.String())
	}

	const requestID = "183b8009-78b6-4627-b52b-cfe11c83cc85"
	plan := workspace.PlanInput{
		ProjectID: project,
		RequestID: requestID,
		Items: []workspace.PlanItem{
			{Key: "route", Title: "规划路线", DependsOnKeys: []string{"missing"}},
			{Key: "stay", Title: "确认住宿", Status: "doing"},
		},
	}
	submit := func(path string, status int) {
		t.Helper()
		body, err := json.Marshal(plan)
		if err != nil {
			t.Fatal(err)
		}
		w := requestWithKeys(h, "POST", path, origin, string(body), testUISession.requestKey, key)
		if w.Code != status {
			t.Fatalf("submit: got %d, want %d: %s", w.Code, status, w.Body.String())
		}
	}
	submit(root+"/plans", http.StatusUnprocessableEntity)
	w := scopedRequest(h, "GET", root+"/tasks", "", key)
	var page workspace.AgentTaskPage
	if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil || w.Code != http.StatusOK || len(page.Tasks) != 0 {
		t.Fatalf("rejected submission left state: %d %s (%v)", w.Code, w.Body.String(), err)
	}

	plan.Items[0].DependsOnKeys = []string{"stay"}
	submit(root+"/plans", http.StatusCreated)
	submit("/api/plans", http.StatusOK)
	w = scopedRequest(h, "GET", root+"/tasks?q="+url.QueryEscape("住宿")+"&status=doing", "", key)
	if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil || w.Code != http.StatusOK ||
		len(page.Tasks) != 1 || page.Tasks[0].Title != "确认住宿" || page.NextAfter != 0 {
		t.Fatalf("task search: %d %s (%v)", w.Code, w.Body.String(), err)
	}
	if w := request(h, "PUT", root+"/access", origin, `{"enabled":false}`); w.Code != http.StatusOK {
		t.Fatalf("turn off agent access: %d %s", w.Code, w.Body.String())
	}
	submit(root+"/plans", http.StatusForbidden)
	submit("/api/plans", http.StatusOK)
}

func TestAgentHistoryRefreshProtectsConcurrentChangesAndSurvivesTrash(t *testing.T) {
	h := handler(t)
	const agent = "/api/agent/v1"
	const origin = "http://127.0.0.1:47631"
	token := activateTestAgent(t, h, agentTestProject(t, h, "行前准备"), true)
	call := func(method, path, body string, code int, result any) {
		t.Helper()
		response := requestWithKeys(h, method, path, origin, body, testUISession.requestKey, token)
		if response.Code != code {
			t.Fatalf("%s %s: %d, want %d: %s", method, path, response.Code, code, response.Body.String())
		}
		if result != nil {
			if err := json.Unmarshal(response.Body.Bytes(), result); err != nil {
				t.Fatal(err)
			}
		}
	}
	var plan workspace.Change
	call("POST", agent+"/plans", `{"requestId":"2c9e14f4-1c7a-4e8e-b5ef-14e10f471831",
		"items":[{"key":"trip","title":"出游准备"},{"key":"ticket","parent":"trip","title":"确认车票"}]}`,
		http.StatusCreated, &plan)
	if len(plan.Tasks) != 2 {
		t.Fatalf("created plan: %+v", plan)
	}
	root, child := plan.Tasks[0], plan.Tasks[1]
	taskPath := fmt.Sprintf("/api/tasks/%d", root.ID)
	agentTask := fmt.Sprintf("%s/tasks/%d", agent, root.ID)
	readHistory := func(current int, versions ...int) []workspace.TaskRevision {
		t.Helper()
		var history struct {
			CurrentVersion int                      `json:"currentVersion"`
			Versions       []workspace.TaskRevision `json:"versions"`
		}
		call("GET", taskPath+"/versions", "", http.StatusOK, &history)
		got := make([]int, 0, len(history.Versions))
		for _, entry := range history.Versions {
			got = append(got, entry.Task.Version)
		}
		if history.CurrentVersion != current || !slices.Equal(got, versions) {
			t.Fatalf("history current %d and versions %v, want %d and %v", history.CurrentVersion, got, current, versions)
		}
		return history.Versions
	}
	readHistory(1)
	call("PATCH", agentTask, `{"version":1,"requestId":"64330ea2-80d9-4d2b-aeb4-8c40656f248b","notes":"先确认日期"}`,
		http.StatusOK, nil)
	readHistory(2, 1)
	call("PATCH", agentTask, `{"version":2,"requestId":"dde3fc09-8714-491b-92ff-9e508dfe4d84","notes":"补上备用日期"}`,
		http.StatusOK, nil)
	call("POST", taskPath+"/versions/1/restore", `{"version":2,"requestId":"1ed8cff7-cc5b-4ca1-a851-af4631137c37"}`,
		http.StatusConflict, nil)
	if page := readHistory(3, 2, 1); page[0].Task.Notes != "先确认日期" || page[0].Operation != "patch" {
		t.Fatalf("history after conflict: %+v", page)
	}
	var restored workspace.Change
	call("POST", taskPath+"/versions/2/restore", `{"version":3,"requestId":"204b33f1-33f8-4ac7-858e-8b48128adb68"}`,
		http.StatusOK, &restored)
	if len(restored.Tasks) != 1 || restored.Tasks[0].Notes != "先确认日期" {
		t.Fatalf("restored history: %+v", restored)
	}
	if page := readHistory(4, 3, 2, 1); page[0].Task.Notes != "补上备用日期" {
		t.Fatalf("the replaced edit is missing: %+v", page)
	}
	call("DELETE", taskPath, fmt.Sprintf(`{"version":4,"descendants":[{"id":%d,"version":%d}]}`, child.ID, child.Version),
		http.StatusOK, nil)
	readHistory(0, 3, 2, 1)
	var recovered workspace.Change
	call("POST", fmt.Sprintf("/api/trash/%d/restore", root.ID), `{"version":5}`, http.StatusOK, &recovered)
	if len(recovered.Tasks) != 2 || recovered.Tasks[1].ParentID != root.ID || recovered.Tasks[0].Notes != "先确认日期" {
		t.Fatalf("recovered branch: %+v", recovered)
	}
	readHistory(6, 3, 2, 1)
}

func TestAgentHistoryRestoresContentWhenFormerRelationsAreUnavailable(t *testing.T) {
	h := handler(t)
	const agent = "/api/agent/v1"
	const origin = "http://127.0.0.1:47631"
	token := activateTestAgent(t, h, agentTestProject(t, h, "搬家"), true)
	call := func(method, path, body string, status int, result any) *httptest.ResponseRecorder {
		t.Helper()
		response := requestWithKeys(h, method, path, origin, body, testUISession.requestKey, token)
		if response.Code != status {
			t.Fatalf("%s %s: %d, want %d: %s", method, path, response.Code, status, response.Body.String())
		}
		if result != nil {
			if err := json.Unmarshal(response.Body.Bytes(), result); err != nil {
				t.Fatal(err)
			}
		}
		return response
	}
	var plan workspace.Change
	call("POST", agent+"/plans", `{"requestId":"2c9e14f4-1c7a-4e8e-b5ef-14e10f471832","items":[
		{"key":"old","title":"原安排"},
		{"key":"before","title":"原前置"},
		{"key":"current","title":"当前安排"},
		{"key":"after","title":"当前前置"},
		{"key":"packing","parent":"old","title":"整理客厅","status":"review","owner":"我",
			"notes":"记录书架尺寸","link":"https://example.com/before","dependsOnKeys":["before"]},
		{"key":"books","parent":"packing","title":"给书箱编号"}]}`, http.StatusCreated, &plan)
	if len(plan.Tasks) != 6 {
		t.Fatalf("created plan: %+v", plan)
	}
	oldParent, oldDependency, parent, dependency, original, child :=
		plan.Tasks[0], plan.Tasks[1], plan.Tasks[2], plan.Tasks[3], plan.Tasks[4], plan.Tasks[5]
	taskPath := fmt.Sprintf("/api/tasks/%d", original.ID)
	call("GET", taskPath, "", http.StatusOK, &original)
	call("GET", fmt.Sprintf("/api/tasks/%d", child.ID), "", http.StatusOK, &child)
	restore := taskPath + "/versions/1/restore"
	var patched workspace.Change
	call("PATCH", fmt.Sprintf("%s/tasks/%d", agent, original.ID),
		fmt.Sprintf(`{"version":1,"requestId":"64330ea2-80d9-4d2b-aeb4-8c40656f248c","parentId":%d,"dependsOn":[%d],
			"title":"整理整套房子","status":"doing","owner":"Agent","notes":"列出全部家具","link":"https://example.com/after"}`,
			parent.ID, dependency.ID), http.StatusOK, &patched)
	if len(patched.Tasks) != 1 {
		t.Fatalf("edited task: %+v", patched)
	}
	var written workspace.Task
	call("GET", taskPath, "", http.StatusOK, &written)
	const full = `{"version":2,"requestId":"204b33f1-33f8-4ac7-858e-8b48128adb69"}`
	for _, unavailable := range []workspace.Task{oldParent, oldDependency} {
		call("DELETE", fmt.Sprintf("/api/tasks/%d", unavailable.ID),
			fmt.Sprintf(`{"version":%d}`, unavailable.Version), http.StatusOK, nil)
		call("POST", restore, full, http.StatusUnprocessableEntity, nil)
	}
	const stale = `{"version":1,"requestId":"1ed8cff7-cc5b-4ca1-a851-af4631137c38","contentOnly":true}`
	call("POST", restore, stale, http.StatusConflict, nil)
	const content = `{"version":2,"requestId":"204b33f1-33f8-4ac7-858e-8b48128adb70","contentOnly":true}`
	var recovered workspace.Change
	call("POST", restore, content, http.StatusOK, &recovered)
	var replay workspace.Change
	call("POST", restore, content, http.StatusOK, &replay)
	if !replay.Replayed {
		t.Fatalf("content restore retry did not set replayed: %+v", replay)
	}
	replay.Replayed = false
	if !reflect.DeepEqual(replay, recovered) {
		t.Fatalf("content restore retry changed the reply: %+v, then %+v", recovered, replay)
	}
	call("POST", restore, strings.Replace(content, "true", "false", 1), http.StatusConflict, nil)
	expected := written
	expected.Title, expected.Status, expected.Owner = original.Title, original.Status, original.Owner
	expected.Notes, expected.Link, expected.Version = original.Notes, original.Link, written.Version+1
	expected.NoteSnippet, expected.HasLink = original.NoteSnippet, original.HasLink
	if len(recovered.Tasks) == 1 {
		expected.UpdatedAt = recovered.Tasks[0].UpdatedAt
	}
	if !reflect.DeepEqual(recovered.Tasks, []workspace.Task{expected}) || recovered.Reload ||
		recovered.PreviousPlacement != nil || len(recovered.MovedDescendants) != 0 {
		t.Fatalf("content restore changed the branch or missed fields: %+v", recovered)
	}
	var currentChild workspace.Task
	call("GET", fmt.Sprintf("/api/tasks/%d", child.ID), "", http.StatusOK, &currentChild)
	if !reflect.DeepEqual(currentChild, child) {
		t.Fatalf("child changed: %+v, want %+v", currentChild, child)
	}
	var history workspace.TaskRevisionPage
	call("GET", taskPath+"/versions", "", http.StatusOK, &history)
	if history.CurrentVersion != expected.Version || len(history.Versions) != 2 ||
		history.Versions[0].Operation != "restore-version" || !reflect.DeepEqual(history.Versions[0].Task, written) ||
		!reflect.DeepEqual(history.Versions[1].Task, original) {
		t.Fatalf("recovering content did not keep both versions: %+v", history)
	}
}

func TestWorkspaceChangeStreamKeepsLegacyEventsAndBoundsTheLatestDelta(t *testing.T) {
	updates := workspaceUpdates{changed: make(chan struct{})}
	server := httptest.NewServer(http.HandlerFunc(updates.stream))
	defer server.Close()
	client := &http.Client{Timeout: 2 * time.Second}
	listen := func(query string) (read func() string, closeStream func()) {
		t.Helper()
		response, err := client.Get(server.URL + "/api/agent/v1/revisions" + query)
		if err != nil {
			t.Fatal(err)
		}
		if response.StatusCode != http.StatusOK || response.Header.Get("Content-Type") != "text/event-stream" {
			_ = response.Body.Close()
			t.Fatalf("invalid event stream: %d %v", response.StatusCode, response.Header)
		}
		reader := bufio.NewReader(response.Body)
		return func() string {
			t.Helper()
			line, err := reader.ReadString('\n')
			if err != nil || !strings.HasPrefix(line, "data: ") {
				t.Fatalf("event line = %q, %v", line, err)
			}
			if end, err := reader.ReadString('\n'); err != nil || end != "\n" {
				t.Fatalf("event separator = %q, %v", end, err)
			}
			return strings.TrimSuffix(strings.TrimPrefix(line, "data: "), "\n")
		}, func() { _ = response.Body.Close() }
	}
	latest := func(query string) string {
		read, closeStream := listen(query)
		defer closeStream()
		return read()
	}
	if got := latest("?changes=1"); got != "0" {
		t.Fatalf("initial notification = %q", got)
	}
	change := workspace.Change{Revision: 2, Tasks: []workspace.Task{{ID: 17, Notes: "搬家\n先装箱"}}}
	updates.publish(change)
	updates.publish(workspace.Change{Revision: 1})
	if got := latest(""); got != "2" {
		t.Fatalf("legacy event = %q", got)
	}
	var notice workspaceChangeNotice
	if err := json.Unmarshal([]byte(latest("?changes=1")), &notice); err != nil {
		t.Fatal(err)
	}
	if notice.Revision != 2 || len(notice.Changes) != 1 || len(notice.Changes[0].Tasks) != 1 ||
		notice.Changes[0].Tasks[0].ID != 17 || notice.Changes[0].Tasks[0].Notes != change.Tasks[0].Notes {
		t.Fatalf("delta = %+v", notice)
	}

	updates.publish(workspace.Change{Revision: 3, Replayed: true})
	if got := latest("?changes=1"); got != "3" {
		t.Fatalf("replay must announce its revision: %q", got)
	}
	updates.publish(workspace.Change{Revision: 4, Reload: true})
	if got := latest("?changes=1"); got != "4" {
		t.Fatalf("incomplete change must announce its revision: %q", got)
	}
	large := make([]workspace.Task, 20)
	for i := range large {
		large[i] = workspace.Task{ID: int64(i + 1), Notes: strings.Repeat("m", 4000)}
	}
	updates.publish(workspace.Change{Revision: 5, Tasks: large})
	if got := latest("?changes=1"); got != "5" {
		t.Fatalf("large change must announce its revision: %.60q", got)
	}
	active, closeActive := listen("?changes=1")
	defer closeActive()
	if got := active(); got != "5" {
		t.Fatalf("active listener: %q", got)
	}
	// A later task change can publish before the handler has announced an import.
	updates.publishImport(4)
	if got := active(); got != `{"importedRevision":4}` {
		t.Fatalf("missed the older boundary after publishing the newer revision: %q", got)
	}
	reconnected, closeReconnected := listen("?changes=1")
	defer closeReconnected()
	if boundary, revision := reconnected(), reconnected(); boundary != `{"importedRevision":4}` || revision != "5" {
		t.Fatalf("reconnect missed the import boundary or newest revision: %q, %q", boundary, revision)
	}
	pending := updates.changed
	updates.publishImport(4)
	if updates.changed != pending {
		t.Fatal("replaying the same import must not wake listeners")
	}
	updates.publishImport(6)
	if got := active(); got != `{"importedRevision":6}` {
		t.Fatalf("missed the latest import: %q", got)
	}
	if got := latest(""); got != "6" {
		t.Fatalf("legacy subscriber must only see the numeric revision: %q", got)
	}
}

func assertAPIError(t *testing.T, w *httptest.ResponseRecorder, wantStatus int, wantCode agentcontract.ErrorCode, wantRetryable bool) agentcontract.APIError {
	t.Helper()
	if w.Code != wantStatus {
		t.Fatalf("status = %d, want %d: %s", w.Code, wantStatus, w.Body.String())
	}
	var apiErr agentcontract.APIError
	if err := json.Unmarshal(w.Body.Bytes(), &apiErr); err != nil {
		t.Fatalf("invalid APIError JSON (%v): %s", err, w.Body.String())
	}
	if apiErr.ErrorMessage == "" || apiErr.Code != wantCode || apiErr.Status != wantStatus ||
		apiErr.Retryable != wantRetryable || apiErr.RecoveryHint == "" {
		t.Fatalf("unexpected APIError: %+v (raw: %s)", apiErr, w.Body.String())
	}
	return apiErr
}

func TestAgentStandardAPIErrorCapabilitiesAndNewRoutes(t *testing.T) {
	ctx := context.Background()
	store, err := workspace.Open(ctx, ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	h := New(store, fstest.MapFS{}, "127.0.0.1:47631", AgentConnection{Name: "weave", Command: "/usr/bin/weave", Args: []string{"agent"}}, testUISession)
	h.SetReleaseInfo("1.2.3", "42")
	defer h.Close()

	shared := agentTestProject(t, h, "共享项目")
	foreign := agentTestProject(t, h, "私密项目")

	createTask := func(project int64, title, notes string) workspace.Task {
		t.Helper()
		body, _ := json.Marshal(workspace.TaskBatch{
			Titles: []string{title},
			TaskFields: workspace.TaskFields{
				ProjectID: project,
				Status:    "todo",
				Notes:     notes,
			},
		})
		w := request(h, "POST", "/api/tasks", agentTestOrigin, string(body))
		if w.Code != http.StatusCreated {
			t.Fatalf("create task: %d %s", w.Code, w.Body.String())
		}
		var ch workspace.Change
		if err := json.Unmarshal(w.Body.Bytes(), &ch); err != nil {
			t.Fatal(err)
		}
		return ch.Tasks[0]
	}

	target := createTask(shared, "主任务", "实现标准契约")
	createTask(shared, "同项目引用", fmt.Sprintf("关联 #%d 的输出", target.ID))
	createTask(foreign, "跨项目引用", fmt.Sprintf("私密引用 #%d", target.ID))
	foreignTask := createTask(foreign, "外部任务", "不可访问")

	// 403 forbidden on Host mismatch and Origin mismatch.
	hostReq := httptest.NewRequest("GET", "/api/agent/v1/capabilities", nil)
	hostReq.Host = "evil.example"
	hostW := httptest.NewRecorder()
	h.ServeHTTP(hostW, hostReq)
	assertAPIError(t, hostW, http.StatusForbidden, agentcontract.ErrForbidden, false)

	originReq := httptest.NewRequest("POST", "/api/tasks", strings.NewReader(`{}`))
	originReq.Host = "127.0.0.1:47631"
	originReq.Header.Set("Origin", "http://evil.example")
	originW := httptest.NewRecorder()
	h.ServeHTTP(originW, originReq)
	assertAPIError(t, originW, http.StatusForbidden, agentcontract.ErrForbidden, false)

	// 403 scope_disabled when MCP is not enabled yet.
	assertAPIError(t, scopedRequest(h, "GET", agentRoot+"/capabilities", "", ""),
		http.StatusForbidden, agentcontract.ErrScopeDisabled, false)

	// Activate read-only grant and verify 401/403/capabilities.
	readToken := activateTestAgent(t, h, shared, false)
	assertAPIError(t, scopedRequest(h, "GET", agentRoot+"/capabilities", "", "bad-token"),
		http.StatusUnauthorized, agentcontract.ErrUnauthorized, false)
	assertAPIError(t, scopedRequest(h, "POST", fmt.Sprintf("%s/tasks/%d/focus", agentRoot, target.ID), `{"seconds":60}`, readToken),
		http.StatusForbidden, agentcontract.ErrScopeDisabled, false)
	assertAPIError(t, scopedRequest(h, "GET", fmt.Sprintf("%s/tasks/%d/images", agentRoot, target.ID), "", readToken),
		http.StatusForbidden, agentcontract.ErrScopeDisabled, false)

	readCapsW := scopedRequest(h, "GET", agentRoot+"/capabilities", "", readToken)
	if readCapsW.Code != http.StatusOK {
		t.Fatalf("read capabilities: %d %s", readCapsW.Code, readCapsW.Body.String())
	}
	var readCaps AgentCapabilities
	if err := json.Unmarshal(readCapsW.Body.Bytes(), &readCaps); err != nil {
		t.Fatal(err)
	}
	if readCaps.ProtocolVersion != "2" || readCaps.StandardVersion != agentcontract.StandardVersion ||
		readCaps.SchemaVersion != workspace.SchemaVersion() || readCaps.AppVersion != "1.2.3" || readCaps.Build != 42 ||
		readCaps.FTS5 != store.FTS5Enabled() || readCaps.AllowWrite || readCaps.AllowImages ||
		!slices.Equal(readCaps.ProjectIDs, []int64{shared}) ||
		!slices.Equal(readCaps.ActiveScopes, []string{agentcontract.ScopeRead}) ||
		!slices.Equal(readCaps.MCPProtocolVersions, agentcontract.MCPProtocolVersions) ||
		readCaps.Limits.MaxImageBytes != agentcontract.DefaultLimits().MaxImageBytes ||
		!slices.Equal(readCaps.Enums.RunStatuses, agentcontract.RunStatuses) {
		t.Fatalf("unexpected read capabilities: %+v", readCaps)
	}

	// Activate write + media grant and verify activeScopes.
	accessW := request(h, "PUT", agentRoot+"/access", agentTestOrigin,
		fmt.Sprintf(`{"enabled":true,"projectId":%d,"allowWrite":true,"allowImages":true}`, shared))
	var fullAccess agentAccess
	if accessW.Code != http.StatusOK || json.Unmarshal(accessW.Body.Bytes(), &fullAccess) != nil {
		t.Fatalf("activate full access: %d %s", accessW.Code, accessW.Body.String())
	}
	token := fullAccess.Token

	fullCapsW := scopedRequest(h, "GET", agentRoot+"/capabilities", "", token)
	var fullCaps AgentCapabilities
	if fullCapsW.Code != http.StatusOK || json.Unmarshal(fullCapsW.Body.Bytes(), &fullCaps) != nil {
		t.Fatalf("full capabilities: %d %s", fullCapsW.Code, fullCapsW.Body.String())
	}
	if !slices.Equal(fullCaps.ActiveScopes, []string{agentcontract.ScopeRead, agentcontract.ScopeWrite, agentcontract.ScopeMedia}) {
		t.Fatalf("unexpected full activeScopes: %v", fullCaps.ActiveScopes)
	}

	// 404 not_found and 422 invalid_input.
	assertAPIError(t, scopedRequest(h, "GET", fmt.Sprintf("%s/tasks/%d", agentRoot, foreignTask.ID), "", token),
		http.StatusNotFound, agentcontract.ErrNotFound, false)
	assertAPIError(t, scopedRequest(h, "GET", fmt.Sprintf("%s/tasks/%d/backlinks", agentRoot, foreignTask.ID), "", token),
		http.StatusNotFound, agentcontract.ErrNotFound, false)
	assertAPIError(t, scopedRequest(h, "GET", fmt.Sprintf("%s/runs?projectId=%d", agentRoot, foreign), "", token),
		http.StatusNotFound, agentcontract.ErrNotFound, false)
	assertAPIError(t, scopedRequest(h, "GET", agentRoot+"/runs?status=bogus", "", token),
		http.StatusUnprocessableEntity, agentcontract.ErrInvalidInput, false)
	assertAPIError(t, scopedRequest(h, "GET", agentRoot+"/runs?limit=0", "", token),
		http.StatusUnprocessableEntity, agentcontract.ErrInvalidInput, false)

	// GET /backlinks returns only in-scope backlink.
	blW := scopedRequest(h, "GET", fmt.Sprintf("%s/tasks/%d/backlinks", agentRoot, target.ID), "", token)
	var backlinks workspace.TaskBacklinksResult
	if blW.Code != http.StatusOK || json.Unmarshal(blW.Body.Bytes(), &backlinks) != nil {
		t.Fatalf("backlinks: %d %s", blW.Code, blW.Body.String())
	}
	if backlinks.TaskID != target.ID || len(backlinks.Backlinks) != 1 || backlinks.Backlinks[0].Title != "同项目引用" {
		t.Fatalf("unexpected scoped backlinks: %+v", backlinks)
	}

	// POST /focus with atomic increment, replay, and bounds error.
	assertAPIError(t, scopedRequest(h, "POST", fmt.Sprintf("%s/tasks/%d/focus", agentRoot, target.ID), `{"seconds":0}`, token),
		http.StatusUnprocessableEntity, agentcontract.ErrInvalidInput, false)
	focusBody := `{"seconds":120,"requestId":"91f60f7d-36f0-4a8e-a134-1c16f1863401"}`
	focusW := scopedRequest(h, "POST", fmt.Sprintf("%s/tasks/%d/focus", agentRoot, target.ID), focusBody, token)
	if focusW.Code != http.StatusOK || strings.Contains(focusW.Body.String(), `"revision"`) {
		t.Fatalf("focus failed or leaked revision: %d %s", focusW.Code, focusW.Body.String())
	}
	var focusResp struct {
		Task         workspace.Task `json:"task"`
		FocusSeconds int64          `json:"focusSeconds"`
		Replayed     bool           `json:"replayed"`
	}
	if err := json.Unmarshal(focusW.Body.Bytes(), &focusResp); err != nil || focusResp.FocusSeconds != 120 || focusResp.Replayed {
		t.Fatalf("unexpected focus response: %+v (%v)", focusResp, err)
	}
	focusReplayW := scopedRequest(h, "POST", fmt.Sprintf("%s/tasks/%d/focus", agentRoot, target.ID), focusBody, token)
	var focusReplay struct {
		FocusSeconds int64 `json:"focusSeconds"`
		Replayed     bool  `json:"replayed"`
	}
	if focusReplayW.Code != http.StatusOK || json.Unmarshal(focusReplayW.Body.Bytes(), &focusReplay) != nil ||
		!focusReplay.Replayed || focusReplay.FocusSeconds != 120 {
		t.Fatalf("unexpected focus replay: %d %s", focusReplayW.Code, focusReplayW.Body.String())
	}
	// Version conflict (409 retryable) using stale version=1 after focus bumped version to 2.
	assertAPIError(t, scopedRequest(h, "PATCH", fmt.Sprintf("%s/tasks/%d", agentRoot, target.ID),
		`{"version":1,"requestId":"91f60f7d-36f0-4a8e-a134-1c16f1863402","notes":"stale"}`, token),
		http.StatusConflict, agentcontract.ErrVersionConflict, true)

	// Claim task with session lock, test 409 lease_conflict, GET /runs, and POST /release.
	claimBody := fmt.Sprintf(`{"version":%d,"agentName":"worker-a","sessionId":"sess-a","ttlSeconds":600,"requestId":"91f60f7d-36f0-4a8e-a134-1c16f1863403"}`, focusResp.Task.Version)
	claimW := scopedRequest(h, "POST", fmt.Sprintf("%s/tasks/%d/claim", agentRoot, target.ID), claimBody, token)
	var claimResp struct {
		Task workspace.Task    `json:"task"`
		Run  workspace.TaskRun `json:"run"`
	}
	if claimW.Code != http.StatusOK || json.Unmarshal(claimW.Body.Bytes(), &claimResp) != nil {
		t.Fatalf("claim failed: %d %s", claimW.Code, claimW.Body.String())
	}
	assertAPIError(t, scopedRequest(h, "POST", fmt.Sprintf("%s/tasks/%d/claim", agentRoot, target.ID),
		fmt.Sprintf(`{"version":%d,"agentName":"worker-b","sessionId":"sess-b"}`, claimResp.Task.Version), token),
		http.StatusConflict, agentcontract.ErrLeaseConflict, true)

	runsW := scopedRequest(h, "GET", fmt.Sprintf("%s/runs?projectId=%d&status=running&limit=10", agentRoot, shared), "", token)
	var runsResp workspace.AgentListRunsResult
	if runsW.Code != http.StatusOK || json.Unmarshal(runsW.Body.Bytes(), &runsResp) != nil ||
		runsResp.Total != 1 || len(runsResp.Runs) != 1 || runsResp.Runs[0].Run.ID != claimResp.Run.ID {
		t.Fatalf("unexpected runs response: %d %s", runsW.Code, runsW.Body.String())
	}

	releasePath := fmt.Sprintf("%s/tasks/%d/runs/%d/release", agentRoot, target.ID, claimResp.Run.ID)
	assertAPIError(t, scopedRequest(h, "POST", fmt.Sprintf("%s/tasks/%d/runs/bad/release", agentRoot, target.ID), `{}`, token),
		http.StatusNotFound, agentcontract.ErrNotFound, false)
	assertAPIError(t, scopedRequest(h, "POST", releasePath, `{"sessionId":"wrong-session"}`, token),
		http.StatusForbidden, agentcontract.ErrLeaseOwnershipMismatch, false)
	assertAPIError(t, scopedRequest(h, "POST", releasePath, `{}`, token),
		http.StatusForbidden, agentcontract.ErrLeaseOwnershipMismatch, false)

	releaseBody := `{"sessionId":"sess-a","reason":"switching task","requestId":"91f60f7d-36f0-4a8e-a134-1c16f1863404"}`
	releaseW := scopedRequest(h, "POST", releasePath, releaseBody, token)
	if releaseW.Code != http.StatusOK || strings.Contains(releaseW.Body.String(), `"revision"`) {
		t.Fatalf("release failed or leaked revision: %d %s", releaseW.Code, releaseW.Body.String())
	}
	var releaseResp struct {
		Task     workspace.Task    `json:"task"`
		Run      workspace.TaskRun `json:"run"`
		Replayed bool              `json:"replayed"`
	}
	if err := json.Unmarshal(releaseW.Body.Bytes(), &releaseResp); err != nil ||
		releaseResp.Task.Status != "todo" || releaseResp.Run.Status != workspace.RunFailed ||
		!strings.Contains(releaseResp.Run.ReviewNote, "switching task") {
		t.Fatalf("unexpected release response: %+v (%v)", releaseResp, err)
	}
	releaseReplayW := scopedRequest(h, "POST", releasePath, releaseBody, token)
	var releaseReplay struct {
		Replayed bool `json:"replayed"`
	}
	if releaseReplayW.Code != http.StatusOK || json.Unmarshal(releaseReplayW.Body.Bytes(), &releaseReplay) != nil || !releaseReplay.Replayed {
		t.Fatalf("expected replayed release: %d %s", releaseReplayW.Code, releaseReplayW.Body.String())
	}
	// Releasing already-terminal run without the original requestId returns 409 invalid_run_state.
	assertAPIError(t, scopedRequest(h, "POST", releasePath, `{"sessionId":"sess-a"}`, token),
		http.StatusConflict, agentcontract.ErrInvalidRunState, false)

	// Failed run appears under status=failed.
	failedRunsW := scopedRequest(h, "GET", agentRoot+"/runs?status=failed", "", token)
	var failedRuns workspace.AgentListRunsResult
	if failedRunsW.Code != http.StatusOK || json.Unmarshal(failedRunsW.Body.Bytes(), &failedRuns) != nil || failedRuns.Total != 1 {
		t.Fatalf("expected 1 failed run: %d %s", failedRunsW.Code, failedRunsW.Body.String())
	}
}

func TestAgentClientConfigAllSixTargets(t *testing.T) {
	h := handler(t)
	project := agentTestProject(t, h, "配置项目")
	accessW := request(h, "PUT", agentRoot+"/access", agentTestOrigin,
		fmt.Sprintf(`{"enabled":true,"projectId":%d,"allowWrite":false,"allowImages":true}`, project))
	if accessW.Code != http.StatusOK {
		t.Fatalf("activate access: %d %s", accessW.Code, accessW.Body.String())
	}

	for _, tc := range []struct {
		query    string
		wantID   string
		format   string
		filename string
		rootKey  string
		extra    string
	}{
		{"claude", "claude", "json", "claude_desktop_config.json", `"mcpServers"`, ""},
		{"claude-code", "claude-code", "json", ".mcp.json", `"mcpServers"`, ""},
		{"claudecode", "claude-code", "json", ".mcp.json", `"mcpServers"`, ""},
		{"cursor", "cursor", "json", ".cursor/mcp.json", `"mcpServers"`, ""},
		{"codex", "codex", "toml", "~/.codex/config.toml", `[mcp_servers.weave]`, ""},
		{"vscode", "vscode", "json", ".vscode/mcp.json", `"servers"`, `"type": "stdio"`},
		{"vs-code", "vscode", "json", ".vscode/mcp.json", `"servers"`, `"type": "stdio"`},
		{"antigravity", "antigravity", "json", "~/.gemini/antigravity/mcp_config.json", `"mcpServers"`, ""},
	} {
		w := request(h, "GET", agentRoot+"/client-config?client="+tc.query, "", "")
		if w.Code != http.StatusOK {
			t.Fatalf("client-config %s: %d %s", tc.query, w.Code, w.Body.String())
		}
		var cfg agentClientConfigResponse
		if err := json.Unmarshal(w.Body.Bytes(), &cfg); err != nil {
			t.Fatal(err)
		}
		if cfg.Client != tc.wantID || cfg.Format != tc.format || cfg.Filename != tc.filename ||
			!strings.Contains(cfg.Snippet, tc.rootKey) ||
			(tc.extra != "" && !strings.Contains(cfg.Snippet, tc.extra)) ||
			slices.Contains(cfg.Args, "-port") ||
			!slices.Contains(cfg.Args, "-read-only") ||
			!slices.Contains(cfg.Args, "-allow-images") ||
			!strings.Contains(cfg.Snippet, `"weave"`) && cfg.Format == "json" {
			t.Fatalf("client-config %s unexpected: %+v", tc.query, cfg)
		}
	}
	badW := request(h, "GET", agentRoot+"/client-config?client=unknown", "", "")
	apiErr := assertAPIError(t, badW, http.StatusUnprocessableEntity, agentcontract.ErrInvalidInput, false)
	if !strings.Contains(apiErr.ErrorMessage, "claude-code") || !strings.Contains(apiErr.ErrorMessage, "vscode") {
		t.Fatalf("expected all 6 client IDs in error message: %s", apiErr.ErrorMessage)
	}
}

func TestAgentAttachTaskImageMediaTypeAndTrailingJSON(t *testing.T) {
	h := handler(t)
	project := agentTestProject(t, h, "图片项目")
	accessW := request(h, "PUT", agentRoot+"/access", agentTestOrigin,
		fmt.Sprintf(`{"enabled":true,"projectId":%d,"allowWrite":true,"allowImages":true}`, project))
	var access agentAccess
	if accessW.Code != http.StatusOK || json.Unmarshal(accessW.Body.Bytes(), &access) != nil {
		t.Fatalf("activate access: %d %s", accessW.Code, accessW.Body.String())
	}
	taskW := request(h, "POST", "/api/tasks", agentTestOrigin,
		fmt.Sprintf(`{"projectId":%d,"titles":["带图任务"],"status":"todo"}`, project))
	var ch workspace.Change
	if taskW.Code != http.StatusCreated || json.Unmarshal(taskW.Body.Bytes(), &ch) != nil {
		t.Fatalf("create task: %d %s", taskW.Code, taskW.Body.String())
	}

	var buf bytes.Buffer
	img := image.NewRGBA(image.Rect(0, 0, 1, 1))
	img.Set(0, 0, color.RGBA{R: 120, G: 80, B: 220, A: 255})
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	payload := fmt.Sprintf(`{"name":"dot.png","dataBase64":%q}`, base64.StdEncoding.EncodeToString(buf.Bytes()))
	path := fmt.Sprintf("%s/tasks/%d/images", agentRoot, ch.Tasks[0].ID)

	send := func(contentType, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", path, strings.NewReader(body))
		req.Host = "127.0.0.1:47631"
		req.Header.Set("Origin", agentTestOrigin)
		req.Header.Set("Authorization", "Bearer "+access.Token)
		if contentType != "" {
			req.Header.Set("Content-Type", contentType)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		return w
	}

	// Case-insensitive Content-Type with charset succeeds.
	okW := send("Application/JSON; charset=utf-8", payload)
	if okW.Code != http.StatusCreated || !strings.Contains(okW.Body.String(), `"name":"dot.png"`) {
		t.Fatalf("case-insensitive JSON image upload failed: %d %s", okW.Code, okW.Body.String())
	}

	// Trailing JSON token is rejected cleanly.
	assertAPIError(t, send("application/json", payload+" {}"), http.StatusBadRequest, agentcontract.ErrInvalidInput, false)

	// Malformed Content-Type is rejected cleanly with 415.
	assertAPIError(t, send("application/json; =bad", payload), http.StatusUnsupportedMediaType, agentcontract.ErrUnsupportedMediaType, false)
}
