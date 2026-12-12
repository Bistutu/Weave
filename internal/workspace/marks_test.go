package workspace

import (
	"context"
	"path/filepath"
	"reflect"
	"testing"
)

func TestTaskPriorityAndMarkersLifecycle(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "workspace.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	projChange, err := store.SaveProject(ctx, 0, ProjectInput{Name: "路线图", Color: "blue"})
	if err != nil {
		t.Fatal(err)
	}
	projectID := projChange.Projects[0].ID

	created, err := store.CreateTasks(ctx, TaskBatch{
		TaskFields: TaskFields{
			ProjectID: projectID,
			Status:    "todo",
			Priority:  "high",
			Markers:   []string{"🔥", "👍"},
		},
		Titles: []string{"上线前压测"},
	})
	if err != nil {
		t.Fatal(err)
	}
	task := created.Tasks[0]
	if task.Priority != "high" || !reflect.DeepEqual(task.Markers, []string{"🔥", "👍"}) {
		t.Fatalf("created task marks = %q %v", task.Priority, task.Markers)
	}

	// Update priority only with SetMarks + idempotent replay
	urgent := "urgent"
	reqID := "11111111-1111-4111-8111-111111111111"
	changed, err := store.SetMarks(ctx, task.ID, MarksEdit{Priority: &urgent, Version: task.Version, RequestID: reqID})
	if err != nil {
		t.Fatal(err)
	}
	if changed.Tasks[0].Priority != "urgent" || !reflect.DeepEqual(changed.Tasks[0].Markers, []string{"🔥", "👍"}) {
		t.Fatalf("after priority update = %+v", changed.Tasks[0])
	}
	replayed, err := store.SetMarks(ctx, task.ID, MarksEdit{Priority: &urgent, Version: task.Version, RequestID: reqID})
	if err != nil || replayed.Revision != changed.Revision {
		t.Fatalf("replay failed: %+v %v", replayed, err)
	}
	task = changed.Tasks[0]

	// Update markers only
	nextMarkers := []string{"🔥", "⭐", "🎯"}
	changed, err = store.SetMarks(ctx, task.ID, MarksEdit{Markers: &nextMarkers, Version: task.Version})
	if err != nil {
		t.Fatal(err)
	}
	task = changed.Tasks[0]
	if task.Priority != "urgent" || !reflect.DeepEqual(task.Markers, nextMarkers) {
		t.Fatalf("after markers update = %+v", task)
	}

	// Validation checks
	badPrio := "critical"
	if _, err := store.SetMarks(ctx, task.ID, MarksEdit{Priority: &badPrio, Version: task.Version}); err == nil {
		t.Fatal("expected invalid priority error")
	}
	dupMarkers := []string{"🔥", "🔥"}
	if _, err := store.SetMarks(ctx, task.ID, MarksEdit{Markers: &dupMarkers, Version: task.Version}); err == nil {
		t.Fatal("expected duplicate marker error")
	}
	tooMany := []string{"1", "2", "3", "4", "5", "6", "7", "8", "9"}
	if _, err := store.SetMarks(ctx, task.ID, MarksEdit{Markers: &tooMany, Version: task.Version}); err == nil {
		t.Fatal("expected too many markers error")
	}
	if _, err := store.SetMarks(ctx, task.ID, MarksEdit{Version: task.Version}); err == nil {
		t.Fatal("expected empty marks edit error")
	}

	// Archive and restore single task preserves priority & markers
	if _, err := store.DeleteTask(ctx, task.ID, TaskArchiveRequest{Version: task.Version}); err != nil {
		t.Fatal(err)
	}
	restored, err := store.RestoreTask(ctx, task.ID, TaskArchiveRequest{Version: task.Version + 1})
	if err != nil {
		t.Fatal(err)
	}
	task = restored.Tasks[0]
	if task.Priority != "urgent" || !reflect.DeepEqual(task.Markers, nextMarkers) {
		t.Fatalf("after task restore = %+v", task)
	}

	// Restore earlier version (version 1 had high + 🔥👍)
	restoredVer, err := store.RestoreTaskVersion(ctx, task.ID, 1, RestoreVersionRequest{
		Version:     task.Version,
		RequestID:   "22222222-2222-4222-8222-222222222222",
		ContentOnly: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	task = restoredVer.Tasks[0]
	if task.Priority != "high" || !reflect.DeepEqual(task.Markers, []string{"🔥", "👍"}) {
		t.Fatalf("after content-only version restore = %+v", task)
	}

	// Backup & import preserves priority & markers
	backupPath := saveTestBackup(t, store)
	dest := backupStore(t)
	if _, err := dest.ImportBackup(ctx, backupPath); err != nil {
		t.Fatal(err)
	}
	snap, err := dest.Snapshot(ctx, false)
	if err != nil || len(snap.Tasks) != 1 {
		t.Fatalf("backup snapshot = %+v %v", snap, err)
	}
	if snap.Tasks[0].Priority != "high" || !reflect.DeepEqual(snap.Tasks[0].Markers, []string{"🔥", "👍"}) {
		t.Fatalf("imported task marks = %+v", snap.Tasks[0])
	}

	// Query by priority and marker text
	page, err := store.ListTasks(ctx, TaskQuery{ProjectID: projectID, Limit: 20, Priority: "high", Text: "🔥"})
	if err != nil || len(page.Tasks) != 1 || page.Tasks[0].ID != task.ID {
		t.Fatalf("query by priority/marker = %+v %v", page, err)
	}

	// Agent patch updates priority and clears markers
	low := "low"
	empty := []string{}
	patched, err := store.PatchAgentTask(ctx, projectID, task.ID, TaskPatch{
		Version:   task.Version,
		RequestID: "33333333-3333-4333-8333-333333333333",
		Priority:  &low,
		Markers:   &empty,
	})
	if err != nil {
		t.Fatal(err)
	}
	if patched.Tasks[0].Priority != "low" || len(patched.Tasks[0].Markers) != 0 {
		t.Fatalf("patched task marks = %+v", patched.Tasks[0])
	}
}
