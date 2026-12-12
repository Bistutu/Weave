package workspace

import (
	"errors"
	"reflect"
	"testing"
)

const archiveWindow = "79e1e4d5-2723-44d2-ac3e-9c1afe3c4015"
const otherArchiveWindow = "f8feabff-b8f6-4c85-b758-331fe47e13b1"

func TestArchiveRepliesAreScopedToTheWindowAndExactVersion(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "验收回执")
	task := batch(t, store, p, []string{"待删除"}).Tasks[0]
	_, err := store.DeleteTask(ctx, task.ID, TaskArchiveRequest{Version: task.Version, ClientID: "invalid"})
	wantInvalid(t, err)
	_, err = store.DeleteTask(ctx, task.ID, TaskArchiveRequest{ClientID: archiveWindow})
	wantInvalid(t, err)

	deletion := TaskArchiveRequest{Version: task.Version, ClientID: archiveWindow}
	deleted, err := store.DeleteTask(ctx, task.ID, deletion)
	if err != nil || deleted.Replayed || deleted.RemovedTask != task.ID {
		t.Fatalf("first deletion: %+v (%v)", deleted, err)
	}
	if _, err := store.DeleteTask(ctx, task.ID, TaskArchiveRequest{
		Version: deletion.Version, ClientID: otherArchiveWindow,
	}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("another window replayed the deletion: %v", err)
	}
	replayed, err := store.DeleteTask(ctx, task.ID, deletion)
	if err != nil || !replayed.Replayed || !replayed.Reload || replayed.RemovedTask != task.ID ||
		replayed.Revision != deleted.Revision {
		t.Fatalf("deletion replay: %+v (%v)", replayed, err)
	}

	restoration := TaskArchiveRequest{Version: task.Version + 1, ClientID: archiveWindow}
	restored, err := store.RestoreTask(ctx, task.ID, restoration)
	if err != nil || restored.Replayed || restored.Revision != deleted.Revision+1 || len(restored.Tasks) != 1 {
		t.Fatalf("first restoration: %+v (%v)", restored, err)
	}
	if _, err := store.RestoreTask(ctx, task.ID, TaskArchiveRequest{
		Version: restoration.Version, ClientID: otherArchiveWindow,
	}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("another window replayed the restoration: %v", err)
	}
	replayed, err = store.RestoreTask(ctx, task.ID, restoration)
	if err != nil || !replayed.Replayed || !replayed.Reload || replayed.Revision != restored.Revision ||
		!reflect.DeepEqual(replayed.Tasks, restored.Tasks) {
		t.Fatalf("restoration replay: %+v (%v)", replayed, err)
	}
	if _, err := store.DeleteTask(ctx, task.ID, deletion); !errors.Is(err, ErrConflict) {
		t.Fatalf("old deletion after restoration: %v", err)
	}
	updated, err := store.RenameTopic(ctx, task.ID, TitleEdit{Version: restored.Tasks[0].Version, Title: "另一窗口修改"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.RestoreTask(ctx, task.ID, restoration); !errors.Is(err, ErrConflict) {
		t.Fatalf("replay accepted a task modified after restoration: %v", err)
	}
	snapshot, err := store.Snapshot(ctx, true)
	if err != nil || snapshot.Revision != updated.Revision || len(snapshot.Tasks) != 1 ||
		snapshot.Tasks[0].Title != "另一窗口修改" {
		t.Fatalf("stale restore changed data: %+v (%v)", snapshot, err)
	}
}

func TestArchiveReplyWriteFailureRollsBackBothDirections(t *testing.T) {
	store, _ := setup(t)
	task := batch(t, store, project(t, store, "回滚"), []string{"保留的数据"}).Tasks[0]
	if _, err := store.db.Exec(archiveReplies); err != nil {
		t.Fatal(err)
	}
	interrupt := func() {
		t.Helper()
		if _, err := store.db.Exec(`CREATE TEMP TRIGGER fail_archive_reply
			BEFORE INSERT ON task_archive_replies BEGIN SELECT RAISE(ABORT, 'reply write failed'); END`); err != nil {
			t.Fatal(err)
		}
	}
	resume := func() {
		t.Helper()
		if _, err := store.db.Exec("DROP TRIGGER fail_archive_reply"); err != nil {
			t.Fatal(err)
		}
	}
	initial, err := store.Snapshot(ctx, true)
	if err != nil {
		t.Fatal(err)
	}
	deletion := TaskArchiveRequest{Version: task.Version, ClientID: archiveWindow}
	interrupt()
	if _, err := store.DeleteTask(ctx, task.ID, deletion); err == nil {
		t.Fatal("deletion committed without its reply")
	}
	snapshot, err := store.Snapshot(ctx, true)
	if err != nil || !reflect.DeepEqual(snapshot, initial) {
		t.Fatalf("partial deletion: %+v (%v)", snapshot, err)
	}
	resume()
	deleted, err := store.DeleteTask(ctx, task.ID, deletion)
	if err != nil {
		t.Fatal(err)
	}
	interrupt()
	restoration := TaskArchiveRequest{Version: task.Version + 1, ClientID: archiveWindow}
	if _, err := store.RestoreTask(ctx, task.ID, restoration); err == nil {
		t.Fatal("restoration committed without its reply")
	}
	snapshot, err = store.Snapshot(ctx, true)
	if err != nil || snapshot.Revision != deleted.Revision || len(snapshot.Tasks) != 0 {
		t.Fatalf("partial restoration: %+v (%v)", snapshot, err)
	}
	resume()
	restored, err := store.RestoreTask(ctx, task.ID, restoration)
	if err != nil || restored.Replayed || len(restored.Tasks) != 1 ||
		restored.Tasks[0].Version != task.Version+2 || restored.Tasks[0].Title != task.Title {
		t.Fatalf("retry after clearing failure: %+v (%v)", restored, err)
	}
}
