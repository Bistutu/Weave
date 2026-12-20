package workspace

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func backupRequest(t *testing.T, path, id string) BackupImportRequest {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return BackupImportRequest{ID: id, Fingerprint: sha256.Sum256(data)}
}

func TestImportReceiptSurvivesAnUpgradeAndReopen(t *testing.T) {
	ctx := context.Background()
	path, _ := sampleBackup(t)
	request := backupRequest(t, path, "11111111-2222-4444-8888-111111111111")
	filename := filepath.Join(t.TempDir(), "workspace.db")
	old, err := Open(ctx, filename)
	if err != nil {
		t.Fatal(err)
	}
	defer old.Close()
	if err := old.SeedDemo(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := old.db.Exec(`DROP TRIGGER IF EXISTS tasks_fts_ai; DROP TRIGGER IF EXISTS tasks_fts_ad;
		DROP TRIGGER IF EXISTS tasks_fts_au; DROP TABLE IF EXISTS tasks_fts;
		DROP INDEX IF EXISTS tasks_by_proj_status_completed;
		DROP INDEX IF EXISTS tasks_overdue_due;
		DROP INDEX IF EXISTS task_runs_active;
		DROP INDEX IF EXISTS task_deletions_by_deleted_at;
		DROP INDEX IF EXISTS task_deletions_by_parent_deleted;
		DROP TABLE IF EXISTS task_bodies;
		DROP TABLE IF EXISTS task_backlinks;
		DROP TABLE IF EXISTS task_cjk_bigrams;
		DROP TABLE IF EXISTS saved_views;
		DROP TABLE IF EXISTS task_runs;
		DROP TABLE backup_import_receipts; DROP TABLE agent_access;
		DROP TABLE deleted_dependencies; DROP TABLE deleted_images; DROP TABLE task_deletions;
		DROP TABLE task_versions; DROP TABLE project_deletions;
		ALTER TABLE projects DROP COLUMN position; ALTER TABLE projects DROP COLUMN archived;
		ALTER TABLE tasks DROP COLUMN priority; ALTER TABLE tasks DROP COLUMN markers;
		ALTER TABLE tasks DROP COLUMN created_at; ALTER TABLE tasks DROP COLUMN updated_at;
		ALTER TABLE tasks DROP COLUMN completed_at; ALTER TABLE tasks DROP COLUMN due_at;
		ALTER TABLE tasks DROP COLUMN defer_until; ALTER TABLE tasks DROP COLUMN recurrence_rule;
		ALTER TABLE tasks DROP COLUMN tags; ALTER TABLE tasks DROP COLUMN links;
		PRAGMA user_version=4`); err != nil {
		t.Fatal(err)
	}
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}
	store, err := Open(ctx, filename)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if _, found, err := store.BackupImportReceipt(ctx, request.ID); err != nil || found {
		t.Fatalf("unclaimed import: found=%v err=%v", found, err)
	}
	receipt, err := store.ImportBackupWithReceipt(ctx, path, request)
	if err != nil || receipt != (BackupImport{Revision: 2, Projects: 3, Tasks: 12, Images: 1}) {
		t.Fatalf("import result: %+v %v", receipt, err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(ctx, filename)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if observed, found, err := reopened.BackupImportReceipt(ctx, request.ID); err != nil || !found || observed != receipt {
		t.Fatalf("reopened receipt: %+v %v %v", observed, found, err)
	}
	before, err := reopened.Snapshot(ctx, true)
	if err != nil {
		t.Fatal(err)
	}
	if replayed, err := reopened.ImportBackupWithReceipt(ctx, path, request); err != nil || replayed != receipt {
		t.Fatalf("replay: %+v %v", replayed, err)
	}
	other := saveTestBackup(t, backupStore(t))
	if _, err := reopened.ImportBackupWithReceipt(ctx, other, backupRequest(t, other, request.ID)); !errors.Is(err, ErrBackupImportConflict) {
		t.Fatalf("different backup with the same ID: %v", err)
	}
	after, err := reopened.Snapshot(ctx, true)
	if err != nil || !reflect.DeepEqual(after, before) || len(after.Tasks) != 24 {
		t.Fatalf("retry changed workspace: revision %d, tasks %d, %v", after.Revision, len(after.Tasks), err)
	}

	request.ID = "11111111-2222-4444-8888-222222222222"
	next, err := reopened.ImportBackupWithReceipt(ctx, path, request)
	if err != nil || next != (BackupImport{Revision: 3, Projects: 3, Tasks: 12, Images: 1}) {
		t.Fatalf("a deliberate second copy: %+v %v", next, err)
	}
	export, err := sql.Open("sqlite3", saveTestBackup(t, reopened))
	if err != nil {
		t.Fatal(err)
	}
	defer export.Close()
	var tables int
	if err := export.QueryRow("SELECT count(*) FROM sqlite_schema WHERE name = 'backup_import_receipts'").Scan(&tables); err != nil || tables != 0 {
		t.Fatalf("operation metadata leaked into the backup: %d %v", tables, err)
	}
}

func TestRejectedImportReceiptRollsBackAllCopiedDataAndAllowsRetry(t *testing.T) {
	ctx := context.Background()
	path, _ := sampleBackup(t)
	request := backupRequest(t, path, "11111111-2222-4444-8888-333333333333")
	store := backupStore(t)
	if _, err := store.db.Exec(`CREATE TEMP TRIGGER reject_backup_receipt BEFORE INSERT ON main.backup_import_receipts
		BEGIN SELECT RAISE(ABORT, 'receipt blocked'); END`); err != nil {
		t.Fatal(err)
	}
	result, err := store.ImportBackupWithReceipt(ctx, path, request)
	if err == nil || !strings.Contains(err.Error(), "receipt blocked") || result != (BackupImport{}) {
		t.Fatalf("failed receipt: %+v %v", result, err)
	}
	snapshot, err := store.Snapshot(ctx, true)
	if err != nil || snapshot.Revision != 0 || len(snapshot.Tasks) != 0 || len(snapshot.Projects) != 0 {
		t.Fatalf("failed receipt changed workspace: %+v %v", snapshot, err)
	}
	if _, found, err := store.BackupImportReceipt(ctx, request.ID); err != nil || found {
		t.Fatalf("rolled-back receipt: found=%v err=%v", found, err)
	}
	if _, err := store.db.Exec("DROP TRIGGER reject_backup_receipt"); err != nil {
		t.Fatal(err)
	}
	if receipt, err := store.ImportBackupWithReceipt(ctx, path, request); err != nil || receipt != (BackupImport{
		Revision: 1, Projects: 3, Tasks: 12, Images: 1,
	}) {
		t.Fatalf("retrying the rolled-back import: %+v %v", receipt, err)
	}
}

func TestConcurrentImportRetriesShareOneCommittedCopy(t *testing.T) {
	ctx := context.Background()
	source, _ := sampleBackup(t)
	request := backupRequest(t, source, "11111111-2222-4444-8888-444444444444")
	filename := filepath.Join(t.TempDir(), "workspace.db")
	first, err := Open(ctx, filename)
	if err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	second, err := Open(ctx, filename)
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()
	type outcome struct {
		receipt BackupImport
		err     error
	}
	start := make(chan struct{})
	results := make(chan outcome, 2)
	for _, store := range []*Store{first, second} {
		go func() {
			<-start
			receipt, err := store.ImportBackupWithReceipt(ctx, source, request)
			results <- outcome{receipt, err}
		}()
	}
	close(start)
	for range 2 {
		result := <-results
		if result.err != nil || result.receipt != (BackupImport{Revision: 1, Projects: 3, Tasks: 12, Images: 1}) {
			t.Fatalf("concurrent result: %+v", result)
		}
	}
	if snapshot, err := first.Snapshot(ctx, false); err != nil || snapshot.Revision != 1 || len(snapshot.Tasks) != 12 {
		t.Fatalf("concurrent submissions duplicated work: %+v %v", snapshot, err)
	}
}
