package workspace

import (
	"errors"
	"fmt"
	"reflect"
	"testing"
)

func TestTaskVersionsSurviveRestart(t *testing.T) {
	store, path := setup(t)
	p := project(t, store, "计划")
	tasks := batch(t, store, p, []string{"发布准备", "核对安装包", "验收"}).Tasks
	parent, original, sibling := tasks[0], tasks[1], tasks[2]
	title, status, notes := "改写后的任务", "done", ""
	deps := []int64{parent.ID}
	patch := TaskPatch{Version: original.Version, RequestID: "99a3fdd7-20b3-4ddf-a6da-969d7944a933",
		Title: &title, Status: &status, Notes: &notes, ParentID: &parent.ID, DependsOn: &deps}
	change, err := store.PatchTask(ctx, original.ID, patch)
	if err != nil {
		t.Fatal(err)
	}
	wantReplay := change
	wantReplay.Replayed = true
	if replay, err := store.PatchTask(ctx, original.ID, patch); err != nil || !reflect.DeepEqual(replay, wantReplay) {
		t.Fatalf("retry: %+v, %v", replay, err)
	}
	written := change.Tasks[0]
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store, err = Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	page, err := store.TaskVersions(ctx, original.ID, 0)
	if err != nil || len(page.Versions) != 1 || page.Versions[0].Operation != "patch" ||
		!reflect.DeepEqual(page.Versions[0].Task, original) {
		t.Fatalf("stored revisions: %+v, %v", page, err)
	}
	input := RestoreVersionRequest{Version: original.Version, RequestID: "0d58c977-0ee4-4e0e-922d-965fd30220e6"}
	if _, err := store.RestoreTaskVersion(ctx, original.ID, original.Version, input); !errors.Is(err, ErrConflict) {
		t.Fatalf("restored over a concurrent write: %v", err)
	}
	input.Version = written.Version
	restored, err := store.RestoreTaskVersion(ctx, original.ID, original.Version, input)
	if err != nil {
		t.Fatal(err)
	}
	got := restored.Tasks[0]
	if got.Version != written.Version+1 || got.Position >= sibling.Position {
		t.Fatalf("restored version or location: %+v", got)
	}
	if got.UpdatedAt == "" {
		t.Fatalf("restored task missing updatedAt: %+v", got)
	}
	got.Version, got.Position, got.UpdatedAt = original.Version, original.Position, original.UpdatedAt
	if !reflect.DeepEqual(got, original) {
		t.Fatalf("restored task = %+v, want %+v", got, original)
	}
	page, err = store.TaskVersions(ctx, original.ID, 0)
	if err != nil || len(page.Versions) != 2 || page.Versions[0].Operation != "restore-version" ||
		!reflect.DeepEqual(page.Versions[0].Task, written) {
		t.Fatalf("restore should keep the replaced version: %+v, %v", page, err)
	}
}

func TestTaskHistoryPagesCarryTheLiveVersionWithoutRepeatingRows(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "计划")
	task := batch(t, store, p, []string{"出发"}).Tasks[0]
	for i := 0; i < versionPageSize+2; i++ {
		updated, err := store.RenameTopic(ctx, task.ID, TitleEdit{Version: task.Version, Title: fmt.Sprintf("出发 %d", i+1)})
		if err != nil {
			t.Fatal(err)
		}
		task = updated.Tasks[0]
	}
	first, err := store.TaskVersions(ctx, task.ID, 0)
	if err != nil || first.CurrentVersion != task.Version || len(first.Versions) != versionPageSize || first.NextBefore != 3 {
		t.Fatalf("first history page: %+v, %v", first, err)
	}
	changed, err := store.RenameTopic(ctx, task.ID, TitleEdit{Version: task.Version, Title: "再次核对时间"})
	if err != nil {
		t.Fatal(err)
	}
	older, err := store.TaskVersions(ctx, task.ID, first.NextBefore)
	if err != nil || older.CurrentVersion != changed.Tasks[0].Version || len(older.Versions) != 2 || older.NextBefore != 0 {
		t.Fatalf("older history page: %+v, %v", older, err)
	}
	if older.Versions[0].Task.Version != 2 || older.Versions[1].Task.Version != 1 {
		t.Fatalf("the history cursor picked the wrong records: %+v", older.Versions)
	}
}

func TestRecycleBinRestoresDisplacedBranchAndImagesToInbox(t *testing.T) {
	store, file := setup(t)
	p := project(t, store, "归档后移除")
	tasks := batch(t, store, p, []string{"原前置", "交接记录"}).Tasks
	prerequisite, root := tasks[0], tasks[1]
	children, err := store.CreateTasks(ctx, TaskBatch{
		TaskFields: TaskFields{ProjectID: p.ID, Status: "todo", DependsOn: []int64{prerequisite.ID}},
		Placement:  Placement{ParentID: root.ID}, Titles: []string{"交接照片"},
	})
	if err != nil {
		t.Fatal(err)
	}
	child := children.Tasks[0]
	picture := sampleImage(t, 96, 56)
	if _, err := store.AddTaskImage(ctx, child.ID, "交接.png", picture); err != nil {
		t.Fatal(err)
	}
	if _, err := store.DeleteTask(ctx, root.ID, TaskArchiveRequest{
		Version: root.Version, Descendants: []TopicVersion{{ID: child.ID, Version: child.Version}},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.DeleteTask(ctx, prerequisite.ID, TaskArchiveRequest{Version: prerequisite.Version}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.DeleteProject(ctx, p.ID, p.Version); err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store, err = Open(ctx, file)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	trash, err := store.Trash(ctx, 0)
	if err != nil || len(trash.Branches) != 2 || trash.Branches[1].ID != root.ID ||
		trash.Branches[1].TaskCount != 2 || trash.Branches[1].Project != "" || trash.Branches[1].RemovedOn <= 0 {
		t.Fatalf("persistent trash: %+v, %v", trash, err)
	}
	_, err = store.RestoreTask(ctx, root.ID, TaskArchiveRequest{Version: root.Version + 1})
	wantInvalid(t, err)
	change, err := store.RestoreTask(ctx, root.ID, TaskArchiveRequest{Version: root.Version + 1, ToInbox: true,
		ClientID: "506644ef-19e7-4a07-ae64-92787c354e76"})
	if err != nil || len(change.Projects) != 1 || change.Projects[0].Name != "收集箱" || len(change.Tasks) != 2 ||
		change.Tasks[0].ProjectID != change.Projects[0].ID || change.Tasks[1].ParentID != root.ID || len(change.Tasks[1].DependsOn) != 0 {
		t.Fatalf("displaced branch restore: %+v, %v", change, err)
	}
	saved, err := store.Task(ctx, child.ID)
	if err != nil || len(saved.Images) != 1 || saved.Images[0].Name != "交接.png" {
		t.Fatalf("image lost: %+v, %v", saved, err)
	}
	trash, err = store.Trash(ctx, 0)
	if err != nil || len(trash.Branches) != 1 || trash.Branches[0].ID != prerequisite.ID {
		t.Fatalf("restoring removed unrelated entries: %+v, %v", trash, err)
	}
}
