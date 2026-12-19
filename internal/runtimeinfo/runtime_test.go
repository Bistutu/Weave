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
