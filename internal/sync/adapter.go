package sync

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
)

// ErrNotFound is returned by FileAdapter.ReadFile when a target path does not exist.
var ErrNotFound = os.ErrNotExist

// FileAdapter is the minimal 4-method storage contract for serverless sync
// backends (local sync folders, WebDAV, S3, and encrypted wrappers).
type FileAdapter interface {
	ReadFile(ctx context.Context, relPath string) ([]byte, error)
	WriteFile(ctx context.Context, relPath string, data []byte) error
	DeleteFile(ctx context.Context, relPath string) error
	EnsureDir(ctx context.Context, relPath string) error
}

// cleanRelativePath normalizes and validates a relative sync path, rejecting
// directory traversal, absolute paths, and control characters.
func cleanRelativePath(relPath string) (string, error) {
	if relPath == "" {
		return "", errors.New("empty sync path")
	}
	if strings.ContainsAny(relPath, "\\\x00\r\n") {
		return "", fmt.Errorf("invalid sync path %q", relPath)
	}
	if strings.HasPrefix(relPath, "/") {
		return "", fmt.Errorf("sync path must be relative: %q", relPath)
	}
	cleaned := path.Clean(relPath)
	if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, "../") || strings.HasPrefix(cleaned, "/") {
		return "", fmt.Errorf("sync path escapes root: %q", relPath)
	}
	return cleaned, nil
}

// LocalDirAdapter stores sync artifacts inside a local folder such as an
// iCloud Drive, Syncthing, or Dropbox directory.
type LocalDirAdapter struct {
	root string
}

// NewLocalDirAdapter creates a LocalDirAdapter rooted at dir.
func NewLocalDirAdapter(dir string) (*LocalDirAdapter, error) {
	trimmed := strings.TrimSpace(dir)
	if trimmed == "" {
		return nil, errors.New("local sync directory is required")
	}
	abs, err := filepath.Abs(trimmed)
	if err != nil {
		return nil, err
	}
	return &LocalDirAdapter{root: abs}, nil
}

func (a *LocalDirAdapter) resolve(relPath string) (string, error) {
	cleaned, err := cleanRelativePath(relPath)
	if err != nil {
		return "", err
	}
	target := filepath.Join(a.root, filepath.FromSlash(cleaned))
	rel, err := filepath.Rel(a.root, target)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("path escapes sync root: %q", relPath)
	}
	return target, nil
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

// EnsureDir creates relPath (or the adapter root when relPath is "" or ".").
func (a *LocalDirAdapter) EnsureDir(ctx context.Context, relPath string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if relPath == "" || relPath == "." {
		return ensurePrivateDir(a.root)
	}
	target, err := a.resolve(relPath)
	if err != nil {
		return err
	}
	return ensurePrivateDir(target)
}

// ReadFile reads relPath from the local sync folder.
func (a *LocalDirAdapter) ReadFile(ctx context.Context, relPath string) ([]byte, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	target, err := a.resolve(relPath)
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(target)
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNotFound
	}
	return data, err
}

// WriteFile writes relPath atomically via an O_EXCL temporary file and rename.
func (a *LocalDirAdapter) WriteFile(ctx context.Context, relPath string, data []byte) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	target, err := a.resolve(relPath)
	if err != nil {
		return err
	}
	dir := filepath.Dir(target)
	if err := ensurePrivateDir(dir); err != nil {
		return err
	}
	var suffix [6]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return err
	}
	tmp := filepath.Join(dir, "."+filepath.Base(target)+"."+hex.EncodeToString(suffix[:])+".tmp")
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, writeErr := f.Write(data)
	closeErr := f.Close()
	if writeErr != nil || closeErr != nil {
		_ = os.Remove(tmp)
		if writeErr != nil {
			return writeErr
		}
		return closeErr
	}
	if runtime.GOOS != "windows" {
		if err := os.Chmod(tmp, 0600); err != nil {
			_ = os.Remove(tmp)
			return err
		}
	}
	if err := os.Rename(tmp, target); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

// DeleteFile removes relPath if present.
func (a *LocalDirAdapter) DeleteFile(ctx context.Context, relPath string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	target, err := a.resolve(relPath)
	if err != nil {
		return err
	}
	err = os.Remove(target)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}
