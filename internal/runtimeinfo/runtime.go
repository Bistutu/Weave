// Package runtimeinfo manages local-only 0600 runtime port discovery and
// opt-in persisted MCP grant files outside of workspace.db.
package runtimeinfo

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const (
	RuntimeFileName = "runtime.json"
	GrantFileName   = "agent-grant.json"
	ProtocolVersion = "2"
	RuntimeDirEnv   = "WEAVE_RUNTIME_DIR"
)

type RuntimeInfo struct {
	PID             int    `json:"pid"`
	Port            int    `json:"port"`
	ProtocolVersion string `json:"protocolVersion"`
	StartedAt       string `json:"startedAt"`
}

type PersistedGrant struct {
	Enabled     bool    `json:"enabled"`
	ProjectID   int64   `json:"projectId,omitempty"`
	ProjectIDs  []int64 `json:"projectIds,omitempty"`
	AllowWrite  bool    `json:"allowWrite,omitempty"`
	AllowImages bool    `json:"allowImages,omitempty"`
	Token       string  `json:"token,omitempty"`
	UpdatedAt   string  `json:"updatedAt,omitempty"`
}

// RuntimeDirForDB returns a dedicated 0700 directory beside the database file,
// or "" for in-memory workspaces.
func RuntimeDirForDB(dbPath string) string {
	trimmed := strings.TrimSpace(dbPath)
	if trimmed == "" || trimmed == ":memory:" || strings.HasPrefix(trimmed, "file::memory:") {
		return ""
	}
	dir := filepath.Dir(trimmed)
	if strings.EqualFold(filepath.Base(trimmed), "demo-v2.db") {
		return filepath.Join(dir, "runtime-demo")
	}
	return filepath.Join(dir, "runtime")
}

// DefaultRuntimeDir resolves the runtime discovery directory from WEAVE_RUNTIME_DIR
// or the platform's user config directory for the chosen profile.
func DefaultRuntimeDir(demo, preview bool) (string, error) {
	if override := strings.TrimSpace(os.Getenv(RuntimeDirEnv)); override != "" {
		return override, nil
	}
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	switch {
	case preview:
		return filepath.Join(base, "Weave Preview", "runtime"), nil
	case demo:
		return filepath.Join(base, "Parallel", "runtime-demo"), nil
	default:
		return filepath.Join(base, "Parallel", "runtime"), nil
	}
}

func ensurePrivateDir(dir string) error {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	if runtime.GOOS != "windows" {
		if err := os.Chmod(dir, 0700); err != nil {
			return err
		}
	}
	return nil
}

func writePrivateJSON(dir, filename string, value any) (string, error) {
	if dir == "" {
		return "", errors.New("runtime directory is not configured")
	}
	if err := ensurePrivateDir(dir); err != nil {
		return "", err
	}
	encoded, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return "", err
	}
	encoded = append(encoded, '\n')

	var suffix [6]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return "", err
	}
	tmpPath := filepath.Join(dir, "."+filename+"."+hex.EncodeToString(suffix[:])+".tmp")
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return "", err
	}
	_, writeErr := f.Write(encoded)
	closeErr := f.Close()
	if writeErr != nil || closeErr != nil {
		_ = os.Remove(tmpPath)
		if writeErr != nil {
			return "", writeErr
		}
		return "", closeErr
	}
	if runtime.GOOS != "windows" {
		if err := os.Chmod(tmpPath, 0600); err != nil {
			_ = os.Remove(tmpPath)
			return "", err
		}
	}
	target := filepath.Join(dir, filename)
	if err := os.Rename(tmpPath, target); err != nil {
		_ = os.Remove(tmpPath)
		return "", err
	}
	return target, nil
}

func WriteRuntime(dir string, info RuntimeInfo) (string, error) {
	if info.ProtocolVersion == "" {
		info.ProtocolVersion = ProtocolVersion
	}
	return writePrivateJSON(dir, RuntimeFileName, info)
}

func ReadRuntime(dir string) (RuntimeInfo, error) {
	if dir == "" {
		return RuntimeInfo{}, os.ErrNotExist
	}
	raw, err := os.ReadFile(filepath.Join(dir, RuntimeFileName))
	if err != nil {
		return RuntimeInfo{}, err
	}
	var info RuntimeInfo
	if err := json.Unmarshal(raw, &info); err != nil {
		return RuntimeInfo{}, err
	}
	if info.Port < 1 || info.Port > 65535 {
		return RuntimeInfo{}, errors.New("invalid runtime port")
	}
	return info, nil
}

func RemoveRuntime(path string, pid, port int) {
	if path == "" {
		return
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var current RuntimeInfo
	if json.Unmarshal(raw, &current) == nil && (current.PID != pid || current.Port != port) {
		return
	}
	_ = os.Remove(path)
}

func WriteGrant(dir string, grant PersistedGrant) (string, error) {
	return writePrivateJSON(dir, GrantFileName, grant)
}

func ReadGrant(dir string) (PersistedGrant, bool, error) {
	if dir == "" {
		return PersistedGrant{}, false, nil
	}
	raw, err := os.ReadFile(filepath.Join(dir, GrantFileName))
	if errors.Is(err, os.ErrNotExist) {
		return PersistedGrant{}, false, nil
	}
	if err != nil {
		return PersistedGrant{}, false, err
	}
	var grant PersistedGrant
	if err := json.Unmarshal(raw, &grant); err != nil {
		return PersistedGrant{}, false, err
	}
	return grant, true, nil
}

func RemoveGrant(dir string) error {
	if dir == "" {
		return nil
	}
	err := os.Remove(filepath.Join(dir, GrantFileName))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}
