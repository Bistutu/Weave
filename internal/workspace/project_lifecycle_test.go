package workspace

import (
	"database/sql"
	"errors"
	"path/filepath"
	"slices"
	"testing"
)

func TestProjectOrderSurvivesReopenEditsAndBackupCopies(t *testing.T) {
	store, path := setup(t)
	first := project(t, store, "路线")
	second := project(t, store, "行李")
	third := project(t, store, "照片")
	input := ProjectOrder{Before: []int64{first.ID, second.ID, third.ID}, Order: []int64{third.ID, first.ID, second.ID}}
	changed, err := store.ReorderProjects(ctx, input)
	if err != nil || len(changed.Projects) != 3 {
		t.Fatalf("reorder: %+v, %v", changed, err)
	}
	if replay, err := store.ReorderProjects(ctx, input); err != nil || !replay.Replayed || replay.Revision != changed.Revision {
		t.Fatalf("duplicate request: %+v, %v", replay, err)
	}
	if _, err := store.ReorderProjects(ctx, ProjectOrder{Before: input.Before, Order: []int64{first.ID, third.ID, second.ID}}); !errors.Is(err, ErrConflict) {
		t.Fatalf("overwrote a newer order: %v", err)
	}
	if _, err := store.ReorderProjects(ctx, ProjectOrder{Before: input.Order, Order: []int64{first.ID, third.ID, first.ID}}); err == nil {
		t.Fatal("accepted duplicate project")
	}
	if _, err := store.SaveProject(ctx, second.ID, ProjectInput{Name: "出发物品", Color: second.Color, Version: second.Version}); err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	assertProjectNames := func(store *Store, expected []string) {
		t.Helper()
		snapshot, err := store.Snapshot(ctx, false)
		names := make([]string, 0, len(snapshot.Projects))
		for _, project := range snapshot.Projects {
			names = append(names, project.Name)
		}
		if err != nil || !slices.Equal(names, expected) {
			t.Fatalf("projects = %v, want %v (%v)", names, expected, err)
		}
	}
	assertProjectNames(reopened, []string{"照片", "路线", "出发物品"})
	backup := filepath.Join(t.TempDir(), "ordered.parallel")
	if err := reopened.SaveBackup(ctx, backup); err != nil {
		t.Fatal(err)
	}
	destination, _ := setup(t)
	if _, err := destination.ImportBackup(ctx, backup); err != nil {
		t.Fatal(err)
	}
	assertProjectNames(destination, []string{"照片", "路线", "出发物品"})
	old, err := sql.Open("sqlite3", backup)
	if err != nil {
		t.Fatal(err)
	}
	_, err = old.Exec("ALTER TABLE projects DROP COLUMN position; PRAGMA user_version=3")
	old.Close()
	if err != nil {
		t.Fatal(err)
	}
	legacyDestination, _ := setup(t)
	if _, err := legacyDestination.ImportBackup(ctx, backup); err != nil {
		t.Fatal(err)
	}
	assertProjectNames(legacyDestination, []string{"路线", "出发物品", "照片"})
}

func TestProjectArchiveRestoresTasksImagesAndDependencyEndpoints(t *testing.T) {
	store, _ := setup(t)
	plan := project(t, store, "出游")
	related := project(t, store, "备忘")
	root := batch(t, store, plan, []string{"安排路线"}).Tasks[0]
	external := batch(t, store, related, []string{"等同行人确认"}).Tasks[0]
	change, err := store.CreateTasks(ctx, TaskBatch{
		Titles: []string{"核对车票"}, Placement: Placement{ParentID: root.ID},
		TaskFields: TaskFields{ProjectID: plan.ID, Status: "review", Notes: "核对车次", DependsOn: []int64{root.ID, external.ID}},
	})
	if err != nil {
		t.Fatal(err)
	}
	id := change.Tasks[0].ID
	snapshot := sampleImage(t, 96, 56)
	if _, err := store.AddTaskImage(ctx, id, "车票.png", snapshot); err != nil {
		t.Fatal(err)
	}
	original, err := store.Task(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	count := 1
	input := ProjectArchiveRequest{Version: plan.Version, TaskCount: &count}
	if _, err := store.ArchiveProject(ctx, plan.ID, input); !errors.Is(err, ErrConflict) {
		t.Fatalf("accepted unconfirmed count: %v", err)
	}
	count = 2
	dependent := batch(t, store, related, []string{"付款"}, id).Tasks[0]
	if _, err := store.ArchiveProject(ctx, plan.ID, input); err == nil {
		t.Fatal("deleted a dependency used in another project")
	}
	if _, err := store.EditTask(ctx, dependent.ID, edit(dependent)); err != nil {
		t.Fatal(err)
	}
	archived, err := store.ArchiveProject(ctx, plan.ID, input)
	if err != nil || archived.RemovedProject != plan.ID || !archived.Reload {
		t.Fatalf("archive: %+v (%v)", archived, err)
	}
	if replay, err := store.ArchiveProject(ctx, plan.ID, input); err != nil || !replay.Replayed || replay.Revision != archived.Revision {
		t.Fatalf("archive retry: %+v (%v)", replay, err)
	}
	if _, err := store.AgentProject(ctx, plan.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived project is still active: %v", err)
	}
	trash, err := store.Trash(ctx, 0)
	if err != nil || len(trash.Branches) != 0 || len(trash.Projects) != 1 || trash.Projects[0].TaskCount != 2 {
		t.Fatalf("project trash: %+v (%v)", trash, err)
	}
	if _, err := store.RestoreTask(ctx, root.ID, TaskArchiveRequest{Version: root.Version + 1, ToInbox: true}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("split a branch from the project: %v", err)
	}
	if _, err := store.DeleteTask(ctx, external.ID, TaskArchiveRequest{Version: external.Version}); err != nil {
		t.Fatal(err)
	}
	restored, err := store.RestoreProject(ctx, plan.ID, trash.Projects[0].Version)
	if err != nil || restored.MissingDependencies != 1 {
		t.Fatalf("restore: %+v (%v)", restored, err)
	}
	got, err := store.Task(ctx, id)
	if err != nil || got.Version != original.Version+2 || got.ParentID != root.ID || got.Notes != original.Notes ||
		!slices.Equal(got.DependsOn, []int64{root.ID}) || !slices.Equal(got.Images, original.Images) {
		t.Fatalf("restored task: %+v (%v)", got, err)
	}
	after, err := store.Trash(ctx, 0)
	if err != nil || len(after.Projects) != 0 || len(after.Branches) != 1 || after.Branches[0].ID != external.ID {
		t.Fatalf("trash after restoring project: %+v (%v)", after, err)
	}
}
