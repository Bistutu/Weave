package workspace

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"
)

type benchDataset struct {
	store     *Store
	projMain  Project
	projOther Project
	now       time.Time
}

func setupBenchDataset5000(b *testing.B) benchDataset {
	b.Helper()
	dbPath := filepath.Join(b.TempDir(), "bench.db")
	store, err := Open(ctx, dbPath)
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { _ = store.Close() })

	now := time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	pMainCh, err := store.SaveProject(ctx, 0, ProjectInput{Name: "Core Platform", Color: "blue"})
	if err != nil {
		b.Fatal(err)
	}
	pOtherCh, err := store.SaveProject(ctx, 0, ProjectInput{Name: "Mobile App", Color: "green"})
	if err != nil {
		b.Fatal(err)
	}
	pMain := pMainCh.Projects[0]
	pOther := pOtherCh.Projects[0]

	// Seed 5,000 realistic tasks (4,000 in pMain, 1,000 in pOther):
	// ~70% done, ~15% todo, ~6% doing, ~5% waiting, ~4% review;
	// mix of priorities, tags, overdue/due-today/deferred timestamps, dependencies, CJK + English text.
	const totalTasks = 5000
	const batchSize = 100
	var prevRootID int64
	var prevDoneID int64
	var prevTodoID int64
	taskIdx := 0

	for batchIdx := 0; batchIdx < totalTasks/batchSize; batchIdx++ {
		targetProj := pMain.ID
		if batchIdx >= 40 {
			targetProj = pOther.ID
		}
		var status, priority, dueAt, deferUntil, notes string
		var tags []string
		var deps []int64
		var parentID int64

		switch {
		case batchIdx%10 < 7:
			status = "done"
			priority = "medium"
			tags = []string{"release"}
			notes = fmt.Sprintf("已完成批次第 %d 项回归验证与性能基线记录。", batchIdx)
		case batchIdx%10 == 7:
			status = "todo"
			if batchIdx%20 == 7 {
				priority = "urgent"
				dueAt = now.Add(-48 * time.Hour).Format(time.RFC3339) // overdue
				tags = []string{"urgent-fix", "backend"}
			} else {
				priority = "high"
				dueAt = now.Add(4 * time.Hour).Format(time.RFC3339) // due today
				tags = []string{"backend"}
			}
			notes = fmt.Sprintf("待办实现模块 %d，检查索引和缓存同步。", batchIdx)
		case batchIdx%10 == 8:
			status = "doing"
			priority = "high"
			dueAt = now.Add(2 * time.Hour).Format(time.RFC3339)
			tags = []string{"perf", "backend"}
			notes = fmt.Sprintf("正在开发第 %d 批次的核心调度引擎。", batchIdx)
		default:
			if batchIdx%20 == 9 {
				status = "review"
				priority = "medium"
				tags = []string{"review-gate"}
				if prevTodoID != 0 {
					deps = []int64{prevTodoID}
				}
			} else {
				status = "waiting"
				priority = "low"
				deferUntil = now.Add(72 * time.Hour).Format(time.RFC3339)
				tags = []string{"external"}
			}
			notes = fmt.Sprintf("等待外部验收或代码评审批次 %d。", batchIdx)
		}

		if prevRootID != 0 && batchIdx%5 == 2 && targetProj == pMain.ID {
			parentID = prevRootID
		}
		if len(deps) == 0 && prevDoneID != 0 && batchIdx%4 == 0 {
			deps = []int64{prevDoneID}
		}

		titles := make([]string, batchSize)
		for j := range titles {
			taskIdx++
			if taskIdx == 2500 {
				titles[j] = "核心架构里程碑 unique-needle-xyz 同步验收"
			} else {
				titles[j] = fmt.Sprintf("任务 %04d · 模块重构与回归测试", taskIdx)
			}
		}

		ch, err := store.CreateTasks(ctx, TaskBatch{
			Titles: titles,
			Placement: Placement{
				ParentID: parentID,
			},
			TaskFields: TaskFields{
				ProjectID:  targetProj,
				Status:     status,
				Priority:   priority,
				Notes:      notes,
				Tags:       tags,
				DueAt:      dueAt,
				DeferUntil: deferUntil,
				DependsOn:  deps,
			},
		})
		if err != nil {
			b.Fatal(err)
		}
		if batchIdx%5 == 0 && targetProj == pMain.ID {
			prevRootID = ch.Tasks[0].ID
		}
		if status == "done" {
			prevDoneID = ch.Tasks[0].ID
		}
		if status == "todo" {
			prevTodoID = ch.Tasks[0].ID
		}
	}

	// Spread completed_at across the last 30 days so TodayView/ReviewView/AnalyticsView
	// exercise both in-window and out-of-window done tasks.
	recentTS := now.AddDate(0, 0, -2).Format(time.RFC3339)
	oldTS := now.AddDate(0, 0, -25).Format(time.RFC3339)
	if _, err := store.db.ExecContext(ctx, `UPDATE tasks SET completed_at = CASE WHEN id % 10 = 0 THEN ? ELSE ? END WHERE status = 'done'`, recentTS, oldTS); err != nil {
		b.Fatal(err)
	}

	return benchDataset{
		store:     store,
		projMain:  pMain,
		projOther: pOther,
		now:       now,
	}
}

func BenchmarkProjectSnapshot5000(b *testing.B) {
	ds := setupBenchDataset5000(b)
	b.ResetTimer()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		snap, changed, err := ds.store.ProjectSnapshot(ctx, ds.projMain.ID, false)
		if err != nil || !changed || len(snap.Tasks) != 4000 {
			b.Fatalf("ProjectSnapshot: len=%d changed=%v err=%v", len(snap.Tasks), changed, err)
		}
	}
}

func BenchmarkAgentSearchTasks5000(b *testing.B) {
	ds := setupBenchDataset5000(b)
	allowed := []int64{ds.projMain.ID, ds.projOther.ID}
	boolTrue := true

	b.Run("text_fts", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			page, err := ds.store.AgentSearchTasks(ctx, allowed, AgentSearchQuery{
				Query: "unique-needle-xyz",
				Limit: 20,
			})
			if err != nil || len(page.Tasks) != 1 {
				b.Fatalf("text_fts: len=%d err=%v", len(page.Tasks), err)
			}
		}
	})

	b.Run("text_cjk2", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			page, err := ds.store.AgentSearchTasks(ctx, allowed, AgentSearchQuery{
				Query: "里程",
				Limit: 20,
			})
			if err != nil || len(page.Tasks) != 1 {
				b.Fatalf("text_cjk2: len=%d err=%v", len(page.Tasks), err)
			}
		}
	})

	b.Run("status_priority", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			page, err := ds.store.AgentSearchTasks(ctx, allowed, AgentSearchQuery{
				ProjectID: ds.projMain.ID,
				Status:    "todo",
				Priority:  "urgent",
				Limit:     20,
			})
			if err != nil || len(page.Tasks) == 0 {
				b.Fatalf("status_priority: len=%d err=%v", len(page.Tasks), err)
			}
		}
	})

	b.Run("ready_leaf", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			page, err := ds.store.AgentSearchTasks(ctx, allowed, AgentSearchQuery{
				ProjectID: ds.projMain.ID,
				Ready:     &boolTrue,
				Leaf:      &boolTrue,
				Limit:     20,
			})
			if err != nil || len(page.Tasks) == 0 {
				b.Fatalf("ready_leaf: len=%d err=%v", len(page.Tasks), err)
			}
		}
	})

	b.Run("tag", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			page, err := ds.store.AgentSearchTasks(ctx, allowed, AgentSearchQuery{
				Tag:   "urgent-fix",
				Limit: 20,
			})
			if err != nil || len(page.Tasks) == 0 {
				b.Fatalf("tag: len=%d err=%v", len(page.Tasks), err)
			}
		}
	})
}

func BenchmarkReadyLeaves5000(b *testing.B) {
	ds := setupBenchDataset5000(b)
	allowed := []int64{ds.projMain.ID, ds.projOther.ID}
	b.ResetTimer()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		res, err := ds.store.ReadyLeaves(ctx, allowed, ds.projMain.ID, 20, ds.now)
		if err != nil || len(res.Leaves) == 0 {
			b.Fatalf("ReadyLeaves: len=%d err=%v", len(res.Leaves), err)
		}
	}
}

func BenchmarkTodayView5000(b *testing.B) {
	ds := setupBenchDataset5000(b)
	b.ResetTimer()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		res, err := ds.store.TodayView(ctx, 0, ds.now)
		if err != nil || res.Counts.TotalUnique == 0 {
			b.Fatalf("TodayView: counts=%+v err=%v", res.Counts, err)
		}
	}
}

func BenchmarkReviewView5000(b *testing.B) {
	ds := setupBenchDataset5000(b)
	b.ResetTimer()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		res, err := ds.store.ReviewView(ctx, 0, 7, ds.now)
		if err != nil || res.Counts.TotalTasks != 5000 {
			b.Fatalf("ReviewView: counts=%+v err=%v", res.Counts, err)
		}
	}
}

func BenchmarkFilterTasks5000(b *testing.B) {
	ds := setupBenchDataset5000(b)
	for _, tc := range []struct {
		name string
		expr string
	}{
		{"status_due", "status != done && due <= now+3d"},
		{"overdue_ready", "overdue:true && ready:true"},
		{"tag_urgent", "tag:urgent-fix && priority:urgent"},
		{"text_needle", "unique-needle-xyz"},
	} {
		b.Run(tc.name, func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				res, err := ds.store.FilterTasks(ctx, tc.expr, 0, ds.now)
				if err != nil || res.Total == 0 {
					b.Fatalf("FilterTasks(%q): total=%d err=%v", tc.expr, res.Total, err)
				}
			}
		})
	}
}

func BenchmarkAnalyticsView5000(b *testing.B) {
	ds := setupBenchDataset5000(b)
	b.ResetTimer()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		res, err := ds.store.AnalyticsView(ctx, 0, 14, ds.now)
		if err != nil || len(res.DailyCompleted) != 14 {
			b.Fatalf("AnalyticsView: len=%d err=%v", len(res.DailyCompleted), err)
		}
	}
}

func BenchmarkCreateTasksCJKBatch(b *testing.B) {
	dbPath := filepath.Join(b.TempDir(), "create-bench.db")
	store, err := Open(ctx, dbPath)
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { _ = store.Close() })
	pCh, err := store.SaveProject(ctx, 0, ProjectInput{Name: "中文基准项目", Color: "violet"})
	if err != nil {
		b.Fatal(err)
	}
	projID := pCh.Projects[0].ID
	seedCh, err := store.CreateTasks(ctx, TaskBatch{
		Titles:     []string{"前置基础任务"},
		TaskFields: TaskFields{ProjectID: projID, Status: "todo"},
	})
	if err != nil {
		b.Fatal(err)
	}
	depID := seedCh.Tasks[0].ID

	titles := make([]string, 50)
	for i := range titles {
		titles[i] = fmt.Sprintf("批量中文任务 %02d · 索引优化与端到端同步回归测试", i+1)
	}
	fields := TaskFields{
		ProjectID: projID,
		Status:    "todo",
		Priority:  "high",
		Notes:     "包含中文双字词与英文标识：性能优化、并发安全、架构评审、回归验证与数据一致性检查。",
		Tags:      []string{"backend", "性能优化"},
		DependsOn: []int64{depID},
	}

	b.ResetTimer()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		if _, err := store.CreateTasks(ctx, TaskBatch{
			Titles:     titles,
			TaskFields: fields,
		}); err != nil {
			b.Fatal(err)
		}
	}
}
