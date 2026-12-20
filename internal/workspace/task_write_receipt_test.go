package workspace

import (
	"errors"
	"fmt"
	"reflect"
	"sync"
	"testing"
)

const writeRequestID = "f6c2580a-8e37-42c3-aeac-d875494c41f1"

func TestTaskWriteReceiptKeepsTheOriginalChangeAfterLaterEdits(t *testing.T) {
	store, file := setup(t)
	task := batch(t, store, project(t, store, "并行操作"), []string{"待完成"}).Tasks[0]
	edit := StatusEdit{Status: "done", Version: task.Version, RequestID: writeRequestID}
	type result struct {
		change Change
		err    error
	}
	var combined [2]result
	start := make(chan struct{})
	var writes sync.WaitGroup
	for i := range combined {
		writes.Add(1)
		go func() {
			defer writes.Done()
			<-start
			combined[i].change, combined[i].err = store.SetStatus(ctx, task.ID, edit)
		}()
	}
	close(start)
	writes.Wait()
	first, second := combined[0].change, combined[1].change
	if first.Replayed {
		first, second = second, first
	}
	wantReplay := first
	wantReplay.Replayed = true
	if combined[0].err != nil || combined[1].err != nil || first.Replayed || !second.Replayed || !reflect.DeepEqual(second, wantReplay) ||
		first.Revision != 3 || len(first.Tasks) != 1 || first.Tasks[0].Version != task.Version+1 {
		t.Fatalf("two matching writes: %+v", combined)
	}
	later, err := store.RenameTopic(ctx, task.ID, TitleEdit{Title: "随后修改", Version: first.Tasks[0].Version})
	if err != nil || later.Revision != first.Revision+1 {
		t.Fatalf("later modification: %+v (%v)", later, err)
	}
	got, found, err := store.TaskWriteReceipt(ctx, writeRequestID)
	if err != nil || !found || !reflect.DeepEqual(got, first) {
		t.Fatalf("receipt after later modification: %+v (%t, %v)", got, found, err)
	}
	replayed, err := store.SetStatus(ctx, task.ID, edit)
	if err != nil || !reflect.DeepEqual(replayed, wantReplay) {
		t.Fatalf("replayed write: %+v (%v)", replayed, err)
	}
	changed := edit
	changed.Status = "review"
	if _, err := store.SetStatus(ctx, task.ID, changed); !errors.Is(err, ErrTaskWriteConflict) {
		t.Fatalf("same ID with different fields: %v", err)
	}
	persisted, err := store.Task(ctx, task.ID)
	if err != nil || !reflect.DeepEqual(persisted, later.Tasks[0]) {
		t.Fatalf("later modification changed: %+v (%v)", persisted, err)
	}

	reopened, err := Open(ctx, file)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if _, found, err := reopened.TaskWriteReceipt(ctx, writeRequestID); err != nil || found {
		t.Fatalf("ephemeral receipt appeared in another database connection (%t, %v)", found, err)
	}
	if _, err := reopened.SetStatus(ctx, task.ID, edit); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale modification after service restart: %v", err)
	}
}

func TestTaskWriteReceiptFailureRollsBackTheChange(t *testing.T) {
	store, _ := setup(t)
	task := batch(t, store, project(t, store, "写入失败"), []string{"旧标题"}).Tasks[0]
	if _, err := store.db.Exec(`CREATE TEMP TRIGGER fail_task_write_receipt
		BEFORE INSERT ON task_write_receipts BEGIN SELECT RAISE(ABORT, 'receipt write failed'); END`); err != nil {
		t.Fatal(err)
	}
	input := TitleEdit{Title: "新标题", Version: task.Version, RequestID: writeRequestID}
	if _, err := store.RenameTopic(ctx, task.ID, input); err == nil {
		t.Fatal("task changed without its receipt")
	}
	current, err := store.Snapshot(ctx, true)
	if err != nil || current.Revision != 2 || !reflect.DeepEqual(current.Tasks, []Task{task}) {
		t.Fatalf("failed receipt changed the workspace: %+v (%v)", current, err)
	}
	if _, found, err := store.TaskWriteReceipt(ctx, writeRequestID); err != nil || found {
		t.Fatalf("found a receipt for the rolled back write (%t, %v)", found, err)
	}
	if _, err := store.db.Exec("DROP TRIGGER fail_task_write_receipt"); err != nil {
		t.Fatal(err)
	}
	retry, err := store.RenameTopic(ctx, task.ID, input)
	if err != nil || retry.Revision != 3 || retry.Tasks[0].Title != input.Title {
		t.Fatalf("retry: %+v (%v)", retry, err)
	}
}

func TestTaskWriteReceiptsPruneOldChanges(t *testing.T) {
	store, _ := setup(t)
	task := batch(t, store, project(t, store, "回执上限"), []string{"原主题"}).Tasks[0]
	id := func(i int) string { return fmt.Sprintf("f6c2580a-8e37-42c3-aeac-%012d", i) }
	for i := 0; i <= maxTaskWriteReceipts; i++ {
		change, err := store.RenameTopic(ctx, task.ID, TitleEdit{Title: fmt.Sprint("主题", i), Version: task.Version, RequestID: id(i)})
		if err != nil {
			t.Fatal(err)
		}
		task = change.Tasks[0]
	}
	if _, found, err := store.TaskWriteReceipt(ctx, id(0)); err != nil || found {
		t.Fatalf("oldest write was retained (%t, %v)", found, err)
	}
	for _, i := range []int{1, maxTaskWriteReceipts} {
		if _, found, err := store.TaskWriteReceipt(ctx, id(i)); err != nil || !found {
			t.Fatalf("recent write %d is missing (%t, %v)", i, found, err)
		}
	}
	// Simulate a receipt containing a very large branch without building the branch.
	if _, err := store.db.Exec("UPDATE temp.task_write_receipts SET payload = zeroblob(?) WHERE request_id = ?",
		taskWriteReceiptBytes, id(maxTaskWriteReceipts)); err != nil {
		t.Fatal(err)
	}
	change, err := store.RenameTopic(ctx, task.ID, TitleEdit{Title: "最后一项", Version: task.Version, RequestID: writeRequestID})
	if err != nil {
		t.Fatal(err)
	}
	var count int
	if err := store.db.QueryRow("SELECT count(*) FROM temp.task_write_receipts").Scan(&count); err != nil || count != 1 {
		t.Fatalf("receipt count after exceeding byte limit: %d (%v)", count, err)
	}
	if got, found, err := store.TaskWriteReceipt(ctx, writeRequestID); err != nil || !found || !reflect.DeepEqual(got, change) {
		t.Fatalf("latest receipt pruned: %+v (%t, %v)", got, found, err)
	}
}
