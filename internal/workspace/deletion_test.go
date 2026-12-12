package workspace

import (
	"bytes"
	"errors"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
)

func TestRestoreTaskKeepsOriginalDataAndPosition(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "交付")
	root := batch(t, store, p, []string{"上级"}).Tasks[0]
	change, err := store.CreateTasks(ctx, TaskBatch{
		TaskFields: TaskFields{ProjectID: p.ID, Owner: "我", Status: "review", Notes: "原备注", Link: "https://example.com",
			DependsOn: []int64{root.ID}},
		Placement: Placement{ParentID: root.ID}, Titles: []string{"原前项", "有图片的任务", "原后项"},
	})
	if err != nil {
		t.Fatal(err)
	}
	before := change.Tasks[1]
	image := sampleImage(t, 640, 200)
	if _, err := store.AddTaskImage(ctx, before.ID, "截图.png", image); err != nil {
		t.Fatal(err)
	}
	before, err = store.Task(ctx, before.ID)
	if err != nil || len(before.Images) != 1 {
		t.Fatalf("original task: %+v (%v)", before, err)
	}
	imageID := before.Images[0].ID
	_, _, preview, err := store.TaskImage(ctx, before.ID, imageID, true)
	if err != nil {
		t.Fatal(err)
	}
	deletion, err := store.DeleteTask(ctx, before.ID, TaskArchiveRequest{Version: before.Version})
	if err != nil || deletion.RemovedTask != before.ID {
		t.Fatalf("delete: %+v (%v)", deletion, err)
	}
	if _, _, _, err := store.TaskImage(ctx, before.ID, imageID, false); !errors.Is(err, ErrNotFound) {
		t.Fatalf("image request for deleted task: %v", err)
	}
	if _, err := store.db.Exec(`CREATE TEMP TRIGGER fail_image_restore BEFORE INSERT ON main.task_images
		BEGIN SELECT RAISE(ABORT, 'image restore interrupted'); END;`); err != nil {
		t.Fatal(err)
	}
	if _, err := store.RestoreTask(ctx, before.ID, TaskArchiveRequest{Version: before.Version + 1}); err == nil {
		t.Fatal("restore succeeded despite an image write failure")
	}
	snapshot, err := store.Snapshot(ctx, true)
	if err != nil || snapshot.Revision != deletion.Revision || len(snapshot.Tasks) != 3 {
		t.Fatalf("partially restored task or revision: %+v (%v)", snapshot, err)
	}
	if _, err := store.db.Exec("DROP TRIGGER fail_image_restore"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.RestoreTask(ctx, before.ID, TaskArchiveRequest{Version: before.Version + 1}); err != nil {
		t.Fatal(err)
	}
	restored, err := store.Task(ctx, before.ID)
	if err != nil {
		t.Fatal(err)
	}
	before.Version += 2
	if !reflect.DeepEqual(before, restored) {
		t.Fatalf("restored task should match original at a newer version: got %+v, want %+v", restored, before)
	}
	for _, check := range []struct {
		preview bool
		data    []byte
	}{{false, image}, {true, preview}} {
		_, mime, actual, err := store.TaskImage(ctx, before.ID, imageID, check.preview)
		if err != nil || mime != "image/png" || !bytes.Equal(actual, check.data) {
			t.Fatalf("image was not restored, preview %v: %s (%v)", check.preview, mime, err)
		}
	}
	if _, err := store.DeleteTask(ctx, restored.ID, TaskArchiveRequest{Version: restored.Version}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.RestoreTask(ctx, restored.ID, TaskArchiveRequest{Version: restored.Version - 1}); !errors.Is(err, ErrConflict) {
		t.Fatalf("an older deletion was allowed to restore a new one: %v", err)
	}
}

func TestRestoreTaskRejectsMissingReferencesAndKeepsTheReceipt(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "原项目")
	other := project(t, store, "新项目")
	roots := batch(t, store, p, []string{"上级", "前置"}).Tasks
	parent, prereq := roots[0], roots[1]
	added, err := store.CreateTasks(ctx, TaskBatch{
		TaskFields: TaskFields{ProjectID: p.ID, Status: "todo", DependsOn: []int64{prereq.ID}},
		Placement:  Placement{ParentID: parent.ID}, Titles: []string{"待恢复"},
	})
	if err != nil {
		t.Fatal(err)
	}
	task := added.Tasks[0]
	if _, err := store.DeleteTask(ctx, task.ID, TaskArchiveRequest{Version: task.Version}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.DeleteTask(ctx, prereq.ID, TaskArchiveRequest{Version: prereq.Version}); err != nil {
		t.Fatal(err)
	}
	_, err = store.RestoreTask(ctx, task.ID, TaskArchiveRequest{Version: task.Version + 1})
	wantInvalid(t, err)
	if _, err := store.RestoreTask(ctx, prereq.ID, TaskArchiveRequest{Version: prereq.Version + 1}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.MoveTopic(ctx, parent.ID, TopicMove{ProjectID: other.ID, Version: parent.Version}); err != nil {
		t.Fatal(err)
	}
	_, err = store.RestoreTask(ctx, task.ID, TaskArchiveRequest{Version: task.Version + 1})
	wantInvalid(t, err)
	if _, err := store.MoveTopic(ctx, parent.ID, TopicMove{ProjectID: p.ID, Version: parent.Version + 1}); err != nil {
		t.Fatal(err)
	}
	returned, err := store.RestoreTask(ctx, task.ID, TaskArchiveRequest{Version: task.Version + 1})
	if err != nil || returned.Tasks[0].ParentID != parent.ID || !slices.Equal(returned.Tasks[0].DependsOn, []int64{prereq.ID}) {
		t.Fatalf("could not retry an intact receipt: %+v (%v)", returned, err)
	}
}

func TestRecycleBinKeepsOlderDeletionsAcrossRestartsAndOutOfProjectBackups(t *testing.T) {
	store, file := setup(t)
	p := project(t, store, "归档")
	titles := make([]string, maxRecentDeletions+1)
	for i := range titles {
		titles[i] = "待删除"
	}
	tasks := batch(t, store, p, titles).Tasks
	for _, task := range tasks {
		if _, err := store.DeleteTask(ctx, task.ID, TaskArchiveRequest{Version: task.Version}); err != nil {
			t.Fatal(err)
		}
	}
	first, last := tasks[0], tasks[len(tasks)-1]
	if _, err := store.RestoreTask(ctx, first.ID, TaskArchiveRequest{Version: first.Version + 1}); err != nil {
		t.Fatalf("older entry disappeared: %v", err)
	}
	backup := filepath.Join(t.TempDir(), "backup.parallel")
	if err := store.SaveBackup(ctx, backup); err != nil {
		t.Fatal(err)
	}
	copy, err := Open(ctx, backup)
	if err != nil {
		t.Fatal(err)
	}
	defer copy.Close()
	if _, err := copy.RestoreTask(ctx, last.ID, TaskArchiveRequest{Version: last.Version + 1}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("backup leaked a deletion receipt: %v", err)
	}
	if _, err := store.RestoreTask(ctx, last.ID, TaskArchiveRequest{Version: last.Version + 1}); err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(ctx, file)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	unrestored := tasks[1]
	if _, err := reopened.RestoreTask(ctx, unrestored.ID, TaskArchiveRequest{Version: unrestored.Version + 1}); err != nil {
		t.Fatalf("deletion was not durable: %v", err)
	}
}
