package agent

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
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"parallel/internal/httpapi"
	"parallel/internal/workspace"
)

func connectTest(t *testing.T, ctx context.Context, api client, readOnly bool) *mcp.ClientSession {
	t.Helper()
	clientTransport, serverTransport := mcp.NewInMemoryTransports()
	server := newServer(api, "0.7.9", readOnly)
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
	grant := func(write bool) client {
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
		return client{base: httpServer.URL, http: httpServer.Client(), token: access.Token}
	}
	session := connectTest(t, ctx, grant(true), false)
	if result := session.InitializeResult(); result.ServerInfo.Title != "Weave" ||
		!strings.Contains(result.Instructions, "local Weave workspace") {
		t.Fatalf("incorrect Weave identity: %+v", result)
	}
	tools, err := session.ListTools(ctx, nil)
	if err != nil || len(tools.Tools) != 5 {
		t.Fatalf("catalog: %+v, %v", tools, err)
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
	readOnly := connectTest(t, ctx, grant(false), true)
	catalog, err := readOnly.ListTools(ctx, nil)
	if err != nil || len(catalog.Tools) != 3 {
		t.Fatalf("read-only tools: %+v, %v", catalog, err)
	}
	for _, tool := range catalog.Tools {
		if !tool.Annotations.ReadOnlyHint {
			t.Fatalf("write exposed in read-only mode: %s", tool.Name)
		}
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

	// Verify non-JSON error status handling and connection errors in call().
	plain := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
		_, _ = w.Write([]byte("upstream down"))
	}))
	defer plain.Close()
	api := client{base: plain.URL, token: strings.Repeat("a", 64), http: plain.Client()}
	if _, err := api.projects(ctx, struct{}{}); err == nil || !strings.Contains(err.Error(), "502") {
		t.Fatalf("expected 502 error message, got %v", err)
	}
	plain.Close()
	if _, err := api.projects(ctx, struct{}{}); err == nil || !strings.Contains(err.Error(), "暂时无法连接") {
		t.Fatalf("expected connection error message, got %v", err)
	}
}
