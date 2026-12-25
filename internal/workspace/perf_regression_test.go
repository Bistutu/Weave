package workspace

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"parallel/internal/agentcontract"
)

func TestContractLimitsParityWithWorkspace(t *testing.T) {
	limits := agentcontract.DefaultLimits()
	if MaxImageBytes != limits.MaxImageBytes {
		t.Fatalf("MaxImageBytes = %d, contract = %d", MaxImageBytes, limits.MaxImageBytes)
	}
	if maxImages != limits.MaxImagesPerTask {
		t.Fatalf("maxImages = %d, contract = %d", maxImages, limits.MaxImagesPerTask)
	}
	if maxImagePixels != limits.MaxImagePixels {
		t.Fatalf("maxImagePixels = %d, contract = %d", maxImagePixels, limits.MaxImagePixels)
	}
	if maxTaskTags != limits.TagsMax {
		t.Fatalf("maxTaskTags = %d, contract = %d", maxTaskTags, limits.TagsMax)
	}
	if maxTaskLinks != limits.LinksMax {
		t.Fatalf("maxTaskLinks = %d, contract = %d", maxTaskLinks, limits.LinksMax)
	}
	if maxTaskMarkers != limits.MarkersMax {
		t.Fatalf("maxTaskMarkers = %d, contract = %d", maxTaskMarkers, limits.MarkersMax)
	}
	if maxAcceptanceCriteria != limits.AcceptanceCriteriaMax {
		t.Fatalf("maxAcceptanceCriteria = %d, contract = %d", maxAcceptanceCriteria, limits.AcceptanceCriteriaMax)
	}
	if maxCriterionRunes != limits.AcceptanceCriterionMaxRunes {
		t.Fatalf("maxCriterionRunes = %d, contract = %d", maxCriterionRunes, limits.AcceptanceCriterionMaxRunes)
	}
	if maxCreationTasks != limits.BatchMax {
		t.Fatalf("maxCreationTasks = %d, contract = %d", maxCreationTasks, limits.BatchMax)
	}
	if SchemaVersion() != agentcontract.SchemaVersion {
		t.Fatalf("SchemaVersion = %d, contract = %d", SchemaVersion(), agentcontract.SchemaVersion)
	}
}

func TestRedundantTasksByProjectIndexDroppedAndEQPIndexed(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "EQP")

	var redundantCount int
	if err := s.reader().QueryRowContext(ctx, "SELECT count(*) FROM sqlite_master WHERE type='index' AND name='tasks_by_project'").Scan(&redundantCount); err != nil || redundantCount != 0 {
		t.Fatalf("expected redundant tasks_by_project index dropped, got count=%d err=%v", redundantCount, err)
	}

	now := time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	titles := make([]string, 100)
	for i := range titles {
		titles[i] = fmt.Sprintf("任务 %03d", i+1)
	}
	if _, err := s.CreateTasks(ctx, TaskBatch{
		Titles: titles,
		TaskFields: TaskFields{
			ProjectID: p.ID,
			Status:    "todo",
			DueAt:     now.Add(-time.Hour).Format(time.RFC3339),
		},
	}); err != nil {
		t.Fatal(err)
	}

	// Overdue partial index used by TodayView / ReviewView / FilterTasks.
	planOverdue := explainPlan(t, s.reader(),
		"SELECT id FROM tasks WHERE status != 'done' AND due_at != '' AND due_at < ? AND +project_id = ?",
		now.Format(time.RFC3339), p.ID)
	if !strings.Contains(planOverdue, "tasks_overdue_due") {
		t.Fatalf("expected tasks_overdue_due index in overdue query plan:\n%s", planOverdue)
	}

	// Composite status/completed index used by ReviewView & AnalyticsView.
	planCompleted := explainPlan(t, s.reader(),
		"SELECT created_at, completed_at FROM tasks WHERE project_id = ? AND status = 'done' AND completed_at >= ? AND completed_at < ?",
		p.ID, "2026-12-18T00:00:00Z", "2026-12-26T00:00:00Z")
	if !strings.Contains(planCompleted, "tasks_by_proj_status_completed") {
		t.Fatalf("expected tasks_by_proj_status_completed index in completed range plan:\n%s", planCompleted)
	}

	// Covering index used by ReviewView status counts.
	planCounts := explainPlan(t, s.reader(),
		"SELECT status, count(*) FROM tasks WHERE project_id = ? GROUP BY status", p.ID)
	if !strings.Contains(planCounts, "COVERING INDEX tasks_by_proj_status_completed") {
		t.Fatalf("expected COVERING INDEX tasks_by_proj_status_completed in counts plan:\n%s", planCounts)
	}

	// Active runs partial index used by fillSnapshotActiveRuns.
	planRuns := explainPlan(t, s.reader(),
		`SELECT id, task_id, agent_name, status, branch, lease_expires_at
		FROM task_runs
		WHERE status IN ('review', 'running')
		  AND (status = 'review' OR (status = 'running' AND (lease_expires_at = '' OR lease_expires_at > ?)))
		ORDER BY id DESC`, now.Format(time.RFC3339))
	if !strings.Contains(planRuns, "task_runs_active") && !strings.Contains(planRuns, "task_runs_by_status") {
		t.Fatalf("expected active-run index in active runs plan:\n%s", planRuns)
	}
}

func TestIndexedAgentSearchReadyLeavesAndViewsSemanticsAndIsolation(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	now := time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)

	pAllowed := project(t, s, "Allowed")
	pForeign := project(t, s, "Foreign")
	archTrue := true
	archCh, err := s.SaveProject(ctx, 0, ProjectInput{Name: "Archived", Color: "slate", Archived: &archTrue})
	if err != nil {
		t.Fatal(err)
	}
	pArchived := archCh.Projects[0]

	// Foreign incomplete prerequisite task.
	tForeignPrereq := mustCreateTask(t, s, "Foreign prereq", TaskFields{ProjectID: pForeign.ID, Status: "todo"})
	// Allowed task blocked ONLY by foreign task -> must be blocked=true, ready=false, yet NOT leak foreign ID in DependsOn!
	tCrossBlocked := mustCreateTask(t, s, "Cross blocked task", TaskFields{
		ProjectID: pAllowed.ID, Status: "todo", Priority: "urgent",
		Tags:      []string{"Backend", "API"},
		DependsOn: []int64{tForeignPrereq.ID},
		DueAt:     now.Add(-2 * time.Hour).Format(time.RFC3339),
	})
	// Allowed parent (doing) + child leaf (todo, high, due today).
	tParentDoing := mustCreateTask(t, s, "Parent epic", TaskFields{
		ProjectID: pAllowed.ID, Status: "doing", Priority: "medium",
	})
	childCh, err := s.CreateTasks(ctx, TaskBatch{
		Titles:    []string{"Child leaf 同步"},
		Placement: Placement{ParentID: tParentDoing.ID},
		TaskFields: TaskFields{
			ProjectID: pAllowed.ID, Status: "todo", Priority: "high",
			Tags:  []string{"core"},
			DueAt: now.Add(3 * time.Hour).Format(time.RFC3339),
			Notes: "包含全角 ＡＰＩ 与中文双字词 同步",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	tChildLeaf := childCh.Tasks[0]

	// Deferred task (future).
	tDeferred := mustCreateTask(t, s, "Deferred task", TaskFields{
		ProjectID: pAllowed.ID, Status: "todo", Priority: "urgent",
		DeferUntil: now.Add(48 * time.Hour).Format(time.RFC3339),
	})
	// Review task (unblocked) + leased task (running -> excluded from ReadyLeaves) + expired lease task (included in ReadyLeaves!).
	tReview := mustCreateTask(t, s, "In review", TaskFields{ProjectID: pAllowed.ID, Status: "review", Priority: "high"})
	tLeased := mustCreateTask(t, s, "Active leased", TaskFields{ProjectID: pAllowed.ID, Status: "todo", Priority: "urgent"})
	tExpiredLease := mustCreateTask(t, s, "Expired lease", TaskFields{ProjectID: pAllowed.ID, Status: "todo", Priority: "low"})
	if _, err := s.ClaimTaskAt(ctx, []int64{pAllowed.ID}, ClaimTaskInput{
		TaskID: tLeased.ID, Version: tLeased.Version, AgentName: "agent-1", TTLSeconds: 600,
	}, now); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ClaimTaskAt(ctx, []int64{pAllowed.ID}, ClaimTaskInput{
		TaskID: tExpiredLease.ID, Version: tExpiredLease.Version, AgentName: "agent-old", TTLSeconds: 60,
	}, now.Add(-10*time.Minute)); err != nil {
		t.Fatal(err)
	}
	// Task in archived project.
	tArch := mustCreateTask(t, s, "Archived item", TaskFields{ProjectID: pArchived.ID, Status: "todo", Priority: "urgent"})

	boolTrue, boolFalse := true, false

	// 1. AgentSearchTasks: cross-project blocked isolation!
	blockedPage, err := s.AgentSearchTasks(ctx, []int64{pAllowed.ID}, AgentSearchQuery{
		Blocked: &boolTrue, Limit: 20,
	})
	if err != nil || len(blockedPage.Tasks) != 1 || blockedPage.Tasks[0].ID != tCrossBlocked.ID {
		t.Fatalf("blocked search = %+v (%v), want [%d]", blockedPage, err, tCrossBlocked.ID)
	}
	if len(blockedPage.Tasks[0].DependsOn) != 0 {
		t.Fatalf("cross-project prerequisite leaked into DependsOn: %+v", blockedPage.Tasks[0].DependsOn)
	}

	// 2. AgentSearchTasks: ready=false catches blocked + deferred!
	notReadyPage, err := s.AgentSearchTasks(ctx, []int64{pAllowed.ID}, AgentSearchQuery{
		Ready: &boolFalse, Limit: 20,
	})
	if err != nil {
		t.Fatal(err)
	}
	gotNotReady := make([]int64, len(notReadyPage.Tasks))
	for i, tk := range notReadyPage.Tasks {
		gotNotReady[i] = tk.ID
	}
	if !reflect.DeepEqual(gotNotReady, []int64{tCrossBlocked.ID, tDeferred.ID}) {
		t.Fatalf("ready=false = %v, want [%d %d]", gotNotReady, tCrossBlocked.ID, tDeferred.ID)
	}

	// 3. AgentSearchTasks: leaf=false returns ONLY tParentDoing; CJK 2-rune & full-width tag/text match!
	nonLeafPage, err := s.AgentSearchTasks(ctx, []int64{pAllowed.ID}, AgentSearchQuery{
		Leaf: &boolFalse, Limit: 20,
	})
	if err != nil || len(nonLeafPage.Tasks) != 1 || nonLeafPage.Tasks[0].ID != tParentDoing.ID {
		t.Fatalf("leaf=false = %+v (%v)", nonLeafPage, err)
	}
	cjkPage, err := s.AgentSearchTasks(ctx, []int64{pAllowed.ID}, AgentSearchQuery{
		Query: "同步", Tag: "CORE", Limit: 20,
	})
	if err != nil || len(cjkPage.Tasks) != 1 || cjkPage.Tasks[0].ID != tChildLeaf.ID || cjkPage.Tasks[0].Notes != "" {
		t.Fatalf("CJK + tag search = %+v (%v)", cjkPage, err)
	}

	// 4. AgentSearchTasks: pagination with Limit=1 + AfterID.
	p1, err := s.AgentSearchTasks(ctx, []int64{pAllowed.ID}, AgentSearchQuery{Ready: &boolTrue, Limit: 1})
	if err != nil || len(p1.Tasks) != 1 || p1.NextAfter != p1.Tasks[0].ID {
		t.Fatalf("page 1 = %+v (%v)", p1, err)
	}
	p2, err := s.AgentSearchTasks(ctx, []int64{pAllowed.ID}, AgentSearchQuery{Ready: &boolTrue, AfterID: p1.NextAfter, Limit: 10})
	if err != nil || len(p2.Tasks) == 0 || p2.Tasks[0].ID <= p1.NextAfter {
		t.Fatalf("page 2 = %+v (%v)", p2, err)
	}

	// 5. ReadyLeaves: includes tChildLeaf (ParentDoing=true first!) + tExpiredLease (expired lease is ready!),
	// excludes tCrossBlocked, tDeferred, tParentDoing (non-leaf), tReview (status review), tLeased (active lease), tArch (archived).
	rl, err := s.ReadyLeaves(ctx, []int64{pAllowed.ID, pArchived.ID}, 0, 1, now)
	if err != nil {
		t.Fatalf("ReadyLeaves: %v", err)
	}
	if rl.Total != 2 || len(rl.Leaves) != 1 || rl.Leaves[0].Task.ID != tChildLeaf.ID || !rl.Leaves[0].ParentDoing {
		t.Fatalf("ReadyLeaves(limit=1) = %+v, want total=2 winner=%d (ParentDoing=true)", rl, tChildLeaf.ID)
	}
	rlAll, err := s.ReadyLeaves(ctx, []int64{pAllowed.ID, pArchived.ID}, 0, 10, now)
	if err != nil || len(rlAll.Leaves) != 2 || rlAll.Leaves[1].Task.ID != tExpiredLease.ID {
		t.Fatalf("ReadyLeaves(limit=10) = %+v (%v)", rlAll, err)
	}
	// Explicitly requesting archived project includes tArch.
	rlArch, err := s.ReadyLeaves(ctx, []int64{pAllowed.ID, pArchived.ID}, pArchived.ID, 10, now)
	if err != nil || len(rlArch.Leaves) != 1 || rlArch.Leaves[0].Task.ID != tArch.ID {
		t.Fatalf("ReadyLeaves(archived explicit) = %+v (%v)", rlArch, err)
	}

	// 6. TodayView & ReviewView & FilterTasks on the same dataset!
	// Note: ClaimTaskAt moves tLeased & tExpiredLease into status='doing', so Doing=3 and ReadyLeaves=1 (tChildLeaf).
	today, err := s.TodayView(ctx, pAllowed.ID, now)
	if err != nil {
		t.Fatal(err)
	}
	if today.Counts.Overdue != 1 || today.Overdue[0].ID != tCrossBlocked.ID ||
		today.Counts.DueToday != 1 || today.DueToday[0].ID != tChildLeaf.ID ||
		today.Counts.Doing != 3 ||
		today.Counts.Review != 1 || today.Review[0].ID != tReview.ID ||
		today.Counts.ReadyLeaves != 1 || today.ReadyLeaves[0].ID != tChildLeaf.ID {
		t.Fatalf("TodayView mismatch: %+v", today.Counts)
	}
	// FilterTasks with NOT + OR + has:* + free-text!
	filt, err := s.FilterTasks(ctx, "(status = review || overdue:true) && !tag:core", pAllowed.ID, now)
	if err != nil || len(filt.Tasks) != 2 {
		t.Fatalf("FilterTasks complex expr = %+v (%v)", filt, err)
	}
	filtText, err := s.FilterTasks(ctx, "api && has:notes", pAllowed.ID, now)
	if err != nil || len(filtText.Tasks) != 1 || filtText.Tasks[0].ID != tChildLeaf.ID {
		t.Fatalf("FilterTasks text+has:notes = %+v (%v)", filtText, err)
	}
}

func TestProjectSnapshotHandlesOver1200TasksWithoutBindLimit(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "LargeProject")
	var prevID int64
	for b := 0; b < 12; b++ {
		titles := make([]string, 100)
		for i := range titles {
			titles[i] = fmt.Sprintf("Task %04d", b*100+i+1)
		}
		var deps []int64
		if prevID != 0 {
			deps = []int64{prevID}
		}
		ch, err := s.CreateTasks(ctx, TaskBatch{
			Titles:     titles,
			TaskFields: TaskFields{ProjectID: p.ID, Status: "todo", DependsOn: deps},
		})
		if err != nil {
			t.Fatal(err)
		}
		prevID = ch.Tasks[0].ID
	}
	snap, changed, err := s.ProjectSnapshot(ctx, p.ID, false)
	if err != nil || !changed || len(snap.Tasks) != 1200 {
		t.Fatalf("ProjectSnapshot(1200): len=%d changed=%v err=%v", len(snap.Tasks), changed, err)
	}
	// Batch 1..11 tasks each depend on the previous batch's first task.
	if len(snap.Tasks[100].DependsOn) != 1 || snap.Tasks[100].DependsOn[0] != snap.Tasks[0].ID {
		t.Fatalf("ProjectSnapshot lost dependencies on large project: %+v", snap.Tasks[100].DependsOn)
	}
}

func TestEmptyTrashSkipsVacuumOnTinyDelete(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "TinyTrash")
	tk := mustCreateTask(t, s, "Small text task", TaskFields{ProjectID: p.ID, Status: "todo"})
	if _, err := s.DeleteTask(ctx, tk.ID, TaskArchiveRequest{Version: tk.Version}); err != nil {
		t.Fatal(err)
	}
	res, err := s.EmptyTrash(ctx)
	if err != nil || res.DeletedTasks != 1 || res.Revision < 1 {
		t.Fatalf("EmptyTrash tiny delete failed: %+v (%v)", res, err)
	}
	trash, err := s.Trash(ctx, 0)
	if err != nil || len(trash.Branches) != 0 {
		t.Fatalf("expected empty trash after tiny delete, got %+v (%v)", trash, err)
	}
}

func TestCorruptBackupAndInvalidJSONLRejectedCleanly(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "Safe")
	mustCreateTask(t, s, "Keep me", TaskFields{ProjectID: p.ID, Status: "todo"})

	// 1. Truncated / garbage backup file rejected cleanly.
	garbagePath := filepath.Join(t.TempDir(), "garbage.parallel")
	if err := os.WriteFile(garbagePath, []byte("not a sqlite file at all"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ImportBackup(ctx, garbagePath); err == nil {
		t.Fatal("expected error importing garbage backup file")
	}

	// 2. Wrong application_id SQLite file rejected cleanly.
	wrongAppPath := filepath.Join(t.TempDir(), "wrong-app.parallel")
	db, err := sql.Open("sqlite3", wrongAppPath)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = db.ExecContext(ctx, "CREATE TABLE t(id INTEGER); PRAGMA application_id = 12345; PRAGMA user_version = 9;")
	_ = db.Close()
	if _, err := s.ImportBackup(ctx, wrongAppPath); err == nil {
		t.Fatal("expected error importing backup with wrong application_id")
	}

	// 3. Invalid JSONL records (orphan task, cyclic parent, cyclic blocking deps) rejected cleanly.
	if _, err := s.ImportJSONLRecords(ctx, nil, []JSONLTaskRecord{{ID: 1, ProjectID: 1, Title: "Orphan", Status: "todo"}}, nil); !errors.As(err, new(InvalidInput)) {
		t.Fatalf("expected InvalidInput for orphan JSONL task, got %v", err)
	}
	if _, err := s.ImportJSONLRecords(ctx,
		[]JSONLProjectRecord{{ID: 1, Name: "P", Color: "blue"}},
		[]JSONLTaskRecord{
			{ID: 1, ProjectID: 1, ParentID: 2, Title: "A", Status: "todo"},
			{ID: 2, ProjectID: 1, ParentID: 1, Title: "B", Status: "todo"},
		},
		nil,
	); !errors.As(err, new(InvalidInput)) {
		t.Fatalf("expected InvalidInput for cyclic JSONL parents, got %v", err)
	}
	if _, err := s.ImportJSONLRecords(ctx,
		[]JSONLProjectRecord{{ID: 1, Name: "P", Color: "blue"}},
		[]JSONLTaskRecord{
			{ID: 1, ProjectID: 1, Title: "A", Status: "todo"},
			{ID: 2, ProjectID: 1, Title: "B", Status: "todo"},
		},
		[]JSONLDependencyRecord{
			{TaskID: 1, PrerequisiteID: 2, Kind: DepKindBlocks},
			{TaskID: 2, PrerequisiteID: 1, Kind: DepKindBlocks},
		},
	); !errors.As(err, new(InvalidInput)) {
		t.Fatalf("expected InvalidInput for cyclic JSONL dependencies, got %v", err)
	}

	// Verify original workspace data remained 100% untouched.
	snap, err := s.Snapshot(ctx, false)
	if err != nil || len(snap.Projects) != 1 || len(snap.Tasks) != 1 || snap.Tasks[0].Title != "Keep me" {
		t.Fatalf("workspace corrupted after rejected imports: %+v (%v)", snap, err)
	}
}

func TestJSONEscapedTagsAndFreeTextSearchParity(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "SpecialChars")

	tk := mustCreateTask(t, s, "Research item", TaskFields{
		ProjectID: p.ID,
		Status:    "todo",
		Tags:      []string{"R&D", "Q&A", "a<b", `a\b`},
		Links:     []TaskLink{{URL: "https://example.com/search?a=1&b=2", Label: "Query"}},
	})
	mustCreateTask(t, s, "Unrelated item", TaskFields{
		ProjectID: p.ID,
		Status:    "todo",
		Tags:      []string{"other"},
	})

	now := time.Now().UTC()
	for _, expr := range []string{
		`tag=R&D`,
		`tag="R&D"`,
		`tag~&`,
		`tag="a<b"`,
		`tag="a\\b"`,
		`"R&D"`,
		`"a=1&b=2"`,
	} {
		res, err := s.FilterTasks(ctx, expr, p.ID, now)
		if err != nil || len(res.Tasks) != 1 || res.Tasks[0].ID != tk.ID {
			t.Fatalf("FilterTasks(%q) = %+v (%v), want task %d", expr, res.Tasks, err, tk.ID)
		}
	}
	for _, tag := range []string{"R&D", "r&d", "Q&A", "a<b", `a\b`} {
		page, err := s.AgentSearchTasks(ctx, []int64{p.ID}, AgentSearchQuery{
			ProjectID: p.ID, Tag: tag, Limit: 20,
		})
		if err != nil || len(page.Tasks) != 1 || page.Tasks[0].ID != tk.ID {
			t.Fatalf("AgentSearchTasks(Tag=%q) = %+v (%v), want task %d", tag, page.Tasks, err, tk.ID)
		}
	}
}

func TestNonUTCRFC3339TimestampRangeQueriesAccurate(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "Timezones")

	// Reference instant: 2026-12-25T12:00:00Z.
	now := time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)

	tOverduePosOffset := mustCreateTask(t, s, "Overdue +08:00", TaskFields{ProjectID: p.ID, Status: "todo", Priority: "high"})
	tDeferredNegOffset := mustCreateTask(t, s, "Deferred -08:00", TaskFields{ProjectID: p.ID, Status: "todo", Priority: "high"})
	tNotDeferredPosOffset := mustCreateTask(t, s, "Ready +08:00", TaskFields{ProjectID: p.ID, Status: "todo", Priority: "high"})
	tDoneNegOffset := mustCreateTask(t, s, "Done -08:00", TaskFields{ProjectID: p.ID, Status: "done"})

	// Insert non-UTC RFC3339 offsets (matching legacy/imported/synced data):
	// - 2026-12-25T18:00:00+08:00 == 2026-12-25T10:00:00Z (2h BEFORE now -> overdue, even though "18:00" > "12:00"!)
	// - 2026-12-25T06:00:00-08:00 == 2026-12-25T14:00:00Z (2h AFTER now -> deferred, even though "06:00" < "12:00"!)
	// - 2026-12-25T19:00:00+08:00 == 2026-12-25T11:00:00Z (1h BEFORE now -> NOT deferred, even though "19:00" > "12:00"!)
	// - 2026-12-18T06:00:00-08:00 == 2026-12-18T14:00:00Z (within 7d cutoff 2026-12-18T12:00:00Z, even though "06:00" < "12:00"!)
	if _, err := s.db.ExecContext(ctx, `
		UPDATE tasks SET due_at = '2026-12-25T18:00:00+08:00' WHERE id = ?;
		UPDATE tasks SET defer_until = '2026-12-25T06:00:00-08:00' WHERE id = ?;
		UPDATE tasks SET defer_until = '2026-12-25T19:00:00+08:00' WHERE id = ?;
		UPDATE tasks SET completed_at = '2026-12-18T06:00:00-08:00' WHERE id = ?;
	`, tOverduePosOffset.ID, tDeferredNegOffset.ID, tNotDeferredPosOffset.ID, tDoneNegOffset.ID); err != nil {
		t.Fatal(err)
	}

	// TodayView must include tOverduePosOffset in Overdue and tNotDeferredPosOffset (not tDeferredNegOffset) in ReadyLeaves.
	today, err := s.TodayView(ctx, p.ID, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(today.Overdue) != 1 || today.Overdue[0].ID != tOverduePosOffset.ID {
		t.Fatalf("TodayView Overdue (+08:00) = %+v, want %d", today.Overdue, tOverduePosOffset.ID)
	}
	if len(today.ReadyLeaves) != 2 {
		t.Fatalf("TodayView ReadyLeaves = %+v, want 2 (overdue + ready +08:00, excluding deferred -08:00)", today.ReadyLeaves)
	}

	// ReviewView must include tDoneNegOffset in CompletedRecently and tOverduePosOffset in Overdue.
	rev, err := s.ReviewView(ctx, p.ID, 7, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(rev.CompletedRecently) != 1 || rev.CompletedRecently[0].ID != tDoneNegOffset.ID {
		t.Fatalf("ReviewView CompletedRecently (-08:00) = %+v, want %d", rev.CompletedRecently, tDoneNegOffset.ID)
	}
	if len(rev.Overdue) != 1 || rev.Overdue[0].ID != tOverduePosOffset.ID {
		t.Fatalf("ReviewView Overdue (+08:00) = %+v, want %d", rev.Overdue, tOverduePosOffset.ID)
	}

	// ReadyLeaves must include tOverduePosOffset & tNotDeferredPosOffset and exclude tDeferredNegOffset.
	rl, err := s.ReadyLeaves(ctx, []int64{p.ID}, p.ID, 10, now)
	if err != nil || rl.Total != 2 {
		t.Fatalf("ReadyLeaves non-UTC = %+v (%v), want total=2", rl, err)
	}

	// FilterTasks: overdue, deferred, ready, and direct due/completed comparisons.
	fOverdue, err := s.FilterTasks(ctx, "overdue:true", p.ID, now)
	if err != nil || len(fOverdue.Tasks) != 1 || fOverdue.Tasks[0].ID != tOverduePosOffset.ID {
		t.Fatalf("FilterTasks(overdue:true) = %+v (%v)", fOverdue.Tasks, err)
	}
	fDeferred, err := s.FilterTasks(ctx, "deferred:true", p.ID, now)
	if err != nil || len(fDeferred.Tasks) != 1 || fDeferred.Tasks[0].ID != tDeferredNegOffset.ID {
		t.Fatalf("FilterTasks(deferred:true) = %+v (%v)", fDeferred.Tasks, err)
	}
	fDueLt, err := s.FilterTasks(ctx, "due < 2026-12-25T12:00:00Z", p.ID, now)
	if err != nil || len(fDueLt.Tasks) != 1 || fDueLt.Tasks[0].ID != tOverduePosOffset.ID {
		t.Fatalf("FilterTasks(due < now) = %+v (%v)", fDueLt.Tasks, err)
	}
	fCompGe, err := s.FilterTasks(ctx, "completed >= 2026-12-18T12:00:00Z", p.ID, now)
	if err != nil || len(fCompGe.Tasks) != 1 || fCompGe.Tasks[0].ID != tDoneNegOffset.ID {
		t.Fatalf("FilterTasks(completed >= cutoff) = %+v (%v)", fCompGe.Tasks, err)
	}
}

func TestApplySyncedTaskDeltasFallsBackOnDeletedPrereq(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "DeltaFK")

	ch, err := s.CreateTasks(ctx, TaskBatch{
		Titles:     []string{"Prereq Task", "Downstream Task"},
		TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"},
	})
	if err != nil {
		t.Fatal(err)
	}
	tPre, tDown := ch.Tasks[0], ch.Tasks[1]
	if err := s.BootstrapOpLog(ctx); err != nil {
		t.Fatal(err)
	}
	projUID, _, _ := s.GetSyncState(ctx, fmt.Sprintf("uid:project:%d", p.ID))
	preUID, _, _ := s.GetSyncState(ctx, fmt.Sprintf("uid:task:%d", tPre.ID))
	downUID, _, _ := s.GetSyncState(ctx, fmt.Sprintf("uid:task:%d", tDown.ID))

	// Delete tPre locally: sync_state still retains local:task:<preUID>, but tasks row is gone.
	if _, err := s.DeleteTask(ctx, tPre.ID, TaskArchiveRequest{Version: tPre.Version}); err != nil {
		t.Fatal(err)
	}

	// ApplySyncedTaskDeltas referencing the deleted prereq MUST return applied=false, err=nil (never FK error!).
	_, applied, err := s.ApplySyncedTaskDeltas(ctx, []SyncedTask{{
		UID:          downUID,
		ProjectUID:   projUID,
		SortKey:      tDown.SortKey,
		Title:        "Downstream Updated",
		Status:       "todo",
		CreatedAt:    tDown.CreatedAt,
		UpdatedAt:    nowUTC(),
		Dependencies: []DepSyncRef{{PrerequisiteUID: preUID, Kind: DepKindBlocks}},
	}}, nil, nil, 0, nil)
	if err != nil {
		t.Fatalf("ApplySyncedTaskDeltas hit error instead of clean fallback: %v", err)
	}
	if applied {
		t.Fatal("expected ApplySyncedTaskDeltas to fall back (applied=false) when prerequisite task was deleted locally")
	}
}
