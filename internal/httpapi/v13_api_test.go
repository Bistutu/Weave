package httpapi

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"parallel/internal/workspace"
)

func TestV13CockpitReleaseBacklinksAnalyticsFocusAndSystemVersion(t *testing.T) {
	ctx := context.Background()
	store, err := workspace.Open(ctx, ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	conn := AgentConnection{Name: "weave", Command: "/usr/local/bin/weave", Args: []string{"agent"}}
	h := New(store, fstest.MapFS{}, "127.0.0.1:47631", conn, testUISession)
	h.SetReleaseInfo("0.9.0", "41")
	defer h.Close()

	// 1. GET /api/v1/system/version
	verW := request(h, "GET", "/api/v1/system/version", "", "")
	if verW.Code != http.StatusOK {
		t.Fatalf("system/version: %d %s", verW.Code, verW.Body.String())
	}
	var sysVer SystemVersion
	if err := json.Unmarshal(verW.Body.Bytes(), &sysVer); err != nil {
		t.Fatal(err)
	}
	if sysVer.Version != "0.9.0" || sysVer.Build != "41" || sysVer.SchemaVersion != workspace.SchemaVersion() || sysVer.FTS5Enabled != store.FTS5Enabled() {
		t.Fatalf("unexpected system version: %+v", sysVer)
	}

	// 2. GET /api/agent/v1/client-config?client=antigravity
	agW := request(h, "GET", "/api/agent/v1/client-config?client=antigravity", "", "")
	if agW.Code != http.StatusOK {
		t.Fatalf("client-config antigravity: %d %s", agW.Code, agW.Body.String())
	}
	var agCfg agentClientConfigResponse
	if err := json.Unmarshal(agW.Body.Bytes(), &agCfg); err != nil || agCfg.Format != "json" || !strings.Contains(agCfg.Snippet, "mcpServers") {
		t.Fatalf("antigravity config mismatch: %+v (%v)", agCfg, err)
	}

	// 3. Create project & tasks with acceptanceCriteria and cross-task backlink.
	pChange, err := store.SaveProject(ctx, 0, workspace.ProjectInput{Name: "Cockpit", Color: "violet"})
	if err != nil {
		t.Fatal(err)
	}
	pid := pChange.Projects[0].ID

	const origin = "http://127.0.0.1:47631"
	t1W := request(h, "POST", "/api/tasks", origin, fmt.Sprintf(`{
		"projectId": %d,
		"status": "todo",
		"titles": ["Core API"],
		"tags": ["v1"],
		"acceptanceCriteria": [{"text":"Add schema v13","done":true},{"text":"Pass race tests","done":false}]
	}`, pid))
	if t1W.Code != http.StatusCreated {
		t.Fatalf("create task1: %d %s", t1W.Code, t1W.Body.String())
	}
	var ch1 workspace.Change
	_ = json.Unmarshal(t1W.Body.Bytes(), &ch1)
	task1 := ch1.Tasks[0]
	if len(task1.AcceptanceCriteria) != 2 || task1.AcceptanceTotal != 2 || task1.AcceptanceDone != 1 {
		t.Fatalf("task1 criteria mismatch: %+v", task1)
	}

	t2W := request(h, "POST", "/api/tasks", origin, fmt.Sprintf(`{
		"projectId": %d,
		"status": "waiting",
		"titles": ["Frontend Integration"],
		"notes": "Consumes #%d endpoints",
		"tags": ["ui"]
	}`, pid, task1.ID))
	if t2W.Code != http.StatusCreated {
		t.Fatalf("create task2: %d %s", t2W.Code, t2W.Body.String())
	}

	// 4. GET /api/v1/tasks/{id}/backlinks
	blW := request(h, "GET", fmt.Sprintf("/api/v1/tasks/%d/backlinks", task1.ID), "", "")
	if blW.Code != http.StatusOK {
		t.Fatalf("backlinks: %d %s", blW.Code, blW.Body.String())
	}
	var blRes workspace.TaskBacklinksResult
	if err := json.Unmarshal(blW.Body.Bytes(), &blRes); err != nil || len(blRes.Backlinks) != 1 || blRes.Backlinks[0].Title != "Frontend Integration" {
		t.Fatalf("backlinks mismatch: %+v (%v)", blRes, err)
	}

	// 5. POST /api/v1/tasks/{id}/focus
	focusW := request(h, "POST", fmt.Sprintf("/api/v1/tasks/%d/focus", task1.ID), origin, `{"seconds":1500,"setDoing":true}`)
	if focusW.Code != http.StatusOK {
		t.Fatalf("focus: %d %s", focusW.Code, focusW.Body.String())
	}
	var focusRes workspace.FocusSessionResult
	if err := json.Unmarshal(focusW.Body.Bytes(), &focusRes); err != nil || focusRes.FocusSeconds != 1500 || focusRes.Task.Status != "doing" || focusRes.Revision == 0 {
		t.Fatalf("focus response mismatch: %+v (%v)", focusRes, err)
	}
	if badFocus := request(h, "POST", fmt.Sprintf("/api/v1/tasks/%d/focus", task1.ID), origin, `{"seconds":99999}`); badFocus.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for >28800 focus seconds, got %d", badFocus.Code)
	}

	// 6. Claim lease -> GET /api/v1/runs/active -> POST /api/v1/tasks/{id}/runs/{runId}/release
	claimed, err := store.ClaimTask(ctx, []int64{pid}, workspace.ClaimTaskInput{
		TaskID: task1.ID, Version: focusRes.Task.Version, AgentName: "claude-code", Branch: "feat/v1", TTLSeconds: 900,
	})
	if err != nil {
		t.Fatal(err)
	}
	activeW := request(h, "GET", "/api/v1/runs/active", "", "")
	if activeW.Code != http.StatusOK {
		t.Fatalf("runs/active: %d %s", activeW.Code, activeW.Body.String())
	}
	var activeRes workspace.ActiveRunsResult
	if err := json.Unmarshal(activeW.Body.Bytes(), &activeRes); err != nil || activeRes.Counts.Running != 1 || activeRes.Running[0].RemainingSeconds < 1 {
		t.Fatalf("runs/active mismatch: %+v (%v)", activeRes, err)
	}

	relW := request(h, "POST", fmt.Sprintf("/api/v1/tasks/%d/runs/%d/release", task1.ID, claimed.Run.ID), origin, `{"note":"Taking over manually"}`)
	if relW.Code != http.StatusOK {
		t.Fatalf("release run: %d %s", relW.Code, relW.Body.String())
	}
	var relRes workspace.ReleaseRunResult
	if err := json.Unmarshal(relW.Body.Bytes(), &relRes); err != nil || relRes.Run.Status != "failed" || relRes.Run.ReviewNote != "Taking over manually" || relRes.Run.LeaseExpiresAt != "" {
		t.Fatalf("release response mismatch: %+v (%v)", relRes, err)
	}

	// Also verify empty-body release uses default note "Released by user".
	claimed2, err := store.ClaimTask(ctx, []int64{pid}, workspace.ClaimTaskInput{
		TaskID: task1.ID, Version: relRes.Task.Version, AgentName: "codex", TTLSeconds: 600,
	})
	if err != nil {
		t.Fatal(err)
	}
	reqEmpty := httptest.NewRequest("POST", fmt.Sprintf("http://127.0.0.1:47631/api/v1/tasks/%d/runs/%d/release", task1.ID, claimed2.Run.ID), nil)
	reqEmpty.Host = "127.0.0.1:47631"
	reqEmpty.Header.Set("Origin", "http://127.0.0.1:47631")
	reqEmpty.Header.Set(UISessionHeader, testUISession.requestKey)
	recEmpty := httptest.NewRecorder()
	h.ServeHTTP(recEmpty, reqEmpty)
	if recEmpty.Code != http.StatusOK {
		t.Fatalf("empty-body release: %d %s", recEmpty.Code, recEmpty.Body.String())
	}
	var relRes2 workspace.ReleaseRunResult
	if err := json.Unmarshal(recEmpty.Body.Bytes(), &relRes2); err != nil || relRes2.Run.ReviewNote != "Released by user" {
		t.Fatalf("default release note mismatch: %+v (%v)", relRes2, err)
	}

	// 7. GET /api/v1/views/analytics
	anW := request(h, "GET", fmt.Sprintf("/api/v1/views/analytics?projectId=%d&days=3", pid), "", "")
	if anW.Code != http.StatusOK {
		t.Fatalf("analytics: %d %s", anW.Code, anW.Body.String())
	}
	var anRes workspace.AnalyticsViewResult
	if err := json.Unmarshal(anW.Body.Bytes(), &anRes); err != nil || anRes.WindowDays != 7 || anRes.TotalFocusSeconds != 1500 || anRes.WaitingCount != 1 {
		t.Fatalf("analytics mismatch: %+v (%v)", anRes, err)
	}
	if badAn := request(h, "GET", "/api/v1/views/analytics?days=nope", "", ""); badAn.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for non-integer days, got %d", badAn.Code)
	}
}

func TestReleaseAndFocusPublishSSEDelta(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	store, err := workspace.Open(ctx, ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	p, err := store.SaveProject(ctx, 0, workspace.ProjectInput{Name: "SSE", Color: "blue"})
	if err != nil {
		t.Fatal(err)
	}
	created, err := store.CreateTasks(ctx, workspace.TaskBatch{
		Titles:     []string{"Focus SSE Task"},
		TaskFields: workspace.TaskFields{ProjectID: p.Projects[0].ID, Status: "todo"},
	})
	if err != nil {
		t.Fatal(err)
	}
	task := created.Tasks[0]

	srv := httptest.NewUnstartedServer(nil)
	h := New(store, fstest.MapFS{}, srv.Listener.Addr().String(), AgentConnection{}, testUISession)
	defer h.Close()
	srv.Config.Handler = h
	srv.Start()
	defer srv.Close()

	// 1. Trigger focus session -> publishes SSE delta with focusSeconds=600.
	focusReq, _ := http.NewRequestWithContext(ctx, "POST", fmt.Sprintf("%s/api/v1/tasks/%d/focus", srv.URL, task.ID), strings.NewReader(`{"seconds":600,"setDoing":true}`))
	focusReq.Header.Set("Origin", srv.URL)
	focusReq.Header.Set("Content-Type", "application/json")
	focusReq.Header.Set(UISessionHeader, testUISession.requestKey)
	focusResp, err := srv.Client().Do(focusReq)
	if err != nil || focusResp.StatusCode != http.StatusOK {
		t.Fatalf("focus POST failed: %v %v", focusResp, err)
	}
	var focusOut workspace.FocusSessionResult
	if err := json.NewDecoder(focusResp.Body).Decode(&focusOut); err != nil {
		t.Fatal(err)
	}
	focusResp.Body.Close()

	// 2. Claim a lease, then force-release it -> publishes SSE delta clearing activeRun.
	claimed, err := store.ClaimTask(ctx, []int64{p.Projects[0].ID}, workspace.ClaimTaskInput{
		TaskID: task.ID, Version: focusOut.Task.Version, AgentName: "codex", TTLSeconds: 600,
	})
	if err != nil {
		t.Fatal(err)
	}
	relReq, _ := http.NewRequestWithContext(ctx, "POST", fmt.Sprintf("%s/api/v1/tasks/%d/runs/%d/release", srv.URL, task.ID, claimed.Run.ID), strings.NewReader(`{"note":"Manual takeover"}`))
	relReq.Header.Set("Origin", srv.URL)
	relReq.Header.Set("Content-Type", "application/json")
	relReq.Header.Set(UISessionHeader, testUISession.requestKey)
	relResp, err := srv.Client().Do(relReq)
	if err != nil || relResp.StatusCode != http.StatusOK {
		t.Fatalf("release POST failed: %v %v", relResp, err)
	}
	var relOut workspace.ReleaseRunResult
	if err := json.NewDecoder(relResp.Body).Decode(&relOut); err != nil {
		t.Fatal(err)
	}
	relResp.Body.Close()

	// Replay both deltas from sinceRevision=0 via SSE stream!
	streamReq, _ := http.NewRequestWithContext(ctx, "GET", srv.URL+"/api/agent/v1/revisions?changes=1&sinceRevision=0&resourceKey="+testUISession.resourceKey, nil)
	streamResp, err := srv.Client().Do(streamReq)
	if err != nil {
		t.Fatal(err)
	}
	defer streamResp.Body.Close()

	scanner := bufio.NewScanner(streamResp.Body)
	gotFocusDelta := false
	gotReleaseDelta := false
	for scanner.Scan() {
		line := scanner.Text()
		if strings.HasPrefix(line, "data: ") {
			if strings.Contains(line, `"focusSeconds":600`) && strings.Contains(line, fmt.Sprintf(`"revision":%d`, focusOut.Revision)) {
				gotFocusDelta = true
			}
			if strings.Contains(line, fmt.Sprintf(`"revision":%d`, relOut.Revision)) {
				gotReleaseDelta = true
			}
			if gotFocusDelta && gotReleaseDelta {
				break
			}
		}
	}
	if !gotFocusDelta || !gotReleaseDelta {
		t.Fatalf("expected both focus and release SSE deltas (focus=%v, release=%v, err=%v)", gotFocusDelta, gotReleaseDelta, scanner.Err())
	}
}
