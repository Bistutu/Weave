package httpapi

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"testing/iotest"
	"time"

	"parallel/internal/workspace"
)

func TestBackupDownloadAndImportRoutes(t *testing.T) {
	transfers := t.TempDir()
	t.Setenv("TMPDIR", transfers)
	h := handler(t)
	const origin = "http://127.0.0.1:47631"
	call := func(method, path, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		w := request(h, method, path, origin, body)
		if w.Code != status {
			t.Fatalf("%s %s: %d want %d: %s", method, path, w.Code, status, w.Body.String())
		}
		return w
	}
	call("POST", "/api/projects", `{"name":"备份项目","color":"blue"}`, http.StatusCreated)
	call("POST", "/api/tasks", `{"projectId":1,"status":"todo","titles":["任务"]}`, http.StatusCreated)
	if w := request(h, "POST", "/api/backup", "", ""); w.Code != http.StatusForbidden {
		t.Fatalf("unexpected cross-origin response: %d", w.Code)
	}
	var ready struct {
		URL string `json:"url"`
	}
	save := func() *httptest.ResponseRecorder {
		w := call("POST", "/api/backup", "", http.StatusCreated)
		if err := json.Unmarshal(w.Body.Bytes(), &ready); err != nil || !strings.HasPrefix(ready.URL, "/api/backup/") {
			t.Fatalf("bad download receipt: %v %+v", err, ready)
		}
		return call("GET", ready.URL, "", http.StatusOK)
	}
	first := save()
	oldURL := ready.URL
	second := save()
	call("GET", oldURL, "", http.StatusNotFound)
	if !strings.HasSuffix(second.Header().Get("Content-Disposition"), `.parallel"`) ||
		second.Header().Get("Content-Type") != "application/octet-stream" ||
		!workspace.HasBackupHeader(second.Body.Bytes()) {
		t.Fatalf("invalid attachment: %+v", second.Header())
	}
	head := call("HEAD", ready.URL, "", http.StatusOK)
	if head.Body.Len() != 0 || head.Header().Get("Content-Length") != second.Header().Get("Content-Length") {
		t.Fatalf("invalid backup HEAD response: %d %+v", head.Body.Len(), head.Header())
	}
	if !bytes.Equal(first.Body.Bytes(), second.Body.Bytes()) {
		t.Fatal("two saved backups of the same revision have different bytes")
	}
	upload := func(data io.Reader, status int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest("POST", origin+"/api/backup/import", data)
		r.Header.Set("Content-Type", "application/octet-stream")
		r.Header.Set("Origin", origin)
		r.Header.Set(UISessionHeader, testUISession.requestKey)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("upload: %d want %d: %s", w.Code, status, w.Body.String())
		}
		return w
	}
	call("POST", "/api/backup/import", "{}", http.StatusUnsupportedMediaType)
	upload(strings.NewReader("old JSON or invalid data"), http.StatusUnprocessableEntity)
	before := call("GET", "/api/workspace", "", http.StatusOK).Body.Bytes()
	cut := second.Body.Bytes()[:workspace.BackupHeaderSize+16]
	interrupted := upload(io.MultiReader(bytes.NewReader(cut), iotest.ErrReader(io.ErrUnexpectedEOF)), http.StatusBadRequest)
	if !strings.Contains(interrupted.Body.String(), "备份文件传输未完成") {
		t.Fatalf("incorrect interrupted upload message: %s", interrupted.Body.String())
	}
	if after := call("GET", "/api/workspace", "", http.StatusOK).Body.Bytes(); !bytes.Equal(after, before) {
		t.Fatal("interrupted transfer changed the workspace")
	}
	if files, err := filepath.Glob(filepath.Join(transfers, "parallel-restore-*.parallel")); err != nil || len(files) != 0 {
		t.Fatalf("temporary files left after interruption: %v %v", files, err)
	}
	receipt := upload(bytes.NewReader(second.Body.Bytes()), http.StatusCreated)
	var imported workspace.BackupImport
	if err := json.Unmarshal(receipt.Body.Bytes(), &imported); err != nil ||
		imported != (workspace.BackupImport{Revision: 3, Projects: 1, Tasks: 1}) {
		t.Fatalf("bad import receipt: %+v %v", imported, err)
	}
	h.Close()
	call("GET", ready.URL, "", http.StatusNotFound)
}

type pendingUpload struct {
	started chan struct{}
	release chan struct{}
}

func (upload pendingUpload) Read([]byte) (int, error) {
	close(upload.started)
	<-upload.release
	return 0, io.EOF
}

func TestBackupOperationsSerializeAndCanRetry(t *testing.T) {
	const origin = "http://127.0.0.1:47631"
	h := handler(t)
	pending := pendingUpload{started: make(chan struct{}), release: make(chan struct{})}
	released := false
	defer func() {
		if !released {
			close(pending.release)
		}
	}()
	completed := make(chan int, 1)
	go func() {
		upload := httptest.NewRequest("POST", origin+"/api/backup/import", pending)
		upload.Header.Set("Origin", origin)
		upload.Header.Set(UISessionHeader, testUISession.requestKey)
		upload.Header.Set("Content-Type", "application/octet-stream")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, upload)
		completed <- w.Code
	}()
	select {
	case <-pending.started:
	case <-time.After(2 * time.Second):
		t.Fatal("upload did not reach the request body")
	}
	if w := request(h, "POST", "/api/backup", origin, ""); w.Code != http.StatusConflict {
		t.Fatalf("concurrent backup request: %d", w.Code)
	}
	close(pending.release)
	released = true
	select {
	case status := <-completed:
		if status != http.StatusUnprocessableEntity {
			t.Fatalf("interrupted upload response: %d", status)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("upload did not finish after closing the request body")
	}
	if w := request(h, "POST", "/api/backup", origin, ""); w.Code != http.StatusCreated {
		t.Fatalf("backup retry: %d %s", w.Code, w.Body.String())
	}
}

func TestBackupImportReceiptRoutesKeepOneCopyPerRequest(t *testing.T) {
	h := handler(t)
	const origin = "http://127.0.0.1:47631"
	const path = "/api/backup/import/11111111-2222-4444-8888-111111111111"
	if response := request(h, "POST", "/api/projects", origin, `{"name":"验收项目","color":"blue"}`); response.Code != 201 {
		t.Fatalf("could not create source project: %s", response.Body.String())
	}
	save := func() []byte {
		t.Helper()
		w := request(h, "POST", "/api/backup", origin, "")
		var ready struct{ URL string }
		if err := json.Unmarshal(w.Body.Bytes(), &ready); err != nil || w.Code != 201 {
			t.Fatalf("could not prepare backup: %d %v", w.Code, err)
		}
		w = request(h, "GET", ready.URL, "", "")
		if w.Code != 200 {
			t.Fatalf("could not read backup: %d", w.Code)
		}
		return w.Body.Bytes()
	}
	post := func(path string, data []byte, status int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest("POST", origin+path, bytes.NewReader(data))
		r.Header.Set("Origin", origin)
		r.Header.Set(UISessionHeader, testUISession.requestKey)
		r.Header.Set("Content-Type", "application/octet-stream")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("import %s: %d want %d: %s", path, w.Code, status, w.Body.String())
		}
		return w
	}
	backup := save()
	post("/api/backup/import/invalid-id", backup, http.StatusUnprocessableEntity)
	if missing := request(h, "GET", path, "", ""); missing.Code != 204 || missing.Body.Len() != 0 {
		t.Fatalf("missing import receipt: %d %s", missing.Code, missing.Body.String())
	}
	receipt := post(path, backup, http.StatusCreated).Body.Bytes()
	if got := request(h, "GET", path, "", ""); got.Code != 200 || !bytes.Equal(got.Body.Bytes(), receipt) {
		t.Fatalf("stored import receipt: %d %s", got.Code, got.Body.String())
	}
	if got := post(path, backup, http.StatusCreated); !bytes.Equal(got.Body.Bytes(), receipt) {
		t.Fatalf("replay changed import receipt: %s", got.Body.String())
	}
	conflict := post(path, save(), http.StatusConflict)
	if !strings.Contains(conflict.Body.String(), "backup_import_conflict") {
		t.Fatalf("incorrect conflict response: %s", conflict.Body.String())
	}
	var snapshot workspace.Snapshot
	w := request(h, "GET", "/api/workspace", "", "")
	if err := json.Unmarshal(w.Body.Bytes(), &snapshot); err != nil || snapshot.Revision != 2 || len(snapshot.Projects) != 2 {
		t.Fatalf("unexpected state after retry: %+v %v", snapshot, err)
	}
}
