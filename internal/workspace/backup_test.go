package workspace

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func backupStore(t *testing.T) *Store {
	t.Helper()
	store, err := Open(context.Background(), filepath.Join(t.TempDir(), "workspace.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	return store
}

func sampleBackup(t *testing.T) (string, []byte) {
	t.Helper()
	ctx := context.Background()
	source := backupStore(t)
	if err := source.SeedDemo(ctx); err != nil {
		t.Fatal(err)
	}
	var original bytes.Buffer
	if err := png.Encode(&original, image.NewNRGBA(image.Rect(0, 0, 384, 64))); err != nil {
		t.Fatal(err)
	}
	if _, err := source.AddTaskImage(ctx, 3, "复评.png", original.Bytes()); err != nil {
		t.Fatal(err)
	}
	return saveTestBackup(t, source), original.Bytes()
}

func saveTestBackup(t *testing.T, source *Store) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "fixture.parallel")
	if err := os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := source.SaveBackup(context.Background(), path); err != nil {
		t.Fatal(err)
	}
	return path
}

func editTestBackup(t *testing.T, path, statement string) {
	t.Helper()
	db, err := sql.Open("sqlite3", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(statement); err != nil {
		t.Fatal(err)
	}
}

func TestBackupRestoresIndependentProjectsAndOriginalImages(t *testing.T) {
	ctx := context.Background()
	path, original := sampleBackup(t)
	file, err := os.ReadFile(path)
	if err != nil || !HasBackupHeader(file) {
		t.Fatalf("backup header: %v", err)
	}
	destination := backupStore(t)
	if err := destination.SeedDemo(ctx); err != nil {
		t.Fatal(err)
	}
	restored, err := destination.ImportBackup(ctx, path)
	if err != nil || restored != (BackupImport{Revision: 2, Projects: 3, Tasks: 12, Images: 1}) {
		t.Fatalf("copy receipt: %+v %v", restored, err)
	}
	snapshot, err := destination.Snapshot(ctx, false)
	if err != nil || snapshot.Projects[0].Name != "FluentRead" || snapshot.Projects[3].Name != "FluentRead（副本）" {
		t.Fatalf("project names: %+v %v", snapshot.Projects, err)
	}
	existing, err := destination.Task(ctx, 3)
	if err != nil || len(existing.Images) != 0 {
		t.Fatalf("existing task changed: %+v %v", existing, err)
	}
	copied, err := destination.Task(ctx, 15)
	if err != nil || copied.ProjectID != 4 || copied.ParentID != 14 || copied.Notes != existing.Notes ||
		copied.Status != existing.Status || copied.Position != existing.Position || len(copied.DependsOn) != 1 ||
		copied.DependsOn[0] != 14 || len(copied.Images) != 1 || copied.Images[0].Name != "复评.png" {
		t.Fatalf("restored task: %+v %v", copied, err)
	}
	_, kind, data, err := destination.TaskImage(ctx, copied.ID, copied.Images[0].ID, false)
	if err != nil || kind != "image/png" || !bytes.Equal(data, original) {
		t.Fatalf("original image differs: %s %v", kind, err)
	}
}

func TestBrokenBackupLeavesWorkspaceUnchanged(t *testing.T) {
	ctx := context.Background()
	tests := map[string]string{
		"missing backup marker": "PRAGMA application_id = 0",
		"future version":        "PRAGMA user_version = 500",
		"parent cycle":          "UPDATE tasks SET parent_id = 3 WHERE id = 2",
		"dependency cycle":      "INSERT INTO dependencies(task_id, prerequisite_id) VALUES (2, 3)",
		"missing project":       "UPDATE tasks SET project_id = 7000 WHERE id = 3",
		"orphaned attachment":   "UPDATE task_images SET task_id = 7000",
		"damaged attachment":    "UPDATE task_images SET original = x'0161'",
		"truncated original":    "UPDATE task_images SET original = substr(original, 1, 33)",
		"truncated preview":     "UPDATE task_images SET thumbnail = substr(thumbnail, 1, 33)",
		"oversized attachment":  "UPDATE task_images SET original = zeroblob(10485761)",
	}
	for label, statement := range tests {
		t.Run(label, func(t *testing.T) {
			path, _ := sampleBackup(t)
			editTestBackup(t, path, statement)
			destination := backupStore(t)
			if err := destination.SeedDemo(ctx); err != nil {
				t.Fatal(err)
			}
			if _, err := destination.ImportBackup(ctx, path); !errors.As(err, new(InvalidInput)) {
				t.Fatalf("want input error, got %v", err)
			}
			data, err := destination.Snapshot(ctx, false)
			if err != nil || data.Revision != 1 || len(data.Projects) != 3 || len(data.Tasks) != 12 {
				t.Fatalf("workspace changed after rejected import: %+v %v", data, err)
			}
		})
	}
}

func TestBackupVerifiesImageDataBeforeTakingWorkspaceConnection(t *testing.T) {
	ctx := context.Background()
	path, _ := sampleBackup(t)
	editTestBackup(t, path, "UPDATE task_images SET original = substr(original, 1, 33)")
	destination := backupStore(t)
	held, err := destination.db.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer held.Close()

	deadline, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	_, err = destination.ImportBackup(deadline, path)
	if !errors.As(err, new(InvalidInput)) || !strings.Contains(err.Error(), "「复评.png」无法打开") {
		t.Fatalf("want image validation without waiting for the workspace connection, got %v", err)
	}
}

func TestAttachmentInsertFailureRollsBackTheImportAndAllowsRetry(t *testing.T) {
	ctx := context.Background()
	path, original := sampleBackup(t)
	editTestBackup(t, path, `INSERT INTO task_images(task_id, name, mime, original, thumbnail)
		SELECT task_id, 'second.png', mime, original, thumbnail FROM task_images`)
	destination := backupStore(t)
	if err := destination.SeedDemo(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := destination.AddTaskImage(ctx, 3, "existing.png", original); err != nil {
		t.Fatal(err)
	}
	before, err := destination.Snapshot(ctx, true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := destination.db.Exec(`CREATE TRIGGER fail_backup_image BEFORE INSERT ON task_images
		WHEN NEW.name = 'second.png' BEGIN SELECT RAISE(ABORT, 'test insert failure'); END`); err != nil {
		t.Fatal(err)
	}
	result, err := destination.ImportBackup(ctx, path)
	if err == nil || !strings.Contains(err.Error(), "test insert failure") || result != (BackupImport{}) {
		t.Fatalf("unexpected import result: %+v %v", result, err)
	}
	after, err := destination.Snapshot(ctx, true)
	if err != nil || !reflect.DeepEqual(before, after) {
		t.Fatalf("workspace changed after rollback: revision %d instead of %d, %v", after.Revision, before.Revision, err)
	}
	var imageCount int
	if err := destination.db.QueryRow("SELECT count(*) FROM task_images").Scan(&imageCount); err != nil || imageCount != 1 {
		t.Fatalf("attachments after rollback: %d %v", imageCount, err)
	}
	item, _, pixels, err := destination.TaskImage(ctx, 3, 1, false)
	if err != nil || item.Name != "existing.png" || !bytes.Equal(pixels, original) {
		t.Fatalf("existing original changed: %+v %v", item, err)
	}
	if _, err := destination.db.Exec("DROP TRIGGER fail_backup_image"); err != nil {
		t.Fatal(err)
	}
	retry, err := destination.ImportBackup(ctx, path)
	if err != nil || retry != (BackupImport{Revision: before.Revision + 1, Projects: 3, Tasks: 12, Images: 2}) {
		t.Fatalf("retry did not restore one complete copy: %+v %v", retry, err)
	}
}

func TestEmptyBackupReturnsTheCurrentRevision(t *testing.T) {
	ctx := context.Background()
	path := saveTestBackup(t, backupStore(t))
	destination := backupStore(t)
	if err := destination.SeedDemo(ctx); err != nil {
		t.Fatal(err)
	}
	result, err := destination.ImportBackup(ctx, path)
	if err != nil || result != (BackupImport{Revision: 1}) {
		t.Fatalf("empty backup: %+v %v", result, err)
	}
	attempt := backupRequest(t, path, "11111111-2222-4444-8888-555555555555")
	receipt, err := destination.ImportBackupWithReceipt(ctx, path, attempt)
	if err != nil || receipt != result {
		t.Fatalf("tracked empty backup: %+v %v", receipt, err)
	}
	found, ok, err := destination.BackupImportReceipt(ctx, attempt.ID)
	if err != nil || !ok || found != result {
		t.Fatalf("empty backup receipt: %+v %v %v", found, ok, err)
	}
	data, err := destination.Snapshot(ctx, false)
	if err != nil || data.Revision != 1 || len(data.Projects) != 3 || len(data.Tasks) != 12 {
		t.Fatalf("empty import changed workspace: revision %d, %v", data.Revision, err)
	}
}

func TestCanceledImportCanBeRetried(t *testing.T) {
	ctx := context.Background()
	path, _ := sampleBackup(t)
	destination := backupStore(t)
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	result, err := destination.ImportBackup(canceled, path)
	if !errors.Is(err, context.Canceled) || result != (BackupImport{}) {
		t.Fatalf("canceled import: %+v %v", result, err)
	}
	retry, err := destination.ImportBackup(ctx, path)
	if err != nil || retry != (BackupImport{Revision: 1, Projects: 3, Tasks: 12, Images: 1}) {
		t.Fatalf("retry following cancellation: %+v %v", retry, err)
	}
}

func TestBackupProjectNameSeparatesCopiesWithinTheProjectNameLimit(t *testing.T) {
	name := strings.Repeat("项", 60)
	used := map[string]bool{name: true}
	first := backupProjectName(name, used)
	used[first] = true
	second := backupProjectName(name, used)
	if !strings.HasSuffix(first, "（副本）") || !strings.HasSuffix(second, "（副本 2）") ||
		utf8.RuneCountInString(first) > 60 || utf8.RuneCountInString(second) > 60 {
		t.Fatalf("ambiguous or oversized copies: %q, %q", first, second)
	}
}
