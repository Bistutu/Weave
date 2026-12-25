package sync

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"

	"parallel/internal/workspace"
)

func setupSyncedPairForBench(b *testing.B, taskCount int) (*workspace.Store, *workspace.Store, *Engine, *Engine, int64) {
	b.Helper()
	ctx := context.Background()
	syncDir := filepath.Join(b.TempDir(), "sync")
	adapter, err := NewLocalDirAdapter(syncDir)
	if err != nil {
		b.Fatal(err)
	}
	devA, err := workspace.Open(ctx, filepath.Join(b.TempDir(), "dev-a.db"))
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { _ = devA.Close() })
	devB, err := workspace.Open(ctx, filepath.Join(b.TempDir(), "dev-b.db"))
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { _ = devB.Close() })

	pCh, err := devA.SaveProject(ctx, 0, workspace.ProjectInput{Name: "Sync Bench", Color: "blue"})
	if err != nil {
		b.Fatal(err)
	}
	projID := pCh.Projects[0].ID
	var firstTaskID int64
	for created := 0; created < taskCount; {
		n := min(100, taskCount-created)
		titles := make([]string, n)
		for i := range titles {
			titles[i] = fmt.Sprintf("Sync Task %04d", created+i+1)
		}
		ch, err := devA.CreateTasks(ctx, workspace.TaskBatch{
			Titles:     titles,
			TaskFields: workspace.TaskFields{ProjectID: projID, Status: "todo", Notes: "Benchmark task body notes"},
		})
		if err != nil {
			b.Fatal(err)
		}
		if firstTaskID == 0 {
			firstTaskID = ch.Tasks[0].ID
		}
		created += n
	}

	engA, err := NewEngine(devA, adapter)
	if err != nil {
		b.Fatal(err)
	}
	engB, err := NewEngine(devB, adapter)
	if err != nil {
		b.Fatal(err)
	}
	if _, err := engA.Sync(ctx); err != nil {
		b.Fatal(err)
	}
	if _, err := engB.Sync(ctx); err != nil {
		b.Fatal(err)
	}
	if _, err := engA.Sync(ctx); err != nil {
		b.Fatal(err)
	}
	return devA, devB, engA, engB, firstTaskID
}

func BenchmarkSyncEngineNoOp500(b *testing.B) {
	ctx := context.Background()
	_, _, engA, _, _ := setupSyncedPairForBench(b, 500)
	b.ResetTimer()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		res, err := engA.Sync(ctx)
		if err != nil || res.PushedOps != 0 || res.PulledOps != 0 {
			b.Fatalf("expected clean no-op sync, got %+v (%v)", res, err)
		}
	}
}

func BenchmarkSyncEngineIncremental1Edit500(b *testing.B) {
	ctx := context.Background()
	devA, _, engA, engB, taskID := setupSyncedPairForBench(b, 500)
	task, err := devA.Task(ctx, taskID)
	if err != nil {
		b.Fatal(err)
	}
	version := task.Version

	b.ResetTimer()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		ch, err := devA.RenameTopic(ctx, taskID, workspace.TitleEdit{
			Title:   fmt.Sprintf("Sync Task Updated %d", i+1),
			Version: version,
		})
		if err != nil {
			b.Fatal(err)
		}
		version = ch.Tasks[0].Version

		pushRes, err := engA.Sync(ctx)
		if err != nil || pushRes.PushedOps != 1 {
			b.Fatalf("push sync: %+v (%v)", pushRes, err)
		}
		pullRes, err := engB.Sync(ctx)
		if err != nil || pullRes.PulledOps != 1 {
			b.Fatalf("pull sync: %+v (%v)", pullRes, err)
		}
	}
}
