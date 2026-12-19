package workspace

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

func makeLargeTestPNG(t *testing.T, width, height int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	var state uint32 = 0x12345678
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			// Deterministic pseudo-random pixels so PNG stays incompressible and consumes DB pages.
			state ^= state << 13
			state ^= state >> 17
			state ^= state << 5
			img.SetRGBA(x, y, color.RGBA{
				R: byte(state),
				G: byte(state >> 8),
				B: byte(state >> 16),
				A: 255,
			})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestEmptyTrashClearsArchivesBumpsRevisionAndVacuumsDiskSpace(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "trash-vacuum.db")
	s, err := Open(ctx, dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	liveProj, err := s.SaveProject(ctx, 0, ProjectInput{Name: "保留项目", Color: "blue"})
	if err != nil {
		t.Fatal(err)
	}
	archivedProj, err := s.SaveProject(ctx, 0, ProjectInput{Name: "归档项目", Color: "amber"})
	if err != nil {
		t.Fatal(err)
	}
	liveProjectID := liveProj.Projects[0].ID
	archivedProjectID := archivedProj.Projects[0].ID

	// Create two tasks in live project: one stays live, one has a dependency + large image and gets deleted.
	created, err := s.CreateTasks(ctx, TaskBatch{
		TaskFields: TaskFields{ProjectID: liveProjectID, Status: "todo"},
		Titles:     []string{"保留任务", "带大图待删任务"},
	})
	if err != nil {
		t.Fatal(err)
	}
	keepTask := created.Tasks[0]
	dropTask := created.Tasks[1]

	// Add dependency from dropTask -> keepTask.
	edited, err := s.EditTask(ctx, dropTask.ID, TaskEdit{
		Title:   dropTask.Title,
		Version: dropTask.Version,
		TaskFields: TaskFields{
			ProjectID: liveProjectID,
			Status:    "todo",
			DependsOn: []int64{keepTask.ID},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	dropTask = edited.Tasks[0]

	// Attach a large incompressible PNG image (~300 KB) to dropTask.
	largePNG := makeLargeTestPNG(t, 360, 360)
	if len(largePNG) < 200*1024 {
		t.Fatalf("expected large PNG fixture, got %d bytes", len(largePNG))
	}
	if _, err := s.AddTaskImageWithReceipt(ctx, dropTask.ID, "heavy.png", largePNG, ImageWriteRequest{}); err != nil {
		t.Fatal(err)
	}

	// Delete dropTask (moves task, dependency, and image BLOB into trash tables).
	if _, err := s.DeleteTask(ctx, dropTask.ID, TaskArchiveRequest{Version: dropTask.Version}); err != nil {
		t.Fatal(err)
	}

	// Also archive a project with 1 task.
	if _, err := s.CreateTasks(ctx, TaskBatch{
		TaskFields: TaskFields{ProjectID: archivedProjectID, Status: "todo"},
		Titles:     []string{"归档项目任务"},
	}); err != nil {
		t.Fatal(err)
	}
	one := 1
	beforeEmpty, err := s.ArchiveProject(ctx, archivedProjectID, ProjectArchiveRequest{
		Version:   archivedProj.Projects[0].Version,
		TaskCount: &one,
	})
	if err != nil {
		t.Fatal(err)
	}

	diskUsage := func() int64 {
		var total int64
		for _, suffix := range []string{"", "-wal"} {
			if info, err := os.Stat(dbPath + suffix); err == nil {
				total += info.Size()
			}
		}
		return total
	}
	sizeBefore := diskUsage()

	trashBefore, err := s.Trash(ctx, 0)
	if err != nil || len(trashBefore.Branches) != 1 || len(trashBefore.Projects) != 1 {
		t.Fatalf("expected 1 branch and 1 project in trash before empty, got %+v, %v", trashBefore, err)
	}

	emptied, err := s.EmptyTrash(ctx)
	if err != nil {
		t.Fatalf("EmptyTrash: %v", err)
	}
	if emptied.Revision != beforeEmpty.Revision+1 {
		t.Fatalf("expected revision %d, got %d", beforeEmpty.Revision+1, emptied.Revision)
	}
	if emptied.DeletedTasks != 2 || emptied.DeletedProjects != 1 || emptied.DeletedImages != 1 || emptied.DeletedDependencies != 1 {
		t.Fatalf("unexpected empty counts: %+v", emptied)
	}

	trashAfter, err := s.Trash(ctx, 0)
	if err != nil || len(trashAfter.Branches) != 0 || len(trashAfter.Projects) != 0 {
		t.Fatalf("expected empty trash, got %+v, %v", trashAfter, err)
	}

	sizeAfter := diskUsage()
	if sizeAfter >= sizeBefore-150*1024 {
		t.Fatalf("expected VACUUM to reclaim image space: before=%d after=%d", sizeBefore, sizeAfter)
	}

	// Live data must remain completely intact.
	snap, err := s.Snapshot(ctx, false)
	if err != nil || len(snap.Projects) != 1 || len(snap.Tasks) != 1 || snap.Tasks[0].ID != keepTask.ID {
		t.Fatalf("live workspace corrupted after EmptyTrash: %+v, %v", snap, err)
	}

	// Emptying an already-empty trash succeeds with 0 counts and bumps revision.
	secondEmpty, err := s.EmptyTrash(ctx)
	if err != nil {
		t.Fatalf("second EmptyTrash: %v", err)
	}
	if secondEmpty.Revision != emptied.Revision+1 || secondEmpty.DeletedTasks != 0 ||
		secondEmpty.DeletedProjects != 0 || secondEmpty.DeletedImages != 0 || secondEmpty.DeletedDependencies != 0 {
		t.Fatalf("unexpected second EmptyTrash result: %+v", secondEmpty)
	}
}
