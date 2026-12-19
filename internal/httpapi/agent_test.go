package httpapi

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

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
	first := call("POST", restore, content, http.StatusOK, &recovered).Body.String()
	if replay := call("POST", restore, content, http.StatusOK, nil).Body.String(); first != replay {
		t.Fatalf("content restore retry changed the reply: %s, then %s", first, replay)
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
