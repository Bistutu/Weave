package httpapi

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"parallel/internal/workspace"
)

func TestSearchEndpointAndAuth(t *testing.T) {
	h := handler(t)
	origin := "http://127.0.0.1:47631"

	// Requires valid UI session.
	if w := requestWithKeys(h, http.MethodGet, "/api/v1/search?q=test", "", "", "", ""); w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without session, got %d %s", w.Code, w.Body.String())
	}

	projRes := request(h, http.MethodPost, "/api/projects", origin, `{"name":"搜索项目","color":"blue"}`)
	if projRes.Code != http.StatusCreated {
		t.Fatalf("create project: %d %s", projRes.Code, projRes.Body.String())
	}
	var projChange workspace.Change
	_ = json.Unmarshal(projRes.Body.Bytes(), &projChange)
	projectID := projChange.Projects[0].ID

	taskBody := `{"projectId":` + strconv.FormatInt(projectID, 10) +
		`,"titles":["配置同步"],"status":"todo","owner":"Alice","notes":"需要支持离线 SyncQueue 回放","link":"https://example.com/spec"}`
	taskRes := request(h, http.MethodPost, "/api/tasks", origin, taskBody)
	if taskRes.Code != http.StatusCreated {
		t.Fatalf("create task: %d %s", taskRes.Code, taskRes.Body.String())
	}
	var taskChange workspace.Change
	_ = json.Unmarshal(taskRes.Body.Bytes(), &taskChange)
	taskID := taskChange.Tasks[0].ID

	// Full-text note + title search.
	searchURL := "/api/v1/search?q=" + url.QueryEscape("同步 syncqueue") + "&projectId=" + strconv.FormatInt(projectID, 10)
	res := request(h, http.MethodGet, searchURL, "", "")
	if res.Code != http.StatusOK {
		t.Fatalf("search failed: %d %s", res.Code, res.Body.String())
	}
	var payload workspace.SearchResult
	if err := json.Unmarshal(res.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode search: %v %s", err, res.Body.String())
	}
	if len(payload.Matches) != 1 || payload.Matches[0].ID != taskID || payload.Matches[0].ProjectID != projectID {
		t.Fatalf("unexpected search payload: %+v", payload)
	}
	if !strings.Contains(payload.Matches[0].NoteExcerpt, "SyncQueue") {
		t.Fatalf("expected noteExcerpt with SyncQueue, got %q", payload.Matches[0].NoteExcerpt)
	}

	// Empty query returns empty JSON array [] (never null).
	emptyRes := request(h, http.MethodGet, "/api/v1/search?q=", "", "")
	if emptyRes.Code != http.StatusOK || !strings.Contains(emptyRes.Body.String(), `"matches":[]`) {
		t.Fatalf("empty search: %d %s", emptyRes.Code, emptyRes.Body.String())
	}

	// Invalid & missing projectId.
	if w := request(h, http.MethodGet, "/api/v1/search?q=a&projectId=abc", "", ""); w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for non-numeric projectId, got %d %s", w.Code, w.Body.String())
	}
	if w := request(h, http.MethodGet, "/api/v1/search?q=a&projectId=0", "", ""); w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for zero projectId, got %d %s", w.Code, w.Body.String())
	}
	if w := request(h, http.MethodGet, "/api/v1/search?q=a&projectId=99999", "", ""); w.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for missing projectId, got %d %s", w.Code, w.Body.String())
	}
}

func TestEmptyTrashEndpointAndAuth(t *testing.T) {
	h := handler(t)
	origin := "http://127.0.0.1:47631"

	// Requires Origin and UI session.
	if w := request(h, http.MethodDelete, "/api/v1/trash", "", ""); w.Code != http.StatusForbidden {
		t.Fatalf("expected 403 without Origin, got %d %s", w.Code, w.Body.String())
	}
	if w := requestWithKeys(h, http.MethodDelete, "/api/v1/trash", origin, "", "", ""); w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without session, got %d %s", w.Code, w.Body.String())
	}

	// Create and delete a task so trash is non-empty.
	projRes := request(h, http.MethodPost, "/api/projects", origin, `{"name":"回收站测试","color":"green"}`)
	if projRes.Code != http.StatusCreated {
		t.Fatalf("create project: %d %s", projRes.Code, projRes.Body.String())
	}
	var projChange workspace.Change
	_ = json.Unmarshal(projRes.Body.Bytes(), &projChange)
	projectID := projChange.Projects[0].ID

	taskRes := request(h, http.MethodPost, "/api/tasks", origin,
		`{"projectId":`+strconv.FormatInt(projectID, 10)+`,"titles":["待清空任务"],"status":"todo"}`)
	if taskRes.Code != http.StatusCreated {
		t.Fatalf("create task: %d %s", taskRes.Code, taskRes.Body.String())
	}
	var taskChange workspace.Change
	_ = json.Unmarshal(taskRes.Body.Bytes(), &taskChange)
	task := taskChange.Tasks[0]

	delRes := request(h, http.MethodDelete, "/api/tasks/"+strconv.FormatInt(task.ID, 10), origin,
		`{"version":`+strconv.Itoa(task.Version)+`}`)
	if delRes.Code != http.StatusOK {
		t.Fatalf("delete task: %d %s", delRes.Code, delRes.Body.String())
	}

	// Empty trash via DELETE /api/v1/trash (no body required).
	emptyRes := request(h, http.MethodDelete, "/api/v1/trash", origin, "")
	if emptyRes.Code != http.StatusOK {
		t.Fatalf("empty trash: %d %s", emptyRes.Code, emptyRes.Body.String())
	}
	var result workspace.EmptyTrashResult
	if err := json.Unmarshal(emptyRes.Body.Bytes(), &result); err != nil {
		t.Fatalf("decode empty trash: %v %s", err, emptyRes.Body.String())
	}
	if result.Revision <= taskChange.Revision || result.DeletedTasks != 1 {
		t.Fatalf("unexpected empty trash result: %+v", result)
	}

	// Confirm GET /api/trash is now empty.
	trashRes := request(h, http.MethodGet, "/api/trash", "", "")
	if trashRes.Code != http.StatusOK {
		t.Fatalf("get trash: %d %s", trashRes.Code, trashRes.Body.String())
	}
	var page workspace.TrashPage
	if err := json.Unmarshal(trashRes.Body.Bytes(), &page); err != nil {
		t.Fatalf("decode trash page: %v", err)
	}
	if len(page.Branches) != 0 || len(page.Projects) != 0 {
		t.Fatalf("expected empty trash page, got %+v", page)
	}
}
