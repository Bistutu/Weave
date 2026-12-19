package agent

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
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
	// 10 weave_* core tools + 5 legacy parallel_* aliases = 15 tools (media disabled by default).
	tools, err := session.ListTools(ctx, nil)
	if err != nil || len(tools.Tools) != 15 {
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
	// Read-only mode: 4 weave_* read tools + 3 legacy parallel_* read aliases = 7 tools.
	readOnly := connectTest(t, ctx, grant(false), true)
	catalog, err := readOnly.ListTools(ctx, nil)
	if err != nil || len(catalog.Tools) != 7 {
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

	// 10 core + 2 media + 5 legacy = 17 tools.
	tools, err := session.ListTools(ctx, nil)
	if err != nil || len(tools.Tools) != 17 {
		t.Fatalf("expected 17 tools with media enabled, got %d (%v)", len(tools.Tools), err)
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
