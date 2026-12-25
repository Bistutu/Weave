package runtimeinfo

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestRuntimeAndGrantPrivatePermissionsAndLifecycle(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "runtime")

	info := RuntimeInfo{
		PID:             12345,
		Port:            47633,
		ProtocolVersion: ProtocolVersion,
		StartedAt:       "2026-12-19T14:00:00Z",
	}
	rtPath, err := WriteRuntime(dir, info)
	if err != nil {
		t.Fatalf("WriteRuntime: %v", err)
	}
	if runtime.GOOS != "windows" {
		dirStat, err := os.Stat(dir)
		if err != nil || dirStat.Mode().Perm() != 0700 {
			t.Fatalf("runtime dir mode = %o, want 0700 (%v)", dirStat.Mode().Perm(), err)
		}
		fileStat, err := os.Stat(rtPath)
		if err != nil || fileStat.Mode().Perm() != 0600 {
			t.Fatalf("runtime.json mode = %o, want 0600 (%v)", fileStat.Mode().Perm(), err)
		}
	}
	got, err := ReadRuntime(dir)
	if err != nil || got != info {
		t.Fatalf("ReadRuntime = %+v (%v), want %+v", got, err, info)
	}

	// Removing with mismatched PID/port must NOT clobber the current runtime file.
	RemoveRuntime(rtPath, 99999, 47633)
	if _, err := os.Stat(rtPath); err != nil {
		t.Fatalf("mismatched RemoveRuntime deleted live file: %v", err)
	}
	RemoveRuntime(rtPath, 12345, 47633)
	if _, err := os.Stat(rtPath); !os.IsNotExist(err) {
		t.Fatalf("matching RemoveRuntime left file behind: %v", err)
	}

	// Persisted grant file lifecycle & permissions.
	grant := PersistedGrant{
		Enabled:     true,
		ProjectID:   1,
		ProjectIDs:  []int64{1, 2},
		AllowWrite:  true,
		AllowImages: true,
		Token:       "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		UpdatedAt:   "2026-12-19T14:00:00Z",
	}
	grantPath, err := WriteGrant(dir, grant)
	if err != nil {
		t.Fatalf("WriteGrant: %v", err)
	}
	if runtime.GOOS != "windows" {
		fileStat, err := os.Stat(grantPath)
		if err != nil || fileStat.Mode().Perm() != 0600 {
			t.Fatalf("agent-grant.json mode = %o, want 0600 (%v)", fileStat.Mode().Perm(), err)
		}
	}
	loaded, found, err := ReadGrant(dir)
	if err != nil || !found || loaded.Token != grant.Token || len(loaded.ProjectIDs) != 2 || !loaded.AllowImages {
		t.Fatalf("ReadGrant = %+v found=%v err=%v", loaded, found, err)
	}
	if err := RemoveGrant(dir); err != nil {
		t.Fatalf("RemoveGrant: %v", err)
	}
	if _, found, err := ReadGrant(dir); err != nil || found {
		t.Fatalf("ReadGrant after remove: found=%v err=%v", found, err)
	}
}

func TestRuntimeAndGrantNegativePathsAndDirResolution(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "runtime-neg")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}

	// Corrupt runtime.json rejected.
	if err := os.WriteFile(filepath.Join(dir, RuntimeFileName), []byte("{corrupt"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadRuntime(dir); err == nil {
		t.Fatal("expected error reading corrupt runtime.json")
	}

	// Invalid ports (0, -1, 65536) rejected.
	for _, raw := range []string{`{"pid":1,"port":0}`, `{"pid":1,"port":-5}`, `{"pid":1,"port":65536}`} {
		if err := os.WriteFile(filepath.Join(dir, RuntimeFileName), []byte(raw), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := ReadRuntime(dir); err == nil {
			t.Fatalf("expected invalid port error for %s", raw)
		}
	}

	// Corrupt agent-grant.json rejected.
	if err := os.WriteFile(filepath.Join(dir, GrantFileName), []byte("not-json"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := ReadGrant(dir); err == nil {
		t.Fatal("expected error reading corrupt agent-grant.json")
	}

	// Empty directory guards.
	if _, err := ReadRuntime(""); !os.IsNotExist(err) {
		t.Fatalf("ReadRuntime empty dir: got %v, want ErrNotExist", err)
	}
	if _, err := WriteRuntime("", RuntimeInfo{Port: 1234}); err == nil {
		t.Fatal("expected error writing runtime to empty dir")
	}
	if _, found, err := ReadGrant(""); err != nil || found {
		t.Fatalf("ReadGrant empty dir: found=%v err=%v", found, err)
	}
	if err := RemoveGrant(""); err != nil {
		t.Fatalf("RemoveGrant empty dir: %v", err)
	}
	RemoveRuntime("", 1, 1) // no-op must not panic

	// RuntimeDirForDB resolution.
	if got := RuntimeDirForDB(":memory:"); got != "" {
		t.Fatalf("RuntimeDirForDB(:memory:) = %q, want empty", got)
	}
	if got := RuntimeDirForDB("file::memory:?cache=shared"); got != "" {
		t.Fatalf("RuntimeDirForDB(file::memory:) = %q, want empty", got)
	}
	if got := RuntimeDirForDB("/tmp/weave/demo-v2.db"); got != filepath.Join("/tmp/weave", "runtime-demo") {
		t.Fatalf("RuntimeDirForDB(demo) = %q", got)
	}
	if got := RuntimeDirForDB("/tmp/weave/workspace.db"); got != filepath.Join("/tmp/weave", "runtime") {
		t.Fatalf("RuntimeDirForDB(main) = %q", got)
	}

	// WEAVE_RUNTIME_DIR override.
	customDir := filepath.Join(t.TempDir(), "override-rt")
	t.Setenv(RuntimeDirEnv, customDir)
	if got, err := DefaultRuntimeDir(false, false); err != nil || got != customDir {
		t.Fatalf("DefaultRuntimeDir override = %q (%v), want %q", got, err, customDir)
	}
}
