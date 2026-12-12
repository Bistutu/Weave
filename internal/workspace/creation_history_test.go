package workspace

import (
	"errors"
	"reflect"
	"slices"
	"testing"
)

func creationVersions(tasks []Task, advance int) []TopicVersion {
	result := make([]TopicVersion, len(tasks))
	for i, task := range tasks {
		result[i] = TopicVersion{ID: task.ID, Version: task.Version + advance}
	}
	return result
}

func taskCreationSnapshot(t *testing.T, store *Store) Snapshot {
	t.Helper()
	snapshot, err := store.Snapshot(ctx, true)
	if err != nil {
		t.Fatal(err)
	}
	return snapshot
}

func TestCreationHistoryPreservesOrderDetailsAndAcknowledgesRetries(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "发布")
	roots := batch(t, store, p, []string{"上级", "前置"}).Tasks
	fields := TaskFields{ProjectID: p.ID, Status: "review", Owner: "我", Notes: "原备注",
		Link: "https://example.com/review", DependsOn: []int64{roots[1].ID}}
	input := TaskBatch{TaskFields: fields, Placement: Placement{ParentID: roots[0].ID},
		RequestID: creationRequest, Titles: []string{"第一项", "第二项"}}
	created, err := store.CreateTasks(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	separator, err := store.CreateTasks(ctx, TaskBatch{TaskFields: fields, Titles: []string{"另一窗口的任务"},
		Placement: Placement{ParentID: roots[0].ID, BeforeID: created.Tasks[1].ID}})
	if err != nil {
		t.Fatal(err)
	}
	originalIDs := []int64{created.Tasks[0].ID, created.Tasks[1].ID}
	do, redo := creationVersions(created.Tasks, 0), creationVersions(created.Tasks, 1)
	removed, err := store.UndoTaskCreation(ctx, creationRequest, do)
	if err != nil || removed.Revision != separator.Revision+1 || !slices.Equal(removed.RemovedTasks, originalIDs) {
		t.Fatalf("remove: %+v (%v)", removed, err)
	}
	after := taskCreationSnapshot(t, store)
	if len(after.Tasks) != 3 || after.Tasks[2].ID != separator.Tasks[0].ID {
		t.Fatalf("the surrounding tasks changed: %+v", after)
	}
	repeated, err := store.UndoTaskCreation(ctx, creationRequest, do)
	if err != nil || !repeated.Replayed || !repeated.Reload || repeated.Revision != removed.Revision ||
		!slices.Equal(repeated.RemovedTasks, originalIDs) {
		t.Fatalf("retry removal: %+v (%v)", repeated, err)
	}
	if _, err := store.RestoreTask(ctx, redo[0].ID, TaskArchiveRequest{Version: redo[0].Version}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a batch ticket should be restored together: %v", err)
	}
	badRedo := slices.Clone(redo)
	badRedo[0].Version++
	if _, err := store.RedoTaskCreation(ctx, creationRequest, badRedo); !errors.Is(err, ErrConflict) {
		t.Fatalf("restore with an older receipt: %v", err)
	}
	if current := taskCreationSnapshot(t, store); !reflect.DeepEqual(current, after) {
		t.Fatalf("failed restore changed the workspace: %+v", current)
	}
	restored, err := store.RedoTaskCreation(ctx, creationRequest, redo)
	if err != nil || restored.Replayed || restored.Revision != removed.Revision+1 || len(restored.Tasks) != 2 {
		t.Fatalf("restore: %+v (%v)", restored, err)
	}
	stationary := separator.Tasks[0]
	if restored.Tasks[0].Position >= stationary.Position || restored.Tasks[1].Position <= stationary.Position {
		t.Fatalf("redo moved the stationary task from between the original cards: %+v", restored.Tasks)
	}
	for i, actual := range restored.Tasks {
		want := created.Tasks[i]
		want.Position, want.Version = actual.Position, want.Version+2
		if !reflect.DeepEqual(actual, want) {
			t.Fatalf("redo task: got %+v, want %+v", actual, want)
		}
	}
	repeated, err = store.RedoTaskCreation(ctx, creationRequest, redo)
	if err != nil || !repeated.Replayed || repeated.Revision != restored.Revision ||
		!reflect.DeepEqual(repeated.Tasks, restored.Tasks) {
		t.Fatalf("retry restore: %+v (%v)", repeated, err)
	}
}

func TestCreationHistoryProtectsChangesToAnyMember(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "交付")
	created, err := store.CreateTasks(ctx, TaskBatch{TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"},
		RequestID: creationRequest, Titles: []string{"第一项", "第二项"}})
	if err != nil {
		t.Fatal(err)
	}
	expected := creationVersions(created.Tasks, 0)
	assertUnchanged := func(versions []TopicVersion, wantConflict bool) {
		t.Helper()
		before := taskCreationSnapshot(t, store)
		_, err := store.UndoTaskCreation(ctx, creationRequest, versions)
		if wantConflict && !errors.Is(err, ErrConflict) {
			t.Fatalf("undo should refuse mismatched versions or IDs: %v", err)
		} else if !wantConflict {
			wantInvalid(t, err)
		}
		if after := taskCreationSnapshot(t, store); !reflect.DeepEqual(after, before) {
			t.Fatalf("failed undo mutated the workspace: %+v", after)
		}
	}
	assertUnchanged(expected[:1], true)
	last := created.Tasks[1]
	edited, err := store.RenameTopic(ctx, last.ID, TitleEdit{Version: last.Version, Title: "另一窗口的标题"})
	if err != nil {
		t.Fatal(err)
	}
	assertUnchanged(expected, true)
	expected[1].Version = edited.Tasks[0].Version
	if _, err := store.AddTaskImage(ctx, last.ID, "新验收.png", sampleImage(t, 10, 10)); err != nil {
		t.Fatal(err)
	}
	assertUnchanged(expected, false)
}

func TestCreationHistoryRestoresNestedPlansAndTheirDependencies(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "计划")
	existing := batch(t, store, p, []string{"工作流", "发布条件"}).Tasks
	plan, err := store.CreatePlan(ctx, PlanInput{ProjectID: p.ID, ParentID: existing[0].ID, RequestID: creationRequest,
		Items: []PlanItem{
			{Key: "second", Parent: "parent", Title: "第二项", Status: "review", DependsOn: []int64{existing[1].ID}},
			{Key: "parent", Title: "发布准备", DependsOnKeys: []string{"leaf"}},
			{Key: "first", Parent: "parent", Title: "第一项", DependsOnKeys: []string{"second"}},
			{Key: "leaf", Parent: "first", Title: "验收"},
		}})
	if err != nil {
		t.Fatal(err)
	}
	before := taskCreationSnapshot(t, store)
	undo, redo := creationVersions(plan.Tasks, 0), creationVersions(plan.Tasks, 1)
	removed, err := store.UndoTaskCreation(ctx, creationRequest, undo)
	if err != nil || removed.Revision != before.Revision+1 || len(removed.RemovedTasks) != len(plan.Tasks) {
		t.Fatalf("undo nested plan: %+v (%v)", removed, err)
	}
	if after := taskCreationSnapshot(t, store); !reflect.DeepEqual(after.Tasks, existing) {
		t.Fatalf("undo nested plan left an unexpected task: %+v", after.Tasks)
	}
	restored, err := store.RedoTaskCreation(ctx, creationRequest, redo)
	if err != nil || restored.Revision != removed.Revision+1 || len(restored.Tasks) != len(plan.Tasks) {
		t.Fatalf("redo nested plan: %+v (%v)", restored, err)
	}
	for i, actual := range restored.Tasks {
		want := plan.Tasks[i]
		want.Position, want.Version = actual.Position, want.Version+2
		if !reflect.DeepEqual(actual, want) {
			t.Fatalf("redo task: got %+v, want %+v", actual, want)
		}
	}
	if restored.Tasks[0].Position >= restored.Tasks[2].Position {
		t.Fatalf("redo changed the original sibling order: %+v", restored.Tasks)
	}
	repeated, err := store.RedoTaskCreation(ctx, creationRequest, redo)
	if err != nil || !repeated.Replayed || repeated.Revision != restored.Revision ||
		!reflect.DeepEqual(repeated.Tasks, restored.Tasks) {
		t.Fatalf("retry nested restore: %+v (%v)", repeated, err)
	}
}

func TestCreationHistoryProtectsExternalPlanDependents(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "计划")
	plan, err := store.CreatePlan(ctx, PlanInput{ProjectID: p.ID, RequestID: creationRequest,
		Items: []PlanItem{
			{Key: "parent", Title: "父任务", DependsOnKeys: []string{"child"}},
			{Key: "child", Parent: "parent", Title: "子任务"},
		}})
	if err != nil {
		t.Fatal(err)
	}
	_, err = store.CreateTasks(ctx, TaskBatch{Titles: []string{"其他工作"},
		TaskFields: TaskFields{ProjectID: p.ID, Status: "todo", DependsOn: []int64{plan.Tasks[0].ID}}})
	if err != nil {
		t.Fatal(err)
	}
	before := taskCreationSnapshot(t, store)
	_, err = store.UndoTaskCreation(ctx, creationRequest, creationVersions(plan.Tasks, 0))
	wantInvalid(t, err)
	if after := taskCreationSnapshot(t, store); !reflect.DeepEqual(after, before) {
		t.Fatalf("failed undo changed the plan or its dependencies: %+v", after)
	}
}

func TestCreationHistoryRetainsAndExpiresWholeMaximumBatches(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "归档")
	titles := make([]string, maxCreationTasks)
	for i := range titles {
		titles[i] = "批量任务"
	}
	first := TaskBatch{TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"}, Titles: titles, RequestID: creationRequest}
	for _, requestID := range []string{creationRequest, "ae7fb0ea-df74-4252-b7c0-0b2969466de9"} {
		input := first
		input.RequestID = requestID
		created, err := store.CreateTasks(ctx, input)
		if err != nil {
			t.Fatal(err)
		}
		removed, err := store.UndoTaskCreation(ctx, requestID, creationVersions(created.Tasks, 0))
		if err != nil || len(removed.RemovedTasks) != maxCreationTasks {
			t.Fatalf("undo maximum batch: %d (%v)", len(removed.RemovedTasks), err)
		}
	}
	rows, err := store.db.Query("SELECT creation_id, count(*) FROM task_deletions GROUP BY creation_id")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	if !rows.Next() {
		t.Fatalf("missing latest batch: %v", rows.Err())
	}
	var requestID string
	var count int
	if err := rows.Scan(&requestID, &count); err != nil || requestID == creationRequest || count != maxCreationTasks || rows.Next() {
		t.Fatalf("archive contains part of a batch: %s %d (%v)", requestID, count, err)
	}
}
