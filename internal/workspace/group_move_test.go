package workspace

import (
	"errors"
	"reflect"
	"slices"
	"testing"
)

func versionsFor(tasks ...Task) []TopicVersion {
	values := make([]TopicVersion, 0, len(tasks))
	for _, task := range tasks {
		values = append(values, TopicVersion{ID: task.ID, Version: task.Version})
	}
	return values
}

func siblingIDs(t *testing.T, store *Store, projectID, parentID int64) []int64 {
	t.Helper()
	rows, err := store.db.QueryContext(ctx,
		"SELECT id FROM tasks WHERE project_id = ? AND parent_id IS NULLIF(?, 0) ORDER BY position, id", projectID, parentID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return ids
}

func TestMoveTopicGroupRestoresSeparatedSiblingRunsAroundStationaryTasks(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "项目")
	tasks := batch(t, store, p, []string{"A", "B", "C", "D", "E"}).Tasks
	original := siblingIDs(t, store, p.ID, 0)
	change, err := store.MoveTopicGroups(ctx, TopicGroupEdit{Moves: []TopicMoveGroup{{
		TopicPlacement: TopicPlacement{ProjectID: p.ID, Placement: Placement{BeforeID: tasks[4].ID}},
		Tasks:          versionsFor(tasks[0], tasks[2]),
	}}})
	if err != nil || len(change.PreviousMoves) != 2 || change.Revision != 3 {
		t.Fatalf("move: %+v (%v)", change, err)
	}
	landed := []int64{tasks[1].ID, tasks[3].ID, tasks[0].ID, tasks[2].ID, tasks[4].ID}
	if actual := siblingIDs(t, store, p.ID, 0); !reflect.DeepEqual(actual, landed) {
		t.Fatalf("moved order %v, want %v", actual, landed)
	}
	undo, err := store.MoveTopicGroups(ctx, TopicGroupEdit{Moves: change.PreviousMoves})
	if err != nil || undo.Revision != 4 || !reflect.DeepEqual(siblingIDs(t, store, p.ID, 0), original) {
		t.Fatalf("undo: %+v (%v)", undo, err)
	}
	redo, err := store.MoveTopicGroups(ctx, TopicGroupEdit{Moves: undo.PreviousMoves})
	if err != nil || redo.Revision != 5 || !reflect.DeepEqual(siblingIDs(t, store, p.ID, 0), landed) {
		t.Fatalf("redo: %+v (%v)", redo, err)
	}
}

func TestGroupMovePreservesBranchHistoryAcrossRestart(t *testing.T) {
	store, path := setup(t)
	source := project(t, store, "周末出行")
	destination := project(t, store, "以后再看")
	parent := batch(t, store, source, []string{"筹备"}).Tasks[0]
	roots, err := store.CreateTasks(ctx, TaskBatch{
		TaskFields: TaskFields{ProjectID: source.ID, Status: "todo"},
		Placement:  Placement{ParentID: parent.ID}, Titles: []string{"核对路线", "预订住宿"},
	})
	if err != nil {
		t.Fatal(err)
	}
	first, second := roots.Tasks[0], roots.Tasks[1]
	children, err := store.CreateTasks(ctx, TaskBatch{
		TaskFields: TaskFields{ProjectID: source.ID, Status: "todo"},
		Placement:  Placement{ParentID: first.ID}, Titles: []string{"核查班次"},
	})
	if err != nil {
		t.Fatal(err)
	}
	child := children.Tasks[0]
	input := TopicGroupEdit{
		RequestID: "e0428f5b-9c63-4144-890a-750186bfc750",
		Moves: []TopicMoveGroup{{
			TopicPlacement: TopicPlacement{ProjectID: destination.ID},
			Tasks:          versionsFor(first, second),
		}},
	}
	moved, err := store.MoveTopicGroups(ctx, input)
	if err != nil || len(moved.Tasks) != 2 {
		t.Fatalf("move: %+v, %v", moved, err)
	}
	wantReplay := moved
	wantReplay.Replayed = true
	if replay, err := store.MoveTopicGroups(ctx, input); err != nil || !reflect.DeepEqual(replay, wantReplay) {
		t.Fatalf("retry: %+v, %v", replay, err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store, err = Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	for index, original := range roots.Tasks {
		history, err := store.TaskVersions(ctx, original.ID, 0)
		if err != nil || history.CurrentVersion != moved.Tasks[index].Version || len(history.Versions) != 1 ||
			history.Versions[0].Operation != "group-placement" || !reflect.DeepEqual(history.Versions[0].Task, original) {
			t.Fatalf("history for %d: %+v, %v", original.ID, history, err)
		}
	}

	restored, err := store.RestoreTaskVersion(ctx, first.ID, first.Version, RestoreVersionRequest{
		Version: moved.Tasks[0].Version, RequestID: "fe0cb8ec-df5e-498d-97ff-4337b38a31ec",
	})
	if err != nil || len(restored.Tasks) != 1 || restored.Tasks[0].ParentID != parent.ID ||
		restored.Tasks[0].ProjectID != source.ID {
		t.Fatalf("restore: %+v, %v", restored, err)
	}
	if detail, err := store.Task(ctx, child.ID); err != nil || detail.ParentID != first.ID || detail.ProjectID != source.ID {
		t.Fatalf("descendant did not return with the branch: %+v, %v", detail, err)
	}
	if detail, err := store.Task(ctx, second.ID); err != nil || detail.ParentID != 0 || detail.ProjectID != destination.ID {
		t.Fatalf("restoring one branch affected another: %+v, %v", detail, err)
	}
}

func TestMoveTopicGroupsReturnAllAdjustedPositionsInOneRevision(t *testing.T) {
	store, _ := setup(t)
	source := project(t, store, "筹备")
	tasks := batch(t, store, source, []string{"查看路线", "联系住宿"}).Tasks
	groups := make([]TopicMoveGroup, 0, len(tasks))
	var adjusted []TaskPosition
	var orders [][]int64
	for index, name := range []string{"去程", "抵达"} {
		dest := project(t, store, name)
		siblings := batch(t, store, dest, []string{"开始", "结束"}).Tasks
		if _, err := store.db.ExecContext(ctx, "UPDATE tasks SET position = ? WHERE id = ?", siblings[0].Position+1, siblings[1].ID); err != nil {
			t.Fatal(err)
		}
		groups = append(groups, TopicMoveGroup{
			TopicPlacement: TopicPlacement{ProjectID: dest.ID, Placement: Placement{AfterID: siblings[0].ID}},
			Tasks:          versionsFor(tasks[index]),
		})
		adjusted = append(adjusted, TaskPosition{ID: siblings[1].ID, Position: 2 * positionStep})
		orders = append(orders, []int64{siblings[0].ID, tasks[index].ID, siblings[1].ID})
	}
	original, err := store.Snapshot(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	invalid := slices.Clone(groups)
	invalid[1].AfterID = 999
	if _, err := store.MoveTopicGroups(ctx, TopicGroupEdit{Moves: invalid}); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected a stale anchor conflict after the first group's adjustment: %v", err)
	}
	if after, err := store.Snapshot(ctx, false); err != nil || !reflect.DeepEqual(after, original) {
		t.Fatalf("the rejected move should leave both sibling groups unchanged: %+v, %v", after, err)
	}
	for _, task := range tasks {
		page, err := store.TaskVersions(ctx, task.ID, 0)
		if err != nil || len(page.Versions) != 0 {
			t.Fatalf("failed group move left history for %d: %+v, %v", task.ID, page, err)
		}
	}
	change, err := store.MoveTopicGroups(ctx, TopicGroupEdit{Moves: groups})
	if err != nil || !change.Reload || !slices.Equal(change.TaskPositions, adjusted) ||
		len(change.Tasks) != len(tasks) || change.Revision != original.Revision+1 {
		t.Fatalf("both sibling adjustments should be part of the same revision: %+v, %v", change, err)
	}
	for index, group := range groups {
		if !slices.Equal(siblingIDs(t, store, group.ProjectID, 0), orders[index]) {
			t.Fatalf("group %d has the wrong sibling order", index)
		}
	}
}

func TestMoveTopicGroupKeepsSubtreesDependenciesAndSeparateSourceParents(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "原项目")
	dest := project(t, store, "目标项目")
	roots := batch(t, store, p, []string{"先完成", "任务甲", "任务乙", "留下"}).Tasks
	child := func(parent Task, title string, deps ...int64) Task {
		t.Helper()
		change, err := store.CreateTasks(ctx, TaskBatch{
			Placement: Placement{ParentID: parent.ID}, Titles: []string{title},
			TaskFields: TaskFields{ProjectID: p.ID, Status: "todo", DependsOn: deps},
		})
		if err != nil {
			t.Fatal(err)
		}
		return change.Tasks[0]
	}
	fromParent := roots[0]
	nested := child(fromParent, "并行记录", roots[1].ID)
	leaf := child(nested, "原稿", roots[0].ID)
	destination := batch(t, store, dest, []string{"复核"}).Tasks[0]
	before, _ := store.Snapshot(ctx, false)
	group := TopicMoveGroup{
		TopicPlacement: TopicPlacement{ProjectID: dest.ID, Placement: Placement{ParentID: destination.ID}},
		Tasks:          versionsFor(roots[1], nested, roots[2]),
	}
	moved, err := store.MoveTopicGroups(ctx, TopicGroupEdit{Moves: []TopicMoveGroup{group}})
	if err != nil || moved.Revision != before.Revision+1 || !moved.Reload || !reflect.DeepEqual(moved.MovedDescendants, []int64{leaf.ID}) {
		t.Fatalf("move: %+v (%v)", moved, err)
	}
	savedLeaf, err := store.Task(ctx, leaf.ID)
	if err != nil || savedLeaf.ProjectID != dest.ID || savedLeaf.ParentID != nested.ID || savedLeaf.Version != leaf.Version+1 ||
		!reflect.DeepEqual(savedLeaf.DependsOn, leaf.DependsOn) {
		t.Fatalf("subtree: %+v (%v)", savedLeaf, err)
	}
	want := []int64{roots[1].ID, nested.ID, roots[2].ID}
	if actual := siblingIDs(t, store, dest.ID, destination.ID); !reflect.DeepEqual(actual, want) {
		t.Fatalf("moved order %v, want %v", actual, want)
	}
	restored, err := store.MoveTopicGroups(ctx, TopicGroupEdit{Moves: moved.PreviousMoves})
	if err != nil || restored.Revision != moved.Revision+1 || len(restored.Tasks) != 3 {
		t.Fatalf("restore: %+v (%v)", restored, err)
	}
	savedLeaf, err = store.Task(ctx, leaf.ID)
	if err != nil || savedLeaf.ProjectID != p.ID || savedLeaf.ParentID != nested.ID || savedLeaf.Version != leaf.Version+2 {
		t.Fatalf("restored subtree: %+v (%v)", savedLeaf, err)
	}
	if actual := siblingIDs(t, store, p.ID, fromParent.ID); !reflect.DeepEqual(actual, []int64{nested.ID}) {
		t.Fatalf("restored nested branch: %v", actual)
	}
	if actual := siblingIDs(t, store, p.ID, 0); !reflect.DeepEqual(actual, []int64{roots[0].ID, roots[1].ID, roots[2].ID, roots[3].ID}) {
		t.Fatalf("restored roots: %v", actual)
	}
}

func TestInvalidOrStaleTopicGroupLeavesTheWorkspaceUnchanged(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "来源")
	dest := project(t, store, "落点")
	roots := batch(t, store, p, []string{"甲", "乙"}).Tasks
	nested, err := store.CreateTasks(ctx, TaskBatch{Placement: Placement{ParentID: roots[0].ID}, Titles: []string{"子任务"},
		TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"}})
	if err != nil {
		t.Fatal(err)
	}
	child := nested.Tasks[0]
	origin, _ := store.Snapshot(ctx, false)
	group := func(projectID, parentID, beforeID int64, tasks ...Task) TopicMoveGroup {
		return TopicMoveGroup{TopicPlacement: TopicPlacement{
			ProjectID: projectID, Placement: Placement{ParentID: parentID, BeforeID: beforeID}}, Tasks: versionsFor(tasks...)}
	}
	stale, missing, unversioned := roots[1], roots[1], roots[1]
	stale.Version++
	missing.ID = 999
	unversioned.Version = 0
	for _, item := range []struct {
		name  string
		plan  []TopicMoveGroup
		cause error
	}{
		{"empty plan", nil, nil},
		{"empty group", []TopicMoveGroup{group(dest.ID, 0, 0)}, nil},
		{"duplicate source", []TopicMoveGroup{group(dest.ID, 0, 0, roots[0], roots[0])}, nil},
		{"invalid source version", []TopicMoveGroup{group(dest.ID, 0, 0, roots[0], unversioned)}, nil},
		{"nested sources", []TopicMoveGroup{group(dest.ID, 0, 0, roots[0], child)}, nil},
		{"moved anchor", []TopicMoveGroup{group(p.ID, 0, roots[0].ID, roots...)}, nil},
		{"own branch destination", []TopicMoveGroup{group(p.ID, child.ID, 0, roots...)}, nil},
		{"removed destination", []TopicMoveGroup{group(999, 0, 0, roots...)}, nil},
		{"stale second source", []TopicMoveGroup{group(dest.ID, 0, 0, roots[0], stale)}, ErrConflict},
		{"removed second source", []TopicMoveGroup{group(dest.ID, 0, 0, roots[0], missing)}, ErrNotFound},
		{"anchor absent after first write", []TopicMoveGroup{
			group(dest.ID, 0, 0, roots[0]), group(dest.ID, 0, 999, roots[1]),
		}, ErrConflict},
	} {
		t.Run(item.name, func(t *testing.T) {
			_, err := store.MoveTopicGroups(ctx, TopicGroupEdit{Moves: item.plan})
			if item.cause == nil {
				wantInvalid(t, err)
			} else if !errors.Is(err, item.cause) {
				t.Fatalf("want %v, got %v", item.cause, err)
			}
			actual, err := store.Snapshot(ctx, false)
			if err != nil || !reflect.DeepEqual(actual, origin) {
				t.Fatalf("rejected move changed the workspace: %+v (%v)", actual, err)
			}
		})
	}
	oversized := []TopicMoveGroup{{Tasks: make([]TopicVersion, maxGroupMove+1)}}
	_, err = store.MoveTopicGroups(ctx, TopicGroupEdit{Moves: oversized})
	wantInvalid(t, err)
}
