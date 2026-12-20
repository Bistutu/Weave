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
	"parallel/internal/agentcontract"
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

func TestMCPInstallMultiProjectJSONClaudeCodeAndVSCode(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	dbPath := filepath.Join(tmp, "workspace.db")

	store, err := workspace.Open(ctx, dbPath)
	if err != nil {
		t.Fatal(err)
	}
	p1, err := store.SaveProject(ctx, 0, workspace.ProjectInput{Name: "Alpha", Color: "blue"})
	if err != nil {
		t.Fatal(err)
	}
	p2, err := store.SaveProject(ctx, 0, workspace.ProjectInput{Name: "Beta", Color: "green"})
	if err != nil {
		t.Fatal(err)
	}
	pid1, pid2 := p1.Projects[0].ID, p2.Projects[0].ID
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}

	// 1. Repeatable --project-id + --json on claude-code (via alias claude_code).
	ccCfg := filepath.Join(tmp, "claude.json")
	var ccOut bytes.Buffer
	if err := RunMCP(ctx, "0.10.0", []string{
		"install",
		"--client", "claude_code",
		"--config", ccCfg,
		"--db", dbPath,
		"--project-id", strconv.FormatInt(pid1, 10),
		"--project-id", strconv.FormatInt(pid2, 10),
		"--write",
		"--json",
	}, &ccOut); err != nil {
		t.Fatalf("claude-code install: %v", err)
	}
	var ccRes mcpInstallResult
	if err := json.Unmarshal(ccOut.Bytes(), &ccRes); err != nil {
		t.Fatalf("invalid install --json output (%s): %v", ccOut.String(), err)
	}
	if ccRes.Client != "claude-code" || !reflect.DeepEqual(ccRes.ProjectIDs, []int64{pid1, pid2}) || !ccRes.AllowWrite {
		t.Fatalf("unexpected claude-code install result: %+v", ccRes)
	}
	ccRaw, err := os.ReadFile(ccCfg)
	if err != nil {
		t.Fatal(err)
	}
	var ccDoc map[string]any
	if err := json.Unmarshal(ccRaw, &ccDoc); err != nil {
		t.Fatal(err)
	}
	if _, ok := ccDoc["mcpServers"].(map[string]any)["weave"]; !ok {
		t.Fatalf("claude-code config missing mcpServers.weave: %+v", ccDoc)
	}

	// 2. VS Code uses "servers" root key (via alias vs-code) and preserves sibling servers/keys.
	vscodeCfg := filepath.Join(tmp, "mcp.json")
	initialVSCode := "{\n  \"inputs\": [],\n  \"servers\": {\n    \"other\": {\"command\": \"node\", \"args\": [\"server.js\"]}\n  }\n}\n"
	if err := os.WriteFile(vscodeCfg, []byte(initialVSCode), 0600); err != nil {
		t.Fatal(err)
	}
	var vsOut bytes.Buffer
	if err := RunMCP(ctx, "0.10.0", []string{
		"install",
		"--client", "vs-code",
		"--config", vscodeCfg,
		"--db", dbPath,
		"--project-id", fmt.Sprintf("%d,%d", pid1, pid2),
		"--images",
		"--json",
	}, &vsOut); err != nil {
		t.Fatalf("vscode install: %v", err)
	}
	var vsRes mcpInstallResult
	if err := json.Unmarshal(vsOut.Bytes(), &vsRes); err != nil || vsRes.Client != "vscode" {
		t.Fatalf("unexpected vscode result: %+v (%v)", vsRes, err)
	}
	vsRaw, err := os.ReadFile(vscodeCfg)
	if err != nil {
		t.Fatal(err)
	}
	var vsDoc map[string]any
	if err := json.Unmarshal(vsRaw, &vsDoc); err != nil {
		t.Fatal(err)
	}
	if _, hasMCPServers := vsDoc["mcpServers"]; hasMCPServers {
		t.Fatalf("vscode config must use 'servers', not 'mcpServers': %+v", vsDoc)
	}
	vsServers := vsDoc["servers"].(map[string]any)
	if _, ok := vsServers["other"]; !ok {
		t.Fatalf("vscode config lost existing server 'other': %+v", vsServers)
	}
	vsWeave, ok := vsServers["weave"].(map[string]any)
	if !ok || vsWeave["type"] != "stdio" {
		t.Fatalf("vscode config missing servers.weave with type=stdio: %+v", vsServers)
	}
	if _, ok := vsDoc["inputs"]; !ok {
		t.Fatalf("vscode config lost top-level key 'inputs': %+v", vsDoc)
	}

	// Verify status inspects all 6 clients including vscode ("servers") and claude-code.
	statusReport, err := collectMCPStatus(ctx, mcpStatusOptions{
		DBPath: dbPath,
		ClientPaths: map[string]string{
			"claude":      filepath.Join(tmp, "missing-claude.json"),
			"claude-code": ccCfg,
			"cursor":      filepath.Join(tmp, "missing-cursor.json"),
			"codex":       filepath.Join(tmp, "missing-codex.toml"),
			"vscode":      vscodeCfg,
			"antigravity": filepath.Join(tmp, "missing-ag.json"),
		},
	})
	if err != nil {
		t.Fatalf("collectMCPStatus: %v", err)
	}
	if len(statusReport.Clients) != 6 {
		t.Fatalf("expected 6 clients in status report, got %d", len(statusReport.Clients))
	}
	installed := map[string]bool{}
	for _, c := range statusReport.Clients {
		installed[c.Client] = c.Installed
	}
	if !installed["claude-code"] || !installed["vscode"] || installed["cursor"] {
		t.Fatalf("unexpected client detection map: %+v", installed)
	}
}

func TestMCPPrintUninstallSchemaAndDoctor(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	runtimeDir := filepath.Join(tmp, "runtime")

	// 1. weave mcp schema --json matches agentcontract.BuildManifest verbatim.
	var schemaOut bytes.Buffer
	if err := RunMCP(ctx, "0.10.0", []string{"schema", "--json"}, &schemaOut); err != nil {
		t.Fatalf("RunMCP schema: %v", err)
	}
	var gotManifest agentcontract.Manifest
	if err := json.Unmarshal(schemaOut.Bytes(), &gotManifest); err != nil {
		t.Fatalf("invalid schema JSON: %v", err)
	}
	wantManifest := agentcontract.BuildManifest("0.10.0", 0, false)
	if !reflect.DeepEqual(gotManifest, wantManifest) {
		t.Fatalf("schema manifest drifted from agentcontract.BuildManifest")
	}

	// 2. weave mcp print with no grant emits placeholder and creates no files.
	missingDir := filepath.Join(tmp, "missing-runtime")
	var printPlaceholder bytes.Buffer
	if err := RunMCP(ctx, "0.10.0", []string{"print", "--client", "claude-code", "--runtime-dir", missingDir, "--json"}, &printPlaceholder); err != nil {
		t.Fatalf("RunMCP print placeholder: %v", err)
	}
	var pr0 mcpPrintResult
	if err := json.Unmarshal(printPlaceholder.Bytes(), &pr0); err != nil {
		t.Fatalf("invalid print JSON: %v", err)
	}
	if pr0.HasLiveToken || !strings.Contains(pr0.Snippet, "<ENABLE_MCP_IN_WEAVE_SETTINGS>") || !strings.Contains(pr0.Snippet, `"mcpServers"`) {
		t.Fatalf("unexpected placeholder print result: %+v", pr0)
	}
	if _, err := os.Stat(missingDir); !os.IsNotExist(err) {
		t.Fatalf("weave mcp print must not create runtime directory: %v", err)
	}

	// 3. Create valid 0600 grant and test print for vscode ("servers" key).
	token := strings.Repeat("a", 64)
	grantPath, err := runtimeinfo.WriteGrant(runtimeDir, runtimeinfo.PersistedGrant{
		Enabled: true, ProjectID: 1, ProjectIDs: []int64{1}, AllowWrite: true, AllowImages: true, Token: token,
	})
	if err != nil {
		t.Fatal(err)
	}
	var printVS bytes.Buffer
	if err := RunMCP(ctx, "0.10.0", []string{"print", "--client", "vscode", "--runtime-dir", runtimeDir, "--write", "--images", "--command", "/usr/local/bin/weave", "--json"}, &printVS); err != nil {
		t.Fatalf("RunMCP print vscode: %v", err)
	}
	var prVS mcpPrintResult
	if err := json.Unmarshal(printVS.Bytes(), &prVS); err != nil {
		t.Fatalf("invalid print vscode JSON: %v", err)
	}
	if !prVS.HasLiveToken || prVS.RootKey != "servers" || !strings.Contains(prVS.Snippet, `"servers"`) ||
		strings.Contains(prVS.Snippet, `"-read-only"`) || !strings.Contains(prVS.Snippet, `"-allow-images"`) ||
		prVS.TokenPreview == token || prVS.TokenWarning == "" {
		t.Fatalf("unexpected vscode print result: %+v", prVS)
	}

	// 4. weave mcp uninstall for JSON (vscode servers) and Codex TOML.
	vscodeCfg := filepath.Join(tmp, "vscode.json")
	if err := os.WriteFile(vscodeCfg, []byte(`{"servers":{"weave":{"command":"weave"},"other":{"command":"other"}}}`+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	var unDry bytes.Buffer
	if err := RunMCP(ctx, "0.10.0", []string{"uninstall", "--client", "vscode", "--config", vscodeCfg, "--dry-run", "--json"}, &unDry); err != nil {
		t.Fatalf("uninstall dry-run: %v", err)
	}
	var unDryRes mcpUninstallResult
	if err := json.Unmarshal(unDry.Bytes(), &unDryRes); err != nil || !unDryRes.Removed || !unDryRes.DryRun || strings.Contains(unDryRes.Preview, `"weave"`) {
		t.Fatalf("unexpected uninstall dry-run: %+v (%v)", unDryRes, err)
	}
	var unOut bytes.Buffer
	if err := RunMCP(ctx, "0.10.0", []string{"uninstall", "--client", "vscode", "--config", vscodeCfg, "--json"}, &unOut); err != nil {
		t.Fatalf("uninstall vscode: %v", err)
	}
	var unRes mcpUninstallResult
	if err := json.Unmarshal(unOut.Bytes(), &unRes); err != nil || !unRes.Removed || unRes.BackupPath == "" {
		t.Fatalf("unexpected uninstall result: %+v (%v)", unRes, err)
	}
	afterVS, _ := os.ReadFile(vscodeCfg)
	if strings.Contains(string(afterVS), `"weave"`) || !strings.Contains(string(afterVS), `"other"`) {
		t.Fatalf("vscode uninstall corrupted config: %s", string(afterVS))
	}
	if runtime.GOOS != "windows" {
		if st, err := os.Stat(unRes.BackupPath); err != nil || st.Mode().Perm() != 0600 {
			t.Fatalf("uninstall backup mode = %o, want 0600 (%v)", st.Mode().Perm(), err)
		}
	}
	// Grant must remain intact after uninstall.
	if _, found, err := runtimeinfo.ReadGrant(runtimeDir); err != nil || !found {
		t.Fatalf("uninstall must leave agent-grant.json intact: found=%v err=%v", found, err)
	}
	// Second uninstall is a clean no-op.
	var unSecond bytes.Buffer
	if err := RunMCP(ctx, "0.10.0", []string{"uninstall", "--client", "vscode", "--config", vscodeCfg, "--json"}, &unSecond); err != nil {
		t.Fatalf("second uninstall: %v", err)
	}
	var unSecondRes mcpUninstallResult
	if err := json.Unmarshal(unSecond.Bytes(), &unSecondRes); err != nil || unSecondRes.Removed {
		t.Fatalf("expected removed=false on second uninstall: %+v (%v)", unSecondRes, err)
	}

	codexCfg := filepath.Join(tmp, "config.toml")
	codexInitial := "model = \"gpt-5\"\n\n[mcp_servers.github]\ncommand = \"npx\"\n\n[mcp_servers.weave]\ncommand = \"weave\"\n\n[mcp_servers.weave.env]\nWEAVE_AGENT_TOKEN = \"secret\"\n\n[profiles.fast]\nreasoning = \"low\"\n"
	if err := os.WriteFile(codexCfg, []byte(codexInitial), 0600); err != nil {
		t.Fatal(err)
	}
	var unCodex bytes.Buffer
	if err := RunMCP(ctx, "0.10.0", []string{"uninstall", "--client", "codex", "--config", codexCfg, "--json"}, &unCodex); err != nil {
		t.Fatalf("uninstall codex: %v", err)
	}
	afterCodex, _ := os.ReadFile(codexCfg)
	if strings.Contains(string(afterCodex), "mcp_servers.weave") || strings.Contains(string(afterCodex), "secret") ||
		!strings.Contains(string(afterCodex), "mcp_servers.github") || !strings.Contains(string(afterCodex), "[profiles.fast]") {
		t.Fatalf("codex uninstall corrupted config:\n%s", string(afterCodex))
	}

	// 5. weave mcp doctor: healthy pass, version-mismatch warn, perm warn, and 401 fail (redacted token).
	var capStatusCode = http.StatusOK
	var capStdVer = agentcontract.StandardVersion
	var capSchemaVer = agentcontract.SchemaVersion
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/health":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"ok":true}`))
		case "/api/agent/v1/capabilities":
			if capStatusCode != http.StatusOK {
				apiErr := agentcontract.NewAPIError(agentcontract.ErrUnauthorized, "bad token "+token, nil)
				w.WriteHeader(capStatusCode)
				_ = json.NewEncoder(w).Encode(apiErr)
				return
			}
			_ = json.NewEncoder(w).Encode(capabilitiesResponse{
				ProtocolVersion: agentcontract.HTTPProtocolVersion,
				StandardVersion: capStdVer,
				SchemaVersion:   capSchemaVer,
				AllowWrite:      true,
				AllowImages:     true,
				ProjectIDs:      []int64{1},
				FTS5:            true,
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer mock.Close()
	parsed, _ := url.Parse(mock.URL)
	port, _ := strconv.Atoi(parsed.Port())
	if _, err := runtimeinfo.WriteRuntime(runtimeDir, runtimeinfo.RuntimeInfo{
		PID: os.Getpid(), Port: port, ProtocolVersion: runtimeinfo.ProtocolVersion, StartedAt: time.Now().UTC().Format(time.RFC3339),
	}); err != nil {
		t.Fatal(err)
	}

	var docOut bytes.Buffer
	if err := RunMCP(ctx, "0.10.0", []string{"doctor", "--runtime-dir", runtimeDir, "--json"}, &docOut); err != nil {
		t.Fatalf("RunMCP doctor: %v", err)
	}
	if strings.Contains(docOut.String(), token) {
		t.Fatal("mcp doctor JSON must not leak full token")
	}
	var docReport mcpDoctorReport
	if err := json.Unmarshal(docOut.Bytes(), &docReport); err != nil || !docReport.OK {
		t.Fatalf("expected doctor OK=true: %+v (%v)", docReport, err)
	}

	// Human output must also redact token.
	var docHuman bytes.Buffer
	if err := RunMCP(ctx, "0.10.0", []string{"doctor", "--runtime-dir", runtimeDir}, &docHuman); err != nil {
		t.Fatalf("RunMCP doctor human: %v", err)
	}
	if strings.Contains(docHuman.String(), token) || !strings.Contains(docHuman.String(), "capabilities") {
		t.Fatalf("unexpected doctor human output:\n%s", docHuman.String())
	}

	// Trigger permission warn & schema version mismatch warn.
	if runtime.GOOS != "windows" {
		if err := os.Chmod(grantPath, 0644); err != nil {
			t.Fatal(err)
		}
	}
	capSchemaVer = 12
	warnReport, err := collectMCPDoctor(ctx, mcpDoctorOptions{RuntimeDir: runtimeDir})
	if err != nil || !warnReport.OK || warnReport.Status != "warn" {
		t.Fatalf("expected doctor status=warn (OK=true), got %+v (%v)", warnReport, err)
	}
	capSchemaVer = agentcontract.SchemaVersion

	// Trigger 401 failure with token echo -> must fail and redact token.
	capStatusCode = http.StatusUnauthorized
	failReport, err := collectMCPDoctor(ctx, mcpDoctorOptions{RuntimeDir: runtimeDir})
	if err != nil || failReport.OK || failReport.Status != "fail" {
		t.Fatalf("expected doctor status=fail (OK=false), got %+v (%v)", failReport, err)
	}
	failJSON, _ := json.Marshal(failReport)
	if strings.Contains(string(failJSON), token) {
		t.Fatal("mcp doctor leaked raw token inside capability error detail")
	}
}

