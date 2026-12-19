package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"parallel/internal/workspace"
)

func TestP1ProjectsArchiveSavedViewsFilterSmartViewsAndSnapshotsAPI(t *testing.T) {
	h := handler(t)
	origin := "http://127.0.0.1:47631"

	// Auth check on new endpoints.
	for _, path := range []string{"/api/v1/views", "/api/v1/views/today", "/api/v1/views/review", "/api/v1/filter?expr=tag:release", "/api/v1/backups/snapshots"} {
		if w := requestWithKeys(h, http.MethodGet, path, "", "", "", ""); w.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401 on %s without session, got %d", path, w.Code)
		}
	}

	// Create a project.
	var createdProj workspace.Change
	if rec := request(h, http.MethodPost, "/api/projects", origin, `{"name":"P1 API","color":"blue"}`); rec.Code != http.StatusCreated {
		t.Fatalf("create project: %d %s", rec.Code, rec.Body.String())
	} else if err := json.Unmarshal(rec.Body.Bytes(), &createdProj); err != nil {
		t.Fatal(err)
	}
	proj := createdProj.Projects[0]

	// PATCH /api/v1/projects/{id}
	var patchedProj workspace.Change
	rec := request(h, http.MethodPatch, fmt.Sprintf("/api/v1/projects/%d", proj.ID), origin,
		fmt.Sprintf(`{"archived":true,"version":%d}`, proj.Version))
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &patchedProj) != nil || !patchedProj.Projects[0].Archived {
		t.Fatalf("patch project archive: %d %s", rec.Code, rec.Body.String())
	}

	// POST /api/v1/projects/{id}/archive (toggle back to false)
	var unarchived workspace.Change
	rec = request(h, http.MethodPost, fmt.Sprintf("/api/v1/projects/%d/archive", proj.ID), origin,
		fmt.Sprintf(`{"version":%d}`, patchedProj.Projects[0].Version))
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &unarchived) != nil || unarchived.Projects[0].Archived {
		t.Fatalf("toggle project archive: %d %s", rec.Code, rec.Body.String())
	}

	// Create a task with tags, multi-links, dueAt, and weekly recurrence.
	var createdTask workspace.Change
	rec = request(h, http.MethodPost, "/api/tasks", origin, fmt.Sprintf(`{
		"projectId": %d, "status": "todo", "priority": "urgent",
		"titles": ["发布 P1 后端"], "notes": "检查 FTS5 同步检索",
		"tags": ["release", "p1"],
		"links": [{"url":"https://example.com/pr9","label":"PR 9"}],
		"dueAt": "2020-01-01T10:00:00Z",
		"recurrenceRule": "weekly"
	}`, proj.ID))
	if rec.Code != http.StatusCreated || json.Unmarshal(rec.Body.Bytes(), &createdTask) != nil {
		t.Fatalf("create task: %d %s", rec.Code, rec.Body.String())
	}
	task := createdTask.Tasks[0]

	// GET /api/v1/filter
	var filtered workspace.FilterResult
	rec = request(h, http.MethodGet, "/api/v1/filter?expr="+url.QueryEscape("tag:release && overdue:true"), "", "")
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &filtered) != nil || filtered.Total != 1 || filtered.Tasks[0].ID != task.ID {
		t.Fatalf("filter API: %d %s", rec.Code, rec.Body.String())
	}

	// GET /api/v1/views/today
	var today workspace.TodayViewResult
	rec = request(h, http.MethodGet, "/api/v1/views/today", "", "")
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &today) != nil || today.Counts.Overdue != 1 || today.Counts.ReadyLeaves != 1 {
		t.Fatalf("today API: %d %s", rec.Code, rec.Body.String())
	}

	// Saved Views CRUD: POST / GET / PATCH / DELETE /api/v1/views
	var viewReply struct {
		View     workspace.SavedView `json:"view"`
		Revision int64               `json:"revision"`
	}
	rec = request(h, http.MethodPost, "/api/v1/views", origin, fmt.Sprintf(`{"name":"Release Urgent","query":"tag:release priority:urgent","projectId":%d}`, proj.ID))
	if rec.Code != http.StatusCreated || json.Unmarshal(rec.Body.Bytes(), &viewReply) != nil || viewReply.View.ID < 1 {
		t.Fatalf("create saved view API: %d %s", rec.Code, rec.Body.String())
	}
	var listReply struct {
		Views []workspace.SavedView `json:"views"`
	}
	rec = request(h, http.MethodGet, "/api/v1/views", "", "")
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &listReply) != nil || len(listReply.Views) != 1 {
		t.Fatalf("list saved views API: %d %s", rec.Code, rec.Body.String())
	}
	rec = request(h, http.MethodPatch, fmt.Sprintf("/api/v1/views/%d", viewReply.View.ID), origin, `{"name":"Release Focus"}`)
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &viewReply) != nil || viewReply.View.Name != "Release Focus" {
		t.Fatalf("patch saved view API: %d %s", rec.Code, rec.Body.String())
	}

	// Mark recurring task done -> spawns next occurrence and shows up in /api/v1/views/review.
	var doneChange workspace.Change
	rec = request(h, http.MethodPatch, fmt.Sprintf("/api/tasks/%d/status", task.ID), origin, fmt.Sprintf(`{"status":"done","version":%d}`, task.Version))
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &doneChange) != nil || len(doneChange.Tasks) != 2 || doneChange.SpawnedTask == nil {
		t.Fatalf("recurring status done: %d %s", rec.Code, rec.Body.String())
	}

	// GET /api/v1/views/review
	var review workspace.ReviewViewResult
	rec = request(h, http.MethodGet, "/api/v1/views/review?days=7", "", "")
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &review) != nil || review.Counts.CompletedRecently != 1 {
		t.Fatalf("review API: %d %s", rec.Code, rec.Body.String())
	}

	// DELETE /api/v1/views/{id}
	rec = request(h, http.MethodDelete, fmt.Sprintf("/api/v1/views/%d", viewReply.View.ID), origin, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("delete saved view API: %d %s", rec.Code, rec.Body.String())
	}

	// POST /api/v1/backups/snapshot & GET /api/v1/backups/snapshots
	var snapRes workspace.LocalSnapshotResult
	rec = request(h, http.MethodPost, "/api/v1/backups/snapshot", origin, `{"retain":5}`)
	if rec.Code != http.StatusCreated || json.Unmarshal(rec.Body.Bytes(), &snapRes) != nil || snapRes.Snapshot.Name == "" || snapRes.Retained != 1 {
		t.Fatalf("local snapshot API: %d %s", rec.Code, rec.Body.String())
	}
	var snapsList struct {
		Snapshots []workspace.LocalSnapshotInfo `json:"snapshots"`
	}
	rec = request(h, http.MethodGet, "/api/v1/backups/snapshots", "", "")
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &snapsList) != nil || len(snapsList.Snapshots) != 1 {
		t.Fatalf("list snapshots API: %d %s", rec.Code, rec.Body.String())
	}

	// Enable Agent write access and verify MCP REST endpoints expose v10 fields & tag filter.
	var access struct {
		Token string `json:"token"`
	}
	rec = request(h, http.MethodPut, "/api/agent/v1/access", origin, fmt.Sprintf(`{"enabled":true,"projectId":%d,"allowWrite":true}`, proj.ID))
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &access) != nil || access.Token == "" {
		t.Fatalf("enable agent access: %d %s", rec.Code, rec.Body.String())
	}
	agentReq := func(method, path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "http://127.0.0.1:47631"+path, strings.NewReader(body))
		r.Host = "127.0.0.1:47631"
		r.Header.Set("Authorization", "Bearer "+access.Token)
		if body != "" {
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}

	var agentPage workspace.AgentTaskPage
	rec = agentReq(http.MethodGet, "/api/agent/v1/tasks?tag=release", "")
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &agentPage) != nil || len(agentPage.Tasks) != 2 {
		t.Fatalf("agent list tasks by tag: %d %s", rec.Code, rec.Body.String())
	}

	spawned := doneChange.SpawnedTask
	rec = agentReq(http.MethodPatch, fmt.Sprintf("/api/agent/v1/tasks/%d", spawned.ID),
		fmt.Sprintf(`{"version":%d,"requestId":"bbbbbbbb-1111-4444-8888-222222222222","tags":["agent-updated"],"dueAt":"2026-12-31","links":[{"url":"https://example.com/agent","label":"Agent"}]}`, spawned.Version))
	if rec.Code != http.StatusOK {
		t.Fatalf("agent patch v10 fields: %d %s", rec.Code, rec.Body.String())
	}

	var agentTask workspace.Task
	rec = agentReq(http.MethodGet, fmt.Sprintf("/api/agent/v1/tasks/%d", spawned.ID), "")
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &agentTask) != nil ||
		agentTask.DueAt != "2026-12-31T23:59:59Z" || len(agentTask.Tags) != 1 || agentTask.Tags[0] != "agent-updated" ||
		len(agentTask.Links) != 1 || agentTask.Links[0].Label != "Agent" {
		t.Fatalf("agent get task v10 fields: %d %+v %s", rec.Code, agentTask, rec.Body.String())
	}
}
