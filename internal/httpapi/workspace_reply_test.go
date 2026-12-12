package httpapi

import (
	"context"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"parallel/internal/workspace"
)

func TestWorkspaceReplyReflectsWritesFromAnotherConnection(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "workspace.db")
	reader, err := workspace.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { reader.Close() })
	writer, err := workspace.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { writer.Close() })
	h := New(reader, fstest.MapFS{}, "127.0.0.1:47631", AgentConnection{}, testUISession)
	t.Cleanup(h.Close)

	const endpoint = "/api/workspace"
	original := request(h, "GET", endpoint, "", "")
	if original.Code != http.StatusOK || !strings.Contains(original.Body.String(), `"revision":0`) {
		t.Fatalf("initial workspace: %d %s", original.Code, original.Body.String())
	}
	repeat := request(h, "GET", endpoint, "", "")
	if repeat.Code != http.StatusOK || repeat.Body.String() != original.Body.String() ||
		repeat.Header().Get("Content-Type") != "application/json; charset=utf-8" ||
		repeat.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("repeated workspace: %d %v %s", repeat.Code, repeat.Header(), repeat.Body.String())
	}

	if _, err := writer.SaveProject(ctx, 0, workspace.ProjectInput{Name: "跨窗口编辑", Color: "blue"}); err != nil {
		t.Fatal(err)
	}
	// A caller with the latest revision skips the body even if the server still holds the previous one.
	current := request(h, "GET", endpoint+"?knownRevision=1", "", "")
	if current.Code != http.StatusNoContent || current.Body.Len() != 0 {
		t.Fatalf("known workspace: %d %s", current.Code, current.Body.String())
	}
	fresh := request(h, "GET", endpoint+"?knownRevision=0", "", "")
	if fresh.Code != http.StatusOK || !strings.Contains(fresh.Body.String(), `"revision":1`) ||
		!strings.Contains(fresh.Body.String(), `"name":"跨窗口编辑"`) {
		t.Fatalf("workspace after peer commit: %d %s", fresh.Code, fresh.Body.String())
	}
	repeat = request(h, "GET", endpoint, "", "")
	if repeat.Code != http.StatusOK || repeat.Body.String() != fresh.Body.String() {
		t.Fatalf("repeated workspace after peer commit: %d %s", repeat.Code, repeat.Body.String())
	}
	if err := reader.Close(); err != nil {
		t.Fatal(err)
	}
	unavailable := request(h, "GET", endpoint, "", "")
	if unavailable.Code != http.StatusInternalServerError {
		t.Fatalf("database error after a successful read: %d %s", unavailable.Code, unavailable.Body.String())
	}
}

func TestWorkspaceReplyKeepsOnlyABoundedLatestBody(t *testing.T) {
	var route routes
	original := &workspaceReply{revision: 1, body: []byte("original")}
	route.rememberWorkspaceReply(original)
	if got := route.cachedWorkspace.Load(); got != original {
		t.Fatalf("cached reply = %+v", got)
	}
	route.rememberWorkspaceReply(&workspaceReply{revision: 2, body: make([]byte, maxWorkspaceReplyBytes+1)})
	oversized := route.cachedWorkspace.Load()
	if oversized.revision != 2 || oversized.body != nil {
		t.Fatalf("oversized revision = %d, held bytes = %d", oversized.revision, len(oversized.body))
	}
	route.rememberWorkspaceReply(original)
	if got := route.cachedWorkspace.Load(); got != oversized {
		t.Fatalf("older response replaced revision %d with %d", oversized.revision, got.revision)
	}
	fresh := &workspaceReply{revision: 3, body: []byte("fresh")}
	route.rememberWorkspaceReply(fresh)
	if got := route.cachedWorkspace.Load(); got != fresh {
		t.Fatalf("cached revision = %d, want %d", got.revision, fresh.revision)
	}
}
