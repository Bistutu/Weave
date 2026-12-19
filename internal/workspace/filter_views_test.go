package workspace

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestFilterDSLTodayReviewAndSavedViews(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)

	activeProj := project(t, s, "Active")
	archivedFlag := true
	arcProjCh, err := s.SaveProject(ctx, 0, ProjectInput{Name: "Archived", Color: "slate", Archived: &archivedFlag})
	if err != nil {
		t.Fatal(err)
	}
	archivedProj := arcProjCh.Projects[0]

	// 1. Overdue urgent leaf task with tag:release
	tOverdue := mustCreateTask(t, s, "Overdue release fix", TaskFields{
		ProjectID: activeProj.ID, Status: "todo", Priority: "urgent",
		Tags: []string{"release"}, DueAt: "2026-12-18T10:00:00Z",
	})
	// 2. Due today doing task (parent of blocked task)
	tDoing := mustCreateTask(t, s, "Active feature work", TaskFields{
		ProjectID: activeProj.ID, Status: "doing", Priority: "high",
		Tags: []string{"backend"}, DueAt: "2026-12-19T18:00:00Z",
	})
	// 3. Blocked task (depends on tDoing) in review
	tBlockedReview := mustCreateTask(t, s, "Blocked review", TaskFields{
		ProjectID: activeProj.ID, Status: "review", Priority: "medium",
		DependsOn: []int64{tDoing.ID}, DueAt: "2026-12-21T10:00:00Z",
	})
	// 4. Unblocked review task
	tReadyReview := mustCreateTask(t, s, "Ready for review", TaskFields{
		ProjectID: activeProj.ID, Status: "review", Priority: "high",
		Tags: []string{"release"},
	})
	// 5. Waiting task
	tWaiting := mustCreateTask(t, s, "Waiting on vendor", TaskFields{
		ProjectID: activeProj.ID, Status: "waiting", Priority: "low",
	})
	// 6. Deferred high-priority leaf (future deferUntil)
	tDeferred := mustCreateTask(t, s, "Deferred next week", TaskFields{
		ProjectID: activeProj.ID, Status: "todo", Priority: "urgent",
		DeferUntil: "2026-12-25T00:00:00Z",
	})
	// 7. Recently completed task (3 days ago)
	tDoneRecent := mustCreateTask(t, s, "Completed recently", TaskFields{
		ProjectID: activeProj.ID, Status: "done", Tags: []string{"release"},
	})
	if _, err := s.db.ExecContext(ctx, "UPDATE tasks SET completed_at = ? WHERE id = ?", "2026-12-16T09:00:00Z", tDoneRecent.ID); err != nil {
		t.Fatal(err)
	}
	// 8. Old completed task (20 days ago)
	tDoneOld := mustCreateTask(t, s, "Completed long ago", TaskFields{
		ProjectID: activeProj.ID, Status: "done",
	})
	if _, err := s.db.ExecContext(ctx, "UPDATE tasks SET completed_at = ? WHERE id = ?", "2026-11-29T09:00:00Z", tDoneOld.ID); err != nil {
		t.Fatal(err)
	}
	// 9. Task in archived project
	tArchived := mustCreateTask(t, s, "Archived task", TaskFields{
		ProjectID: archivedProj.ID, Status: "todo", Priority: "urgent", Tags: []string{"release"},
	})

	// DSL filter assertions
	assertIDs := func(expr string, projectID int64, want ...int64) {
		t.Helper()
		res, err := s.FilterTasks(ctx, expr, projectID, now)
		if err != nil {
			t.Fatalf("FilterTasks(%q): %v", expr, err)
		}
		got := make([]int64, len(res.Tasks))
		for i, task := range res.Tasks {
			got[i] = task.ID
		}
		if len(got) != len(want) {
			t.Fatalf("FilterTasks(%q) = %v, want %v", expr, got, want)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("FilterTasks(%q) = %v, want %v", expr, got, want)
			}
		}
	}

	assertIDs("status != done && due <= now+3d", 0, tOverdue.ID, tDoing.ID, tBlockedReview.ID)
	assertIDs("tag:release", 0, tOverdue.ID, tReadyReview.ID, tDoneRecent.ID) // archived excluded by default
	assertIDs("tag:release archived:true", 0, tArchived.ID)
	assertIDs("priority:urgent", 0, tOverdue.ID, tDeferred.ID)
	assertIDs("priority >= high && ready:true", 0, tOverdue.ID, tDoing.ID, tReadyReview.ID)
	assertIDs("blocked:true", 0, tBlockedReview.ID)
	assertIDs("deferred:true", 0, tDeferred.ID)
	assertIDs("overdue:true", 0, tOverdue.ID)
	assertIDs("completed >= now-7d", 0, tDoneRecent.ID)
	assertIDs("(status = waiting || blocked:true) && !tag:release", 0, tBlockedReview.ID, tWaiting.ID)
	assertIDs("due = none && status = todo", 0, tDeferred.ID)

	// Invalid DSL expressions rejected cleanly.
	for _, bad := range []string{"unknown:foo", "status > todo", "due <= now+bad", "ready:maybe", "(tag:release"} {
		if _, err := s.FilterTasks(ctx, bad, 0, now); !errors.As(err, new(InvalidInput)) {
			t.Fatalf("expected InvalidInput for %q, got %v", bad, err)
		}
	}

	// Today Smart View assertions.
	today, err := s.TodayView(ctx, 0, now)
	if err != nil {
		t.Fatal(err)
	}
	if today.Counts.Overdue != 1 || today.Overdue[0].ID != tOverdue.ID ||
		today.Counts.DueToday != 1 || today.DueToday[0].ID != tDoing.ID ||
		today.Counts.Doing != 1 || today.Doing[0].ID != tDoing.ID ||
		today.Counts.Review != 1 || today.Review[0].ID != tReadyReview.ID ||
		today.Counts.ReadyLeaves != 1 || today.ReadyLeaves[0].ID != tOverdue.ID {
		t.Fatalf("unexpected TodayView: %+v", today)
	}

	// Review Smart View assertions (last 7 days).
	review, err := s.ReviewView(ctx, 0, 7, now)
	if err != nil {
		t.Fatal(err)
	}
	if review.Counts.CompletedRecently != 1 || review.CompletedRecently[0].ID != tDoneRecent.ID ||
		review.Counts.Blocked != 1 || review.Blocked[0].ID != tBlockedReview.ID ||
		review.Counts.Waiting != 1 || review.Waiting[0].ID != tWaiting.ID ||
		review.Counts.Overdue != 1 || review.Overdue[0].ID != tOverdue.ID ||
		review.Counts.TotalTasks != 8 || review.Counts.DoneTasks != 2 || review.Counts.ActiveTasks != 6 {
		t.Fatalf("unexpected ReviewView: %+v", review)
	}

	// Saved Views CRUD assertions.
	v1, rev1, err := s.CreateSavedView(ctx, SavedViewInput{
		Name:      "Due Soon",
		Query:     "status != done && due <= now+3d",
		ProjectID: activeProj.ID,
	})
	if err != nil || v1.ID < 1 || rev1 < 1 {
		t.Fatalf("create saved view: %+v rev=%d err=%v", v1, rev1, err)
	}
	if _, _, err := s.CreateSavedView(ctx, SavedViewInput{Name: "Bad", Query: "bogus:1"}); !errors.As(err, new(InvalidInput)) {
		t.Fatalf("expected invalid query rejection on saved view, got %v", err)
	}
	listed, err := s.ListSavedViews(ctx)
	if err != nil || len(listed) != 1 || listed[0].Name != "Due Soon" {
		t.Fatalf("list saved views: %+v (%v)", listed, err)
	}
	snap, err := s.Snapshot(ctx, false)
	if err != nil || len(snap.SavedViews) != 1 || snap.SavedViews[0].ID != v1.ID {
		t.Fatalf("snapshot missing savedViews: %+v (%v)", snap.SavedViews, err)
	}
	newName := "Urgent Release"
	newQuery := "tag:release && priority:urgent"
	updated, _, err := s.UpdateSavedView(ctx, v1.ID, SavedViewPatch{Name: &newName, Query: &newQuery})
	if err != nil || updated.Name != newName || updated.Query != newQuery {
		t.Fatalf("update saved view: %+v (%v)", updated, err)
	}
	if _, err := s.DeleteSavedView(ctx, v1.ID); err != nil {
		t.Fatalf("delete saved view: %v", err)
	}
	if _, err := s.DeleteSavedView(ctx, v1.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound deleting missing saved view, got %v", err)
	}
}

func mustCreateTask(t *testing.T, s *Store, title string, fields TaskFields) Task {
	t.Helper()
	ch, err := s.CreateTasks(context.Background(), TaskBatch{
		Titles:     []string{title},
		TaskFields: fields,
	})
	if err != nil {
		t.Fatal(err)
	}
	return ch.Tasks[0]
}
