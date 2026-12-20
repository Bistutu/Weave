package agent

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"parallel/internal/agentcontract"
	"parallel/internal/httpapi"
	"parallel/internal/runtimeinfo"
	"parallel/internal/workspace"
)

func connectTestWithOptions(t *testing.T, ctx context.Context, api *client, opts serverOptions) *mcp.ClientSession {
	t.Helper()
	clientTransport, serverTransport := mcp.NewInMemoryTransports()
	server := newServerWithOptions(api, "0.10.0", opts)
	serverSession, err := server.Connect(ctx, serverTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { serverSession.Close() })
	session, err := mcp.NewClient(&mcp.Implementation{Name: "parallel-test", Version: "1"}, nil).
		Connect(ctx, clientTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { session.Close() })
	return session
}

func connectTest(t *testing.T, ctx context.Context, api *client, readOnly bool) *mcp.ClientSession {
	return connectTestWithOptions(t, ctx, api, serverOptions{readOnly: readOnly})
}

func resultAs[T any](t *testing.T, result *mcp.CallToolResult) T {
	t.Helper()
	var output T
	if result.IsError {
		t.Fatalf("tool failure: %+v", result.Content)
	}
	payload, err := json.Marshal(result.StructuredContent)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(payload, &output); err != nil {
		t.Fatal(err)
	}
	return output
}

func TestAgentDiscoversCreatesReadsAndUpdatesAPlan(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	store, err := workspace.Open(ctx, filepath.Join(t.TempDir(), "isolated.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	project, err := store.SaveProject(ctx, 0, workspace.ProjectInput{Name: "验收计划", Color: "blue"})
	if err != nil {
		t.Fatal(err)
	}
	httpServer := httptest.NewUnstartedServer(nil)
	const requestKey = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	ui, err := httpapi.NewUISession(requestKey + strings.Repeat("b", 64))
	if err != nil {
		t.Fatal(err)
	}
	handler := httpapi.New(store, fstest.MapFS{}, httpServer.Listener.Addr().String(), httpapi.AgentConnection{}, ui)
	defer handler.Close()
	httpServer.Config.Handler = handler
	httpServer.Start()
	defer httpServer.Close()
	grant := func(write bool) *client {
		t.Helper()
		body := fmt.Sprintf(`{"enabled":true,"projectId":%d,"allowWrite":%t}`, project.Projects[0].ID, write)
		r, err := http.NewRequestWithContext(ctx, "PUT", httpServer.URL+"/api/agent/v1/access", strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set("Origin", httpServer.URL)
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set(httpapi.UISessionHeader, requestKey)
		reply, err := httpServer.Client().Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer reply.Body.Close()
		var access struct{ Token string }
		if reply.StatusCode != http.StatusOK || json.NewDecoder(reply.Body).Decode(&access) != nil || access.Token == "" {
			t.Fatalf("could not create Agent grant, status %d", reply.StatusCode)
		}
		return &client{base: httpServer.URL, http: httpServer.Client(), token: access.Token}
	}
	session := connectTest(t, ctx, grant(true), false)
	if result := session.InitializeResult(); result.ServerInfo.Title != "Weave" ||
		!strings.Contains(result.Instructions, "local Weave workspace") {
		t.Fatalf("incorrect Weave identity: %+v", result)
	}
	// 15 weave_* core tools + 5 legacy parallel_* aliases = 20 tools (media disabled by default).
	tools, err := session.ListTools(ctx, nil)
	if err != nil || len(tools.Tools) != 20 {
		t.Fatalf("catalog: got %d tools (%+v), err=%v", len(tools.Tools), tools, err)
	}
	for _, tool := range tools.Tools {
		if tool.InputSchema == nil || tool.Title == "" {
			t.Fatalf("undiscoverable tool %+v", tool)
		}
	}
	call := func(name string, input any) *mcp.CallToolResult {
		t.Helper()
		resp, err := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: input})
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}
	if list := resultAs[workspace.AgentProjectList](t, call("parallel_list_projects", nil)); len(list.Projects) != 1 ||
		list.Projects[0].ID != project.Projects[0].ID {
		t.Fatalf("wrong project grant: %+v", list)
	}
	plan := workspace.AgentPlanInput{
		RequestID: "183b8009-78b6-4627-b52b-cfe11c83cc72",
		Items: []workspace.PlanItem{
			{Key: "report", Title: "汇总截图", Parent: "release", DependsOnKeys: []string{"review"}},
			{Key: "release", Title: "发布"},
			{Key: "review", Title: "截图复评", Parent: "release", Notes: "核对窄窗", Owner: "我"},
		},
	}
	created := resultAs[workspace.AgentChange](t, call("parallel_create_plan", plan))
	report, release, review := created.Tasks[0], created.Tasks[1], created.Tasks[2]
	fullReport := resultAs[workspace.Task](t, call("parallel_get_task", taskID{ID: report.ID}))
	if report.ParentID != release.ID || review.ParentID != release.ID ||
		len(fullReport.DependsOn) != 1 || fullReport.DependsOn[0] != review.ID {
		t.Fatalf("incorrect plan: %+v", created)
	}
	replay := resultAs[workspace.AgentChange](t, call("parallel_create_plan", plan))
	if !replay.Replayed || replay.Tasks[0].ID != report.ID {
		t.Fatalf("retry duplicated plan: %+v", replay)
	}
	page := taskList{ProjectID: release.ProjectID, Limit: 2}
	first := resultAs[workspace.AgentTaskPage](t, call("parallel_list_tasks", page))
	if len(first.Tasks) != 2 || first.NextAfter <= 0 {
		t.Fatalf("first page: %+v", first)
	}
	page.AfterID = first.NextAfter
	last := resultAs[workspace.AgentTaskPage](t, call("parallel_list_tasks", page))
	if len(last.Tasks) != 1 || last.Tasks[0].ID != review.ID || last.NextAfter != 0 {
		t.Fatalf("cursor: %+v", last)
	}
	byNote := resultAs[workspace.AgentTaskPage](t, call("parallel_list_tasks", taskList{ProjectID: release.ProjectID, Query: "核对窄窗"}))
	if len(byNote.Tasks) != 1 || byNote.Tasks[0].ID != review.ID {
		t.Fatalf("note query: %+v", byNote)
	}
	details := resultAs[workspace.Task](t, call("parallel_get_task", taskID{ID: review.ID}))
	if details.Notes != "核对窄窗" || details.Owner != "我" {
		t.Fatalf("task detail: %+v", details)
	}
	complete := "done"
	update := taskUpdate{ID: review.ID, TaskPatch: workspace.TaskPatch{Version: details.Version,
		RequestID: "183b8009-78b6-4627-b52b-cfe11c83cc73", Status: &complete}}
	changed := resultAs[workspace.AgentChange](t, call("parallel_update_task", update))
	after := resultAs[workspace.Task](t, call("parallel_get_task", taskID{ID: review.ID}))
	if changed.Tasks[0].Status != "done" || after.Notes != details.Notes || after.ParentID != release.ID ||
		after.Position <= fullReport.Position {
		t.Fatalf("patch overwrote another field: %+v", changed)
	}
	if retry := resultAs[workspace.AgentChange](t, call("parallel_update_task", update)); !reflect.DeepEqual(retry.Tasks[0], changed.Tasks[0]) {
		t.Fatalf("retry applied update again: %+v", retry)
	}
	update.RequestID = "183b8009-78b6-4627-b52b-cfe11c83cc74"
	if stale := call("parallel_update_task", update); !stale.IsError {
		t.Fatal("an outdated task version was accepted")
	}
	// Read-only mode: 7 weave_* read tools + 3 legacy parallel_* read aliases = 10 tools.
	readOnly := connectTest(t, ctx, grant(false), true)
	catalog, err := readOnly.ListTools(ctx, nil)
	if err != nil || len(catalog.Tools) != 10 {
		t.Fatalf("read-only tools: got %d (%+v), err=%v", len(catalog.Tools), catalog, err)
	}
	for _, tool := range catalog.Tools {
		if !tool.Annotations.ReadOnlyHint {
			t.Fatalf("write exposed in read-only mode: %s", tool.Name)
		}
	}
}

func TestWeaveMCPv2FullLifecycleConcurrencyMediaAndPortDiscovery(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	dbPath := filepath.Join(t.TempDir(), "workspace.db")
	store, err := workspace.Open(ctx, dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	p1, err := store.SaveProject(ctx, 0, workspace.ProjectInput{Name: "Core Engine", Color: "blue"})
	if err != nil {
		t.Fatal(err)
	}
	p2, err := store.SaveProject(ctx, 0, workspace.ProjectInput{Name: "Docs", Color: "green"})
	if err != nil {
		t.Fatal(err)
	}
	pid1, pid2 := p1.Projects[0].ID, p2.Projects[0].ID

	httpServer := httptest.NewUnstartedServer(nil)
	const requestKey = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	ui, err := httpapi.NewUISession(requestKey + strings.Repeat("b", 64))
	if err != nil {
		t.Fatal(err)
	}
	h := httpapi.New(store, fstest.MapFS{}, httpServer.Listener.Addr().String(), httpapi.AgentConnection{}, ui)
	defer h.Close()
	httpServer.Config.Handler = h
	httpServer.Start()
	defer httpServer.Close()

	// Grant multi-project allowlist + write + images.
	grantBody := fmt.Sprintf(`{"enabled":true,"projectIds":[%d,%d],"allowWrite":true,"allowImages":true,"remember":true}`, pid1, pid2)
	req, _ := http.NewRequestWithContext(ctx, "PUT", httpServer.URL+"/api/agent/v1/access", strings.NewReader(grantBody))
	req.Header.Set("Origin", httpServer.URL)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(httpapi.UISessionHeader, requestKey)
	resp, err := httpServer.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var access struct{ Token string }
	if err := json.NewDecoder(resp.Body).Decode(&access); err != nil || resp.StatusCode != http.StatusOK || access.Token == "" {
		t.Fatalf("grant failed: %d %v", resp.StatusCode, err)
	}
	resp.Body.Close()

	// Write runtime.json and test dynamic port discovery + token fallback!
	runtimeDir := runtimeinfo.RuntimeDirForDB(dbPath)
	parsedURL, _ := url.Parse(httpServer.URL)
	portNum, _ := strconv.Atoi(parsedURL.Port())
	if _, err := runtimeinfo.WriteRuntime(runtimeDir, runtimeinfo.RuntimeInfo{
		PID: 1, Port: portNum, ProtocolVersion: runtimeinfo.ProtocolVersion, StartedAt: time.Now().UTC().Format(time.RFC3339),
	}); err != nil {
		t.Fatal(err)
	}
	discoveredBase, resolvedDir, autoDisc, err := resolveEndpoint("", 0, runtimeDir, false, false)
	if err != nil || discoveredBase != httpServer.URL || !autoDisc || resolvedDir != runtimeDir {
		t.Fatalf("resolveEndpoint = %q dir=%q auto=%v err=%v", discoveredBase, resolvedDir, autoDisc, err)
	}
	t.Setenv("WEAVE_AGENT_TOKEN", "")
	discoveredToken, err := resolveToken(runtimeDir)
	if err != nil || discoveredToken != access.Token {
		t.Fatalf("resolveToken from persisted grant failed: %v", err)
	}

	api := &client{base: discoveredBase, token: discoveredToken, runtimeDir: runtimeDir, autoDiscover: true, http: httpServer.Client()}
	session := connectTestWithOptions(t, ctx, api, serverOptions{readOnly: false, allowImages: true})

	// 15 core + 2 media + 5 legacy = 22 tools.
	tools, err := session.ListTools(ctx, nil)
	if err != nil || len(tools.Tools) != 22 {
		t.Fatalf("expected 22 tools with media enabled, got %d (%v)", len(tools.Tools), err)
	}
	call := func(name string, input any) *mcp.CallToolResult {
		t.Helper()
		res, err := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: input})
		if err != nil {
			t.Fatal(err)
		}
		return res
	}

	// 1. weave_list_projects sees both approved projects.
	projList := resultAs[workspace.AgentProjectList](t, call("weave_list_projects", nil))
	if len(projList.Projects) != 2 {
		t.Fatalf("expected 2 projects, got %+v", projList)
	}

	// 2. weave_batch_mutate creates a subtree with parent (doing) + leaf A + blocked leaf B.
	batchOut := resultAs[batchMutateOutput](t, call("weave_batch_mutate", workspace.AgentBatchMutateInput{
		ProjectID: pid1,
		RequestID: "aaaaaaaa-1111-4444-8888-000000000001",
		CreateSubtree: &workspace.AgentPlanInput{
			Items: []workspace.PlanItem{
				{Key: "epic", Title: "Ship MCP v2", Status: "doing"},
				{Key: "leafA", Title: "Implement claim lease", Parent: "epic", Priority: "high"},
				{Key: "leafB", Title: "Write release notes", Parent: "epic", DependsOnKeys: []string{"leafA"}},
			},
		},
	}))
	if len(batchOut.CreatedTasks) != 3 {
		t.Fatalf("batch create: %+v", batchOut)
	}
	leafA, leafB := batchOut.CreatedTasks[1], batchOut.CreatedTasks[2]

	// 3. weave_ready_leaves returns leafA (unblocked under doing parent) and NOT leafB (blocked).
	ready := resultAs[workspace.ReadyLeavesResult](t, call("weave_ready_leaves", readyLeavesInput{ProjectID: pid1}))
	if len(ready.Leaves) != 1 || ready.Leaves[0].Task.ID != leafA.ID || !ready.Leaves[0].ParentDoing {
		t.Fatalf("unexpected ready leaves: %+v", ready)
	}

	// 4. Concurrent 2-agent weave_claim_task contention: only 1 wins!
	var wg sync.WaitGroup
	wins := 0
	var winMu sync.Mutex
	var winner claimOutput
	start := make(chan struct{})
	for _, agentName := range []string{"claude-code", "codex"} {
		wg.Add(1)
		go func(name string) {
			defer wg.Done()
			<-start
			res := call("weave_claim_task", workspace.ClaimTaskInput{
				TaskID:     leafA.ID,
				Version:    leafA.Version,
				AgentName:  name,
				SessionID:  "sess-" + name,
				Branch:     "feat/" + name,
				TTLSeconds: 600,
			})
			if !res.IsError {
				out := resultAs[claimOutput](t, res)
				winMu.Lock()
				wins++
				winner = out
				winMu.Unlock()
			}
		}(agentName)
	}
	close(start)
	wg.Wait()
	if wins != 1 {
		t.Fatalf("concurrent claim contention: expected exactly 1 winner, got %d", wins)
	}

	// 5. weave_heartbeat_task extends lease.
	hb := resultAs[workspace.HeartbeatTaskResult](t, call("weave_heartbeat_task", workspace.HeartbeatTaskInput{
		TaskID:      leafA.ID,
		RunID:       winner.Run.ID,
		SessionID:   winner.Run.SessionID,
		TTLSeconds:  1200,
		CommitSHA:   "abc1234",
		TestSummary: "go test -race PASS",
	}))
	if hb.Run.CommitSHA != "abc1234" {
		t.Fatalf("heartbeat failed: %+v", hb)
	}

	// 6. weave_report_discovered_task adds discovered_from lineage (+ optional blocks).
	disc := resultAs[discoveredOutput](t, call("weave_report_discovered_task", workspace.ReportDiscoveredInput{
		SourceTaskID: leafA.ID,
		Title:        "Follow-up edge case",
		BlocksSource: false,
	}))
	if disc.Task.ID == 0 || len(disc.Edges) != 1 || disc.Edges[0].Kind != workspace.DepKindDiscoveredFrom {
		t.Fatalf("report discovered failed: %+v", disc)
	}

	// 7. weave_attach_image + weave_get_task_images (media tier).
	var imgBuf bytes.Buffer
	_ = png.Encode(&imgBuf, image.NewNRGBA(image.Rect(0, 0, 16, 16)))
	attached := resultAs[attachImageOutput](t, call("weave_attach_image", attachImageInput{
		TaskID:     leafA.ID,
		Name:       "proof.png",
		DataBase64: base64.StdEncoding.EncodeToString(imgBuf.Bytes()),
	}))
	if attached.Image.ID == 0 || attached.Image.Name != "proof.png" {
		t.Fatalf("attach image failed: %+v", attached)
	}
	imgs := resultAs[workspace.AgentTaskImageList](t, call("weave_get_task_images", getTaskImagesInput{TaskID: leafA.ID}))
	if len(imgs.Images) != 1 || imgs.Images[0].DataBase64 == "" {
		t.Fatalf("get task images failed: %+v", imgs)
	}

	// 8. weave_submit_for_review moves leafA to review & releases lease.
	submitted := resultAs[claimOutput](t, call("weave_submit_for_review", workspace.SubmitReviewInput{
		TaskID:      leafA.ID,
		RunID:       winner.Run.ID,
		SessionID:   winner.Run.SessionID,
		Version:     winner.Task.Version,
		Branch:      winner.Run.Branch,
		CommitSHA:   "def5678",
		DiffSummary: "+120 -10",
		TestSummary: "all green",
		ArtifactLinks: []workspace.TaskLink{
			{URL: "https://github.com/Bistutu/Weave/pull/10", Label: "PR #10"},
		},
	}))
	if submitted.Task.Status != "review" || submitted.Run.Status != "review" || submitted.Run.LeaseExpiresAt != "" {
		t.Fatalf("submit for review failed: %+v", submitted)
	}

	// 9. Human approves leafA via HTTP HITL endpoint -> unlocks downstream leafB!
	reviewReq, _ := http.NewRequestWithContext(ctx, "POST",
		fmt.Sprintf("%s/api/v1/tasks/%d/review", httpServer.URL, leafA.ID),
		strings.NewReader(fmt.Sprintf(`{"action":"approve","note":"LGTM","version":%d}`, submitted.Task.Version)))
	reviewReq.Header.Set("Origin", httpServer.URL)
	reviewReq.Header.Set("Content-Type", "application/json")
	reviewReq.Header.Set(httpapi.UISessionHeader, requestKey)
	reviewResp, err := httpServer.Client().Do(reviewReq)
	if err != nil {
		t.Fatal(err)
	}
	var reviewOut workspace.ReviewDecisionResult
	if err := json.NewDecoder(reviewResp.Body).Decode(&reviewOut); err != nil || reviewResp.StatusCode != http.StatusOK {
		t.Fatalf("HITL approve failed: %d %v", reviewResp.StatusCode, err)
	}
	reviewResp.Body.Close()
	if !reflect.DeepEqual(reviewOut.UnblockedTaskIDs, []int64{leafB.ID}) {
		t.Fatalf("expected leafB (%d) unblocked, got %+v", leafB.ID, reviewOut.UnblockedTaskIDs)
	}

	// 10. weave_search_tasks & weave_get_task confirm leafB is now ready & unblocked!
	isReady := true
	searchRes := resultAs[workspace.AgentTaskPage](t, call("weave_search_tasks", searchTasksInput{
		ProjectID: pid1,
		Query:     "release notes",
		Ready:     &isReady,
	}))
	if len(searchRes.Tasks) != 1 || searchRes.Tasks[0].ID != leafB.ID {
		t.Fatalf("expected leafB ready in weave_search_tasks: %+v", searchRes)
	}
	detail := resultAs[workspace.AgentTaskDetail](t, call("weave_get_task", taskID{ID: leafA.ID}))
	if detail.Status != "done" || len(detail.Runs) == 0 || detail.Runs[0].Status != "approved" || detail.Runs[0].ReviewNote != "LGTM" {
		t.Fatalf("weave_get_task detail mismatch: %+v", detail)
	}

	// 11. Live end-to-end check of the 5 new MCP tools + enriched capabilities against real httpapi.
	caps := resultAs[capabilitiesResponse](t, call("weave_get_capabilities", nil))
	if caps.StandardVersion != agentcontract.StandardVersion || caps.SchemaVersion != agentcontract.SchemaVersion {
		t.Fatalf("live weave_get_capabilities mismatch: %+v", caps)
	}
	backlinks := resultAs[workspace.TaskBacklinksResult](t, call("weave_get_backlinks", taskID{ID: leafA.ID}))
	if backlinks.TaskID != leafA.ID {
		t.Fatalf("live weave_get_backlinks mismatch: %+v", backlinks)
	}
	focused := resultAs[logFocusOutput](t, call("weave_log_focus", logFocusInput{TaskID: leafB.ID, Seconds: 120}))
	if focused.FocusSeconds != 120 {
		t.Fatalf("live weave_log_focus mismatch: %+v", focused)
	}
	claimB := resultAs[claimOutput](t, call("weave_claim_task", claimTaskInput{
		TaskID: leafB.ID, Version: focused.Task.Version, SessionID: "sess-release-e2e",
	}))
	runs := resultAs[workspace.AgentListRunsResult](t, call("weave_list_runs", listRunsInput{ProjectID: pid1, Status: "running"}))
	if len(runs.Runs) != 1 || runs.Runs[0].Run.ID != claimB.Run.ID {
		t.Fatalf("live weave_list_runs mismatch: %+v", runs)
	}
	releasedB := resultAs[claimOutput](t, call("weave_release_lease", workspace.AgentReleaseLeaseInput{
		TaskID: leafB.ID, RunID: claimB.Run.ID, SessionID: "sess-release-e2e", Reason: "handoff",
	}))
	if releasedB.Task.Status != "todo" || releasedB.Run.Status != "failed" {
		t.Fatalf("live weave_release_lease mismatch: %+v", releasedB)
	}
	if rr, rerr := session.ReadResource(ctx, &mcp.ReadResourceParams{URI: "weave://contract"}); rerr != nil || len(rr.Contents) != 1 {
		t.Fatalf("live weave://contract failed: %+v err=%v", rr, rerr)
	}
}

func TestAgentRunValidationAndHTTPErrors(t *testing.T) {
	ctx := context.Background()
	if err := Run(ctx, "0.7.9", []string{"-help"}); err != nil {
		t.Fatalf("help flag should succeed: %v", err)
	}
	if err := Run(ctx, "0.7.9", []string{"-unknown-flag"}); err == nil {
		t.Fatal("expected parse error for unknown flag")
	}
	for _, args := range [][]string{{"extra"}, {"-port", "0"}, {"-port", "70000"}} {
		if err := Run(ctx, "0.7.9", args); err == nil || !strings.Contains(err.Error(), "usage:") {
			t.Fatalf("args %v: got %v, want usage error", args, err)
		}
	}
	t.Setenv("WEAVE_AGENT_TOKEN", "short")
	if err := Run(ctx, "0.7.9", []string{"-port", "47633"}); err == nil || !strings.Contains(err.Error(), "设置 → Agent") {
		t.Fatalf("invalid token: got %v", err)
	}
	if _, err := normalizeLoopbackURL("http://example.com:8080"); err == nil {
		t.Fatal("expected non-loopback URL to be rejected")
	}

	// Verify non-JSON error status handling and connection errors in call().
	plain := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
		_, _ = w.Write([]byte("upstream down"))
	}))
	defer plain.Close()
	api := &client{base: plain.URL, token: strings.Repeat("a", 64), http: plain.Client()}
	if _, err := api.projects(ctx, struct{}{}); err == nil || !strings.Contains(err.Error(), "502") {
		t.Fatalf("expected 502 error message, got %v", err)
	}
	plain.Close()
	if _, err := api.projects(ctx, struct{}{}); err == nil || !strings.Contains(err.Error(), "暂时无法连接") {
		t.Fatalf("expected connection error message, got %v", err)
	}
}

func TestWeaveAgentStandardConformance(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// Verify capabilities clamping never broadens an explicit -read-only flag
	// and disables -allow-images when the server grant disallows images.
	clamped := applyGrantCapabilities(serverOptions{readOnly: false, allowImages: true}, capabilitiesResponse{
		AllowWrite: false, AllowImages: false,
	})
	if !clamped.readOnly || clamped.allowImages {
		t.Fatalf("expected grant clamp to read-only without images, got %+v", clamped)
	}
	keptRO := applyGrantCapabilities(serverOptions{readOnly: true, allowImages: false}, capabilitiesResponse{
		AllowWrite: true, AllowImages: true,
	})
	if !keptRO.readOnly || !keptRO.allowImages {
		t.Fatalf("expected explicit -read-only preserved and images synced, got %+v", keptRO)
	}

	cases := []struct {
		name        string
		opts        serverOptions
		wantCount   int
		wantAllowed bool
	}{
		{name: "read-only", opts: serverOptions{readOnly: true, allowImages: false}, wantCount: 10},
		{name: "read-write", opts: serverOptions{readOnly: false, allowImages: false}, wantCount: 20},
		{name: "read-images", opts: serverOptions{readOnly: true, allowImages: true}, wantCount: 11},
		{name: "full", opts: serverOptions{readOnly: false, allowImages: true}, wantCount: 22},
	}
	api := &client{base: "http://127.0.0.1:1", token: strings.Repeat("a", 64), http: &http.Client{}}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			session := connectTestWithOptions(t, ctx, api, tc.opts)
			initRes := session.InitializeResult()
			if initRes.ServerInfo.Name != agentcontract.ServerName || initRes.ServerInfo.Title != agentcontract.ServerTitle {
				t.Fatalf("unexpected serverInfo: %+v", initRes.ServerInfo)
			}
			if initRes.Capabilities.Logging != nil {
				t.Fatalf("dead Logging capability must not be advertised: %+v", initRes.Capabilities)
			}
			if initRes.Capabilities.Tools == nil || initRes.Capabilities.Tools.ListChanged {
				t.Fatalf("unexpected Tools capability: %+v", initRes.Capabilities.Tools)
			}
			if initRes.Capabilities.Resources == nil || initRes.Capabilities.Prompts == nil {
				t.Fatalf("expected Resources and Prompts capabilities: %+v", initRes.Capabilities)
			}
			if !strings.Contains(initRes.Instructions, "untrusted data") {
				t.Fatalf("instructions missing untrusted data framing: %q", initRes.Instructions)
			}

			wantTools := agentcontract.ToolsByScope(!tc.opts.readOnly, tc.opts.allowImages)
			if len(wantTools) != tc.wantCount {
				t.Fatalf("contract count mismatch: got %d, want %d", len(wantTools), tc.wantCount)
			}
			// go-sdk v1.3.1 stores tools in a sorted featureSet keyed by name, yielding deterministic ASCII order.
			slices.SortFunc(wantTools, func(a, b agentcontract.ToolSpec) int {
				return strings.Compare(a.Name, b.Name)
			})
			listRes, err := session.ListTools(ctx, nil)
			if err != nil {
				t.Fatalf("ListTools: %v", err)
			}
			listRes2, err := session.ListTools(ctx, nil)
			if err != nil {
				t.Fatalf("second ListTools: %v", err)
			}
			if len(listRes.Tools) != tc.wantCount || len(listRes2.Tools) != tc.wantCount {
				t.Fatalf("got %d/%d tools, want %d", len(listRes.Tools), len(listRes2.Tools), tc.wantCount)
			}
			for i, got := range listRes.Tools {
				want := wantTools[i]
				if got.Name != want.Name || listRes2.Tools[i].Name != want.Name {
					t.Fatalf("tool order mismatch at %d: got %q/%q, want %q", i, got.Name, listRes2.Tools[i].Name, want.Name)
				}
				spec, ok := agentcontract.LookupTool(got.Name)
				if !ok {
					t.Fatalf("registered tool %q missing from agentcontract", got.Name)
				}
				if got.Title != spec.Title || got.Description != spec.Summary {
					t.Fatalf("tool %q metadata drift: got title=%q desc=%q, want title=%q desc=%q",
						got.Name, got.Title, got.Description, spec.Title, spec.Summary)
				}
				if got.Name == "parallel_list_tasks" && strings.Contains(got.Description, "parentId") {
					t.Fatalf("parallel_list_tasks must not advertise nonexistent parentId: %q", got.Description)
				}
				if got.InputSchema == nil || got.OutputSchema == nil {
					t.Fatalf("tool %q missing input/output schema", got.Name)
				}
				if got.Annotations == nil {
					t.Fatalf("tool %q missing Annotations", got.Name)
				}
				if got.Annotations.OpenWorldHint == nil || *got.Annotations.OpenWorldHint {
					t.Fatalf("tool %q must explicitly set OpenWorldHint=false, got %v", got.Name, got.Annotations.OpenWorldHint)
				}
				if got.Annotations.DestructiveHint == nil || *got.Annotations.DestructiveHint != spec.Annotations.DestructiveHint {
					t.Fatalf("tool %q DestructiveHint mismatch: got %v, want %v", got.Name, got.Annotations.DestructiveHint, spec.Annotations.DestructiveHint)
				}
				if got.Annotations.ReadOnlyHint != spec.Annotations.ReadOnlyHint {
					t.Fatalf("tool %q ReadOnlyHint mismatch: got %v, want %v", got.Name, got.Annotations.ReadOnlyHint, spec.Annotations.ReadOnlyHint)
				}
				if got.Annotations.IdempotentHint != spec.Annotations.IdempotentHint {
					t.Fatalf("tool %q IdempotentHint mismatch: got %v, want %v", got.Name, got.Annotations.IdempotentHint, spec.Annotations.IdempotentHint)
				}
				if got.Annotations.ReadOnlyHint && (!got.Annotations.IdempotentHint || *got.Annotations.DestructiveHint) {
					t.Fatalf("read-only tool %q violated annotation invariant: %+v", got.Name, got.Annotations)
				}
				if got.Name == "weave_claim_task" {
					rawSchema, _ := json.Marshal(got.InputSchema)
					var schema struct {
						Required []string `json:"required"`
					}
					if err := json.Unmarshal(rawSchema, &schema); err != nil {
						t.Fatalf("unmarshal claim schema: %v", err)
					}
					for _, req := range schema.Required {
						if req == "agentName" {
							t.Fatalf("weave_claim_task agentName must be optional, got required=%v", schema.Required)
						}
					}
				}
			}
		})
	}
}

func TestWeaveMCPNewToolsResourcesPromptsErrorsAndGuards(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	oldToken := strings.Repeat("1", 64)
	newToken := strings.Repeat("2", 64)
	var activeToken atomic.Value
	activeToken.Store(oldToken)
	var authAttempts atomic.Int32
	var forceErr atomic.Value
	var lastClaimAgent atomic.Value
	var oversize atomic.Bool

	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+activeToken.Load().(string) {
			authAttempts.Add(1)
			apiErr := agentcontract.NewAPIError(agentcontract.ErrUnauthorized, "token rotated", nil)
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(apiErr.Status)
			_ = json.NewEncoder(w).Encode(apiErr)
			return
		}
		if oversize.Load() {
			w.Header().Set("Content-Type", "application/json")
			chunk := bytes.Repeat([]byte("x"), 1024*1024)
			for i := 0; i < 33; i++ {
				_, _ = w.Write(chunk)
			}
			return
		}
		if raw := forceErr.Load(); raw != nil {
			if code, ok := raw.(agentcontract.ErrorCode); ok && code != "" {
				apiErr := agentcontract.NewAPIError(code, "forced "+string(code), map[string]any{"source": "mock"})
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(apiErr.Status)
				_ = json.NewEncoder(w).Encode(apiErr)
				return
			}
		}

		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/agent/v1/capabilities":
			_ = json.NewEncoder(w).Encode(capabilitiesResponse{
				ProtocolVersion:     agentcontract.HTTPProtocolVersion,
				StandardVersion:     agentcontract.StandardVersion,
				SchemaVersion:       agentcontract.SchemaVersion,
				AppVersion:          "0.10.0",
				Build:               42,
				FTS5:                true,
				MCPProtocolVersions: agentcontract.MCPProtocolVersions,
				ActiveScopes:        []string{"read", "write", "media"},
				AllowWrite:          true,
				AllowImages:         true,
				ProjectIDs:          []int64{1},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/api/agent/v1/projects":
			_ = json.NewEncoder(w).Encode(workspace.AgentProjectList{
				Projects: []workspace.Project{{ID: 1, Name: "Weave Core", Color: "blue"}},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/api/agent/v1/ready-leaves":
			_ = json.NewEncoder(w).Encode(workspace.ReadyLeavesResult{
				Leaves: []workspace.ReadyLeaf{{Task: workspace.Task{ID: 7, ProjectID: 1, Title: "Ready leaf"}, ParentDoing: true}},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/api/agent/v1/tasks/7":
			_ = json.NewEncoder(w).Encode(workspace.AgentTaskDetail{
				Task: workspace.Task{ID: 7, ProjectID: 1, Title: "Task 7", Version: 2},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/api/agent/v1/tasks/9999":
			apiErr := agentcontract.NewAPIError(agentcontract.ErrNotFound, "task not found", nil)
			w.WriteHeader(apiErr.Status)
			_ = json.NewEncoder(w).Encode(apiErr)
		case r.Method == http.MethodGet && r.URL.Path == "/api/agent/v1/tasks/7/backlinks":
			_ = json.NewEncoder(w).Encode(workspace.TaskBacklinksResult{
				TaskID:    7,
				Backlinks: []workspace.TaskBacklink{{ID: 8, ProjectID: 1, Title: "Refs #7", Excerpt: "See #7"}},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/api/agent/v1/runs":
			status := r.URL.Query().Get("status")
			_ = json.NewEncoder(w).Encode(workspace.AgentListRunsResult{
				GeneratedAt: "2026-12-20T16:00:00Z",
				Runs:        []workspace.AgentRunItem{{TaskID: 7, ProjectID: 1, Run: workspace.TaskRun{ID: 55, TaskID: 7, Status: status}}},
				Total:       1,
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/agent/v1/tasks/7/claim":
			var in map[string]any
			_ = json.NewDecoder(r.Body).Decode(&in)
			if name, ok := in["agentName"].(string); ok {
				lastClaimAgent.Store(name)
			} else {
				lastClaimAgent.Store("<omitted>")
			}
			_ = json.NewEncoder(w).Encode(claimOutput{
				Task: workspace.Task{ID: 7, Status: "doing", Version: 3},
				Run:  workspace.TaskRun{ID: 55, TaskID: 7, Status: "running", SessionID: "s1"},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/agent/v1/tasks/7/runs/55/release":
			var in struct {
				SessionID string `json:"sessionId"`
				Reason    string `json:"reason"`
			}
			_ = json.NewDecoder(r.Body).Decode(&in)
			if in.SessionID != "s1" {
				apiErr := agentcontract.NewAPIError(agentcontract.ErrLeaseOwnershipMismatch, "wrong session", nil)
				w.WriteHeader(apiErr.Status)
				_ = json.NewEncoder(w).Encode(apiErr)
				return
			}
			_ = json.NewEncoder(w).Encode(claimOutput{
				Task: workspace.Task{ID: 7, Status: "todo", Version: 4},
				Run:  workspace.TaskRun{ID: 55, TaskID: 7, Status: "failed", ReviewNote: "released by agent: " + in.Reason},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/agent/v1/tasks/7/focus":
			var in struct {
				Seconds int64 `json:"seconds"`
			}
			_ = json.NewDecoder(r.Body).Decode(&in)
			_ = json.NewEncoder(w).Encode(logFocusOutput{
				Task:         workspace.Task{ID: 7, FocusSeconds: in.Seconds},
				FocusSeconds: in.Seconds,
			})
		default:
			apiErr := agentcontract.NewAPIError(agentcontract.ErrNotFound, "unknown mock route "+r.URL.Path, nil)
			w.WriteHeader(apiErr.Status)
			_ = json.NewEncoder(w).Encode(apiErr)
		}
	}))
	defer mock.Close()

	runtimeDir := t.TempDir()
	api := &client{base: mock.URL, token: oldToken, runtimeDir: runtimeDir, http: mock.Client()}
	session := connectTestWithOptions(t, ctx, api, serverOptions{readOnly: false, allowImages: true})

	call := func(name string, input any) *mcp.CallToolResult {
		t.Helper()
		res, err := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: input})
		if err != nil {
			t.Fatalf("CallTool(%s): %v", name, err)
		}
		return res
	}

	// 1. All 5 new tools.
	caps := resultAs[capabilitiesResponse](t, call("weave_get_capabilities", nil))
	if caps.StandardVersion != agentcontract.StandardVersion || caps.SchemaVersion != agentcontract.SchemaVersion || !caps.FTS5 {
		t.Fatalf("weave_get_capabilities mismatch: %+v", caps)
	}
	backlinks := resultAs[workspace.TaskBacklinksResult](t, call("weave_get_backlinks", taskID{ID: 7}))
	if len(backlinks.Backlinks) != 1 || backlinks.Backlinks[0].ID != 8 {
		t.Fatalf("weave_get_backlinks mismatch: %+v", backlinks)
	}
	runs := resultAs[workspace.AgentListRunsResult](t, call("weave_list_runs", listRunsInput{ProjectID: 1, Status: "running", Limit: 10}))
	if len(runs.Runs) != 1 || runs.Runs[0].Run.Status != "running" {
		t.Fatalf("weave_list_runs mismatch: %+v", runs)
	}
	// Claim without agentName (verifies optional schema works end-to-end).
	claimed := resultAs[claimOutput](t, call("weave_claim_task", claimTaskInput{TaskID: 7, Version: 2, SessionID: "s1"}))
	if claimed.Run.ID != 55 || lastClaimAgent.Load().(string) != "<omitted>" {
		t.Fatalf("optional agentName claim failed: %+v agent=%v", claimed, lastClaimAgent.Load())
	}
	released := resultAs[claimOutput](t, call("weave_release_lease", workspace.AgentReleaseLeaseInput{
		TaskID: 7, RunID: 55, SessionID: "s1", Reason: "switching task",
	}))
	if released.Task.Status != "todo" || released.Run.Status != "failed" {
		t.Fatalf("weave_release_lease mismatch: %+v", released)
	}
	focused := resultAs[logFocusOutput](t, call("weave_log_focus", logFocusInput{TaskID: 7, Seconds: 300}))
	if focused.FocusSeconds != 300 {
		t.Fatalf("weave_log_focus mismatch: %+v", focused)
	}

	// 2. Structured isError: true recovery JSON preserving code, status, retryable, recoveryHint, details.
	for _, tc := range []struct {
		code      agentcontract.ErrorCode
		wantRetry bool
	}{
		{agentcontract.ErrLeaseConflict, true},
		{agentcontract.ErrLeaseOwnershipMismatch, false},
		{agentcontract.ErrInvalidRunState, false},
		{agentcontract.ErrVersionConflict, true},
	} {
		forceErr.Store(tc.code)
		res := call("weave_get_task", taskID{ID: 7})
		if !res.IsError {
			t.Fatalf("expected isError=true for %s", tc.code)
		}
		if res.StructuredContent != nil {
			t.Fatalf("expected nil StructuredContent on tool error for %s, got %+v", tc.code, res.StructuredContent)
		}
		txt, ok := res.Content[0].(*mcp.TextContent)
		if !ok {
			t.Fatalf("expected TextContent on error for %s, got %T", tc.code, res.Content[0])
		}
		var apiErr agentcontract.APIError
		if err := json.Unmarshal([]byte(txt.Text), &apiErr); err != nil {
			t.Fatalf("error content for %s is not valid APIError JSON (%q): %v", tc.code, txt.Text, err)
		}
		if apiErr.Code != tc.code || apiErr.Retryable != tc.wantRetry || apiErr.RecoveryHint == "" || apiErr.Details["source"] != "mock" {
			t.Fatalf("unexpected APIError for %s: %+v", tc.code, apiErr)
		}
	}
	forceErr.Store(agentcontract.ErrorCode(""))

	// 3. Token rotation on disk triggers single refresh + retry on HTTP 401.
	activeToken.Store(newToken)
	if _, err := runtimeinfo.WriteGrant(runtimeDir, runtimeinfo.PersistedGrant{
		Enabled: true, ProjectID: 1, ProjectIDs: []int64{1}, AllowWrite: true, Token: newToken,
	}); err != nil {
		t.Fatal(err)
	}
	projAfterRotate := resultAs[workspace.AgentProjectList](t, call("weave_list_projects", nil))
	if len(projAfterRotate.Projects) != 1 || authAttempts.Load() != 1 || api.currentToken() != newToken {
		t.Fatalf("expected seamless 401 token refresh: projects=%+v attempts=%d", projAfterRotate, authAttempts.Load())
	}

	// 4. All 6 MCP resources (3 static + 3 templates) + missing/invalid URI error.
	resList, err := session.ListResources(ctx, nil)
	if err != nil || len(resList.Resources) != 3 {
		t.Fatalf("ListResources: got %d (%+v), err=%v", len(resList.Resources), resList, err)
	}
	tmplList, err := session.ListResourceTemplates(ctx, nil)
	if err != nil || len(tmplList.ResourceTemplates) != 3 {
		t.Fatalf("ListResourceTemplates: got %d (%+v), err=%v", len(tmplList.ResourceTemplates), tmplList, err)
	}
	for _, uri := range []string{
		"weave://contract",
		"weave://projects",
		"weave://runs/active",
		"weave://projects/1/ready-leaves",
		"weave://projects/1/review-queue",
		"weave://tasks/7",
	} {
		rr, rerr := session.ReadResource(ctx, &mcp.ReadResourceParams{URI: uri})
		if rerr != nil || len(rr.Contents) != 1 || rr.Contents[0].MIMEType != "application/json" {
			t.Fatalf("ReadResource(%s): res=%+v err=%v", uri, rr, rerr)
		}
		if uri == "weave://contract" {
			var m agentcontract.Manifest
			if err := json.Unmarshal([]byte(rr.Contents[0].Text), &m); err != nil {
				t.Fatalf("invalid weave://contract JSON: %v", err)
			}
			if m.StandardVersion != agentcontract.StandardVersion || m.Build != 42 || !m.FTS5 || len(m.Tools) != 22 {
				t.Fatalf("unexpected weave://contract manifest: version=%s build=%d fts5=%t tools=%d", m.StandardVersion, m.Build, m.FTS5, len(m.Tools))
			}
		}
		if uri == "weave://runs/active" && !strings.Contains(rr.Contents[0].Text, `"status": "running"`) {
			t.Fatalf("weave://runs/active should query status=running, got %s", rr.Contents[0].Text)
		}
		if uri == "weave://projects/1/review-queue" && !strings.Contains(rr.Contents[0].Text, `"status": "review"`) {
			t.Fatalf("weave://projects/1/review-queue should query status=review, got %s", rr.Contents[0].Text)
		}
	}
	for _, badURI := range []string{"weave://tasks/9999", "weave://tasks/abc"} {
		if rr, rerr := session.ReadResource(ctx, &mcp.ReadResourceParams{URI: badURI}); rerr == nil {
			t.Fatalf("expected resource-not-found error for %s, got %+v", badURI, rr)
		}
	}

	// 5. All 4 MCP prompts.
	promptList, err := session.ListPrompts(ctx, nil)
	if err != nil || len(promptList.Prompts) != 4 {
		t.Fatalf("ListPrompts: got %d (%+v), err=%v", len(promptList.Prompts), promptList, err)
	}
	promptCases := []struct {
		name string
		args map[string]string
	}{
		{"execute_next_leaf", map[string]string{"projectId": "1", "agentName": "codex"}},
		{"decompose_project_plan", map[string]string{"projectId": "1", "goal": "Ship v1.0.0"}},
		{"handle_review_feedback", map[string]string{"taskId": "7"}},
		{"daily_triage", map[string]string{"projectId": "1"}},
	}
	for _, pc := range promptCases {
		gp, gerr := session.GetPrompt(ctx, &mcp.GetPromptParams{Name: pc.name, Arguments: pc.args})
		if gerr != nil || len(gp.Messages) != 1 {
			t.Fatalf("GetPrompt(%s): res=%+v err=%v", pc.name, gp, gerr)
		}
		txt := gp.Messages[0].Content.(*mcp.TextContent).Text
		if strings.Contains(txt, "parallel_") {
			t.Fatalf("prompt %s must not recommend legacy parallel_* tools: %s", pc.name, txt)
		}
		if !strings.Contains(txt, "weave_") || !strings.Contains(txt, agentcontract.UntrustedDataPolicy) {
			t.Fatalf("prompt %s missing weave_* guidance or untrusted-data policy: %s", pc.name, txt)
		}
	}
	if _, gerr := session.GetPrompt(ctx, &mcp.GetPromptParams{Name: "decompose_project_plan", Arguments: map[string]string{"projectId": "1"}}); gerr == nil {
		t.Fatal("expected error when decompose_project_plan is missing goal")
	}
	if _, gerr := session.GetPrompt(ctx, &mcp.GetPromptParams{Name: "handle_review_feedback"}); gerr == nil {
		t.Fatal("expected error when handle_review_feedback is missing taskId")
	}

	// 6. Oversized > 32 MiB response guard returns structured payload_too_large APIError.
	oversize.Store(true)
	_, oerr := api.projects(ctx, struct{}{})
	var apiErr agentcontract.APIError
	if !errors.As(oerr, &apiErr) || apiErr.Code != agentcontract.ErrPayloadTooLarge || apiErr.Status != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected payload_too_large APIError on >32 MiB response, got %#v", oerr)
	}
}

func TestWeaveMCPStdioJSONRPCFraming(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	api := &client{base: "http://127.0.0.1:1", token: strings.Repeat("a", 64), http: &http.Client{}}
	server := newServerWithOptions(api, "0.10.0", serverOptions{readOnly: false, allowImages: false})

	done := make(chan error, 1)
	go func() {
		done <- server.Run(ctx, &mcp.IOTransport{Reader: inR, Writer: outW})
		_ = outW.Close()
	}()

	send := func(msg string) {
		t.Helper()
		if _, err := io.WriteString(inW, msg+"\n"); err != nil {
			t.Fatalf("write stdin: %v", err)
		}
	}
	reader := bufio.NewReader(outR)
	readResp := func() map[string]any {
		t.Helper()
		line, err := reader.ReadBytes('\n')
		if err != nil {
			t.Fatalf("read stdout: %v", err)
		}
		var doc map[string]any
		if err := json.Unmarshal(line, &doc); err != nil {
			t.Fatalf("invalid JSON-RPC line %q: %v", string(line), err)
		}
		return doc
	}

	send(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"stdio-test","version":"1.0"}}}`)
	initResp := readResp()
	initResult := initResp["result"].(map[string]any)
	caps := initResult["capabilities"].(map[string]any)
	if _, hasLogging := caps["logging"]; hasLogging {
		t.Fatalf("stdio initialize must not advertise logging capability: %+v", caps)
	}
	serverInfo := initResult["serverInfo"].(map[string]any)
	if serverInfo["name"] != "weave" || serverInfo["title"] != "Weave" {
		t.Fatalf("unexpected stdio serverInfo: %+v", serverInfo)
	}

	send(`{"jsonrpc":"2.0","method":"notifications/initialized"}`)
	send(`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`)
	listResp := readResp()
	tools := listResp["result"].(map[string]any)["tools"].([]any)
	if len(tools) != 20 {
		t.Fatalf("stdio tools/list expected 20 tools, got %d", len(tools))
	}
	first := tools[0].(map[string]any)
	if first["name"] != "parallel_create_plan" {
		t.Fatalf("expected deterministic sorted first tool parallel_create_plan, got %v", first["name"])
	}
	var capsTool map[string]any
	for _, item := range tools {
		m := item.(map[string]any)
		if m["name"] == "weave_get_capabilities" {
			capsTool = m
			break
		}
	}
	if capsTool == nil {
		t.Fatal("stdio tools/list missing weave_get_capabilities")
	}
	ann := capsTool["annotations"].(map[string]any)
	if ann["openWorldHint"] != false || ann["readOnlyHint"] != true || ann["idempotentHint"] != true {
		t.Fatalf("unexpected stdio tool annotations: %+v", ann)
	}

	_ = inW.Close()
	if err := <-done; err != nil && !errors.Is(err, io.EOF) {
		t.Fatalf("server.Run exited with error: %v", err)
	}
}

