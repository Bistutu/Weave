package workspace

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
	"time"
)

func TestSchemaV11MigrationIdempotentFromV10(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "v10.db")

	// Construct a pure v10 database (no task_runs, no dependencies.kind).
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
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO projects(name, color, position) VALUES ('V10 Project', 'blue', 1);
		INSERT INTO tasks(project_id, title, status, priority, markers, owner, notes, link, parent_id, position, created_at, updated_at)
		VALUES
			(1, 'Prereq', 'todo', '', '', '', '', '', NULL, 1048576, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z'),
			(1, 'Downstream', 'todo', '', '', '', '', '', NULL, 2097152, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
		INSERT INTO dependencies(task_id, prerequisite_id) VALUES (2, 1);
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

	s, err := Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("open v10 db: %v", err)
	}
	defer s.Close()

	var version int
	if err := s.db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil || version != currentSchemaVersion {
		t.Fatalf("expected schema version %d, got %d (%v)", currentSchemaVersion, version, err)
	}

	// Re-running migrateToV11 must be 100% idempotent.
	tx2, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := migrateToV11(ctx, tx2); err != nil {
		tx2.Rollback()
		t.Fatalf("second migrateToV11 failed: %v", err)
	}
	if err := tx2.Commit(); err != nil {
		t.Fatal(err)
	}

	var kind string
	if err := s.reader().QueryRowContext(ctx, "SELECT kind FROM dependencies WHERE task_id = 2 AND prerequisite_id = 1").Scan(&kind); err != nil || kind != DepKindBlocks {
		t.Fatalf("expected legacy dependency kind='blocks', got %q (%v)", kind, err)
	}
}

func TestDependencyKindSemanticsAndActiveRunSnapshot(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "Lineage & Blocking")

	ch, err := s.CreateTasks(ctx, TaskBatch{
		Titles:     []string{"Root A", "Task B", "Task C"},
		TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"},
	})
	if err != nil {
		t.Fatal(err)
	}
	taskA, taskB, taskC := ch.Tasks[0], ch.Tasks[1], ch.Tasks[2]

	// Add waits_for edge: taskB waits_for taskA (MUST propagate blocked).
	// Add discovered_from edge: taskC discovered_from taskA (informational lineage, MUST NOT block).
	if _, err := s.db.ExecContext(ctx,
		"INSERT INTO dependencies(task_id, prerequisite_id, kind) VALUES (?, ?, 'waits_for'), (?, ?, 'discovered_from')",
		taskB.ID, taskA.ID, taskC.ID, taskA.ID); err != nil {
		t.Fatal(err)
	}

	blockedRes, err := s.FilterTasks(ctx, "blocked = true", p.ID, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	if len(blockedRes.Tasks) != 1 || blockedRes.Tasks[0].ID != taskB.ID {
		t.Fatalf("expected only taskB blocked by waits_for (not taskC discovered_from), got %+v", blockedRes.Tasks)
	}

	snap, err := s.Snapshot(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	byID := make(map[int64]Task)
	for _, tk := range snap.Tasks {
		byID[tk.ID] = tk
	}
	if !reflect.DeepEqual(byID[taskB.ID].DependsOn, []int64{taskA.ID}) || len(byID[taskB.ID].DependencyEdges) != 1 || byID[taskB.ID].DependencyEdges[0].Kind != DepKindWaitsFor {
		t.Fatalf("taskB edge metadata wrong: %+v", byID[taskB.ID])
	}
	if len(byID[taskC.ID].DependsOn) != 0 || len(byID[taskC.ID].DependencyEdges) != 1 || byID[taskC.ID].DependencyEdges[0].Kind != DepKindDiscoveredFrom {
		t.Fatalf("taskC discovered_from should not appear in DependsOn: %+v", byID[taskC.ID])
	}
	if byID[taskA.ID].ActiveRun != nil {
		t.Fatalf("expected nil activeRun before claim, got %+v", byID[taskA.ID].ActiveRun)
	}

	// Claim taskA -> activeRun appears on Snapshot & ProjectSnapshot!
	claimed, err := s.ClaimTask(ctx, []int64{p.ID}, ClaimTaskInput{
		TaskID: taskA.ID, Version: taskA.Version, AgentName: "claude-code", Branch: "feat/a", TTLSeconds: 600,
	})
	if err != nil {
		t.Fatal(err)
	}
	snap2, err := s.Snapshot(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	var foundActive *ActiveRunSummary
	for _, tk := range snap2.Tasks {
		if tk.ID == taskA.ID {
			foundActive = tk.ActiveRun
		}
	}
	if foundActive == nil || foundActive.ID != claimed.Run.ID || foundActive.AgentName != "claude-code" || foundActive.Status != "running" || foundActive.Branch != "feat/a" {
		t.Fatalf("snapshot missing activeRun: %+v", foundActive)
	}
	psnap, changed, err := s.ProjectSnapshot(ctx, p.ID, false)
	if err != nil || !changed || psnap.Project.ID != p.ID || len(psnap.Tasks) != 3 {
		t.Fatalf("ProjectSnapshot failed: %+v changed=%v err=%v", psnap, changed, err)
	}
	_, changedAgain, err := s.ProjectSnapshot(ctx, p.ID, false, psnap.Revision)
	if err != nil || changedAgain {
		t.Fatalf("ProjectSnapshot conditional revision check failed: changed=%v err=%v", changedAgain, err)
	}
}

func TestConcurrentClaimContentionAndExpiredTTLAutoRelease(t *testing.T) {
	ctx := context.Background()
	s := backupStore(t)
	p := project(t, s, "Concurrency")
	created, err := s.CreateTasks(ctx, TaskBatch{
		Titles:     []string{"Contested leaf"},
		TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"},
	})
	if err != nil {
		t.Fatal(err)
	}
	task := created.Tasks[0]

	// 2 agents concurrently race to claim the same task version -> ONLY 1 wins.
	var wg sync.WaitGroup
	start := make(chan struct{})
	type outcome struct {
		agent string
		res   ClaimTaskResult
		err   error
	}
	results := make(chan outcome, 2)
	t0 := time.Date(2026, 12, 19, 14, 0, 0, 0, time.UTC)

	for _, name := range []string{"agent-alpha", "agent-beta"} {
		wg.Add(1)
		go func(agentName string) {
			defer wg.Done()
			<-start
			res, err := s.ClaimTaskAt(ctx, []int64{p.ID}, ClaimTaskInput{
				TaskID:     task.ID,
				Version:    task.Version,
				AgentName:  agentName,
				SessionID:  "s-" + agentName,
				TTLSeconds: 60,
			}, t0)
			results <- outcome{agent: agentName, res: res, err: err}
		}(name)
	}
	close(start)
	wg.Wait()
	close(results)

	var winner outcome
	wins, conflicts := 0, 0
	for o := range results {
		if o.err == nil {
			wins++
			winner = o
		} else if errors.Is(o.err, ErrConflict) || errors.Is(o.err, ErrLeaseConflict) {
			conflicts++
		} else {
			t.Fatalf("unexpected error from %s: %v", o.agent, o.err)
		}
	}
	if wins != 1 || conflicts != 1 {
		t.Fatalf("expected 1 win & 1 conflict, got wins=%d conflicts=%d", wins, conflicts)
	}

	// Attempting to claim with the new version while lease is still active MUST fail with ErrLeaseConflict!
	if _, err := s.ClaimTaskAt(ctx, []int64{p.ID}, ClaimTaskInput{
		TaskID:     task.ID,
		Version:    winner.res.Task.Version,
		AgentName:  "agent-gamma",
		TTLSeconds: 60,
	}, t0.Add(30*time.Second)); !errors.Is(err, ErrLeaseConflict) {
		t.Fatalf("expected ErrLeaseConflict while lease active, got %v", err)
	}

	// Advance past TTL (t0 + 61s): expired lease auto-releases and agent-gamma takes over cleanly!
	takeover, err := s.ClaimTaskAt(ctx, []int64{p.ID}, ClaimTaskInput{
		TaskID:     task.ID,
		Version:    winner.res.Task.Version,
		AgentName:  "agent-gamma",
		TTLSeconds: 120,
	}, t0.Add(61*time.Second))
	if err != nil {
		t.Fatalf("takeover after expired TTL failed: %v", err)
	}
	if takeover.Run.AgentName != "agent-gamma" || takeover.Run.Status != "running" {
		t.Fatalf("unexpected takeover run: %+v", takeover.Run)
	}
	runs, err := s.TaskRuns(ctx, task.ID)
	if err != nil || len(runs) != 2 || runs[1].Status != "failed" || runs[1].ReviewNote != "lease expired" {
		t.Fatalf("expected expired run marked failed, got %+v (%v)", runs, err)
	}
}

func TestSubmitForReviewAndHITLApproveRejectAndDiscoveredTask(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "HITL Flow")

	plan, err := s.CreatePlan(ctx, PlanInput{
		ProjectID: p.ID,
		RequestID: "11111111-2222-4444-8888-aaaaaaaaaaaa",
		Items: []PlanItem{
			{Key: "parentDoing", Title: "Active Epic", Status: "doing"},
			{Key: "leaf1", Title: "Build API", Parent: "parentDoing"},
			{Key: "leaf2", Title: "Integrate UI", Parent: "parentDoing", DependsOnKeys: []string{"leaf1"}},
			{Key: "deferred", Title: "Future Task", Parent: "parentDoing", DeferUntil: "2099-01-01"},
			{Key: "otherRoot", Title: "Unstarted Epic", Status: "todo"},
			{Key: "otherLeaf", Title: "Low Priority Leaf", Parent: "otherRoot"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	leaf1, leaf2, otherLeaf := plan.Tasks[1], plan.Tasks[2], plan.Tasks[5]

	// ReadyLeaves prefers leaf1 (under doing parent) over otherLeaf, skipping blocked leaf2 and deferred task.
	ready, err := s.ReadyLeaves(ctx, []int64{p.ID}, p.ID, 10, time.Now().UTC())
	if err != nil || len(ready.Leaves) != 2 {
		t.Fatalf("ready leaves: %+v (%v)", ready, err)
	}
	if ready.Leaves[0].Task.ID != leaf1.ID || !ready.Leaves[0].ParentDoing || ready.Leaves[1].Task.ID != otherLeaf.ID {
		t.Fatalf("unexpected ready leaf ordering: %+v", ready.Leaves)
	}

	// Claim leaf1 -> no longer appears in ReadyLeaves.
	claimed, err := s.ClaimTask(ctx, []int64{p.ID}, ClaimTaskInput{
		TaskID: leaf1.ID, Version: leaf1.Version, AgentName: "claude-code", Branch: "feat/api", TTLSeconds: 900,
	})
	if err != nil {
		t.Fatal(err)
	}
	readyAfterClaim, err := s.ReadyLeaves(ctx, []int64{p.ID}, p.ID, 10, time.Now().UTC())
	if err != nil || len(readyAfterClaim.Leaves) != 1 || readyAfterClaim.Leaves[0].Task.ID != otherLeaf.ID {
		t.Fatalf("actively leased task should be skipped by ReadyLeaves: %+v (%v)", readyAfterClaim, err)
	}

	// Report a discovered task that ALSO blocks leaf1 -> verify discovered_from + blocks co-exist without cycle!
	disc, err := s.ReportDiscoveredTask(ctx, []int64{p.ID}, ReportDiscoveredInput{
		SourceTaskID: leaf1.ID,
		Title:        "Fix schema edge case",
		BlocksSource: true,
	})
	if err != nil {
		t.Fatalf("ReportDiscoveredTask with blocksSource failed: %v", err)
	}
	if len(disc.Edges) != 2 || disc.Edges[0].Kind != DepKindDiscoveredFrom || disc.Edges[1].Kind != DepKindBlocks {
		t.Fatalf("unexpected discovered edges: %+v", disc.Edges)
	}
	// Reload leaf1 (its version bumped when blocks edge was added).
	leaf1AfterDisc, err := s.Task(ctx, leaf1.ID)
	if err != nil || !reflect.DeepEqual(leaf1AfterDisc.DependsOn, []int64{disc.Task.ID}) {
		t.Fatalf("expected leaf1 blocked by discovered task: %+v (%v)", leaf1AfterDisc, err)
	}

	// Submit leaf1 for review.
	submitted, err := s.SubmitTaskForReview(ctx, []int64{p.ID}, SubmitReviewInput{
		TaskID:      leaf1.ID,
		RunID:       claimed.Run.ID,
		Version:     leaf1AfterDisc.Version,
		CommitSHA:   "deadbeef",
		DiffSummary: "+200 -5",
		TestSummary: "PASS",
		ArtifactLinks: []TaskLink{
			{URL: "https://example.com/pr/1", Label: "PR"},
		},
	})
	if err != nil || submitted.Task.Status != "review" || submitted.Run.Status != "review" || submitted.Run.LeaseExpiresAt != "" {
		t.Fatalf("SubmitTaskForReview: %+v (%v)", submitted, err)
	}

	// Reject first -> moves back to doing with reviewNote and records task_versions!
	rejected, err := s.ReviewTask(ctx, leaf1.ID, ReviewDecisionInput{
		Action:  "reject",
		Note:    "Please add edge-case test",
		Version: submitted.Task.Version,
	})
	if err != nil || rejected.Tasks[0].Status != "doing" || rejected.Run == nil || rejected.Run.Status != "rejected" || rejected.Run.ReviewNote != "Please add edge-case test" {
		t.Fatalf("ReviewTask reject: %+v (%v)", rejected, err)
	}

	// Resubmit & approve -> marks done, run approved, AND unlocks downstream leaf2!
	resubmitted, err := s.SubmitTaskForReview(ctx, []int64{p.ID}, SubmitReviewInput{
		TaskID:      leaf1.ID,
		Version:     rejected.Tasks[0].Version,
		AgentName:   "claude-code",
		CommitSHA:   "cafebabe",
		TestSummary: "All tests pass",
	})
	if err != nil {
		t.Fatal(err)
	}
	approved, err := s.ReviewTask(ctx, leaf1.ID, ReviewDecisionInput{
		Action:  "approve",
		Note:    "Ship it!",
		Version: resubmitted.Task.Version,
	})
	if err != nil || approved.Tasks[0].Status != "done" || approved.Run == nil || approved.Run.Status != "approved" {
		t.Fatalf("ReviewTask approve: %+v (%v)", approved, err)
	}
	if !reflect.DeepEqual(approved.UnblockedTaskIDs, []int64{leaf2.ID}) {
		t.Fatalf("expected leaf2 (%d) unblocked on approve, got %+v", leaf2.ID, approved.UnblockedTaskIDs)
	}

	// Verify task_versions recorded claim, submit-review, review-reject, review-approve.
	history, err := s.TaskVersions(ctx, leaf1.ID, 0)
	if err != nil || len(history.Versions) < 4 {
		t.Fatalf("expected version history for HITL flow, got %+v (%v)", history, err)
	}
}

func TestAgentBatchMutateAtomicAndIdempotent(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "Batch")
	ch, err := s.CreateTasks(ctx, TaskBatch{
		Titles:     []string{"First", "Second", "Disposable"},
		TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"},
	})
	if err != nil {
		t.Fatal(err)
	}
	t1, t2, t3 := ch.Tasks[0], ch.Tasks[1], ch.Tasks[2]

	req := AgentBatchMutateInput{
		ProjectID: p.ID,
		RequestID: "22222222-3333-4444-8888-bbbbbbbbbbbb",
		CreateSubtree: &AgentPlanInput{
			Items: []PlanItem{
				{Key: "sub", Title: "Subtree Root"},
				{Key: "child", Title: "Subtree Child", Parent: "sub"},
			},
		},
		StatusUpdates: []AgentStatusUpdateItem{
			{ID: t1.ID, Version: t1.Version, Status: "doing"},
		},
		Reorders: []AgentReorderItem{
			{ID: t2.ID, Version: t2.Version, ParentID: 0, BeforeID: t1.ID},
		},
		Trash: []AgentTrashItem{
			{ID: t3.ID, Version: t3.Version},
		},
	}
	res, err := s.AgentBatchMutate(ctx, []int64{p.ID}, req)
	if err != nil {
		t.Fatalf("AgentBatchMutate: %v", err)
	}
	if len(res.CreatedTasks) != 2 || len(res.UpdatedTasks) != 2 || !reflect.DeepEqual(res.TrashedIDs, []int64{t3.ID}) {
		t.Fatalf("unexpected batch result: %+v", res)
	}
	// Verify reorder actually placed t2 before t1.
	got1, _ := s.Task(ctx, t1.ID)
	got2, _ := s.Task(ctx, t2.ID)
	if got2.Position >= got1.Position {
		t.Fatalf("reorder failed: t2.pos=%d >= t1.pos=%d", got2.Position, got1.Position)
	}
	// Replaying with the same RequestID is idempotent.
	replay, err := s.AgentBatchMutate(ctx, []int64{p.ID}, req)
	if err != nil || !replay.Replayed {
		t.Fatalf("expected idempotent replay, got %+v (%v)", replay, err)
	}
}

func TestBackupV7PreservesTaskRunsDependencyKindsZeroTokensAndLegacyV3ToV6(t *testing.T) {
	ctx := context.Background()
	src := backupStore(t)
	p := project(t, src, "Agent Project")
	ch, err := src.CreateTasks(ctx, TaskBatch{
		Titles:     []string{"Task One", "Task Two", "Task Three"},
		TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"},
	})
	if err != nil {
		t.Fatal(err)
	}
	t1, t2, t3 := ch.Tasks[0], ch.Tasks[1], ch.Tasks[2]
	if _, err := src.db.ExecContext(ctx,
		"INSERT INTO dependencies(task_id, prerequisite_id, kind) VALUES (?, ?, 'waits_for'), (?, ?, 'discovered_from')",
		t2.ID, t1.ID, t3.ID, t1.ID); err != nil {
		t.Fatal(err)
	}
	claimed, err := src.ClaimTask(ctx, []int64{p.ID}, ClaimTaskInput{
		TaskID: t1.ID, Version: t1.Version, AgentName: "codex", Branch: "feat/v7", TTLSeconds: 600,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := src.SubmitTaskForReview(ctx, []int64{p.ID}, SubmitReviewInput{
		TaskID: t1.ID, RunID: claimed.Run.ID, Version: claimed.Task.Version, CommitSHA: "1234567", DiffSummary: "+50",
	}); err != nil {
		t.Fatal(err)
	}

	backupPath := saveTestBackup(t, src)

	// Verify backup schema version is 7 and contains ZERO secret tokens / no agent_access table.
	rawBytes, err := os.ReadFile(backupPath)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(rawBytes, []byte("WEAVE_AGENT_TOKEN")) || bytes.Contains(rawBytes, []byte("agent-grant")) {
		t.Fatal("backup file leaked MCP credential markers")
	}
	bdb, err := sql.Open("sqlite3", backupPath)
	if err != nil {
		t.Fatal(err)
	}
	var bver, agentAccessCount int
	_ = bdb.QueryRow("PRAGMA user_version").Scan(&bver)
	_ = bdb.QueryRow("SELECT count(*) FROM sqlite_schema WHERE name = 'agent_access'").Scan(&agentAccessCount)
	bdb.Close()
	if bver != backupSchemaVersion || agentAccessCount != 0 {
		t.Fatalf("backup version=%d (want %d), agent_access=%d", bver, backupSchemaVersion, agentAccessCount)
	}

	// Import v7 backup into fresh store -> task_runs & dependency kinds preserved!
	dst := backupStore(t)
	if _, err := dst.ImportBackup(ctx, backupPath); err != nil {
		t.Fatalf("import v7 backup: %v", err)
	}
	snap, err := dst.Snapshot(ctx, true)
	if err != nil || len(snap.Tasks) != 3 {
		t.Fatalf("imported v7 snapshot: %+v (%v)", snap, err)
	}
	runs, err := dst.TaskRuns(ctx, snap.Tasks[0].ID)
	if err != nil || len(runs) != 1 || runs[0].AgentName != "codex" || runs[0].CommitSHA != "1234567" || runs[0].Status != "review" {
		t.Fatalf("imported task_runs mismatch: %+v (%v)", runs, err)
	}
	if len(snap.Tasks[1].DependencyEdges) != 1 || snap.Tasks[1].DependencyEdges[0].Kind != DepKindWaitsFor {
		t.Fatalf("imported waits_for edge lost: %+v", snap.Tasks[1])
	}
	if len(snap.Tasks[2].DependencyEdges) != 1 || snap.Tasks[2].DependencyEdges[0].Kind != DepKindDiscoveredFrom {
		t.Fatalf("imported discovered_from edge lost: %+v", snap.Tasks[2])
	}

	// Legacy v3, v4, v5, v6 backups MUST import losslessly into v11!
	for _, legacyVer := range []int{3, 4, 5, 6} {
		t.Run(fmt.Sprintf("legacy_v%d", legacyVer), func(t *testing.T) {
			legacyPath := filepath.Join(t.TempDir(), fmt.Sprintf("legacy-v%d.parallel", legacyVer))
			ldb, err := sql.Open("sqlite3", legacyPath)
			if err != nil {
				t.Fatal(err)
			}
			// Build minimal valid backup schema for each legacy version.
			_, err = ldb.Exec(`
				CREATE TABLE workspace_meta (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL);
				INSERT INTO workspace_meta VALUES (1, 1);
				CREATE TABLE projects (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, color TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
				CREATE TABLE tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, owner TEXT NOT NULL, notes TEXT NOT NULL, link TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, parent_id INTEGER, position INTEGER NOT NULL DEFAULT 0);
				CREATE TABLE dependencies (task_id INTEGER NOT NULL, prerequisite_id INTEGER NOT NULL, PRIMARY KEY (task_id, prerequisite_id)) WITHOUT ROWID;
				CREATE TABLE task_images (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, original BLOB NOT NULL, thumbnail BLOB NOT NULL);
			`)
			if err != nil {
				ldb.Close()
				t.Fatal(err)
			}
			if legacyVer >= 4 {
				_, err = ldb.Exec("ALTER TABLE projects ADD COLUMN position INTEGER NOT NULL DEFAULT 1")
				if err != nil {
					ldb.Close()
					t.Fatal(err)
				}
			}
			if legacyVer >= 5 {
				_, err = ldb.Exec("ALTER TABLE tasks ADD COLUMN priority TEXT NOT NULL DEFAULT ''; ALTER TABLE tasks ADD COLUMN markers TEXT NOT NULL DEFAULT ''")
				if err != nil {
					ldb.Close()
					t.Fatal(err)
				}
			}
			if legacyVer >= 6 {
				_, err = ldb.Exec(`
					ALTER TABLE projects ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
					ALTER TABLE tasks ADD COLUMN created_at TEXT NOT NULL DEFAULT '';
					ALTER TABLE tasks ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
					ALTER TABLE tasks ADD COLUMN completed_at TEXT NOT NULL DEFAULT '';
					ALTER TABLE tasks ADD COLUMN due_at TEXT NOT NULL DEFAULT '';
					ALTER TABLE tasks ADD COLUMN defer_until TEXT NOT NULL DEFAULT '';
					ALTER TABLE tasks ADD COLUMN recurrence_rule TEXT NOT NULL DEFAULT '';
					ALTER TABLE tasks ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
					ALTER TABLE tasks ADD COLUMN links TEXT NOT NULL DEFAULT '[]';
					CREATE TABLE saved_views (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, query TEXT NOT NULL, project_id INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '');
				`)
				if err != nil {
					ldb.Close()
					t.Fatal(err)
				}
			}
			_, err = ldb.Exec(fmt.Sprintf(`
				INSERT INTO projects(id, name, color) VALUES (1, 'Legacy V%d', 'blue');
				INSERT INTO tasks(id, project_id, title, status, owner, notes, link, parent_id, position)
				VALUES (1, 1, 'Root Task', 'todo', 'me', 'notes', '', NULL, 1048576),
				       (2, 1, 'Child Task', 'done', 'me', '', '', 1, 1048576);
				INSERT INTO dependencies(task_id, prerequisite_id) VALUES (2, 1);
				PRAGMA user_version = %d;
				PRAGMA application_id = %d;
			`, legacyVer, legacyVer, backupApplicationID))
			if err != nil {
				ldb.Close()
				t.Fatal(err)
			}
			ldb.Close()

			target := backupStore(t)
			imp, err := target.ImportBackup(ctx, legacyPath)
			if err != nil || imp.Projects != 1 || imp.Tasks != 2 {
				t.Fatalf("import legacy v%d failed: %+v (%v)", legacyVer, imp, err)
			}
			got, err := target.Snapshot(ctx, true)
			if err != nil || len(got.Tasks) != 2 || got.Tasks[1].ParentID != got.Tasks[0].ID || !reflect.DeepEqual(got.Tasks[1].DependsOn, []int64{got.Tasks[0].ID}) {
				t.Fatalf("legacy v%d snapshot mismatch: %+v (%v)", legacyVer, got, err)
			}
		})
	}
}
