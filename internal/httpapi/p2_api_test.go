package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"parallel/internal/runtimeinfo"
	"parallel/internal/workspace"
)

func TestPersistentMCPGrantRotationRevocationClientConfigAndZeroDBTokens(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "workspace.db")
	store, err := workspace.Open(ctx, dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	conn := AgentConnection{Name: "weave", Command: "/usr/local/bin/weave", Args: []string{"agent"}}
	h := New(store, fstest.MapFS{}, "127.0.0.1:47631", conn, testUISession)
	defer h.Close()

	p1 := agentTestProject(t, h, "Alpha")
	p2 := agentTestProject(t, h, "Beta")

	// Enable persistent grant for both projects with write + images.
	w := request(h, "PUT", "/api/agent/v1/access", agentTestOrigin,
		fmt.Sprintf(`{"enabled":true,"projectIds":[%d,%d],"allowWrite":true,"allowImages":true,"remember":true}`, p1, p2))
	if w.Code != http.StatusOK {
		t.Fatalf("enable persistent grant: %d %s", w.Code, w.Body.String())
	}
	var access agentAccess
	if err := json.Unmarshal(w.Body.Bytes(), &access); err != nil || !access.Remember || !access.AllowImages || len(access.ProjectIDs) != 2 {
		t.Fatalf("unexpected access: %+v (%v)", access, err)
	}

	// Verify agent-grant.json exists with 0600 permissions (POSIX) and token NEVER appears in workspace.db or .parallel backup!
	grantDir := runtimeinfo.RuntimeDirForDB(dbPath)
	grantPath := filepath.Join(grantDir, runtimeinfo.GrantFileName)
	if runtime.GOOS != "windows" {
		if st, err := os.Stat(grantDir); err != nil || st.Mode().Perm() != 0700 {
			t.Fatalf("grant dir mode = %o, want 0700 (%v)", st.Mode().Perm(), err)
		}
		if st, err := os.Stat(grantPath); err != nil || st.Mode().Perm() != 0600 {
			t.Fatalf("agent-grant.json mode = %o, want 0600 (%v)", st.Mode().Perm(), err)
		}
	}
	dbBytes, err := os.ReadFile(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(dbBytes, []byte(access.Token)) {
		t.Fatal("CRITICAL: MCP token leaked into workspace.db!")
	}
	backupPath := filepath.Join(t.TempDir(), "check.parallel")
	if err := os.WriteFile(backupPath, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := store.SaveBackup(ctx, backupPath); err != nil {
		t.Fatal(err)
	}
	backupBytes, err := os.ReadFile(backupPath)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(backupBytes, []byte(access.Token)) {
		t.Fatal("CRITICAL: MCP token leaked into .parallel backup!")
	}

	// Simulate restart: new Handler on the same Store loads the persisted grant automatically!
	h2 := New(store, fstest.MapFS{}, "127.0.0.1:47631", conn, testUISession)
	defer h2.Close()
	capsW := scopedRequest(h2, "GET", "/api/agent/v1/capabilities", "", access.Token)
	if capsW.Code != http.StatusOK || !strings.Contains(capsW.Body.String(), `"allowImages":true`) {
		t.Fatalf("persisted grant did not survive restart: %d %s", capsW.Code, capsW.Body.String())
	}

	// Client config snippets for claude, cursor, codex.
	for _, tc := range []struct {
		client string
		format string
		needle string
	}{
		{"claude", "json", `"mcpServers"`},
		{"cursor", "json", `"mcpServers"`},
		{"codex", "toml", `[mcp_servers.weave]`},
	} {
		cw := request(h2, "GET", "/api/agent/v1/client-config?client="+tc.client, "", "")
		if cw.Code != http.StatusOK {
			t.Fatalf("client-config %s: %d %s", tc.client, cw.Code, cw.Body.String())
		}
		var cfg agentClientConfigResponse
		if err := json.Unmarshal(cw.Body.Bytes(), &cfg); err != nil || cfg.Format != tc.format || !strings.Contains(cfg.Snippet, tc.needle) {
			t.Fatalf("client-config %s mismatch: %+v (%v)", tc.client, cfg, err)
		}
	}
	if bad := request(h2, "GET", "/api/agent/v1/client-config?client=unknown", "", ""); bad.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for unknown client, got %d", bad.Code)
	}

	// Instant rotate invalidates old token immediately and activates new token.
	rotW := request(h2, "POST", "/api/agent/v1/access/rotate", agentTestOrigin, "")
	if rotW.Code != http.StatusOK {
		t.Fatalf("rotate failed: %d %s", rotW.Code, rotW.Body.String())
	}
	var rotated agentAccess
	if err := json.Unmarshal(rotW.Body.Bytes(), &rotated); err != nil || rotated.Token == "" || rotated.Token == access.Token {
		t.Fatalf("rotate did not change token: %+v", rotated)
	}
	if oldCheck := scopedRequest(h2, "GET", "/api/agent/v1/projects", "", access.Token); oldCheck.Code != http.StatusUnauthorized {
		t.Fatalf("old token survived rotate: %d", oldCheck.Code)
	}
	if newCheck := scopedRequest(h2, "GET", "/api/agent/v1/projects", "", rotated.Token); newCheck.Code != http.StatusOK {
		t.Fatalf("new token rejected after rotate: %d %s", newCheck.Code, newCheck.Body.String())
	}

	// Instant revoke removes agent-grant.json and disables access.
	revW := request(h2, "POST", "/api/agent/v1/access/revoke", agentTestOrigin, "")
	if revW.Code != http.StatusOK {
		t.Fatalf("revoke failed: %d %s", revW.Code, revW.Body.String())
	}
	if _, err := os.Stat(grantPath); !os.IsNotExist(err) {
		t.Fatalf("agent-grant.json still exists after revoke: %v", err)
	}
	if afterRev := scopedRequest(h2, "GET", "/api/agent/v1/projects", "", rotated.Token); afterRev.Code != http.StatusForbidden {
		t.Fatalf("expected 403 after revoke, got %d", afterRev.Code)
	}
}

func TestMediaTierGatingAndHITLEndpointsAndProjectSnapshot(t *testing.T) {
	h := handler(t)
	pid := agentTestProject(t, h, "HITL Web")
	create := request(h, "POST", "/api/tasks", agentTestOrigin,
		fmt.Sprintf(`{"projectId":%d,"status":"todo","titles":["Task A","Task B"]}`, pid))
	var ch workspace.Change
	if err := json.Unmarshal(create.Body.Bytes(), &ch); err != nil || len(ch.Tasks) != 2 {
		t.Fatalf("create tasks: %d %s", create.Code, create.Body.String())
	}
	taskA, taskB := ch.Tasks[0], ch.Tasks[1]
	// Make Task B depend on Task A.
	editB := request(h, "PUT", fmt.Sprintf("/api/tasks/%d", taskB.ID), agentTestOrigin,
		fmt.Sprintf(`{"projectId":%d,"status":"todo","title":"Task B","owner":"","notes":"","link":"","dependsOn":[%d],"version":%d}`, pid, taskA.ID, taskB.Version))
	if editB.Code != http.StatusOK {
		t.Fatalf("edit B: %d %s", editB.Code, editB.Body.String())
	}

	// Without allowImages, media endpoints MUST return 403.
	noImgToken := activateTestAgent(t, h, pid, true)
	if w := scopedRequest(h, "GET", fmt.Sprintf("/api/agent/v1/tasks/%d/images", taskA.ID), "", noImgToken); w.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when allowImages=false, got %d", w.Code)
	}

	// Enable allowImages -> attach & fetch image works.
	wGrant := request(h, "PUT", "/api/agent/v1/access", agentTestOrigin,
		fmt.Sprintf(`{"enabled":true,"projectId":%d,"allowWrite":true,"allowImages":true}`, pid))
	var access agentAccess
	_ = json.Unmarshal(wGrant.Body.Bytes(), &access)
	var pngBuf bytes.Buffer
	_ = png.Encode(&pngBuf, image.NewNRGBA(image.Rect(0, 0, 8, 8)))
	attachBody := fmt.Sprintf(`{"name":"bug.png","dataBase64":%q}`, base64.StdEncoding.EncodeToString(pngBuf.Bytes()))
	if aw := scopedRequest(h, "POST", fmt.Sprintf("/api/agent/v1/tasks/%d/images", taskA.ID), attachBody, access.Token); aw.Code != http.StatusCreated {
		t.Fatalf("attach image: %d %s", aw.Code, aw.Body.String())
	}
	if gw := scopedRequest(h, "GET", fmt.Sprintf("/api/agent/v1/tasks/%d/images", taskA.ID), "", access.Token); gw.Code != http.StatusOK || !strings.Contains(gw.Body.String(), "bug.png") {
		t.Fatalf("get images: %d %s", gw.Code, gw.Body.String())
	}

	// Claim & submit Task A for review.
	claimW := scopedRequest(h, "POST", fmt.Sprintf("/api/agent/v1/tasks/%d/claim", taskA.ID),
		fmt.Sprintf(`{"version":%d,"agentName":"claude-code","branch":"feat/x","ttlSeconds":300}`, taskA.Version), access.Token)
	if claimW.Code != http.StatusOK {
		t.Fatalf("claim: %d %s", claimW.Code, claimW.Body.String())
	}
	var claimed struct {
		Task workspace.Task
		Run  workspace.TaskRun
	}
	_ = json.Unmarshal(claimW.Body.Bytes(), &claimed)
	submitW := scopedRequest(h, "POST", fmt.Sprintf("/api/agent/v1/tasks/%d/submit-review", taskA.ID),
		fmt.Sprintf(`{"version":%d,"runId":%d,"commitSha":"999aaa","testSummary":"ok"}`, claimed.Task.Version, claimed.Run.ID), access.Token)
	if submitW.Code != http.StatusOK {
		t.Fatalf("submit-review: %d %s", submitW.Code, submitW.Body.String())
	}
	var submitted struct {
		Task workspace.Task
		Run  workspace.TaskRun
	}
	_ = json.Unmarshal(submitW.Body.Bytes(), &submitted)

	// Per-project snapshot exposes activeRun on Task A and supports knownRevision -> 204!
	psW := request(h, "GET", fmt.Sprintf("/api/v1/projects/%d/snapshot", pid), "", "")
	if psW.Code != http.StatusOK || !strings.Contains(psW.Body.String(), `"activeRun"`) {
		t.Fatalf("project snapshot: %d %s", psW.Code, psW.Body.String())
	}
	var ps workspace.ProjectSnapshot
	_ = json.Unmarshal(psW.Body.Bytes(), &ps)
	if notMod := request(h, "GET", fmt.Sprintf("/api/v1/projects/%d/snapshot?knownRevision=%d", pid, ps.Revision), "", ""); notMod.Code != http.StatusNoContent {
		t.Fatalf("expected 204 for knownRevision, got %d", notMod.Code)
	}

	// GET /api/v1/tasks/{id}/runs returns run history.
	runsW := request(h, "GET", fmt.Sprintf("/api/v1/tasks/%d/runs", taskA.ID), "", "")
	if runsW.Code != http.StatusOK || !strings.Contains(runsW.Body.String(), `"999aaa"`) {
		t.Fatalf("GET runs: %d %s", runsW.Code, runsW.Body.String())
	}

	// POST /api/v1/tasks/{id}/review approve marks done & unblocks Task B!
	revW := request(h, "POST", fmt.Sprintf("/api/v1/tasks/%d/review", taskA.ID), agentTestOrigin,
		fmt.Sprintf(`{"action":"approve","note":"Looks clean","version":%d}`, submitted.Task.Version))
	if revW.Code != http.StatusOK {
		t.Fatalf("review approve: %d %s", revW.Code, revW.Body.String())
	}
	var revRes workspace.ReviewDecisionResult
	_ = json.Unmarshal(revW.Body.Bytes(), &revRes)
	if len(revRes.UnblockedTaskIDs) != 1 || revRes.UnblockedTaskIDs[0] != taskB.ID {
		t.Fatalf("expected taskB unblocked: %+v", revRes)
	}
}

func TestSSERingBuffer256StepReplayAndOverflow(t *testing.T) {
	updates := workspaceUpdates{changed: make(chan struct{})}
	server := httptest.NewServer(http.HandlerFunc(updates.stream))
	defer server.Close()
	client := &http.Client{Timeout: 5 * time.Second}

	readEvents := func(query, lastEventID string, count int) ([]string, []string) {
		t.Helper()
		req, err := http.NewRequest("GET", server.URL+"/api/agent/v1/revisions"+query, nil)
		if err != nil {
			t.Fatal(err)
		}
		if lastEventID != "" {
			req.Header.Set("Last-Event-ID", lastEventID)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		reader := bufio.NewReader(resp.Body)
		ids := make([]string, 0, count)
		datas := make([]string, 0, count)
		for range count {
			var id, data string
			for {
				line, err := reader.ReadString('\n')
				if err != nil {
					t.Fatalf("reading event %d: %v", len(datas), err)
				}
				if line == "\n" {
					break
				}
				if v, ok := strings.CutPrefix(line, "id: "); ok {
					id = strings.TrimSuffix(v, "\n")
				} else if v, ok := strings.CutPrefix(line, "data: "); ok {
					data = strings.TrimSuffix(v, "\n")
				}
			}
			ids = append(ids, id)
			datas = append(datas, data)
		}
		return ids, datas
	}

	// Publish workspaceUpdateRingSize sequential deltas (rev 1..N).
	ringCap := int64(workspaceUpdateRingSize)
	for rev := int64(1); rev <= ringCap; rev++ {
		updates.publish(workspace.Change{
			Revision: rev,
			Tasks:    []workspace.Task{{ID: rev, Title: fmt.Sprintf("T%d", rev)}},
		})
	}

	// Replaying from sinceRevision=0 MUST deliver all deltas in exact ascending order!
	ids, datas := readEvents("?changes=1&sinceRevision=0", "", int(ringCap))
	for i := 0; i < int(ringCap); i++ {
		wantRev := int64(i + 1)
		if ids[i] != strconv.FormatInt(wantRev, 10) {
			t.Fatalf("event %d id = %q, want %d", i, ids[i], wantRev)
		}
		var notice workspaceChangeNotice
		if err := json.Unmarshal([]byte(datas[i]), &notice); err != nil || notice.Revision != wantRev || len(notice.Changes) != 1 || notice.Changes[0].Tasks[0].ID != wantRev {
			t.Fatalf("event %d payload = %s (%v)", i, datas[i], err)
		}
	}

	// Replaying via Last-Event-ID: ringCap-6 MUST deliver exact 6 tail deltas.
	tailStart := ringCap - 6
	tailIDs, _ := readEvents("?changes=1", strconv.FormatInt(tailStart, 10), 6)
	if tailIDs[0] != strconv.FormatInt(tailStart+1, 10) || tailIDs[5] != strconv.FormatInt(ringCap, 10) {
		t.Fatalf("Last-Event-ID replay = %v, want %d..%d", tailIDs, tailStart+1, ringCap)
	}

	// Publish 5 more deltas, evicting rev 1..5 from the ring.
	for rev := ringCap + 1; rev <= ringCap+5; rev++ {
		updates.publish(workspace.Change{
			Revision: rev,
			Tasks:    []workspace.Task{{ID: rev, Title: fmt.Sprintf("T%d", rev)}},
		})
	}

	// Last-Event-ID: 5 still gets all ringCap deltas (6..ringCap+5)!
	exactIDs, _ := readEvents("?changes=1", "5", int(ringCap))
	if exactIDs[0] != "6" || exactIDs[int(ringCap)-1] != strconv.FormatInt(ringCap+5, 10) {
		t.Fatalf("boundary replay = [%s..%s], want [6..%d]", exactIDs[0], exactIDs[int(ringCap)-1], ringCap+5)
	}

	// Last-Event-ID: 4 is evicted -> falls back to numeric revision ringCap+5 reload signal!
	ovIDs, ovData := readEvents("?changes=1", "4", 1)
	wantTop := strconv.FormatInt(ringCap+5, 10)
	if ovIDs[0] != wantTop || ovData[0] != wantTop {
		t.Fatalf("overflow fallback = id:%q data:%q, want %s", ovIDs[0], ovData[0], wantTop)
	}
}

func TestOpenFormatHTTPImportExportEndpoints(t *testing.T) {
	h := handler(t)

	// 1. Import Markdown via JSON body & export Markdown.
	mdBody := `{"content":"# HTTP Spec\n\n## [x] Design\n> Spec note\n\n### [ ] Subtask\n"}`
	mdImp := request(h, "POST", "/api/v1/import/markdown", agentTestOrigin, mdBody)
	if mdImp.Code != http.StatusCreated {
		t.Fatalf("import markdown: %d %s", mdImp.Code, mdImp.Body.String())
	}
	var res workspace.InteropImportResult
	if err := json.Unmarshal(mdImp.Body.Bytes(), &res); err != nil || res.TaskCount != 2 {
		t.Fatalf("markdown result: %+v (%v)", res, err)
	}
	mdExp := request(h, "GET", fmt.Sprintf("/api/v1/export/markdown?projectId=%d", res.Project.ID), "", "")
	if mdExp.Code != http.StatusOK || !strings.Contains(mdExp.Body.String(), "## [x] Design") {
		t.Fatalf("export markdown: %d %s", mdExp.Code, mdExp.Body.String())
	}

	// 2. Export XMind -> Import XMind via raw binary POST.
	xmExp := request(h, "GET", fmt.Sprintf("/api/v1/export/xmind?projectId=%d", res.Project.ID), "", "")
	if xmExp.Code != http.StatusOK || xmExp.Body.Len() == 0 {
		t.Fatalf("export xmind: %d", xmExp.Code)
	}
	xmReq := httptest.NewRequest("POST", "/api/v1/import/xmind", bytes.NewReader(xmExp.Body.Bytes()))
	xmReq.Host = "127.0.0.1:47631"
	xmReq.Header.Set("Origin", agentTestOrigin)
	xmReq.Header.Set("Content-Type", "application/vnd.xmind.workbook")
	xmReq.Header.Set(UISessionHeader, testUISession.requestKey)
	xmImp := httptest.NewRecorder()
	h.ServeHTTP(xmImp, xmReq)
	if xmImp.Code != http.StatusCreated {
		t.Fatalf("import xmind: %d %s", xmImp.Code, xmImp.Body.String())
	}

	// 3. Export OPML -> Import OPML.
	opmlExp := request(h, "GET", fmt.Sprintf("/api/v1/export/opml?projectId=%d", res.Project.ID), "", "")
	if opmlExp.Code != http.StatusOK || !strings.Contains(opmlExp.Body.String(), "<opml") {
		t.Fatalf("export opml: %d %s", opmlExp.Code, opmlExp.Body.String())
	}
	opmlReq := httptest.NewRequest("POST", "/api/v1/import/opml", bytes.NewReader(opmlExp.Body.Bytes()))
	opmlReq.Host = "127.0.0.1:47631"
	opmlReq.Header.Set("Origin", agentTestOrigin)
	opmlReq.Header.Set("Content-Type", "text/x-opml")
	opmlReq.Header.Set(UISessionHeader, testUISession.requestKey)
	opmlImp := httptest.NewRecorder()
	h.ServeHTTP(opmlImp, opmlReq)
	if opmlImp.Code != http.StatusCreated {
		t.Fatalf("import opml: %d %s", opmlImp.Code, opmlImp.Body.String())
	}

	// 4. Export Mermaid flowchart & mindmap -> Import Mermaid.
	for _, format := range []string{"mindmap", "flowchart"} {
		mmdExp := request(h, "GET", fmt.Sprintf("/api/v1/export/mermaid?projectId=%d&format=%s", res.Project.ID, format), "", "")
		if mmdExp.Code != http.StatusOK || !strings.Contains(mmdExp.Body.String(), format) {
			t.Fatalf("export mermaid %s: %d %s", format, mmdExp.Code, mmdExp.Body.String())
		}
		mmdReq := httptest.NewRequest("POST", "/api/v1/import/mermaid", bytes.NewReader(mmdExp.Body.Bytes()))
		mmdReq.Host = "127.0.0.1:47631"
		mmdReq.Header.Set("Origin", agentTestOrigin)
		mmdReq.Header.Set("Content-Type", "text/plain")
		mmdReq.Header.Set(UISessionHeader, testUISession.requestKey)
		mmdImp := httptest.NewRecorder()
		h.ServeHTTP(mmdImp, mmdReq)
		if mmdImp.Code != http.StatusCreated {
			t.Fatalf("import mermaid %s: %d %s", format, mmdImp.Code, mmdImp.Body.String())
		}
	}
}
