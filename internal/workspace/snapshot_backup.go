package workspace

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const (
	defaultSnapshotRetention = 10
	maxSnapshotRetention     = 100
	snapshotFilePrefix       = "weave-snapshot-"
	snapshotFileSuffix       = ".parallel"
)

type LocalSnapshotInfo struct {
	Name      string `json:"name"`
	SizeBytes int64  `json:"sizeBytes"`
	CreatedAt string `json:"createdAt"`
}

type LocalSnapshotResult struct {
	Snapshot LocalSnapshotInfo `json:"snapshot"`
	Retained int               `json:"retained"`
	Pruned   int               `json:"pruned"`
	Revision int64             `json:"revision"`
}

// SnapshotDirectory returns the workspace-local snapshot folder next to the DB file.
func (s *Store) SnapshotDirectory() (string, error) {
	if s.isMem || s.dbPath == "" {
		return "", InvalidInput("内存工作区不支持本地快照文件。")
	}
	return filepath.Join(filepath.Dir(s.dbPath), "snapshots"), nil
}

// CreateLocalSnapshot safely exports a standalone .parallel backup using O_CREATE|O_EXCL
// and 0600 permissions inside the workspace's snapshots directory, then prunes old files
// beyond retain (default 10).
func (s *Store) CreateLocalSnapshot(ctx context.Context, retain int) (LocalSnapshotResult, error) {
	if retain == 0 {
		retain = defaultSnapshotRetention
	}
	if retain < 1 || retain > maxSnapshotRetention {
		return LocalSnapshotResult{}, InvalidInput("本地快照保留数量须在 1 到 100 之间。")
	}
	dir, err := s.SnapshotDirectory()
	if err != nil {
		return LocalSnapshotResult{}, err
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return LocalSnapshotResult{}, err
	}

	now := time.Now().UTC()
	var suffix [4]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return LocalSnapshotResult{}, err
	}
	filename := fmt.Sprintf("%s%s-%s%s", snapshotFilePrefix, now.Format("20060102T150405.000000000Z"), hex.EncodeToString(suffix[:]), snapshotFileSuffix)
	targetPath := filepath.Join(dir, filename)

	// Reserve the destination atomically without overwriting any existing file.
	file, err := os.OpenFile(targetPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return LocalSnapshotResult{}, err
	}
	if err := file.Close(); err != nil {
		_ = os.Remove(targetPath)
		return LocalSnapshotResult{}, err
	}

	if err := s.SaveBackup(ctx, targetPath); err != nil {
		_ = os.Remove(targetPath)
		return LocalSnapshotResult{}, err
	}
	if err := os.Chmod(targetPath, 0600); err != nil {
		_ = os.Remove(targetPath)
		return LocalSnapshotResult{}, err
	}

	stat, err := os.Stat(targetPath)
	if err != nil {
		return LocalSnapshotResult{}, err
	}

	var revision int64
	if err := s.reader().QueryRowContext(ctx, "SELECT revision FROM workspace_meta").Scan(&revision); err != nil {
		return LocalSnapshotResult{}, err
	}

	retained, pruned, err := pruneLocalSnapshots(dir, retain, filename)
	if err != nil {
		return LocalSnapshotResult{}, err
	}

	return LocalSnapshotResult{
		Snapshot: LocalSnapshotInfo{
			Name:      filename,
			SizeBytes: stat.Size(),
			CreatedAt: now.Format(time.RFC3339),
		},
		Retained: retained,
		Pruned:   pruned,
		Revision: revision,
	}, nil
}

// ListLocalSnapshots lists snapshot backups in the workspace's snapshots directory, newest first.
func (s *Store) ListLocalSnapshots(ctx context.Context) ([]LocalSnapshotInfo, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	dir, err := s.SnapshotDirectory()
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return []LocalSnapshotInfo{}, nil
	}
	if err != nil {
		return nil, err
	}
	list := make([]LocalSnapshotInfo, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || !isLocalSnapshotFile(entry.Name()) {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		list = append(list, LocalSnapshotInfo{
			Name:      entry.Name(),
			SizeBytes: info.Size(),
			CreatedAt: info.ModTime().UTC().Format(time.RFC3339),
		})
	}
	sort.Slice(list, func(i, j int) bool {
		return list[i].Name > list[j].Name
	})
	return list, nil
}

func isLocalSnapshotFile(name string) bool {
	return strings.HasPrefix(name, snapshotFilePrefix) && strings.HasSuffix(name, snapshotFileSuffix)
}

func pruneLocalSnapshots(dir string, retain int, keepName string) (retained, pruned int, err error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0, 0, err
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() && isLocalSnapshotFile(entry.Name()) {
			names = append(names, entry.Name())
		}
	}
	// Keep the newly created snapshot pinned first, then sort remaining newest-first.
	sort.Slice(names, func(i, j int) bool {
		if names[i] == keepName {
			return true
		}
		if names[j] == keepName {
			return false
		}
		return names[i] > names[j]
	})
	if len(names) <= retain {
		return len(names), 0, nil
	}
	for _, stale := range names[retain:] {
		if rmErr := os.Remove(filepath.Join(dir, stale)); rmErr != nil && !errors.Is(rmErr, os.ErrNotExist) {
			return retain, pruned, rmErr
		}
		pruned++
	}
	return retain, pruned, nil
}
