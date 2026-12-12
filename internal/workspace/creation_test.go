package workspace

import (
	"database/sql"
	"errors"
	"path/filepath"
	"reflect"
	"testing"
)

const creationRequest = "8ef36d57-38d9-4ca4-92c2-b4e4a0c32b7c"

func TestInboxCreationCommitsAndRetriesInOneProject(t *testing.T) {
	store, path := setup(t)
	first := TaskBatch{Inbox: true, RequestID: creationRequest, Titles: []string{"买电池"},
		TaskFields: TaskFields{Status: "todo"}}
	invalid := first
	invalid.DependsOn = []int64{999}
	if _, err := store.CreateTasks(ctx, invalid); err == nil {
		t.Fatal("created a task with a missing prerequisite")
	}
	invalid = first
	invalid.BeforeID = 1
	_, err := store.CreateTasks(ctx, invalid)
	wantInvalid(t, err)
	invalid = first
	invalid.ProjectID = 1
	_, err = store.CreateTasks(ctx, invalid)
	wantInvalid(t, err)
	invalid = first
	invalid.Inbox = false
	_, err = store.CreateTasks(ctx, invalid)
	wantInvalid(t, err)
	state, err := store.Snapshot(ctx, false)
	if err != nil || state.Revision != 0 || len(state.Projects) != 0 || len(state.Tasks) != 0 {
		t.Fatalf("failed requests changed the workspace: %+v (%v)", state, err)
	}

	other, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	second := first
	second.RequestID = "92fe9231-f9e0-4711-a8f1-cfe7c940ca02"
	second.Titles = []string{"订好住宿"}
	type result struct {
		change Change
		err    error
	}
	start := make(chan struct{})
	results := make(chan result, 2)
	capture := func(s *Store, input TaskBatch) {
		<-start
		change, err := s.CreateTasks(ctx, input)
		results <- result{change, err}
	}
	go capture(store, first)
	go capture(other, second)
	close(start)
	a, b := <-results, <-results
	if a.err != nil || b.err != nil || len(a.change.Tasks) != 1 || len(b.change.Tasks) != 1 ||
		len(a.change.Projects)+len(b.change.Projects) != 1 {
		t.Fatalf("concurrent requests: %+v %+v", a, b)
	}
	state, err = store.Snapshot(ctx, false)
	if err != nil || state.Revision != 2 || len(state.Projects) != 1 ||
		state.Projects[0].Name != inboxProjectName || len(state.Tasks) != 2 {
		t.Fatalf("first captures did not share a project: %+v (%v)", state, err)
	}
	for _, task := range state.Tasks {
		if task.ProjectID != state.Projects[0].ID || task.ParentID != 0 {
			t.Fatalf("task is outside the inbox root: %+v", task)
		}
	}
	original := a.change.Tasks[0]
	if original.Title != first.Titles[0] {
		original = b.change.Tasks[0]
	}
	replay, err := other.CreateTasks(ctx, first)
	if err != nil || !replay.Replayed || replay.Revision != state.Revision ||
		!reflect.DeepEqual(replay.Tasks, []Task{original}) {
		t.Fatalf("replay: %+v (%v)", replay, err)
	}
}

func TestCreationReceiptSurvivesRestartAndChangesToTheOriginalTasks(t *testing.T) {
	store, path := setup(t)
	p := project(t, store, "原项目")
	destination := project(t, store, "新项目")
	anchors := batch(t, store, p, []string{"第一项前置", "第二项前置"}).Tasks
	input := TaskBatch{
		RequestID: creationRequest, Titles: []string{"  核对地图  ", "整理证据"},
		TaskFields: TaskFields{ProjectID: p.ID, Status: "todo", Owner: " 我 ", DependsOn: []int64{anchors[1].ID, anchors[0].ID}},
		Placement:  Placement{ParentID: anchors[0].ID},
	}
	created, err := store.CreateTasks(ctx, input)
	if err != nil || created.Replayed || len(created.Tasks) != 2 {
		t.Fatalf("create: %+v (%v)", created, err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store, err = Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	input.Titles[0] = "核对地图"
	input.Owner = "我"
	input.DependsOn = []int64{anchors[0].ID, anchors[1].ID}
	replayed, err := store.CreateTasks(ctx, input)
	if err != nil || !replayed.Replayed || !replayed.Reload || replayed.Revision != created.Revision || len(replayed.Tasks) != 2 ||
		replayed.Tasks[0].ID != created.Tasks[0].ID || replayed.Tasks[1].ID != created.Tasks[1].ID ||
		!reflect.DeepEqual(replayed.Tasks[0].DependsOn, input.DependsOn) {
		t.Fatalf("replay: %+v (%v)", replayed, err)
	}
	moved, err := store.MoveTopic(ctx, created.Tasks[0].ID, TopicMove{ProjectID: destination.ID, Version: created.Tasks[0].Version})
	if err != nil {
		t.Fatal(err)
	}
	deleted, err := store.DeleteTask(ctx, created.Tasks[1].ID, TaskArchiveRequest{Version: created.Tasks[1].Version})
	if err != nil {
		t.Fatal(err)
	}
	replayed, err = store.CreateTasks(ctx, input)
	if err != nil || !replayed.Replayed || replayed.Revision != deleted.Revision ||
		len(replayed.Tasks) != 1 || replayed.Tasks[0].ID != moved.Tasks[0].ID || replayed.Tasks[0].ProjectID != destination.ID {
		t.Fatalf("replay after moving and deleting: %+v (%v)", replayed, err)
	}
	deleted, err = store.DeleteTask(ctx, moved.Tasks[0].ID, TaskArchiveRequest{Version: moved.Tasks[0].Version})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.DeleteTask(ctx, anchors[0].ID, TaskArchiveRequest{Version: anchors[0].Version}); err != nil {
		t.Fatal(err)
	}
	replayed, err = store.CreateTasks(ctx, input)
	if err != nil || !replayed.Replayed || len(replayed.Tasks) != 0 || replayed.Revision <= deleted.Revision {
		t.Fatalf("replay after removing the original branch: %+v (%v)", replayed, err)
	}
}

func TestCreationReceiptRejectsChangedInputAndAcceptsSeparateIntent(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "交付")
	input := TaskBatch{RequestID: creationRequest, Titles: []string{"记录"}, TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"}}
	first, err := store.CreateTasks(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	changed := input
	changed.Titles = []string{"不同记录"}
	if _, err := store.CreateTasks(ctx, changed); !errors.Is(err, ErrCreationConflict) {
		t.Fatalf("changed input with the same request ID: %v", err)
	}
	changed.RequestID = "invalid"
	_, err = store.CreateTasks(ctx, changed)
	wantInvalid(t, err)

	input.RequestID = "92fe9231-f9e0-4711-a8f1-cfe7c940ca02"
	second, err := store.CreateTasks(ctx, input)
	if err != nil || second.Replayed || second.Revision != first.Revision+1 ||
		len(second.Tasks) != 1 || second.Tasks[0].ID == first.Tasks[0].ID {
		t.Fatalf("second request: %+v (%v)", second, err)
	}
}

func TestCreationReceiptSerializesConcurrentRequests(t *testing.T) {
	store, path := setup(t)
	other, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	p := project(t, store, "并行")
	input := TaskBatch{RequestID: creationRequest, Titles: []string{"并发提交"}, TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"}}
	type outcome struct {
		change Change
		err    error
	}
	start, outcomes := make(chan struct{}), make(chan outcome, 2)
	for _, connection := range []*Store{store, other} {
		go func(s *Store) {
			<-start
			change, err := s.CreateTasks(ctx, input)
			outcomes <- outcome{change, err}
		}(connection)
	}
	close(start)
	a, b := <-outcomes, <-outcomes
	if a.err != nil || b.err != nil || a.change.Replayed == b.change.Replayed ||
		a.change.Revision != 2 || b.change.Revision != 2 || !reflect.DeepEqual(a.change.Tasks, b.change.Tasks) {
		t.Fatalf("concurrent outcomes: %+v %+v", a, b)
	}
	state, err := store.Snapshot(ctx, false)
	if err != nil || len(state.Tasks) != 1 || state.Revision != 2 {
		t.Fatalf("snapshot: %+v (%v)", state, err)
	}
}

func TestCreationRollsBackWhenSavingTheReceiptFails(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "交付")
	input := TaskBatch{RequestID: creationRequest, Titles: []string{"需要保存"}, TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"}}
	if _, err := store.db.ExecContext(ctx, `CREATE TEMP TRIGGER reject_receipt BEFORE INSERT ON main.task_creation_receipts
		BEGIN SELECT RAISE(ABORT, 'test failure'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := store.CreateTasks(ctx, input); err == nil {
		t.Fatal("create succeeded without saving its receipt")
	}
	state, err := store.Snapshot(ctx, false)
	if err != nil || state.Revision != 1 || len(state.Tasks) != 0 {
		t.Fatalf("failed mutation changed the workspace: %+v (%v)", state, err)
	}
	if _, err := store.db.ExecContext(ctx, "DROP TRIGGER reject_receipt"); err != nil {
		t.Fatal(err)
	}
	retry, err := store.CreateTasks(ctx, input)
	if err != nil || retry.Replayed || retry.Revision != 2 || len(retry.Tasks) != 1 {
		t.Fatalf("retry after rollback: %+v (%v)", retry, err)
	}
}

func TestCreationReceiptsStayInTheOriginalWorkspace(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "原始项目")
	input := TaskBatch{RequestID: creationRequest, Titles: []string{"原始任务"}, TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"}}
	original, err := store.CreateTasks(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "export.parallel")
	if err := store.SaveBackup(ctx, path); err != nil {
		t.Fatal(err)
	}
	backup, err := sql.Open("sqlite3", path)
	if err != nil {
		t.Fatal(err)
	}
	defer backup.Close()
	var version, receipts int
	if err := backup.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil || version != backupSchemaVersion {
		t.Fatalf("backup schema = %d (%v)", version, err)
	}
	err = backup.QueryRowContext(ctx, "SELECT COUNT(*) FROM sqlite_schema WHERE name = 'task_creation_receipts'").Scan(&receipts)
	if err != nil || receipts != 0 {
		t.Fatalf("backup has %d receipt tables (%v)", receipts, err)
	}
	result, err := store.ImportBackup(ctx, path)
	if err != nil || result.Projects != 1 || result.Tasks != 1 {
		t.Fatalf("import: %+v (%v)", result, err)
	}
	replayed, err := store.CreateTasks(ctx, input)
	if err != nil || !replayed.Replayed || !reflect.DeepEqual(replayed.Tasks, original.Tasks) || replayed.Revision != result.Revision {
		t.Fatalf("replay after import: %+v (%v)", replayed, err)
	}
}
