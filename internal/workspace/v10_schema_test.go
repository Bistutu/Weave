package workspace

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

func TestSchemaV10MigrationIdempotentFromV9(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "v9.db")

	// Construct a pure v9 database without any v10 columns or tables.
	raw, err := sql.Open("sqlite3", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	v9DDL := schema + outlineSchema + imageSchema + creationReceiptSchema +
		backupReceiptSchema + agentAccessSchema + deletionArchive + taskVersionSchema +
		projectOrderSchema + projectArchiveSchema + taskMarksSchema + taskDeletionMarksSchema
	if _, err := raw.ExecContext(ctx, v9DDL); err != nil {
		raw.Close()
		t.Fatal(err)
	}
	if _, err := raw.ExecContext(ctx, `
		INSERT INTO projects(name, color, position) VALUES ('Legacy Project', 'blue', 1);
		INSERT INTO tasks(project_id, title, status, priority, markers, owner, notes, link, parent_id, position)
		VALUES
			(1, 'Open legacy task', 'todo', 'high', '', 'me', 'legacy notes', 'https://example.com/old', NULL, 1048576),
			(1, 'Done legacy task', 'done', '', '', 'me', '', '', NULL, 2097152);
		UPDATE workspace_meta SET revision = 1;
	`); err != nil {
		raw.Close()
		t.Fatal(err)
	}
	if err := raw.Close(); err != nil {
		t.Fatal(err)
	}

	// Open with v10 Store -> migrates cleanly.
	s, err := Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("open v9 db: %v", err)
	}
	defer s.Close()

	var version int
	if err := s.db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil || version != currentSchemaVersion {
		t.Fatalf("expected schema version %d, got %d (%v)", currentSchemaVersion, version, err)
	}

	// Re-running migrateToV10 manually must be 100% idempotent (PRAGMA table_info guards).
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := migrateToV10(ctx, tx); err != nil {
		tx.Rollback()
		t.Fatalf("second migrateToV10 failed: %v", err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}

	snap, err := s.Snapshot(ctx, true)
	if err != nil || len(snap.Projects) != 1 || len(snap.Tasks) != 2 {
		t.Fatalf("migrated snapshot: %+v (%v)", snap, err)
	}
	if snap.Projects[0].Archived {
		t.Fatalf("expected legacy project archived=false")
	}
	openTask := snap.Tasks[0]
	doneTask := snap.Tasks[1]
	if openTask.CreatedAt == "" || openTask.UpdatedAt == "" || openTask.CompletedAt != "" {
		t.Fatalf("open task timestamps invalid: %+v", openTask)
	}
	if doneTask.CreatedAt == "" || doneTask.CompletedAt == "" {
		t.Fatalf("done task timestamps invalid: %+v", doneTask)
	}
	if _, err := time.Parse(time.RFC3339, openTask.CreatedAt); err != nil {
		t.Fatalf("created_at not RFC3339: %q (%v)", openTask.CreatedAt, err)
	}
}

func TestTaskTimestampsTagsMultiLinksAndProjectArchive(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "Release 0.9")

	links := []TaskLink{
		{URL: "https://github.com/example/weave/pull/9", Label: "PR #9"},
		{URL: "https://docs.example.com/spec", Label: "Design Spec"},
	}
	created, err := s.CreateTasks(ctx, TaskBatch{
		Titles: []string{"Ship schema v10"},
		TaskFields: TaskFields{
			ProjectID:      p.ID,
			Status:         "todo",
			Priority:       "urgent",
			Owner:          "dev",
			Notes:          "verify dates and links",
			Links:          links,
			Tags:           []string{"Release", "backend", "release"}, // case-insensitive dedup
			DueAt:          "2026-12-25",
			DeferUntil:     "2026-12-20",
			RecurrenceRule: "weekly",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	task := created.Tasks[0]
	if task.CreatedAt == "" || task.UpdatedAt == "" || task.CompletedAt != "" {
		t.Fatalf("unexpected timestamps on create: %+v", task)
	}
	if task.DueAt != "2026-12-25T23:59:59Z" || task.DeferUntil != "2026-12-20T00:00:00Z" {
		t.Fatalf("date normalization failed: due=%q defer=%q", task.DueAt, task.DeferUntil)
	}
	if !reflect.DeepEqual(task.Tags, []string{"Release", "backend"}) {
		t.Fatalf("unexpected tags: %+v", task.Tags)
	}
	// Legacy single link synced to first URL in links.
	if task.Link != links[0].URL || !reflect.DeepEqual(task.Links, links) || !task.HasLink {
		t.Fatalf("links/link sync failed: link=%q links=%+v hasLink=%v", task.Link, task.Links, task.HasLink)
	}

	// Summary snapshot sets HasLink and exposes tags/dates while keeping detail Links omitted.
	summary, err := s.Snapshot(ctx, false)
	if err != nil || len(summary.Tasks) != 1 {
		t.Fatalf("summary snapshot: %+v (%v)", summary, err)
	}
	st := summary.Tasks[0]
	if !st.HasLink || st.Link != "" || len(st.Links) != 0 || !reflect.DeepEqual(st.Tags, []string{"Release", "backend"}) || st.DueAt != task.DueAt {
		t.Fatalf("unexpected summary task: %+v", st)
	}

	// Transition to done sets completedAt; reopening clears completedAt.
	skipRecurrence := false
	doneChange, err := s.SetStatus(ctx, task.ID, StatusEdit{Status: "done", Version: task.Version, AdvanceRecurrence: &skipRecurrence})
	if err != nil {
		t.Fatal(err)
	}
	doneTask := doneChange.Tasks[0]
	if doneTask.CompletedAt == "" {
		t.Fatalf("expected completedAt to be set on done transition: %+v", doneTask)
	}
	reopened, err := s.SetStatus(ctx, task.ID, StatusEdit{Status: "doing", Version: doneTask.Version})
	if err != nil {
		t.Fatal(err)
	}
	if reopened.Tasks[0].CompletedAt != "" {
		t.Fatalf("expected completedAt to clear on reopen: %+v", reopened.Tasks[0])
	}

	// PatchTask updates links, tags, dates.
	newTags := []string{"p1", "sqlite"}
	newDue := "2026-12-30T15:30:00+08:00"
	newLinks := []TaskLink{{URL: "https://example.com/only", Label: "Only"}}
	patched, err := s.PatchTask(ctx, task.ID, TaskPatch{
		Version:   reopened.Tasks[0].Version,
		RequestID: "aaaaaaaa-1111-4444-8888-111111111111",
		Tags:      &newTags,
		DueAt:     &newDue,
		Links:     &newLinks,
	})
	if err != nil {
		t.Fatal(err)
	}
	pt := patched.Tasks[0]
	if pt.DueAt != "2026-12-30T07:30:00Z" || pt.Link != "https://example.com/only" || !reflect.DeepEqual(pt.Tags, newTags) {
		t.Fatalf("unexpected patched task: %+v", pt)
	}

	// Project archive toggle & patch.
	archived := true
	arcChange, err := s.SetProjectArchived(ctx, p.ID, ProjectArchiveToggle{Archived: &archived, Version: p.Version})
	if err != nil || !arcChange.Projects[0].Archived {
		t.Fatalf("archive project: %+v (%v)", arcChange, err)
	}
	// Nil Archived toggles back to false.
	unarcChange, err := s.SetProjectArchived(ctx, p.ID, ProjectArchiveToggle{Version: arcChange.Projects[0].Version})
	if err != nil || unarcChange.Projects[0].Archived {
		t.Fatalf("toggle unarchive project: %+v (%v)", unarcChange, err)
	}
	newName := "Release 0.9 Archived"
	patchedProj, err := s.PatchProject(ctx, p.ID, ProjectPatch{
		Name:     &newName,
		Archived: &archived,
		Version:  unarcChange.Projects[0].Version,
	})
	if err != nil || patchedProj.Projects[0].Name != newName || !patchedProj.Projects[0].Archived {
		t.Fatalf("patch project: %+v (%v)", patchedProj, err)
	}
	if _, err := s.PatchProject(ctx, p.ID, ProjectPatch{Archived: &archived, Version: 1}); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected version conflict on stale project patch, got %v", err)
	}
}

func TestRecurrenceAdvancementAndMonthEndClamping(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "Routines")

	// Test direct recurrence math including Friday -> Monday weekdays and Jan 31 -> Feb 28/29 clamping.
	fri := time.Date(2026, 12, 18, 9, 0, 0, 0, time.UTC) // Friday
	nextWeekday, ok := nextRecurrenceTime(fri, "weekdays")
	if !ok || nextWeekday != time.Date(2026, 12, 21, 9, 0, 0, 0, time.UTC) {
		t.Fatalf("weekdays Fri->Mon failed: %v (ok=%v)", nextWeekday, ok)
	}
	jan31 := time.Date(2026, 1, 31, 10, 0, 0, 0, time.UTC)
	feb28, ok := nextRecurrenceTime(jan31, "monthly")
	if !ok || feb28 != time.Date(2026, 2, 28, 10, 0, 0, 0, time.UTC) {
		t.Fatalf("monthly Jan 31 -> Feb 28 failed: %v", feb28)
	}
	leapJan31 := time.Date(2028, 1, 31, 10, 0, 0, 0, time.UTC)
	feb29, ok := nextRecurrenceTime(leapJan31, "monthly")
	if !ok || feb29 != time.Date(2028, 2, 29, 10, 0, 0, 0, time.UTC) {
		t.Fatalf("monthly leap Jan 31 -> Feb 29 failed: %v", feb29)
	}

	// Create a weekly recurring task with dueAt and deferUntil offset by 2 days.
	created, err := s.CreateTasks(ctx, TaskBatch{
		Titles: []string{"Weekly backup review"},
		TaskFields: TaskFields{
			ProjectID:      p.ID,
			Status:         "todo",
			Priority:       "high",
			Tags:           []string{"ops"},
			DueAt:          "2026-12-20T18:00:00Z",
			DeferUntil:     "2026-12-18T09:00:00Z",
			RecurrenceRule: "weekly",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	orig := created.Tasks[0]

	// Marking done spawns next occurrence automatically by default.
	doneChange, err := s.SetStatus(ctx, orig.ID, StatusEdit{Status: "done", Version: orig.Version})
	if err != nil {
		t.Fatal(err)
	}
	if len(doneChange.Tasks) != 2 || doneChange.SpawnedTask == nil {
		t.Fatalf("expected completed + spawned task, got %+v", doneChange)
	}
	next := doneChange.Tasks[1]
	if next.ID == orig.ID || next.Status != "todo" || next.Title != orig.Title ||
		next.DueAt != "2026-12-27T18:00:00Z" || next.DeferUntil != "2026-12-25T09:00:00Z" ||
		next.RecurrenceRule != "weekly" || !reflect.DeepEqual(next.Tags, []string{"ops"}) {
		t.Fatalf("unexpected spawned occurrence: %+v", next)
	}

	// Completing with AdvanceRecurrence=false does NOT spawn another copy.
	skip := false
	noSpawn, err := s.SetStatus(ctx, next.ID, StatusEdit{Status: "done", Version: next.Version, AdvanceRecurrence: &skip})
	if err != nil {
		t.Fatal(err)
	}
	if len(noSpawn.Tasks) != 1 || noSpawn.SpawnedTask != nil {
		t.Fatalf("expected no spawned task when AdvanceRecurrence=false, got %+v", noSpawn)
	}
}

func TestTaskVersionHistoryPrunedToCap100(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "History")
	task := batch(t, s, p, []string{"Versioned task"}).Tasks[0]

	version := task.Version
	for i := 1; i <= 115; i++ {
		ch, err := s.RenameTopic(ctx, task.ID, TitleEdit{
			Title:   fmt.Sprintf("Version %d", i),
			Version: version,
		})
		if err != nil {
			t.Fatalf("rename %d: %v", i, err)
		}
		version = ch.Tasks[0].Version
	}

	var count, minVer, maxVer int
	if err := s.reader().QueryRowContext(ctx,
		"SELECT count(*), min(version), max(version) FROM task_versions WHERE task_id = ?",
		task.ID).Scan(&count, &minVer, &maxVer); err != nil {
		t.Fatal(err)
	}
	if count != maxTaskVersionsPerTask || minVer != 16 || maxVer != 115 {
		t.Fatalf("expected 100 pruned versions [16..115], got count=%d [%d..%d]", count, minVer, maxVer)
	}
}
