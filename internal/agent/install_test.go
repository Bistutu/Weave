package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"parallel/internal/httpapi"
	"parallel/internal/runtimeinfo"
	"parallel/internal/workspace"
)

func TestMCPInstallJSONClientsDryRunBackupAndNeverInDB(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	dbPath := filepath.Join(tmp, "workspace.db")

	store, err := workspace.Open(ctx, dbPath)
	if err != nil {
		t.Fatal(err)
	}
	p, err := store.SaveProject(ctx, 0, workspace.ProjectInput{Name: "CLI Project", Color: "blue"})
	if err != nil {
		t.Fatal(err)
	}
	pid := p.Projects[0].ID
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}

	// Pre-populate an existing Claude config with another MCP server & unrelated key.
	claudeCfg := filepath.Join(tmp, "claude_desktop_config.json")
	initialJSON := "{\n  \"theme\": \"dark\",\n  \"mcpServers\": {\n    \"other\": {\"command\": \"npx\", \"args\": [\"other-mcp\"]}\n  }\n}\n"
	if err := os.WriteFile(claudeCfg, []byte(initialJSON), 0600); err != nil {
		t.Fatal(err)
	}

	// 1. Dry-run must NOT modify target config or create agent-grant.json or .bak.
	var dryOut bytes.Buffer
	if err := RunMCP(ctx, "0.9.0", []string{
		"install", "--client", "claude", "--config", claudeCfg, "--db", dbPath, "--project-id", strconv.FormatInt(pid, 10), "--write", "--dry-run",
	}, &dryOut); err != nil {
		t.Fatalf("dry-run install: %v", err)
	}
	if !strings.Contains(dryOut.String(), "[dry-run]") || !strings.Contains(dryOut.String(), `"weave"`) || !strings.Contains(dryOut.String(), `"other"`) {
		t.Fatalf("unexpected dry-run output:\n%s", dryOut.String())
	}
	if _, err := os.Stat(claudeCfg + ".bak"); !os.IsNotExist(err) {
		t.Fatalf("dry-run should not create .bak: %v", err)
	}
	runtimeDir := runtimeinfo.RuntimeDirForDB(dbPath)
	if _, found, err := runtimeinfo.ReadGrant(runtimeDir); err != nil || found {
		t.Fatalf("dry-run should not create agent-grant.json: found=%v err=%v", found, err)
	}

	// 2. Real install for claude with --write and --images.
	var out bytes.Buffer
	if err := RunMCP(ctx, "0.9.0", []string{
		"install", "--client", "claude", "--config", claudeCfg, "--db", dbPath, "--project-id", strconv.FormatInt(pid, 10), "--write", "--images",
	}, &out); err != nil {
		t.Fatalf("claude install: %v", err)
	}

	// Verify .bak preserves exact original config.
	bakBytes, err := os.ReadFile(claudeCfg + ".bak")
	if err != nil || string(bakBytes) != initialJSON {
		t.Fatalf("backup mismatch: %q (%v)", string(bakBytes), err)
	}

	// Verify grant file is 0600 and NOT in workspace.db!
	grant, found, err := runtimeinfo.ReadGrant(runtimeDir)
	if err != nil || !found || !grant.Enabled || !grant.AllowWrite || !grant.AllowImages || grant.ProjectID != pid || len(grant.Token) != 64 {
		t.Fatalf("unexpected persisted grant: %+v (found=%v err=%v)", grant, found, err)
	}
	if runtime.GOOS != "windows" {
		grantPath := filepath.Join(runtimeDir, runtimeinfo.GrantFileName)
		if st, err := os.Stat(grantPath); err != nil || st.Mode().Perm() != 0600 {
			t.Fatalf("grant mode = %o, want 0600 (%v)", st.Mode().Perm(), err)
		}
		if st, err := os.Stat(claudeCfg); err != nil || st.Mode().Perm() != 0600 {
			t.Fatalf("config mode = %o, want 0600 (%v)", st.Mode().Perm(), err)
		}
	}
	rawDB, err := os.ReadFile(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(rawDB, []byte(grant.Token)) {
		t.Fatal("CRITICAL: agent-grant token leaked into workspace.db!")
	}

	// Verify merged JSON preserves "theme" and "other" server, adds "weave".
	mergedBytes, err := os.ReadFile(claudeCfg)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(mergedBytes, &doc); err != nil {
		t.Fatal(err)
	}
	if doc["theme"] != "dark" {
		t.Fatalf("lost top-level key: %+v", doc)
	}
	servers := doc["mcpServers"].(map[string]any)
	if _, ok := servers["other"]; !ok {
		t.Fatalf("lost existing mcpServer 'other': %+v", servers)
	}
	weaveEntry := servers["weave"].(map[string]any)
	envMap := weaveEntry["env"].(map[string]any)
	if envMap["WEAVE_AGENT_TOKEN"] != grant.Token {
		t.Fatalf("merged token mismatch: %+v", envMap)
	}

	// 3. Install cursor & antigravity -> reuses existing grant token without invalidating Claude!
	for _, clientName := range []string{"cursor", "antigravity"} {
		cfgPath := filepath.Join(tmp, clientName+"_mcp.json")
		var cOut bytes.Buffer
		if err := RunMCP(ctx, "0.9.0", []string{
			"install", "--client", clientName, "--config", cfgPath, "--db", dbPath, "--write",
		}, &cOut); err != nil {
			t.Fatalf("%s install: %v", clientName, err)
		}
		raw, err := os.ReadFile(cfgPath)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(raw), grant.Token) {
			t.Fatalf("%s install did not reuse existing grant token", clientName)
		}
	}
}

func TestMCPInstallCodexTOMLMergeAndIdempotency(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	dbPath := filepath.Join(tmp, "workspace.db")

	codexCfg := filepath.Join(tmp, "config.toml")
	initialTOML := `# User Codex settings
model = "gpt-5"

[mcp_servers.github]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-github"]

[mcp_servers.weave]
command = "/old/path/weave"
args = ["agent", "-port", "12345"]

[mcp_servers.weave.env]
WEAVE_AGENT_TOKEN = "old-token"

[profiles.fast]
reasoning = "low"
`
	if err := os.WriteFile(codexCfg, []byte(initialTOML), 0600); err != nil {
		t.Fatal(err)
	}

	var out bytes.Buffer
	if err := RunMCP(ctx, "0.9.0", []string{
		"install", "--client", "codex", "--config", codexCfg, "--db", dbPath, "--command", "/usr/local/bin/weave",
	}, &out); err != nil {
		t.Fatalf("codex install: %v", err)
	}
	firstBytes, err := os.ReadFile(codexCfg)
	if err != nil {
		t.Fatal(err)
	}
	firstText := string(firstBytes)
	if !strings.Contains(firstText, `model = "gpt-5"`) ||
		!strings.Contains(firstText, `[mcp_servers.github]`) ||
		!strings.Contains(firstText, `[profiles.fast]`) {
		t.Fatalf("codex merge lost unrelated sections:\n%s", firstText)
	}
	if strings.Contains(firstText, "/old/path/weave") || strings.Contains(firstText, "old-token") {
		t.Fatalf("codex merge left stale weave block:\n%s", firstText)
	}
	if strings.Count(firstText, "[mcp_servers.weave]") != 1 || strings.Count(firstText, "[mcp_servers.weave.env]") != 1 {
		t.Fatalf("codex merge duplicated weave sections:\n%s", firstText)
	}
	if !strings.Contains(firstText, `"-read-only"`) {
		t.Fatalf("expected -read-only when --write is omitted:\n%s", firstText)
	}

	// Second install must be idempotent (no duplicate tables!).
	var out2 bytes.Buffer
	if err := RunMCP(ctx, "0.9.0", []string{
		"install", "--client", "codex", "--config", codexCfg, "--db", dbPath, "--command", "/usr/local/bin/weave",
	}, &out2); err != nil {
		t.Fatalf("second codex install: %v", err)
	}
	secondBytes, err := os.ReadFile(codexCfg)
	if err != nil {
		t.Fatal(err)
	}
	if string(secondBytes) != firstText {
		t.Fatalf("second codex install not idempotent:\n---first---\n%s\n---second---\n%s", firstText, string(secondBytes))
	}
}

func TestMCPStatusHealthAndClientDetection(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	dbPath := filepath.Join(tmp, "workspace.db")
	runtimeDir := runtimeinfo.RuntimeDirForDB(dbPath)

	// Start a mock local health server.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/health" {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()
	parsed, _ := url.Parse(srv.URL)
	port, _ := strconv.Atoi(parsed.Port())

	if _, err := runtimeinfo.WriteRuntime(runtimeDir, runtimeinfo.RuntimeInfo{
		PID: os.Getpid(), Port: port, ProtocolVersion: runtimeinfo.ProtocolVersion, StartedAt: time.Now().UTC().Format(time.RFC3339),
	}); err != nil {
		t.Fatal(err)
	}

	claudeCfg := filepath.Join(tmp, "claude.json")
	codexCfg := filepath.Join(tmp, "codex.toml")
	if _, err := executeMCPInstall(ctx, mcpInstallOptions{
		Client: "claude", ConfigPath: claudeCfg, DBPath: dbPath, Write: true,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := executeMCPInstall(ctx, mcpInstallOptions{
		Client: "codex", ConfigPath: codexCfg, DBPath: dbPath, Write: true,
	}); err != nil {
		t.Fatal(err)
	}

	report, err := collectMCPStatus(ctx, mcpStatusOptions{
		DBPath: dbPath,
		ClientPaths: map[string]string{
			"claude":      claudeCfg,
			"cursor":      filepath.Join(tmp, "missing-cursor.json"),
			"codex":       codexCfg,
			"antigravity": filepath.Join(tmp, "missing-ag.json"),
		},
	})
	if err != nil {
		t.Fatalf("collectMCPStatus: %v", err)
	}
	if !report.Grant.Configured || !report.Grant.Enabled || !report.Grant.AllowWrite {
		t.Fatalf("unexpected grant status: %+v", report.Grant)
	}
	if !report.Runtime.Found || !report.Runtime.Healthy || report.Runtime.Port != port {
		t.Fatalf("unexpected runtime status: %+v", report.Runtime)
	}
	installedByClient := make(map[string]bool)
	for _, c := range report.Clients {
		installedByClient[c.Client] = c.Installed
	}
	if !installedByClient["claude"] || !installedByClient["codex"] || installedByClient["cursor"] || installedByClient["antigravity"] {
		t.Fatalf("unexpected client summary: %+v", report.Clients)
	}

	// Also verify human CLI output & redacted token (full token must NOT appear).
	grant, _, _ := runtimeinfo.ReadGrant(runtimeDir)
	var statusOut bytes.Buffer
	if err := RunMCP(ctx, "0.9.0", []string{"status", "--db", dbPath}, &statusOut); err != nil {
		t.Fatalf("RunMCP status: %v", err)
	}
	if strings.Contains(statusOut.String(), grant.Token) {
		t.Fatal("mcp status must not print full secret token")
	}
	if !strings.Contains(statusOut.String(), "healthy") || !strings.Contains(statusOut.String(), "active") {
		t.Fatalf("unexpected status output:\n%s", statusOut.String())
	}

	// Verify --json output parses cleanly.
	var jsonOut bytes.Buffer
	if err := RunMCP(ctx, "0.9.0", []string{"status", "--db", dbPath, "--json"}, &jsonOut); err != nil {
		t.Fatalf("RunMCP status --json: %v", err)
	}
	var decoded mcpStatusReport
	if err := json.Unmarshal(jsonOut.Bytes(), &decoded); err != nil || !decoded.Runtime.Healthy {
		t.Fatalf("status --json invalid: %+v (%v)", decoded, err)
	}
}

func TestWeaveMCPAcceptanceCriteriaAndUpdateTask(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	store, err := workspace.Open(ctx, filepath.Join(t.TempDir(), "mcp-v13.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	p, err := store.SaveProject(ctx, 0, workspace.ProjectInput{Name: "MCP V13", Color: "blue"})
	if err != nil {
		t.Fatal(err)
	}
	pid := p.Projects[0].ID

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

	grantBody := fmt.Sprintf(`{"enabled":true,"projectId":%d,"allowWrite":true}`, pid)
	req, _ := http.NewRequestWithContext(ctx, "PUT", httpServer.URL+"/api/agent/v1/access", strings.NewReader(grantBody))
	req.Header.Set("Origin", httpServer.URL)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(httpapi.UISessionHeader, requestKey)
	resp, err := httpServer.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var access struct{ Token string }
	_ = json.NewDecoder(resp.Body).Decode(&access)
	resp.Body.Close()

	api := &client{base: httpServer.URL, token: access.Token, http: httpServer.Client()}
	session := connectTest(t, ctx, api, false)
	call := func(name string, input any) *mcp.CallToolResult {
		t.Helper()
		res, err := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: input})
		if err != nil {
			t.Fatal(err)
		}
		return res
	}

	// 1. Create subtree with acceptanceCriteria via weave_batch_mutate.
	batchOut := resultAs[batchMutateOutput](t, call("weave_batch_mutate", workspace.AgentBatchMutateInput{
		ProjectID: pid,
		RequestID: "bbbbbbbb-1111-4444-8888-000000000001",
		CreateSubtree: &workspace.AgentPlanInput{
			Items: []workspace.PlanItem{
				{
					Key:   "taskA",
					Title: "Implement v13 MCP fields",
					AcceptanceCriteria: []workspace.AcceptanceCriterion{
						{Text: "Schema migrated", Done: true},
						{Text: "MCP updated", Done: false},
					},
				},
			},
		},
	}))
	if len(batchOut.CreatedTasks) != 1 || batchOut.CreatedTasks[0].AcceptanceTotal != 2 || batchOut.CreatedTasks[0].AcceptanceDone != 1 {
		t.Fatalf("batch create criteria mismatch: %+v", batchOut.CreatedTasks)
	}
	tid := batchOut.CreatedTasks[0].ID

	// 2. weave_update_task updates acceptanceCriteria and focusSeconds.
	updatedCriteria := []workspace.AcceptanceCriterion{
		{Text: "Schema migrated", Done: true},
		{Text: "MCP updated", Done: true},
	}
	focusVal := int64(1200)
	updOut := resultAs[workspace.AgentChange](t, call("weave_update_task", taskUpdate{
		ID: tid,
		TaskPatch: workspace.TaskPatch{
			Version:            batchOut.CreatedTasks[0].Version,
			RequestID:          "bbbbbbbb-1111-4444-8888-000000000002",
			AcceptanceCriteria: &updatedCriteria,
			FocusSeconds:       &focusVal,
		},
	}))
	if len(updOut.Tasks) != 1 || updOut.Tasks[0].AcceptanceDone != 2 || updOut.Tasks[0].FocusSeconds != 1200 {
		t.Fatalf("weave_update_task mismatch: %+v", updOut)
	}

	// 3. weave_get_task exposes acceptanceCriteria & focusSeconds.
	detail := resultAs[workspace.AgentTaskDetail](t, call("weave_get_task", taskID{ID: tid}))
	if !reflect.DeepEqual(detail.AcceptanceCriteria, updatedCriteria) || detail.FocusSeconds != 1200 {
		t.Fatalf("weave_get_task mismatch: %+v", detail)
	}

	// 4. weave_submit_for_review can update acceptanceCriteria atomically on submit.
	finalCriteria := append(updatedCriteria, workspace.AcceptanceCriterion{Text: "Verified on CI", Done: true})
	subOut := resultAs[claimOutput](t, call("weave_submit_for_review", workspace.SubmitReviewInput{
		TaskID:             tid,
		Version:            detail.Version,
		AgentName:          "v1-backend",
		DiffSummary:        "+300 -10",
		TestSummary:        "all green",
		AcceptanceCriteria: &finalCriteria,
	}))
	if subOut.Task.Status != "review" || subOut.Task.AcceptanceTotal != 3 || subOut.Task.AcceptanceDone != 3 {
		t.Fatalf("weave_submit_for_review criteria mismatch: %+v", subOut.Task)
	}
}
