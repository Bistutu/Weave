package workspace

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"sync"
	"testing"
	"time"
)

func TestFTS5HybridSearchShortCJKAndLongQueries(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "fts5.db")
	s, err := Open(ctx, dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	// Verify runtime FTS5 detection matches SQLite compile option.
	var compileFTS5 int
	if err := s.db.QueryRowContext(ctx, "SELECT sqlite_compileoption_used('ENABLE_FTS5')").Scan(&compileFTS5); err != nil {
		t.Fatal(err)
	}
	if s.FTS5Enabled() != (compileFTS5 == 1) {
		t.Fatalf("FTS5Enabled()=%v disagrees with ENABLE_FTS5=%d", s.FTS5Enabled(), compileFTS5)
	}
	if s.FTS5Enabled() {
		var ftsExists bool
		if err := s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='tasks_fts')").Scan(&ftsExists); err != nil || !ftsExists {
			t.Fatalf("expected tasks_fts virtual table when FTS5 enabled: exists=%v err=%v", ftsExists, err)
		}
	}

	p := project(t, s, "FTS5 Project")
	ch1, err := s.CreateTasks(ctx, TaskBatch{
		Titles: []string{"配置同步策略"},
		TaskFields: TaskFields{
			ProjectID: p.ID,
			Status:    "doing",
			Owner:     "Alice",
			Notes:     "确保多端配置同步无冲突，验证 SQLite WAL 吞吐。",
			Tags:      []string{"release", "sync-core"},
			Links:     []TaskLink{{URL: "https://docs.example.com/wal-guide", Label: "WAL 架构文档"}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	ch2, err := s.CreateTasks(ctx, TaskBatch{
		Titles: []string{"0.9.0 版本发布验收"},
		TaskFields: TaskFields{
			ProjectID: p.ID,
			Status:    "review",
			Owner:     "张伟",
			Notes:     "核对发布说明、全角 ＡＰＩ 文档以及签名证书。",
			Tags:      []string{"ship"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	t1, t2 := ch1.Tasks[0], ch2.Tasks[0]

	// 1. Short CJK (< 3 runes): MUST hit cleanly via normalized LIKE/instr even when FTS5 trigram is enabled.
	for _, tc := range []struct {
		query  string
		wantID int64
	}{
		{"同步", t1.ID},
		{"发布", t2.ID},
		{"配置", t1.ID},
		{"张伟", t2.ID},
	} {
		res, err := s.Search(ctx, tc.query, 0)
		if err != nil || len(res.Matches) != 1 || res.Matches[0].ID != tc.wantID {
			t.Fatalf("short CJK search %q: got %+v (err=%v), want task %d", tc.query, res, err, tc.wantID)
		}
	}

	// 2. Long (>= 3 runes) CJK & ASCII: routes through FTS5 trigram when enabled, fallback when not.
	for _, tc := range []struct {
		query     string
		wantID    int64
		wantField string
	}{
		{"配置同步", t1.ID, "title"},
		{"版本发布验收", t2.ID, "title"},
		{"sync-core", t1.ID, "tags"},
		{"wal-guide", t1.ID, "link"},
		{"架构文档", t1.ID, "link"},
		{"api", t2.ID, "notes"}, // full-width ＡＰＩ guard!
	} {
		res, err := s.Search(ctx, tc.query, 0)
		if err != nil || len(res.Matches) != 1 || res.Matches[0].ID != tc.wantID {
			t.Fatalf("long search %q: got %+v (err=%v), want task %d", tc.query, res, err, tc.wantID)
		}
		foundField := false
		for _, f := range res.Matches[0].MatchedIn {
			if f == tc.wantField {
				foundField = true
			}
		}
		if !foundField {
			t.Fatalf("search %q matchedIn=%v missing %q", tc.query, res.Matches[0].MatchedIn, tc.wantField)
		}
	}

	// 3. Mixed short CJK + long ASCII query (hybrid AND).
	mixed, err := s.Search(ctx, "同步 wal-guide", 0)
	if err != nil || len(mixed.Matches) != 1 || mixed.Matches[0].ID != t1.ID {
		t.Fatalf("hybrid mixed search failed: %+v (%v)", mixed, err)
	}

	// 4. FTS5 triggers keep index updated after title/notes edit & delete.
	edited, err := s.EditTask(ctx, t1.ID, TaskEdit{
		Title:   "全新标题",
		Version: t1.Version,
		TaskFields: TaskFields{
			ProjectID: p.ID,
			Status:    "doing",
			Owner:     "Alice",
			Notes:     "替换后的全新检索关键词 FTS5UpdatedNeedle",
			Tags:      []string{"updated-tag"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if oldHit, err := s.Search(ctx, "配置同步", 0); err != nil || len(oldHit.Matches) != 0 {
		t.Fatalf("stale FTS5 hit after update: %+v (%v)", oldHit, err)
	}
	if newHit, err := s.Search(ctx, "fts5updatedneedle", 0); err != nil || len(newHit.Matches) != 1 || newHit.Matches[0].ID != t1.ID {
		t.Fatalf("missing FTS5 hit after update: %+v (%v)", newHit, err)
	}

	if _, err := s.DeleteTask(ctx, t1.ID, TaskArchiveRequest{Version: edited.Tasks[0].Version}); err != nil {
		t.Fatal(err)
	}
	if deletedHit, err := s.Search(ctx, "fts5updatedneedle", 0); err != nil || len(deletedHit.Matches) != 0 {
		t.Fatalf("stale FTS5 hit after delete: %+v (%v)", deletedHit, err)
	}
}

func TestWALConcurrentReadsCleanCloseAndReadOnlyReopen(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "wal-pool.db")
	s, err := Open(ctx, dbPath)
	if err != nil {
		t.Fatal(err)
	}

	// Verify WAL journal mode is active.
	var journalMode string
	if err := s.db.QueryRowContext(ctx, "PRAGMA journal_mode").Scan(&journalMode); err != nil || journalMode != "wal" {
		s.Close()
		t.Fatalf("expected WAL journal_mode, got %q (%v)", journalMode, err)
	}

	p := project(t, s, "Concurrent")
	batch(t, s, p, []string{"Seed A", "Seed B"})

	// Run concurrent reads on readDB alongside writes on writeDB under -race.
	var wg sync.WaitGroup
	errCh := make(chan error, 64)
	for r := 0; r < 4; r++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 15; i++ {
				if _, err := s.Snapshot(ctx, false); err != nil {
					errCh <- fmt.Errorf("snapshot: %w", err)
					return
				}
				if _, err := s.Search(ctx, "Seed", p.ID); err != nil {
					errCh <- fmt.Errorf("search: %w", err)
					return
				}
				if _, err := s.FilterTasks(ctx, "status != done", p.ID, time.Time{}); err != nil {
					errCh <- fmt.Errorf("filter: %w", err)
					return
				}
			}
		}()
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; i < 10; i++ {
			if _, err := s.CreateTasks(ctx, TaskBatch{
				Titles:     []string{fmt.Sprintf("Concurrent task %d", i)},
				TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"},
			}); err != nil {
				errCh <- fmt.Errorf("create: %w", err)
				return
			}
		}
	}()
	wg.Wait()
	close(errCh)
	for err := range errCh {
		s.Close()
		t.Fatal(err)
	}

	// Close runs PRAGMA wal_checkpoint(TRUNCATE).
	if err := s.Close(); err != nil {
		t.Fatalf("store close: %v", err)
	}
	if walInfo, err := os.Stat(dbPath + "-wal"); err == nil && walInfo.Size() != 0 {
		t.Fatalf("expected truncated/removed WAL after close, got %d bytes", walInfo.Size())
	}

	// Reopen directly with ?mode=ro and ?mode=ro&immutable=1 (like verify-desktop.py).
	for _, query := range []string{"mode=ro", "mode=ro&immutable=1"} {
		uri := sqliteURI(filepath.ToSlash(dbPath))
		uri.RawQuery = query
		ro, err := sql.Open("sqlite3", uri.String())
		if err != nil {
			t.Fatalf("open %s: %v", query, err)
		}
		var count int
		err = ro.QueryRowContext(ctx, "SELECT count(*) FROM tasks").Scan(&count)
		ro.Close()
		if err != nil || count != 12 {
			t.Fatalf("read-only %s query: count=%d err=%v", query, count, err)
		}
	}
}

func TestMemoryStoreFallback(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, ":memory:")
	if err != nil {
		t.Fatalf("open :memory:: %v", err)
	}
	defer s.Close()

	p := project(t, s, "InMemory")
	ch := batch(t, s, p, []string{"内存同步任务"})
	if len(ch.Tasks) != 1 {
		t.Fatalf("expected 1 task, got %+v", ch)
	}
	res, err := s.Search(ctx, "同步", 0)
	if err != nil || len(res.Matches) != 1 {
		t.Fatalf("memory search failed: %+v (%v)", res, err)
	}
	if _, err := s.CreateLocalSnapshot(ctx, 5); !errors.As(err, new(InvalidInput)) {
		t.Fatalf("expected InvalidInput for memory local snapshot, got %v", err)
	}
}

func TestBackupZeroShadowTablesAndLegacyV5Import(t *testing.T) {
	ctx := context.Background()
	source, _ := setup(t)
	archived := true
	pCh, err := source.SaveProject(ctx, 0, ProjectInput{Name: "P1 Backup", Color: "violet", Archived: &archived})
	if err != nil {
		t.Fatal(err)
	}
	p := pCh.Projects[0]
	_, err = source.CreateTasks(ctx, TaskBatch{
		Titles: []string{"Backup task with metadata"},
		TaskFields: TaskFields{
			ProjectID:      p.ID,
			Status:         "todo",
			Priority:       "high",
			Markers:        []string{"🚀"},
			Owner:          "dev",
			Notes:          "full backup metadata",
			Tags:           []string{"v10", "backup"},
			Links:          []TaskLink{{URL: "https://example.com/a", Label: "A"}, {URL: "https://example.com/b", Label: "B"}},
			DueAt:          "2026-12-28T12:00:00Z",
			DeferUntil:     "2026-12-21T08:00:00Z",
			RecurrenceRule: "monthly",
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	// Export v6 .parallel backup and inspect sqlite_schema for zero FTS5/shadow/trigger leakage.
	v6Path := saveTestBackup(t, source)
	inspect, err := sql.Open("sqlite3", v6Path)
	if err != nil {
		t.Fatal(err)
	}
	var leaked int
	if err := inspect.QueryRowContext(ctx, `SELECT count(*) FROM sqlite_schema
		WHERE name LIKE 'tasks_fts%' OR type = 'trigger'`).Scan(&leaked); err != nil {
		inspect.Close()
		t.Fatal(err)
	}
	var version int
	if err := inspect.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		inspect.Close()
		t.Fatal(err)
	}
	inspect.Close()
	if leaked != 0 || version != backupSchemaVersion {
		t.Fatalf("backup leakage or wrong version: leaked=%d version=%d", leaked, version)
	}

	// Import v6 backup into a fresh store and verify all v10 metadata round-trips losslessly.
	dest, _ := setup(t)
	imported, err := dest.ImportBackup(ctx, v6Path)
	if err != nil || imported.Projects != 1 || imported.Tasks != 1 {
		t.Fatalf("v6 import failed: %+v (%v)", imported, err)
	}
	snap, err := dest.Snapshot(ctx, true)
	if err != nil || len(snap.Projects) != 1 || len(snap.Tasks) != 1 {
		t.Fatalf("dest snapshot: %+v (%v)", snap, err)
	}
	if !snap.Projects[0].Archived {
		t.Fatalf("expected archived=true preserved on v6 import")
	}
	gotTask := snap.Tasks[0]
	if !reflect.DeepEqual(gotTask.Tags, []string{"v10", "backup"}) || len(gotTask.Links) != 2 ||
		gotTask.DueAt != "2026-12-28T12:00:00Z" || gotTask.DeferUntil != "2026-12-21T08:00:00Z" ||
		gotTask.RecurrenceRule != "monthly" {
		t.Fatalf("v10 metadata lost on v6 import: %+v", gotTask)
	}

	// Build a genuine legacy v5 .parallel backup (no v10 columns, no saved_views, user_version = 5)
	// and verify lossless import into v10 Store!
	v5Path := filepath.Join(t.TempDir(), "legacy-v5.parallel")
	v5DB, err := sql.Open("sqlite3", v5Path)
	if err != nil {
		t.Fatal(err)
	}
	v5DDL := schema + outlineSchema + imageSchema + projectOrderSchema + taskMarksSchema +
		fmt.Sprintf("PRAGMA user_version = %d; PRAGMA application_id = %d;", backupSchemaV5, backupApplicationID)
	if _, err := v5DB.ExecContext(ctx, v5DDL); err != nil {
		v5DB.Close()
		t.Fatal(err)
	}
	if _, err := v5DB.ExecContext(ctx, `
		INSERT INTO projects(name, color, position) VALUES ('Legacy V5 Project', 'amber', 1);
		INSERT INTO tasks(project_id, title, status, priority, markers, owner, notes, link, parent_id, position)
		VALUES (1, 'Legacy V5 Task', 'review', 'urgent', '["🔥"]', 'alice', 'v5 note', 'https://example.com/v5', NULL, 1048576);
	`); err != nil {
		v5DB.Close()
		t.Fatal(err)
	}
	if err := v5DB.Close(); err != nil {
		t.Fatal(err)
	}

	v5Dest, _ := setup(t)
	v5Imp, err := v5Dest.ImportBackup(ctx, v5Path)
	if err != nil || v5Imp.Projects != 1 || v5Imp.Tasks != 1 {
		t.Fatalf("legacy v5 import failed: %+v (%v)", v5Imp, err)
	}
	v5Snap, err := v5Dest.Snapshot(ctx, true)
	if err != nil || len(v5Snap.Tasks) != 1 {
		t.Fatalf("v5 dest snapshot: %+v (%v)", v5Snap, err)
	}
	if v5Snap.Tasks[0].Title != "Legacy V5 Task" || v5Snap.Tasks[0].Priority != "urgent" ||
		v5Snap.Tasks[0].Link != "https://example.com/v5" || !reflect.DeepEqual(v5Snap.Tasks[0].Markers, []string{"🔥"}) {
		t.Fatalf("legacy v5 task fields lost: %+v", v5Snap.Tasks[0])
	}
}

func TestLocalSafeSnapshotsPermissionsAndRetentionPruning(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "Snapshots")
	batch(t, s, p, []string{"Snapshot task"})

	dir, err := s.SnapshotDirectory()
	if err != nil {
		t.Fatal(err)
	}

	// Create 5 snapshots with retain=3 -> must prune down to 3 files with 0600 permissions.
	var last LocalSnapshotResult
	for i := 0; i < 5; i++ {
		res, err := s.CreateLocalSnapshot(ctx, 3)
		if err != nil {
			t.Fatalf("snapshot %d: %v", i, err)
		}
		last = res
		path := filepath.Join(dir, res.Snapshot.Name)
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if runtime.GOOS != "windows" && info.Mode().Perm() != 0600 {
			t.Fatalf("expected 0600 permissions, got %o", info.Mode().Perm())
		}
		header, err := os.ReadFile(path)
		if err != nil || !HasBackupHeader(header) {
			t.Fatalf("snapshot missing valid .parallel header: %v", err)
		}
	}
	if last.Retained != 3 || last.Pruned != 1 {
		t.Fatalf("expected retained=3 pruned=1 on 5th snapshot, got %+v", last)
	}
	list, err := s.ListLocalSnapshots(ctx)
	if err != nil || len(list) != 3 {
		t.Fatalf("expected 3 listed snapshots, got %d (%v)", len(list), err)
	}
}
