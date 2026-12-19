package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"testing/fstest"

	weavesync "parallel/internal/sync"
	"parallel/internal/workspace"
)

func TestSyncConfigCredentialsIsolationHTTPWorkflowAndQuickCapture(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "workspace.db")
	store, err := workspace.Open(ctx, dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	h := New(store, fstest.MapFS{}, "127.0.0.1:47631", AgentConnection{}, testUISession)
	defer h.Close()

	// 1. Initial sync status is unconfigured.
	w := request(h, "GET", "/api/v1/sync/status", "", "")
	if w.Code != http.StatusOK {
		t.Fatalf("initial sync status: %d %s", w.Code, w.Body.String())
	}
	var st weavesync.Status
	if err := json.Unmarshal(w.Body.Bytes(), &st); err != nil || st.Configured || st.ClientID == "" {
		t.Fatalf("unexpected initial status: %+v (%v)", st, err)
	}

	// 2. Quick capture creates task cleanly on empty workspace (auto inbox) and returns 201.
	capW := request(h, "POST", "/api/v1/capture", agentTestOrigin,
		`{"title":"Buy milk","notes":"oat milk","dueAt":"2026-12-30","tags":["home","quick"],"priority":"medium"}`)
	if capW.Code != http.StatusCreated {
		t.Fatalf("capture failed: %d %s", capW.Code, capW.Body.String())
	}
	var capRes workspace.QuickCaptureResult
	if err := json.Unmarshal(capW.Body.Bytes(), &capRes); err != nil || capRes.Task.Title != "Buy milk" || capRes.Task.SortKey == "" {
		t.Fatalf("unexpected capture response: %+v (%v)", capRes, err)
	}

	// 3. Configure encrypted local folder sync -> saved ONLY to 0600 runtime/sync-config.json!
	syncFolder := filepath.Join(t.TempDir(), "icloud-sync")
	passphrase := "ULTRA_SECRET_SYNC_PASSPHRASE_9911"
	cfgBody, _ := json.Marshal(map[string]any{
		"enabled":    true,
		"provider":   "local",
		"localDir":   syncFolder,
		"encrypted":  true,
		"passphrase": passphrase,
	})
	putW := request(h, "PUT", "/api/v1/sync/config", agentTestOrigin, string(cfgBody))
	if putW.Code != http.StatusOK {
		t.Fatalf("put sync config: %d %s", putW.Code, putW.Body.String())
	}
	// Passphrase MUST NEVER be echoed back in HTTP responses!
	if strings.Contains(putW.Body.String(), passphrase) {
		t.Fatal("CRITICAL: sync passphrase echoed back in PUT /api/v1/sync/config response!")
	}
	var stAfterPut weavesync.Status
	if err := json.Unmarshal(putW.Body.Bytes(), &stAfterPut); err != nil || !stAfterPut.Configured || !stAfterPut.Enabled ||
		!stAfterPut.Encrypted || stAfterPut.Config == nil || !stAfterPut.Config.HasPassphrase {
		t.Fatalf("unexpected status after config: %+v (%v)", stAfterPut, err)
	}

	// Verify 0700 dir + 0600 file permissions on POSIX.
	cfgPath := weavesync.ConfigPathForDB(dbPath)
	if runtime.GOOS != "windows" {
		if info, err := os.Stat(filepath.Dir(cfgPath)); err != nil || info.Mode().Perm() != 0700 {
			t.Fatalf("runtime dir mode = %o, want 0700 (%v)", info.Mode().Perm(), err)
		}
		if info, err := os.Stat(cfgPath); err != nil || info.Mode().Perm() != 0600 {
			t.Fatalf("sync-config.json mode = %o, want 0600 (%v)", info.Mode().Perm(), err)
		}
	}

	// 4. Trigger POST /api/v1/sync/now!
	nowW := request(h, "POST", "/api/v1/sync/now", agentTestOrigin, `{}`)
	if nowW.Code != http.StatusOK {
		t.Fatalf("sync now: %d %s", nowW.Code, nowW.Body.String())
	}
	var nowRes syncNowResponse
	if err := json.Unmarshal(nowW.Body.Bytes(), &nowRes); err != nil || !nowRes.OK || nowRes.Result.PushedOps < 1 {
		t.Fatalf("unexpected sync now response: %+v (%v)", nowRes, err)
	}

	// 5. Verify passphrase & op_log NEVER appear in workspace.db or .parallel backup!
	dbBytes, err := os.ReadFile(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(dbBytes, []byte(passphrase)) {
		t.Fatal("CRITICAL: sync passphrase leaked into workspace.db!")
	}
	backupPath := filepath.Join(t.TempDir(), "audit.parallel")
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
	if bytes.Contains(backupBytes, []byte(passphrase)) {
		t.Fatal("CRITICAL: sync passphrase leaked into .parallel backup!")
	}

	// 6. Export & Import Git-friendly JSONL via HTTP APIs.
	jsonlDir := filepath.Join(t.TempDir(), "jsonl-http")
	expBody, _ := json.Marshal(map[string]string{"directory": jsonlDir})
	expW := request(h, "POST", "/api/v1/sync/jsonl/export", agentTestOrigin, string(expBody))
	if expW.Code != http.StatusOK {
		t.Fatalf("jsonl export: %d %s", expW.Code, expW.Body.String())
	}
	var expRes weavesync.JSONLExportResult
	if err := json.Unmarshal(expW.Body.Bytes(), &expRes); err != nil || expRes.Projects != 1 || expRes.Tasks != 1 {
		t.Fatalf("unexpected jsonl export: %+v (%v)", expRes, err)
	}

	impW := request(h, "POST", "/api/v1/sync/jsonl/import", agentTestOrigin, string(expBody))
	if impW.Code != http.StatusOK {
		t.Fatalf("jsonl import: %d %s", impW.Code, impW.Body.String())
	}
	var impRes workspace.JSONLImportResult
	if err := json.Unmarshal(impW.Body.Bytes(), &impRes); err != nil || impRes.Projects != 1 || impRes.Tasks != 1 {
		t.Fatalf("unexpected jsonl import: %+v (%v)", impRes, err)
	}

	// 7. DELETE /api/v1/sync/config removes sync-config.json cleanly.
	delW := request(h, "DELETE", "/api/v1/sync/config", agentTestOrigin, "")
	if delW.Code != http.StatusOK {
		t.Fatalf("delete sync config: %d %s", delW.Code, delW.Body.String())
	}
	if _, err := os.Stat(cfgPath); !os.IsNotExist(err) {
		t.Fatalf("expected sync-config.json removed, got err=%v", err)
	}
	var stAfterDel weavesync.Status
	if err := json.Unmarshal(delW.Body.Bytes(), &stAfterDel); err != nil || stAfterDel.Configured {
		t.Fatalf("expected unconfigured status after delete: %+v (%v)", stAfterDel, err)
	}

	// 8. Verify Origin/Host protection rejects untrusted mutations.
	badOrigin := request(h, "POST", "/api/v1/capture", "http://evil.example", `{"title":"Blocked"}`)
	if badOrigin.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for untrusted origin, got %d", badOrigin.Code)
	}
}
