package workspace

import (
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"sort"
	"testing"
)

func TestOutlineMigratesExistingWorkspace(t *testing.T) {
	file := filepath.Join(t.TempDir(), "workspace.db")
	raw, err := sql.Open("sqlite3", file)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := raw.ExecContext(ctx, schema+`
		INSERT INTO projects(id, name, color) VALUES (1,'既有项目','violet');
		INSERT INTO tasks(id,project_id,title,status,owner,notes,link,version) VALUES
		(2,1,'确认方案','done','我','原有备注','https://example.com/past',3),
		(8,1,'待验收','review','Codex','','',2);
		INSERT INTO dependencies VALUES (8,2);
		UPDATE workspace_meta SET revision=15;
	`); err != nil {
		t.Fatal(err)
	}
	if err := raw.Close(); err != nil {
		t.Fatal(err)
	}

	store, err := Open(ctx, file)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	out, err := store.Snapshot(ctx, true)
	if err != nil || out.Revision != 15 || out.Format != 2 || len(out.Tasks) != 2 {
		t.Fatalf("migrated workspace: %+v %v", out, err)
	}
	first, next := out.Tasks[0], out.Tasks[1]
	if first.ID != 2 || next.ID != 8 || first.Version != 3 || first.Notes != "原有备注" ||
		first.Link != "https://example.com/past" || next.Owner != "Codex" || next.Status != "review" ||
		first.ParentID != 0 || next.ParentID != 0 || first.Position >= next.Position ||
		len(next.DependsOn) != 1 || next.DependsOn[0] != first.ID {
		t.Fatalf("migration changed prior task semantics: %+v %+v", first, next)
	}
	delta, err := store.CreateTasks(ctx, TaskBatch{TaskFields: TaskFields{ProjectID: 1, Status: "todo"},
		Placement: Placement{ParentID: 8}, Titles: []string{"子主题"}})
	if err != nil || delta.Tasks[0].ParentID != 8 {
		t.Fatalf("created child after migration: %+v, %v", delta, err)
	}
}

func TestOrderedInsertionAndRebalance(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "并行")
	left := batch(t, store, p, []string{"起点", "终点"}).Tasks
	known := map[int64]int64{left[0].ID: left[0].Position, left[1].ID: left[1].Position}
	respaced := false
	for i := 0; i < 26; i++ {
		change, err := store.CreateTasks(ctx, TaskBatch{TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"},
			Placement: Placement{BeforeID: left[1].ID}, Titles: []string{fmt.Sprintf("中间 %02d", i)}})
		if err != nil {
			t.Fatal(err)
		}
		if len(change.Tasks) != 1 || change.Reload != (len(change.TaskPositions) != 0) {
			t.Fatalf("creation and older-client reload hint: %+v", change)
		}
		for _, task := range change.TaskPositions {
			if previous, found := known[task.ID]; !found || previous == task.Position {
				t.Fatalf("expected a changed position for an existing sibling: %+v", task)
			}
			known[task.ID] = task.Position
		}
		newTask := change.Tasks[0]
		known[newTask.ID] = newTask.Position
		respaced = respaced || len(change.TaskPositions) != 0
	}
	data, err := store.Snapshot(ctx, false)
	if err != nil || !respaced {
		t.Fatalf("repeated insertion should respace an exhausted gap: %v, %v", respaced, err)
	}
	for _, task := range data.Tasks {
		if task.Position != known[task.ID] || task.Version != 1 {
			t.Fatalf("received positions should match stored order without changing sibling versions: %+v", task)
		}
	}
	ordered := data.Tasks
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].Position < ordered[j].Position })
	if ordered[0].Title != "起点" || ordered[len(ordered)-1].Title != "终点" {
		t.Fatalf("opening and closing siblings were moved: %+v", ordered)
	}
	for i, task := range ordered[1 : len(ordered)-1] {
		if task.Title != fmt.Sprintf("中间 %02d", i) || task.Position <= ordered[i].Position {
			t.Fatalf("ordered insertion %d: %+v", i, task)
		}
	}
	_, err = store.CreateTasks(ctx, TaskBatch{TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"},
		Placement: Placement{ParentID: left[0].ID, BeforeID: left[1].ID}, Titles: []string{"错误分组"}})
	if !errors.Is(err, ErrConflict) {
		t.Fatalf("stale sibling placement: %v", err)
	}
}

func TestInsertionHonorsAnchorsWithEqualPositions(t *testing.T) {
	for _, direction := range []string{"before", "after"} {
		t.Run(direction, func(t *testing.T) {
			store, _ := setup(t)
			p := project(t, store, "周末行程")
			tasks := batch(t, store, p, []string{"集合", "出发"}).Tasks
			if _, err := store.db.ExecContext(ctx, "UPDATE tasks SET position = ? WHERE id = ?", tasks[0].Position, tasks[1].ID); err != nil {
				t.Fatal(err)
			}
			where := Placement{BeforeID: tasks[1].ID}
			if direction == "after" {
				where = Placement{AfterID: tasks[0].ID}
			}
			change, err := store.CreateTasks(ctx, TaskBatch{TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"},
				Placement: where, Titles: []string{"清点行李"}})
			if err != nil || len(change.Tasks) != 1 || !slices.Equal(change.TaskPositions,
				[]TaskPosition{{ID: tasks[1].ID, Position: 2 * positionStep}}) {
				t.Fatalf("anchored insertion using a tied position: %+v %v", change, err)
			}
			if got := change.Tasks[0].Position; got != positionStep+positionStep/2 {
				t.Fatalf("expected the new task between the original tasks, at position %d", got)
			}
		})
	}
}

func TestRestoreReturnsResequencedSiblings(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "周末行程")
	tasks := batch(t, store, p, []string{"集合", "清点行李", "出发"}).Tasks
	if _, err := store.DeleteTask(ctx, tasks[1].ID, TaskArchiveRequest{Version: tasks[1].Version}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.ExecContext(ctx, "UPDATE tasks SET position = ? WHERE id = ?", tasks[0].Position+1, tasks[2].ID); err != nil {
		t.Fatal(err)
	}
	change, err := store.RestoreTask(ctx, tasks[1].ID, TaskArchiveRequest{Version: tasks[1].Version + 1})
	if err != nil || !change.Reload || len(change.Tasks) != 1 ||
		!slices.Equal(change.TaskPositions, []TaskPosition{{ID: tasks[2].ID, Position: 2 * positionStep}}) {
		t.Fatalf("restoring into an exhausted sibling gap: %+v, %v", change, err)
	}
	if restored := change.Tasks[0]; restored.ID != tasks[1].ID || restored.Position != positionStep+positionStep/2 {
		t.Fatalf("restored task should retain its original sibling order: %+v", restored)
	}
}

func TestCrossProjectBranchMoveAndRemoval(t *testing.T) {
	store, _ := setup(t)
	a := project(t, store, "甲")
	b := project(t, store, "乙")
	root := batch(t, store, a, []string{"父主题"}).Tasks[0]
	outside := batch(t, store, b, []string{"外部前置"}).Tasks[0]
	child, err := store.CreateTasks(ctx, TaskBatch{TaskFields: TaskFields{ProjectID: a.ID, Status: "review",
		DependsOn: []int64{outside.ID}}, Placement: Placement{ParentID: root.ID}, Titles: []string{"子主题"}})
	if err != nil {
		t.Fatal(err)
	}
	kid := child.Tasks[0]
	grandchild, err := store.CreateTasks(ctx, TaskBatch{TaskFields: TaskFields{ProjectID: a.ID, Status: "todo"},
		Placement: Placement{ParentID: kid.ID}, Titles: []string{"孙主题"}})
	if err != nil {
		t.Fatal(err)
	}
	nested := grandchild.Tasks[0]
	_, err = store.MoveTopic(ctx, root.ID, TopicMove{Placement: Placement{ParentID: kid.ID}, ProjectID: a.ID, Version: root.Version})
	wantInvalid(t, err)
	_, err = store.DeleteTask(ctx, root.ID, TaskArchiveRequest{Version: root.Version})
	wantInvalid(t, err)
	moved, err := store.MoveTopic(ctx, root.ID, TopicMove{Placement: Placement{ParentID: outside.ID}, ProjectID: b.ID, Version: root.Version})
	if err != nil || !moved.Reload || moved.Tasks[0].ParentID != outside.ID {
		t.Fatalf("move branch: %+v %v", moved, err)
	}
	slices.Sort(moved.MovedDescendants)
	if !slices.Equal(moved.MovedDescendants, []int64{kid.ID, nested.ID}) {
		t.Fatalf("unexpected descendant versions in receipt: %v", moved.MovedDescendants)
	}
	if descendant, err := store.Task(ctx, nested.ID); err != nil || descendant.Version != nested.Version+1 ||
		descendant.ProjectID != b.ID || descendant.ParentID != kid.ID {
		t.Fatalf("grandchild after move: %+v %v", descendant, err)
	}
	persisted, err := store.Task(ctx, kid.ID)
	if err != nil || persisted.ProjectID != b.ID || persisted.ParentID != root.ID || persisted.Version != 2 ||
		len(persisted.DependsOn) != 1 || persisted.DependsOn[0] != outside.ID || persisted.Status != "review" {
		t.Fatalf("child after move: %+v %v", persisted, err)
	}
	_, err = store.RenameTopic(ctx, kid.ID, TitleEdit{Title: "陈旧标题", Version: 1})
	if !errors.Is(err, ErrConflict) {
		t.Fatalf("stale child version: %v", err)
	}
	renamed, err := store.RenameTopic(ctx, kid.ID, TitleEdit{Title: "新版标题", Version: 2})
	if err != nil || renamed.Tasks[0].Title != "新版标题" ||
		renamed.Tasks[0].ParentID != root.ID || renamed.Tasks[0].ProjectID != b.ID {
		t.Fatalf("rename: %+v %v", renamed, err)
	}
	// Changing the project through the existing task editor relocates the branch too.
	editRoot := edit(moved.Tasks[0])
	editRoot.ProjectID = a.ID
	updated, err := store.EditTask(ctx, root.ID, editRoot)
	if err != nil || !updated.Reload || updated.Tasks[0].ParentID != 0 ||
		updated.Tasks[0].ProjectID != a.ID {
		t.Fatalf("move by task editor: %+v %v", updated, err)
	}
	persisted, err = store.Task(ctx, kid.ID)
	if err != nil || persisted.ProjectID != a.ID || persisted.ParentID != root.ID {
		t.Fatalf("child of moved root: %+v %v", persisted, err)
	}
}

func TestUndoBranchMoveRestoresParentAndSiblingOrder(t *testing.T) {
	store, _ := setup(t)
	source := project(t, store, "原项目")
	target := project(t, store, "目标项目")
	parent := batch(t, store, source, []string{"原父主题"}).Tasks[0]
	children, err := store.CreateTasks(ctx, TaskBatch{
		TaskFields: TaskFields{ProjectID: source.ID, Status: "todo"},
		Placement:  Placement{ParentID: parent.ID},
		Titles:     []string{"前项", "原主题", "后项"},
	})
	if err != nil {
		t.Fatal(err)
	}
	before, root, after := children.Tasks[0], children.Tasks[1], children.Tasks[2]
	destination := batch(t, store, target, []string{"目标父主题"}).Tasks[0]
	subtree, err := store.CreateTasks(ctx, TaskBatch{
		TaskFields: TaskFields{ProjectID: source.ID, Status: "review", DependsOn: []int64{destination.ID}},
		Placement:  Placement{ParentID: root.ID},
		Titles:     []string{"随主题移动的子项"},
	})
	if err != nil {
		t.Fatal(err)
	}
	child := subtree.Tasks[0]

	moved, err := store.MoveTopic(ctx, root.ID, TopicMove{
		Placement: Placement{ParentID: destination.ID}, ProjectID: target.ID, Version: root.Version,
	})
	want := TopicPlacement{ProjectID: source.ID, Placement: Placement{ParentID: parent.ID, BeforeID: after.ID}}
	if err != nil || moved.PreviousPlacement == nil || *moved.PreviousPlacement != want {
		t.Fatalf("move receipt: %+v, %v", moved.PreviousPlacement, err)
	}
	if _, err := store.RenameTopic(ctx, child.ID, TitleEdit{Title: "另一窗口编辑了子项", Version: child.Version + 1}); err != nil {
		t.Fatal(err)
	}
	undo := TopicMove{ProjectID: want.ProjectID, Placement: want.Placement, Version: moved.Tasks[0].Version}
	restored, err := store.MoveTopic(ctx, root.ID, undo)
	if err != nil || !restored.Reload || restored.Tasks[0].ParentID != parent.ID {
		t.Fatalf("restore move: %+v %v", restored, err)
	}
	out, err := store.Snapshot(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	sort.Slice(out.Tasks, func(i, j int) bool { return out.Tasks[i].Position < out.Tasks[j].Position })
	siblings := []int64{}
	for _, task := range out.Tasks {
		if task.ParentID == parent.ID {
			siblings = append(siblings, task.ID)
		}
		if task.ID == child.ID && (task.ProjectID != source.ID || task.ParentID != root.ID ||
			task.Title != "另一窗口编辑了子项" || !slices.Equal(task.DependsOn, []int64{destination.ID})) {
			t.Fatalf("restoring the branch lost a child edit or link: %+v", task)
		}
	}
	if !slices.Equal(siblings, []int64{before.ID, root.ID, after.ID}) {
		t.Fatalf("restored sibling order: %v", siblings)
	}
	if _, err := store.MoveTopic(ctx, root.ID, undo); !errors.Is(err, ErrConflict) {
		t.Fatalf("second use of the undo receipt: %v", err)
	}
}

func TestUndoBranchMoveDeclinesAMissingPreviousSibling(t *testing.T) {
	store, _ := setup(t)
	from := project(t, store, "甲")
	to := project(t, store, "乙")
	items := batch(t, store, from, []string{"前项", "尾项"}).Tasks
	moved, err := store.MoveTopic(ctx, items[1].ID, TopicMove{ProjectID: to.ID, Version: items[1].Version})
	if err != nil || moved.PreviousPlacement == nil || moved.PreviousPlacement.AfterID != items[0].ID {
		t.Fatalf("move receipt for last sibling: %+v, %v", moved.PreviousPlacement, err)
	}
	if _, err := store.MoveTopic(ctx, items[0].ID, TopicMove{ProjectID: to.ID, Version: items[0].Version}); err != nil {
		t.Fatal(err)
	}
	undo := TopicMove{ProjectID: from.ID, Placement: moved.PreviousPlacement.Placement, Version: moved.Tasks[0].Version}
	_, err = store.MoveTopic(ctx, items[1].ID, undo)
	if !errors.Is(err, ErrConflict) {
		t.Fatalf("restored beside a sibling that left the group: %v", err)
	}
	task, err := store.Task(ctx, items[1].ID)
	if err != nil || task.ProjectID != to.ID || task.Version != moved.Tasks[0].Version {
		t.Fatalf("a rejected undo changed the task: %+v, %v", task, err)
	}
	if _, err := store.DeleteProject(ctx, from.ID, from.Version); err != nil {
		t.Fatal(err)
	}
	_, err = store.MoveTopic(ctx, task.ID, undo)
	wantInvalid(t, err)
	if _, err := store.DeleteTask(ctx, task.ID, TaskArchiveRequest{Version: task.Version}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.MoveTopic(ctx, task.ID, undo); !errors.Is(err, ErrNotFound) {
		t.Fatalf("undo of deleted task: %v", err)
	}
}

func TestEditTaskRestoresFieldsAndPlacementInOneWrite(t *testing.T) {
	store, _ := setup(t)
	source := project(t, store, "原项目")
	target := project(t, store, "目标项目")
	parent := batch(t, store, source, []string{"分支"}).Tasks[0]
	destination := batch(t, store, target, []string{"前置"}).Tasks[0]
	children, err := store.CreateTasks(ctx, TaskBatch{
		TaskFields: TaskFields{ProjectID: source.ID, Status: "todo", Notes: "原说明"},
		Placement:  Placement{ParentID: parent.ID},
		Titles:     []string{"原任务", "相邻任务"},
	})
	if err != nil {
		t.Fatal(err)
	}
	root, sibling := children.Tasks[0], children.Tasks[1]
	subtree, err := store.CreateTasks(ctx, TaskBatch{
		TaskFields: TaskFields{ProjectID: source.ID, Status: "todo"},
		Placement:  Placement{ParentID: root.ID},
		Titles:     []string{"后代"},
	})
	if err != nil {
		t.Fatal(err)
	}
	child := subtree.Tasks[0]

	input := edit(root, destination.ID)
	input.ProjectID, input.Title, input.Status, input.Notes = target.ID, "新任务", "review", "新说明"
	saved, err := store.EditTask(ctx, root.ID, input)
	want := TopicPlacement{Placement: Placement{ParentID: parent.ID, BeforeID: sibling.ID}, ProjectID: source.ID}
	if err != nil || saved.PreviousPlacement == nil || *saved.PreviousPlacement != want ||
		!slices.Equal(saved.MovedDescendants, []int64{child.ID}) || !saved.Reload ||
		saved.Tasks[0].Version != root.Version+1 {
		t.Fatalf("edit receipt: %+v, %v", saved, err)
	}
	conflicting := edit(root)
	conflicting.Version, conflicting.Placement = saved.Tasks[0].Version, &Placement{ParentID: child.ID}
	conflicting.ProjectID = target.ID
	_, err = store.EditTask(ctx, root.ID, conflicting)
	wantInvalid(t, err)
	persisted, err := store.Task(ctx, root.ID)
	if err != nil || persisted.Title != "新任务" || persisted.Notes != "新说明" || persisted.Status != "review" ||
		persisted.ProjectID != target.ID || persisted.ParentID != 0 || persisted.Version != saved.Tasks[0].Version ||
		!slices.Equal(persisted.DependsOn, []int64{destination.ID}) {
		t.Fatalf("rejected placement changed details: %+v, %v", persisted, err)
	}

	restore := edit(root)
	restore.Version, restore.Placement = saved.Tasks[0].Version, &saved.PreviousPlacement.Placement
	restored, err := store.EditTask(ctx, root.ID, restore)
	if err != nil {
		t.Fatal(err)
	}
	task := restored.Tasks[0]
	if task.ProjectID != source.ID || task.ParentID != parent.ID || task.Position >= sibling.Position ||
		task.Title != root.Title || task.Notes != root.Notes || task.Status != root.Status || len(task.DependsOn) != 0 ||
		task.Version != root.Version+2 || restored.PreviousPlacement == nil || restored.PreviousPlacement.ProjectID != target.ID {
		t.Fatalf("restore receipt: %+v", restored)
	}
	if task, err := store.Task(ctx, child.ID); err != nil || task.ProjectID != source.ID ||
		task.ParentID != root.ID || task.Version != child.Version+2 {
		t.Fatalf("restored descendant: %+v, %v", task, err)
	}
	if _, err := store.EditTask(ctx, root.ID, restore); !errors.Is(err, ErrConflict) {
		t.Fatalf("second use of the edit receipt: %v", err)
	}
}

func TestConcurrentReparentCannotCreateCycle(t *testing.T) {
	store, path := setup(t)
	p := project(t, store, "同时修改")
	nodes := batch(t, store, p, []string{"甲", "乙"}).Tasks
	other, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	start := make(chan struct{})
	results := make(chan error, 2)
	for i, s := range []*Store{store, other} {
		go func(i int, s *Store) {
			<-start
			_, err := s.MoveTopic(ctx, nodes[i].ID, TopicMove{Placement: Placement{ParentID: nodes[1-i].ID},
				ProjectID: p.ID, Version: 1})
			results <- err
		}(i, s)
	}
	close(start)
	first, second := <-results, <-results
	if first != nil && second == nil {
		first, second = second, first
	}
	if first != nil {
		t.Fatalf("one branch move should succeed, got %v and %v", first, second)
	}
	wantInvalid(t, second)
}
