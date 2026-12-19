package workspace

import (
	"bytes"
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestFractionalIndexingBetweenAndNoCollisions(t *testing.T) {
	keys, err := GenerateNSortKeysBetween("", "", 5)
	if err != nil || len(keys) != 5 {
		t.Fatalf("GenerateNSortKeysBetween: %v (%v)", keys, err)
	}
	for i := range keys {
		if err := ValidateSortKey(keys[i]); err != nil {
			t.Fatalf("invalid key %q: %v", keys[i], err)
		}
		if i > 0 && keys[i-1] >= keys[i] {
			t.Fatalf("keys not strictly ascending: %v", keys)
		}
	}

	// Stress 250 consecutive insertions into the exact same gap between keys[0] and keys[1].
	left, right := keys[0], keys[1]
	seen := map[string]bool{left: true, right: true}
	for i := 0; i < 250; i++ {
		mid, err := GenerateSortKeyBetween(left, right)
		if err != nil {
			t.Fatalf("iter %d GenerateSortKeyBetween(%q, %q): %v", i, left, right, err)
		}
		if err := ValidateSortKey(mid); err != nil {
			t.Fatalf("iter %d invalid mid %q: %v", i, mid, err)
		}
		if !(left < mid && mid < right) {
			t.Fatalf("iter %d order broken: %q < %q < %q", i, left, mid, right)
		}
		if seen[mid] {
			t.Fatalf("iter %d duplicate key %q", i, mid)
		}
		seen[mid] = true
		if i%2 == 0 {
			left = mid
		} else {
			right = mid
		}
	}

	// Prepend before earliest key (including decrementing into 'Z..' / 'Y..').
	cur := keys[0]
	for i := 0; i < 100; i++ {
		prev, err := GenerateSortKeyBetween("", cur)
		if err != nil {
			t.Fatalf("prepend iter %d: %v", i, err)
		}
		if err := ValidateSortKey(prev); err != nil || !(prev < cur) {
			t.Fatalf("prepend iter %d invalid: %q vs %q (%v)", i, prev, cur, err)
		}
		cur = prev
	}

	// Reject malformed keys and inverted ranges.
	if _, err := GenerateSortKeyBetween("a2", "a1"); err == nil {
		t.Fatal("expected error for inverted range")
	}
	if err := ValidateSortKey("a00"); err == nil {
		t.Fatal("expected error for trailing zero")
	}
	if err := ValidateSortKey(""); err == nil {
		t.Fatal("expected error for empty sort key")
	}
}

func TestSingleDragReorderUpdatesOnlyOneRowSortKey(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "SortKey Project")
	created, err := s.CreateTasks(ctx, TaskBatch{
		Titles:     []string{"A", "B", "C", "D"},
		TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"},
	})
	if err != nil {
		t.Fatal(err)
	}
	a, b, c, d := created.Tasks[0], created.Tasks[1], created.Tasks[2], created.Tasks[3]
	if !(a.SortKey < b.SortKey && b.SortKey < c.SortKey && c.SortKey < d.SortKey) {
		t.Fatalf("initial sort keys not ascending: %q, %q, %q, %q", a.SortKey, b.SortKey, c.SortKey, d.SortKey)
	}

	// Move D between A and B -> ONLY D's sort_key changes; A, B, C keep identical sort_keys!
	moved, err := s.MoveTopic(ctx, d.ID, TopicMove{
		ProjectID: p.ID,
		Placement: Placement{ParentID: 0, BeforeID: b.ID},
		Version:   d.Version,
	})
	if err != nil {
		t.Fatal(err)
	}
	movedD := moved.Tasks[0]
	gotA, _ := s.Task(ctx, a.ID)
	gotB, _ := s.Task(ctx, b.ID)
	gotC, _ := s.Task(ctx, c.ID)
	if gotA.SortKey != a.SortKey || gotB.SortKey != b.SortKey || gotC.SortKey != c.SortKey {
		t.Fatalf("untouched siblings' sort_keys changed: A %q->%q, B %q->%q, C %q->%q",
			a.SortKey, gotA.SortKey, b.SortKey, gotB.SortKey, c.SortKey, gotC.SortKey)
	}
	if !(gotA.SortKey < movedD.SortKey && movedD.SortKey < gotB.SortKey && gotB.SortKey < gotC.SortKey) {
		t.Fatalf("moved sort_key out of order: A=%q D=%q B=%q C=%q", gotA.SortKey, movedD.SortKey, gotB.SortKey, gotC.SortKey)
	}
}

func TestSchemaV12MigrationIdempotentFromV11AndBackupV8Isolation(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "v11.db")

	// Build a pure v11 database (without sort_key, op_log, or sync_state).
	raw, err := sql.Open("sqlite3", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	v9DDL := schema + outlineSchema + imageSchema + creationReceiptSchema +
		backupReceiptSchema + agentAccessSchema + deletionArchive + taskVersionSchema +
		projectOrderSchema + projectArchiveSchema + taskMarksSchema + taskDeletionMarksSchema
	if _, err := raw.ExecContext(ctx, v9DDL); err != nil {
		raw.Close()
		t.Fatal(err)
	}
	tx, err := raw.BeginTx(ctx, nil)
	if err != nil {
		raw.Close()
		t.Fatal(err)
	}
	if err := migrateToV10(ctx, tx); err != nil {
		tx.Rollback()
		raw.Close()
		t.Fatal(err)
	}
	if err := migrateToV11(ctx, tx); err != nil {
		tx.Rollback()
		raw.Close()
		t.Fatal(err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO projects(name, color, position) VALUES ('V11 Project', 'blue', 1);
		INSERT INTO tasks(project_id, title, status, priority, markers, owner, notes, link, parent_id, position, created_at, updated_at)
		VALUES
			(1, 'First', 'todo', '', '', '', '', '', NULL, 1048576, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z'),
			(1, 'Second', 'doing', '', '', '', '', '', NULL, 2097152, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
		UPDATE workspace_meta SET revision = 1;
	`); err != nil {
		tx.Rollback()
		raw.Close()
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		raw.Close()
		t.Fatal(err)
	}
	if err := raw.Close(); err != nil {
		t.Fatal(err)
	}

	// Open with v12 Store -> migrates cleanly and backfills sort_key!
	s, err := Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("open v11 db: %v", err)
	}
	defer s.Close()

	var version int
	if err := s.db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil || version != currentSchemaVersion {
		t.Fatalf("expected schema version %d, got %d (%v)", currentSchemaVersion, version, err)
	}

	// Re-running migrateToV12 manually must be 100% idempotent.
	tx2, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := migrateToV12(ctx, tx2); err != nil {
		tx2.Rollback()
		t.Fatalf("second migrateToV12 failed: %v", err)
	}
	if err := tx2.Commit(); err != nil {
		t.Fatal(err)
	}

	snap, err := s.Snapshot(ctx, false)
	if err != nil || len(snap.Tasks) != 2 {
		t.Fatalf("snapshot: %+v (%v)", snap, err)
	}
	if snap.Tasks[0].SortKey == "" || snap.Tasks[1].SortKey == "" || !(snap.Tasks[0].SortKey < snap.Tasks[1].SortKey) {
		t.Fatalf("backfilled sort_keys invalid: %q vs %q", snap.Tasks[0].SortKey, snap.Tasks[1].SortKey)
	}

	// Populate op_log & sync_state, then verify .parallel v8 backup drops BOTH while preserving sort_key!
	if err := s.BootstrapOpLog(ctx); err != nil {
		t.Fatal(err)
	}
	if err := s.SetSyncState(ctx, "secret_canary", "NEVER_IN_BACKUP_TOKEN_XYZ"); err != nil {
		t.Fatal(err)
	}
	totalOps, _, err := s.CountOpLog(ctx)
	if err != nil || totalOps < 3 {
		t.Fatalf("expected populated op_log, got %d (%v)", totalOps, err)
	}

	backupPath := filepath.Join(t.TempDir(), "v8.parallel")
	if err := os.WriteFile(backupPath, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveBackup(ctx, backupPath); err != nil {
		t.Fatal(err)
	}

	rawBackup, err := os.ReadFile(backupPath)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(rawBackup, []byte("NEVER_IN_BACKUP_TOKEN_XYZ")) {
		t.Fatal("CRITICAL: sync_state leaked into .parallel backup!")
	}

	bdb, err := sql.Open("sqlite3", backupPath)
	if err != nil {
		t.Fatal(err)
	}
	defer bdb.Close()
	var bver, leaked int
	if err := bdb.QueryRowContext(ctx, "PRAGMA user_version").Scan(&bver); err != nil || bver != backupSchemaVersion {
		t.Fatalf("backup version = %d, want %d (%v)", bver, backupSchemaVersion, err)
	}
	if err := bdb.QueryRowContext(ctx, "SELECT count(*) FROM sqlite_schema WHERE name IN ('op_log', 'sync_state')").Scan(&leaked); err != nil || leaked != 0 {
		t.Fatalf("op_log or sync_state leaked into backup: count=%d (%v)", leaked, err)
	}
	var savedSK string
	if err := bdb.QueryRowContext(ctx, "SELECT sort_key FROM tasks WHERE id = 1").Scan(&savedSK); err != nil || savedSK != snap.Tasks[0].SortKey {
		t.Fatalf("backup did not preserve sort_key: got %q, want %q (%v)", savedSK, snap.Tasks[0].SortKey, err)
	}

	// Import v8 backup into fresh store -> preserves exact sort_keys!
	dest := backupStore(t)
	imp, err := dest.ImportBackup(ctx, backupPath)
	if err != nil || imp.Projects != 1 || imp.Tasks != 2 {
		t.Fatalf("import v8 backup: %+v (%v)", imp, err)
	}
	destSnap, err := dest.Snapshot(ctx, false)
	if err != nil || len(destSnap.Tasks) != 2 {
		t.Fatalf("dest snapshot: %+v (%v)", destSnap, err)
	}
	if destSnap.Tasks[0].SortKey != snap.Tasks[0].SortKey || destSnap.Tasks[1].SortKey != snap.Tasks[1].SortKey {
		t.Fatalf("v8 import lost sort_keys: got %q/%q want %q/%q",
			destSnap.Tasks[0].SortKey, destSnap.Tasks[1].SortKey, snap.Tasks[0].SortKey, snap.Tasks[1].SortKey)
	}

	// Legacy v7 backup (no sort_key column) must also import losslessly and backfill sort_keys!
	v7Path := filepath.Join(t.TempDir(), "legacy-v7.parallel")
	v7DB, err := sql.Open("sqlite3", v7Path)
	if err != nil {
		t.Fatal(err)
	}
	v7DDL := schema + outlineSchema + imageSchema + creationReceiptSchema +
		backupReceiptSchema + agentAccessSchema + deletionArchive + taskVersionSchema +
		projectOrderSchema + projectArchiveSchema + taskMarksSchema + taskDeletionMarksSchema
	if _, err := v7DB.ExecContext(ctx, v7DDL); err != nil {
		v7DB.Close()
		t.Fatal(err)
	}
	tx7, err := v7DB.BeginTx(ctx, nil)
	if err != nil {
		v7DB.Close()
		t.Fatal(err)
	}
	if err := migrateToV10(ctx, tx7); err != nil {
		tx7.Rollback()
		v7DB.Close()
		t.Fatal(err)
	}
	if err := migrateToV11(ctx, tx7); err != nil {
		tx7.Rollback()
		v7DB.Close()
		t.Fatal(err)
	}
	if _, err := tx7.ExecContext(ctx, fmt.Sprintf(`
		INSERT INTO projects(id, name, color, archived, position) VALUES (1, 'Legacy V7', 'green', 0, 1);
		INSERT INTO tasks(id, project_id, title, status, priority, markers, owner, notes, link, parent_id, position, created_at, updated_at)
		VALUES (1, 1, 'V7 Task', 'todo', 'high', '', 'me', 'notes', '', NULL, 1048576, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
		PRAGMA user_version = %d;
		PRAGMA application_id = %d;
	`, backupSchemaV7, backupApplicationID)); err != nil {
		tx7.Rollback()
		v7DB.Close()
		t.Fatal(err)
	}
	if err := tx7.Commit(); err != nil {
		v7DB.Close()
		t.Fatal(err)
	}
	if err := v7DB.Close(); err != nil {
		t.Fatal(err)
	}

	dest2 := backupStore(t)
	imp7, err := dest2.ImportBackup(ctx, v7Path)
	if err != nil || imp7.Projects != 1 || imp7.Tasks != 1 {
		t.Fatalf("import legacy v7 backup: %+v (%v)", imp7, err)
	}
	snap7, err := dest2.Snapshot(ctx, false)
	if err != nil || len(snap7.Tasks) != 1 || snap7.Tasks[0].SortKey == "" {
		t.Fatalf("v7 import missing backfilled sort_key: %+v (%v)", snap7.Tasks, err)
	}
}

func TestQuickCaptureResolvesTargetFirstActiveOrInbox(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)

	// 1. Empty workspace -> auto-creates inbox project cleanly.
	cap1, _, err := s.QuickCapture(ctx, QuickCaptureInput{
		Title:    "Capture on empty workspace",
		Notes:    "quick note",
		DueAt:    "2026-12-28",
		Tags:     []string{"inbox", "fast"},
		Priority: "high",
	})
	if err != nil {
		t.Fatalf("capture on empty workspace: %v", err)
	}
	if cap1.Project.Name != inboxProjectName || cap1.Task.ProjectID != cap1.Project.ID ||
		cap1.Task.Title != "Capture on empty workspace" || cap1.Task.Priority != "high" ||
		!reflect.DeepEqual(cap1.Task.Tags, []string{"inbox", "fast"}) || cap1.Task.SortKey == "" {
		t.Fatalf("unexpected capture1 result: %+v", cap1)
	}

	// 2. Archive inbox and create an active project -> captures into first active project.
	archTrue := true
	if _, err := s.SetProjectArchived(ctx, cap1.Project.ID, ProjectArchiveToggle{Archived: &archTrue, Version: cap1.Project.Version}); err != nil {
		t.Fatal(err)
	}
	activeProj := project(t, s, "Active Work")
	cap2, _, err := s.QuickCapture(ctx, QuickCaptureInput{Title: "Route to active"})
	if err != nil || cap2.Project.ID != activeProj.ID || cap2.Task.ProjectID != activeProj.ID {
		t.Fatalf("expected active project %d, got %+v (%v)", activeProj.ID, cap2, err)
	}

	// 3. Explicit projectId routes directly to that project.
	secondProj := project(t, s, "Second Project")
	cap3, _, err := s.QuickCapture(ctx, QuickCaptureInput{Title: "Explicit project", ProjectID: secondProj.ID})
	if err != nil || cap3.Project.ID != secondProj.ID || cap3.Task.ProjectID != secondProj.ID {
		t.Fatalf("expected explicit project %d, got %+v (%v)", secondProj.ID, cap3, err)
	}
}
