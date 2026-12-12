package workspace

import (
	"bytes"
	"errors"
	"reflect"
	"slices"
	"testing"
)

func TestDeleteAndRestoreBranchIncludingInternalLinksAndImages(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "搬家")
	roots := batch(t, store, p, []string{"原前项", "交接钥匙", "原后项"}).Tasks
	root := roots[1]
	child, err := store.CreateTasks(ctx, TaskBatch{
		TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"},
		Placement:  Placement{ParentID: root.ID}, Titles: []string{"整理钥匙", "留备用钥匙"},
	})
	if err != nil {
		t.Fatal(err)
	}
	for i := range child.Tasks {
		child.Tasks[i].Position = int64(i + 1)
		if _, err := store.db.Exec("UPDATE tasks SET position = ? WHERE id = ?", child.Tasks[i].Position, child.Tasks[i].ID); err != nil {
			t.Fatal(err)
		}
	}
	grandchild, err := store.CreateTasks(ctx, TaskBatch{
		TaskFields: TaskFields{ProjectID: p.ID, Status: "review", Notes: "交接后的照片", DependsOn: []int64{roots[0].ID}},
		Placement:  Placement{ParentID: child.Tasks[0].ID}, Titles: []string{"拍好照片"},
	})
	if err != nil {
		t.Fatal(err)
	}
	leaf := grandchild.Tasks[0]
	edited, err := store.EditTask(ctx, root.ID, TaskEdit{
		TaskFields: TaskFields{ProjectID: p.ID, Status: "todo", DependsOn: []int64{leaf.ID}},
		Title:      root.Title, Version: root.Version,
	})
	if err != nil {
		t.Fatal(err)
	}
	root = edited.Tasks[0]
	picture := sampleImage(t, 96, 56)
	if _, err := store.AddTaskImage(ctx, leaf.ID, "交接记录.png", picture); err != nil {
		t.Fatal(err)
	}
	leaf, err = store.Task(ctx, leaf.ID)
	if err != nil {
		t.Fatal(err)
	}
	descendants := []TopicVersion{{ID: leaf.ID, Version: leaf.Version},
		{ID: child.Tasks[1].ID, Version: child.Tasks[1].Version}, {ID: child.Tasks[0].ID, Version: child.Tasks[0].Version}}
	expectRemoved := []int64{root.ID, child.Tasks[0].ID, child.Tasks[1].ID, leaf.ID}
	deletion := TaskArchiveRequest{Version: root.Version, ClientID: archiveWindow, Descendants: descendants}
	deleted, err := store.DeleteTask(ctx, root.ID, deletion)
	if err != nil || !slices.Equal(deleted.RemovedTasks, expectRemoved) {
		t.Fatalf("delete branch: %+v (%v)", deleted, err)
	}
	current, err := store.Snapshot(ctx, true)
	if err != nil || !reflect.DeepEqual(current.Tasks, []Task{roots[0], roots[2]}) {
		t.Fatalf("unrelated tasks changed: %+v (%v)", current, err)
	}
	repeated, err := store.DeleteTask(ctx, root.ID, deletion)
	if err != nil || !repeated.Replayed || repeated.Revision != deleted.Revision || !slices.Equal(repeated.RemovedTasks, expectRemoved) {
		t.Fatalf("delete replay: %+v (%v)", repeated, err)
	}
	altered := deletion
	altered.Descendants = descendants[:2]
	if _, err := store.DeleteTask(ctx, root.ID, altered); !errors.Is(err, ErrConflict) {
		t.Fatalf("replayed a different branch: %v", err)
	}
	if _, err := store.RestoreTask(ctx, leaf.ID, TaskArchiveRequest{Version: leaf.Version + 1}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("restored part of an archived branch: %v", err)
	}

	restoration := TaskArchiveRequest{Version: root.Version + 1, ClientID: archiveWindow}
	restored, err := store.RestoreTask(ctx, root.ID, restoration)
	if err != nil || len(restored.Tasks) != 4 || restored.Revision != deleted.Revision+1 {
		t.Fatalf("restore branch: %+v (%v)", restored, err)
	}
	if restored.Tasks[0].Position <= roots[0].Position || restored.Tasks[0].Position >= roots[2].Position ||
		restored.Tasks[1].Position >= restored.Tasks[2].Position {
		t.Fatalf("restore changed sibling order: %+v", restored.Tasks)
	}
	for i, before := range []Task{root, child.Tasks[0], child.Tasks[1], leaf} {
		want := before
		want.Version += 2
		after, err := store.Task(ctx, restored.Tasks[i].ID)
		if err != nil || !reflect.DeepEqual(after, want) {
			t.Fatalf("restored task: got %+v, want %+v", after, want)
		}
	}
	_, _, data, err := store.TaskImage(ctx, leaf.ID, leaf.Images[0].ID, false)
	if err != nil || !bytes.Equal(data, picture) {
		t.Fatalf("descendant attachment was not restored: %v", err)
	}
	repeated, err = store.RestoreTask(ctx, root.ID, restoration)
	if err != nil || !repeated.Replayed || repeated.Revision != restored.Revision || !reflect.DeepEqual(repeated.Tasks, restored.Tasks) {
		t.Fatalf("restore replay: %+v (%v)", repeated, err)
	}
	if _, err := store.RenameTopic(ctx, leaf.ID, TitleEdit{Version: leaf.Version + 2, Title: "已重新核对照片"}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.RestoreTask(ctx, root.ID, restoration); !errors.Is(err, ErrConflict) {
		t.Fatalf("replayed a restore after a descendant changed: %v", err)
	}
}

func TestDeleteBranchRequiresTheConfirmedDescendantsAndKeepsOutsideDependents(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "搬家")
	root := batch(t, store, p, []string{"旧房交接"}).Tasks[0]
	child, err := store.CreateTasks(ctx, TaskBatch{
		TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"},
		Placement:  Placement{ParentID: root.ID}, Titles: []string{"核对地址"},
	})
	if err != nil {
		t.Fatal(err)
	}
	note := child.Tasks[0]
	deletion := TaskArchiveRequest{Version: root.Version, Descendants: []TopicVersion{}}
	if _, err := store.DeleteTask(ctx, root.ID, deletion); !errors.Is(err, ErrConflict) {
		t.Fatalf("deleted a branch with a new child: %v", err)
	}
	deletion.Descendants = []TopicVersion{{ID: note.ID, Version: note.Version - 1}}
	if _, err := store.DeleteTask(ctx, root.ID, deletion); !errors.Is(err, ErrConflict) {
		t.Fatalf("deleted a different version of a child: %v", err)
	}
	created, err := store.CreateTasks(ctx, TaskBatch{
		TaskFields: TaskFields{ProjectID: p.ID, Status: "todo", DependsOn: []int64{note.ID}}, Titles: []string{"通知下一位租户"},
	})
	if err != nil {
		t.Fatal(err)
	}
	deletion.Descendants[0].Version = note.Version
	_, err = store.DeleteTask(ctx, root.ID, deletion)
	wantInvalid(t, err)
	workspace, err := store.Snapshot(ctx, true)
	if err != nil || workspace.Revision != created.Revision || len(workspace.Tasks) != 3 {
		t.Fatalf("refusing the deletion changed data: %+v (%v)", workspace, err)
	}
	deletion.Descendants = make([]TopicVersion, maxArchivedTasks)
	_, err = store.DeleteTask(ctx, root.ID, deletion)
	wantInvalid(t, err)
}
