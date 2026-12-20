package workspace

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestSchemaV13MigrationIdempotentAndBackupV9AndLegacyV8(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "v12.db")

	// Build a pure v12 database (no acceptance_criteria or focus_seconds columns).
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
	tx, err := raw.BeginTx(ctx, nil)
	if err != nil {
		raw.Close()
		t.Fatal(err)
	}
	if err := migrateToV10(ctx, tx); err != nil {
		tx.Rollback()
		raw.Close()
		t.Fatal(err)
	}
	if err := migrateToV11(ctx, tx); err != nil {
		tx.Rollback()
		raw.Close()
		t.Fatal(err)
	}
	if err := migrateToV12(ctx, tx); err != nil {
		tx.Rollback()
		raw.Close()
		t.Fatal(err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO projects(id, name, color, archived, position) VALUES (1, 'V12 Proj', 'blue', 0, 1);
		INSERT INTO tasks(id, project_id, title, status, priority, markers, owner, notes, link, parent_id, position, sort_key, created_at, updated_at)
		VALUES (1, 1, 'Legacy V12 Task', 'todo', 'high', '', 'alice', 'notes', '', NULL, 1048576, 'a0', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
		UPDATE workspace_meta SET revision = 1;
	`); err != nil {
		tx.Rollback()
		raw.Close()
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		raw.Close()
		t.Fatal(err)
	}
	if err := raw.Close(); err != nil {
		t.Fatal(err)
	}

	// Open with v13 Store -> migrates cleanly!
	s, err := Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("open v12 db: %v", err)
	}
	defer s.Close()

	var version int
	if err := s.db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil || version != currentSchemaVersion {
		t.Fatalf("expected schema version %d, got %d (%v)", currentSchemaVersion, version, err)
	}
	if SchemaVersion() != currentSchemaVersion {
		t.Fatalf("SchemaVersion() = %d, want %d", SchemaVersion(), currentSchemaVersion)
	}

	// Re-running migrateToV13 manually must be 100% idempotent.
	tx2, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := migrateToV13(ctx, tx2); err != nil {
		tx2.Rollback()
		t.Fatalf("second migrateToV13 failed: %v", err)
	}
	if err := tx2.Commit(); err != nil {
		t.Fatal(err)
	}

	// Populate acceptance_criteria & focus_seconds and verify summary vs detail snapshots.
	criteria := []AcceptanceCriterion{
		{Text: "Unit tests pass", Done: true},
		{Text: "Zero race conditions", Done: false},
	}
	if _, err := s.PatchTask(ctx, 1, TaskPatch{
		Version:            1,
		RequestID:          "11111111-2222-4333-8444-555555555501",
		AcceptanceCriteria: &criteria,
	}); err != nil {
		t.Fatalf("patch acceptanceCriteria: %v", err)
	}
	focusRes, _, err := s.LogTaskFocus(ctx, 1, FocusSessionInput{Seconds: 1500, SetDoing: true})
	if err != nil {
		t.Fatalf("LogTaskFocus: %v", err)
	}
	if focusRes.FocusSeconds != 1500 || focusRes.Task.Status != "doing" || focusRes.Task.AcceptanceTotal != 2 || focusRes.Task.AcceptanceDone != 1 {
		t.Fatalf("unexpected focus result: %+v", focusRes)
	}

	// Verify EditTask without FocusSeconds preserves existing focus_seconds.
	edited, err := s.EditTask(ctx, 1, TaskEdit{
		Title:   "Updated V12 Task",
		Version: focusRes.Task.Version,
		TaskFields: TaskFields{
			ProjectID:          1,
			Status:             "doing",
			Priority:           "high",
			Owner:              "alice",
			Notes:              "notes updated",
			AcceptanceCriteria: criteria,
		},
	})
	if err != nil {
		t.Fatalf("EditTask: %v", err)
	}
	if edited.Tasks[0].FocusSeconds != 1500 || len(edited.Tasks[0].AcceptanceCriteria) != 2 {
		t.Fatalf("EditTask lost focusSeconds or criteria: %+v", edited.Tasks[0])
	}

	// Summary snapshot omits AcceptanceCriteria array, includes AcceptanceTotal/Done & FocusSeconds.
	summarySnap, err := s.Snapshot(ctx, false)
	if err != nil || len(summarySnap.Tasks) != 1 {
		t.Fatalf("summary snapshot: %+v (%v)", summarySnap, err)
	}
	st := summarySnap.Tasks[0]
	if len(st.AcceptanceCriteria) != 0 || st.AcceptanceTotal != 2 || st.AcceptanceDone != 1 || st.FocusSeconds != 1500 {
		t.Fatalf("summary snapshot v13 fields mismatch: %+v", st)
	}

	// Detail snapshot includes full AcceptanceCriteria.
	detailSnap, err := s.Snapshot(ctx, true)
	if err != nil || len(detailSnap.Tasks) != 1 || !reflect.DeepEqual(detailSnap.Tasks[0].AcceptanceCriteria, criteria) {
		t.Fatalf("detail snapshot criteria mismatch: %+v (%v)", detailSnap.Tasks, err)
	}

	// Trash & restore preserves acceptance_criteria and focus_seconds!
	delChange, err := s.DeleteTask(ctx, 1, TaskArchiveRequest{Version: edited.Tasks[0].Version})
	if err != nil || delChange.RemovedTask != 1 {
		t.Fatalf("delete task: %+v (%v)", delChange, err)
	}
	restored, err := s.RestoreTask(ctx, 1, TaskArchiveRequest{Version: edited.Tasks[0].Version + 1})
	if err != nil || len(restored.Tasks) != 1 {
		t.Fatalf("restore task: %+v (%v)", restored, err)
	}
	rt := restored.Tasks[0]
	if !reflect.DeepEqual(rt.AcceptanceCriteria, criteria) || rt.FocusSeconds != 1500 || rt.AcceptanceTotal != 2 || rt.AcceptanceDone != 1 {
		t.Fatalf("trash restore lost v13 fields: %+v", rt)
	}

	// Save backup v9 and import into fresh workspace -> round-trips v13 fields losslessly!
	v9Path := filepath.Join(t.TempDir(), "v9.parallel")
	if err := os.WriteFile(v9Path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveBackup(ctx, v9Path); err != nil {
		t.Fatalf("SaveBackup: %v", err)
	}
	bdb, err := sql.Open("sqlite3", v9Path)
	if err != nil {
		t.Fatal(err)
	}
	var bver int
	if err := bdb.QueryRowContext(ctx, "PRAGMA user_version").Scan(&bver); err != nil || bver != 9 {
		bdb.Close()
		t.Fatalf("backup version = %d, want 9 (%v)", bver, err)
	}
	bdb.Close()

	dest := backupStore(t)
	imp, err := dest.ImportBackup(ctx, v9Path)
	if err != nil || imp.Projects != 1 || imp.Tasks != 1 {
		t.Fatalf("ImportBackup v9: %+v (%v)", imp, err)
	}
	impSnap, err := dest.Snapshot(ctx, true)
	if err != nil || len(impSnap.Tasks) != 1 {
		t.Fatalf("imported snapshot: %+v (%v)", impSnap, err)
	}
	it := impSnap.Tasks[0]
	if !reflect.DeepEqual(it.AcceptanceCriteria, criteria) || it.FocusSeconds != 1500 {
		t.Fatalf("v9 backup import lost v13 fields: %+v", it)
	}

	// Legacy v8 backup (has sort_key, no acceptance_criteria/focus_seconds) imports losslessly!
	v8Path := filepath.Join(t.TempDir(), "legacy-v8.parallel")
	v8DB, err := sql.Open("sqlite3", v8Path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := v8DB.ExecContext(ctx, v9DDL); err != nil {
		v8DB.Close()
		t.Fatal(err)
	}
	tx8, err := v8DB.BeginTx(ctx, nil)
	if err != nil {
		v8DB.Close()
		t.Fatal(err)
	}
	if err := migrateToV10(ctx, tx8); err != nil {
		tx8.Rollback()
		v8DB.Close()
		t.Fatal(err)
	}
	if err := migrateToV11(ctx, tx8); err != nil {
		tx8.Rollback()
		v8DB.Close()
		t.Fatal(err)
	}
	if err := migrateToV12(ctx, tx8); err != nil {
		tx8.Rollback()
		v8DB.Close()
		t.Fatal(err)
	}
	if _, err := tx8.ExecContext(ctx, fmt.Sprintf(`
		INSERT INTO projects(id, name, color, archived, position) VALUES (1, 'Legacy V8', 'amber', 0, 1);
		INSERT INTO tasks(id, project_id, title, status, priority, markers, owner, notes, link, parent_id, position, sort_key, created_at, updated_at)
		VALUES (1, 1, 'V8 Task', 'todo', 'medium', '', 'bob', 'legacy note', '', NULL, 1048576, 'a0', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
		PRAGMA user_version = %d;
		PRAGMA application_id = %d;
	`, backupSchemaV8, backupApplicationID)); err != nil {
		tx8.Rollback()
		v8DB.Close()
		t.Fatal(err)
	}
	if err := tx8.Commit(); err != nil {
		v8DB.Close()
		t.Fatal(err)
	}
	v8DB.Close()

	destV8 := backupStore(t)
	imp8, err := destV8.ImportBackup(ctx, v8Path)
	if err != nil || imp8.Projects != 1 || imp8.Tasks != 1 {
		t.Fatalf("import legacy v8 backup: %+v (%v)", imp8, err)
	}
	snap8, err := destV8.Snapshot(ctx, true)
	if err != nil || len(snap8.Tasks) != 1 || snap8.Tasks[0].SortKey != "a0" || snap8.Tasks[0].FocusSeconds != 0 || len(snap8.Tasks[0].AcceptanceCriteria) != 0 {
		t.Fatalf("unexpected v8 imported task: %+v (%v)", snap8.Tasks, err)
	}
}

func TestAcceptanceCriteriaValidation(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "Criteria Validation")

	tooMany := make([]AcceptanceCriterion, 33)
	for i := range tooMany {
		tooMany[i] = AcceptanceCriterion{Text: fmt.Sprintf("Item %d", i+1)}
	}
	if _, err := s.CreateTasks(ctx, TaskBatch{
		Titles: []string{"Too many"},
		TaskFields: TaskFields{
			ProjectID: p.ID, Status: "todo", AcceptanceCriteria: tooMany,
		},
	}); err == nil {
		t.Fatal("expected error for >32 acceptance criteria")
	}

	if _, err := s.CreateTasks(ctx, TaskBatch{
		Titles: []string{"Blank item"},
		TaskFields: TaskFields{
			ProjectID: p.ID, Status: "todo", AcceptanceCriteria: []AcceptanceCriterion{{Text: "   "}},
		},
	}); err == nil {
		t.Fatal("expected error for empty criterion text")
	}

	if _, err := s.CreateTasks(ctx, TaskBatch{
		Titles: []string{"Newline item"},
		TaskFields: TaskFields{
			ProjectID: p.ID, Status: "todo", AcceptanceCriteria: []AcceptanceCriterion{{Text: "line1\nline2"}},
		},
	}); err == nil {
		t.Fatal("expected error for control char in criterion text")
	}

	// Exactly 32 items succeeds.
	maxOK := tooMany[:32]
	created, err := s.CreateTasks(ctx, TaskBatch{
		Titles: []string{"Exact 32"},
		TaskFields: TaskFields{
			ProjectID: p.ID, Status: "todo", AcceptanceCriteria: maxOK,
		},
	})
	if err != nil || created.Tasks[0].AcceptanceTotal != 32 || created.Tasks[0].AcceptanceDone != 0 {
		t.Fatalf("expected 32 criteria to succeed, got %+v (%v)", created, err)
	}
}

func TestActiveRunsAndReleaseTaskRun(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	activeProj := project(t, s, "Active Cockpit")
	archProj := project(t, s, "Archived Cockpit")

	c1, err := s.CreateTasks(ctx, TaskBatch{
		Titles:     []string{"Running Task", "Review Task", "Expired Task"},
		TaskFields: TaskFields{ProjectID: activeProj.ID, Status: "todo"},
	})
	if err != nil {
		t.Fatal(err)
	}
	c2, err := s.CreateTasks(ctx, TaskBatch{
		Titles:     []string{"Archived Running Task"},
		TaskFields: TaskFields{ProjectID: archProj.ID, Status: "todo"},
	})
	if err != nil {
		t.Fatal(err)
	}

	now := time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)

	// Claim Running Task with 600s lease.
	claim1, err := s.ClaimTaskAt(ctx, []int64{activeProj.ID}, ClaimTaskInput{
		TaskID: c1.Tasks[0].ID, Version: c1.Tasks[0].Version, AgentName: "claude-code", Branch: "feat/cockpit", TTLSeconds: 600,
	}, now)
	if err != nil {
		t.Fatal(err)
	}
	// Claim & submit Review Task.
	claim2, err := s.ClaimTaskAt(ctx, []int64{activeProj.ID}, ClaimTaskInput{
		TaskID: c1.Tasks[1].ID, Version: c1.Tasks[1].Version, AgentName: "codex", Branch: "feat/review", TTLSeconds: 600,
	}, now)
	if err != nil {
		t.Fatal(err)
	}
	criteriaDone := []AcceptanceCriterion{{Text: "Shipped", Done: true}}
	if _, err := s.SubmitTaskForReview(ctx, []int64{activeProj.ID}, SubmitReviewInput{
		TaskID: c1.Tasks[1].ID, RunID: claim2.Run.ID, Version: claim2.Task.Version,
		DiffSummary: "+50 -5", TestSummary: "PASS", AcceptanceCriteria: &criteriaDone,
	}); err != nil {
		t.Fatal(err)
	}
	// Claim Expired Task in the past so its lease expired before now.
	if _, err := s.ClaimTaskAt(ctx, []int64{activeProj.ID}, ClaimTaskInput{
		TaskID: c1.Tasks[2].ID, Version: c1.Tasks[2].Version, AgentName: "stale-agent", TTLSeconds: 60,
	}, now.Add(-5*time.Minute)); err != nil {
		t.Fatal(err)
	}
	// Claim task in archived project, then archive the project.
	if _, err := s.ClaimTaskAt(ctx, []int64{archProj.ID}, ClaimTaskInput{
		TaskID: c2.Tasks[0].ID, Version: c2.Tasks[0].Version, AgentName: "archived-agent", TTLSeconds: 600,
	}, now); err != nil {
		t.Fatal(err)
	}
	archTrue := true
	if _, err := s.SetProjectArchived(ctx, archProj.ID, ProjectArchiveToggle{Archived: &archTrue, Version: archProj.Version}); err != nil {
		t.Fatal(err)
	}

	// Query ActiveRuns at now + 100s -> 1 running (~500s left), 1 pendingReview!
	active, err := s.ActiveRuns(ctx, now.Add(100*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	if active.Counts.Running != 1 || active.Counts.PendingReview != 1 {
		t.Fatalf("unexpected active counts: %+v", active)
	}
	if active.Running[0].TaskID != c1.Tasks[0].ID || active.Running[0].RemainingSeconds != 500 || active.Running[0].ProjectName != "Active Cockpit" {
		t.Fatalf("unexpected running item: %+v", active.Running[0])
	}
	if active.PendingReview[0].TaskID != c1.Tasks[1].ID || active.PendingReview[0].Run.Status != "review" {
		t.Fatalf("unexpected pendingReview item: %+v", active.PendingReview[0])
	}

	// Force-release running lease with default note.
	rel, err := s.ReleaseTaskRun(ctx, c1.Tasks[0].ID, claim1.Run.ID, ReleaseRunInput{})
	if err != nil {
		t.Fatalf("ReleaseTaskRun: %v", err)
	}
	if rel.Run.Status != "failed" || rel.Run.ReviewNote != "Released by user" || rel.Run.LeaseExpiresAt != "" || rel.Run.FinishedAt == "" {
		t.Fatalf("unexpected released run: %+v", rel.Run)
	}
	if rel.Task.ActiveRun != nil {
		t.Fatalf("expected activeRun cleared on task after release: %+v", rel.Task.ActiveRun)
	}
	// Releasing again fails with ErrLeaseConflict.
	if _, err := s.ReleaseTaskRun(ctx, c1.Tasks[0].ID, claim1.Run.ID, ReleaseRunInput{Note: "again"}); err != ErrLeaseConflict {
		t.Fatalf("expected ErrLeaseConflict on already-released run, got %v", err)
	}
}

func TestTaskBacklinksWordBoundedAndURI(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p1 := project(t, s, "Alpha")
	p2 := project(t, s, "Beta")

	// Create tasks so we have a known target ID (e.g. task 1).
	created, err := s.CreateTasks(ctx, TaskBatch{
		Titles:     []string{"Target Task"},
		TaskFields: TaskFields{ProjectID: p1.ID, Status: "doing"},
	})
	if err != nil {
		t.Fatal(err)
	}
	targetID := created.Tasks[0].ID

	// Create tasks with various reference formats.
	_, err = s.CreateTasks(ctx, TaskBatch{
		Titles: []string{"Hash match"},
		TaskFields: TaskFields{
			ProjectID: p1.ID, Status: "todo",
			Notes: fmt.Sprintf("Blocked by #%d and needs follow-up.", targetID),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.CreateTasks(ctx, TaskBatch{
		Titles: []string{"CJK hash match"},
		TaskFields: TaskFields{
			ProjectID: p2.ID, Status: "review",
			Notes: fmt.Sprintf("详见#%d的实现细节，验收前核对。", targetID),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.CreateTasks(ctx, TaskBatch{
		Titles: []string{"URI match"},
		TaskFields: TaskFields{
			ProjectID: p2.ID, Status: "todo",
			Notes: fmt.Sprintf("Deep link: [open](weave://task/%d?focus=1)", targetID),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.CreateTasks(ctx, TaskBatch{
		Titles: []string{"Link label match"},
		TaskFields: TaskFields{
			ProjectID: p1.ID, Status: "todo",
			Links: []TaskLink{{URL: "https://example.com/pr/1", Label: fmt.Sprintf("PR for #%d", targetID)}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	// Non-matches: #10 (prefix collision), #1a, URL fragment https://example.com/page#1, weave://task/10
	_, err = s.CreateTasks(ctx, TaskBatch{
		Titles: []string{"False positives"},
		TaskFields: TaskFields{
			ProjectID: p1.ID, Status: "todo",
			Notes: fmt.Sprintf("Not #%d0, not #%da, not https://example.com/doc#%d, not weave://task/%d0", targetID, targetID, targetID, targetID),
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	res, err := s.TaskBacklinks(ctx, targetID)
	if err != nil {
		t.Fatalf("TaskBacklinks: %v", err)
	}
	if res.TaskID != targetID || len(res.Backlinks) != 4 {
		t.Fatalf("expected 4 backlinks, got %d: %+v", len(res.Backlinks), res.Backlinks)
	}
	titles := []string{res.Backlinks[0].Title, res.Backlinks[1].Title, res.Backlinks[2].Title, res.Backlinks[3].Title}
	wantTitles := []string{"Hash match", "CJK hash match", "URI match", "Link label match"}
	if !reflect.DeepEqual(titles, wantTitles) {
		t.Fatalf("backlink titles = %v, want %v", titles, wantTitles)
	}
	if res.Backlinks[1].ProjectName != "Beta" || !strings.Contains(res.Backlinks[1].Excerpt, fmt.Sprintf("#%d", targetID)) {
		t.Fatalf("unexpected CJK backlink: %+v", res.Backlinks[1])
	}
}

func TestAnalyticsViewAndFocusSession(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "Velocity")

	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)

	created, err := s.CreateTasks(ctx, TaskBatch{
		Titles:     []string{"Done 1", "Done 2", "Done 3", "Waiting 1", "Review 1", "Blocked 1"},
		TaskFields: TaskFields{ProjectID: p.ID, Status: "todo", Tags: []string{"backend"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	t1, t2, t3, tWait, tRev, tBlk := created.Tasks[0], created.Tasks[1], created.Tasks[2], created.Tasks[3], created.Tasks[4], created.Tasks[5]

	// Make tBlk blocked by tWait.
	if _, err := s.PatchTask(ctx, tBlk.ID, TaskPatch{
		Version: tBlk.Version, RequestID: "22222222-3333-4444-8555-666666666601",
		DependsOn: &[]int64{tWait.ID},
		Tags:      &[]string{"Backend", "urgent"},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetStatus(ctx, tWait.ID, StatusEdit{Status: "waiting", Version: tWait.Version}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetStatus(ctx, tRev.ID, StatusEdit{Status: "review", Version: tRev.Version}); err != nil {
		t.Fatal(err)
	}

	// Deterministic timestamps for cycle times: 2h, 6h, 10h -> avg 6.0, median 6.0.
	_, err = s.db.ExecContext(ctx, `
		UPDATE tasks SET status = 'done', created_at = '2026-12-18T08:00:00Z', completed_at = '2026-12-18T10:00:00Z' WHERE id = ?;
		UPDATE tasks SET status = 'done', created_at = '2026-12-19T04:00:00Z', completed_at = '2026-12-19T10:00:00Z' WHERE id = ?;
		UPDATE tasks SET status = 'done', created_at = '2026-12-20T00:00:00Z', completed_at = '2026-12-20T10:00:00Z' WHERE id = ?;
	`, t1.ID, t2.ID, t3.ID)
	if err != nil {
		t.Fatal(err)
	}

	// Log focus sessions.
	if _, _, err := s.LogTaskFocus(ctx, tWait.ID, FocusSessionInput{Seconds: 900, SetDoing: true}); err != nil {
		t.Fatal(err)
	}
	// Note: tWait was 'waiting', so setDoing must NOT change it to 'doing'.
	gotWait, _ := s.Task(ctx, tWait.ID)
	if gotWait.Status != "waiting" || gotWait.FocusSeconds != 900 {
		t.Fatalf("LogTaskFocus altered non-todo status: %+v", gotWait)
	}
	if _, _, err := s.LogTaskFocus(ctx, t1.ID, FocusSessionInput{Seconds: 1800}); err != nil {
		t.Fatal(err)
	}
	// Bounds validation.
	if _, _, err := s.LogTaskFocus(ctx, t1.ID, FocusSessionInput{Seconds: 0}); err == nil {
		t.Fatal("expected error for 0 focus seconds")
	}
	if _, _, err := s.LogTaskFocus(ctx, t1.ID, FocusSessionInput{Seconds: 28801}); err == nil {
		t.Fatal("expected error for >28800 focus seconds")
	}

	// Analytics with days=3 clamps to 7.
	an, err := s.AnalyticsView(ctx, p.ID, 3, now)
	if err != nil {
		t.Fatalf("AnalyticsView: %v", err)
	}
	if an.WindowDays != 7 || len(an.DailyCompleted) != 7 {
		t.Fatalf("expected clamped windowDays=7, got %d (len=%d)", an.WindowDays, len(an.DailyCompleted))
	}
	if an.AvgCycleHours != 6 || an.MedianCycleHours != 6 {
		t.Fatalf("cycle hours = avg %.2f / med %.2f, want 6 / 6", an.AvgCycleHours, an.MedianCycleHours)
	}
	if an.BlockedCount != 1 || an.WaitingCount != 1 || an.ReviewCount != 1 || an.TotalFocusSeconds != 2700 {
		t.Fatalf("counts/focus mismatch: %+v", an)
	}
	if len(an.TagCounts) != 2 || an.TagCounts[0].Count != 6 || an.TagCounts[1].Tag != "urgent" || an.TagCounts[1].Count != 1 {
		t.Fatalf("tagCounts mismatch: %+v", an.TagCounts)
	}
	// Check last 3 days have count 1 each.
	if an.DailyCompleted[4].Date != "2026-12-18" || an.DailyCompleted[4].Count != 1 ||
		an.DailyCompleted[5].Date != "2026-12-19" || an.DailyCompleted[5].Count != 1 ||
		an.DailyCompleted[6].Date != "2026-12-20" || an.DailyCompleted[6].Count != 1 {
		t.Fatalf("dailyCompleted buckets mismatch: %+v", an.DailyCompleted)
	}

	// Clamp upper bound 120 -> 90, default 0 -> 14.
	an90, err := s.AnalyticsView(ctx, 0, 120, now)
	if err != nil || an90.WindowDays != 90 || len(an90.DailyCompleted) != 90 {
		t.Fatalf("expected clamped 90, got %d (%v)", an90.WindowDays, err)
	}
	anDef, err := s.AnalyticsView(ctx, 0, 0, now)
	if err != nil || anDef.WindowDays != 14 || len(anDef.DailyCompleted) != 14 {
		t.Fatalf("expected default 14, got %d (%v)", anDef.WindowDays, err)
	}
}
