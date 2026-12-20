package workspace

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"testing"
	"time"
)

func TestHeartbeatOwnershipAndRunState(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "Heartbeat Security")
	other := project(t, s, "Foreign Project")
	tasks := batch(t, s, p, []string{"Locked Task", "Unlocked Task", "Terminal Task"}).Tasks
	locked, unlocked, terminal := tasks[0], tasks[1], tasks[2]
	t0 := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)

	// 1. Session-locked lease rejects omitted, whitespace, and wrong sessionId.
	claimLocked, err := s.ClaimTaskAt(ctx, []int64{p.ID}, ClaimTaskInput{
		TaskID: locked.ID, Version: locked.Version, AgentName: "agent-a", SessionID: "sess-a", TTLSeconds: 600,
	}, t0)
	if err != nil {
		t.Fatal(err)
	}
	for _, badSess := range []string{"", "   ", "sess-b"} {
		if _, err := s.HeartbeatTaskAt(ctx, []int64{p.ID}, HeartbeatTaskInput{
			TaskID: locked.ID, RunID: claimLocked.Run.ID, SessionID: badSess, TTLSeconds: 600,
		}, t0.Add(10*time.Second)); !errors.Is(err, ErrLeaseOwnershipMismatch) {
			t.Fatalf("HeartbeatTaskAt with sessionId=%q: got %v, want ErrLeaseOwnershipMismatch", badSess, err)
		}
	}
	// Foreign project cannot heartbeat either.
	if _, err := s.HeartbeatTaskAt(ctx, []int64{other.ID}, HeartbeatTaskInput{
		TaskID: locked.ID, RunID: claimLocked.Run.ID, SessionID: "sess-a", TTLSeconds: 600,
	}, t0.Add(10*time.Second)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign heartbeat: got %v, want ErrNotFound", err)
	}
	// Matching sessionId succeeds and extends lease.
	hb, err := s.HeartbeatTaskAt(ctx, []int64{p.ID}, HeartbeatTaskInput{
		TaskID: locked.ID, RunID: claimLocked.Run.ID, SessionID: "sess-a", TTLSeconds: 900,
		DiffSummary: "+10", TestSummary: "go test PASS",
	}, t0.Add(10*time.Second))
	if err != nil || hb.Run.DiffSummary != "+10" || hb.Run.TestSummary != "go test PASS" {
		t.Fatalf("matching heartbeat failed: %+v (%v)", hb, err)
	}
	// Expired lease (with matching sessionId) returns ErrLeaseConflict and marks run failed.
	if _, err := s.HeartbeatTaskAt(ctx, []int64{p.ID}, HeartbeatTaskInput{
		TaskID: locked.ID, RunID: claimLocked.Run.ID, SessionID: "sess-a", TTLSeconds: 600,
	}, t0.Add(911*time.Second)); !errors.Is(err, ErrLeaseConflict) {
		t.Fatalf("expired heartbeat: got %v, want ErrLeaseConflict", err)
	}
	// Subsequent heartbeat on failed run returns ErrInvalidRunState.
	if _, err := s.HeartbeatTaskAt(ctx, []int64{p.ID}, HeartbeatTaskInput{
		TaskID: locked.ID, RunID: claimLocked.Run.ID, SessionID: "sess-a", TTLSeconds: 600,
	}, t0.Add(920*time.Second)); !errors.Is(err, ErrInvalidRunState) {
		t.Fatalf("heartbeat on failed run: got %v, want ErrInvalidRunState", err)
	}

	// 2. Unlocked legacy lease (empty sessionId) stays backward compatible.
	claimUnlocked, err := s.ClaimTaskAt(ctx, []int64{p.ID}, ClaimTaskInput{
		TaskID: unlocked.ID, Version: unlocked.Version, AgentName: "legacy-agent", TTLSeconds: 600,
	}, t0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.HeartbeatTaskAt(ctx, []int64{p.ID}, HeartbeatTaskInput{
		TaskID: unlocked.ID, RunID: claimUnlocked.Run.ID, TTLSeconds: 600,
	}, t0.Add(10*time.Second)); err != nil {
		t.Fatalf("unlocked heartbeat failed: %v", err)
	}

	// 3. Heartbeat rejected on review / approved / rejected runs.
	claimTerm, err := s.ClaimTaskAt(ctx, []int64{p.ID}, ClaimTaskInput{
		TaskID: terminal.ID, Version: terminal.Version, AgentName: "agent-a", SessionID: "sess-t", TTLSeconds: 600,
	}, t0)
	if err != nil {
		t.Fatal(err)
	}
	sub, err := s.SubmitTaskForReview(ctx, []int64{p.ID}, SubmitReviewInput{
		TaskID: terminal.ID, RunID: claimTerm.Run.ID, Version: claimTerm.Task.Version, SessionID: "sess-t",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.HeartbeatTaskAt(ctx, []int64{p.ID}, HeartbeatTaskInput{
		TaskID: terminal.ID, RunID: sub.Run.ID, SessionID: "sess-t",
	}, t0.Add(5*time.Second)); !errors.Is(err, ErrInvalidRunState) {
		t.Fatalf("heartbeat on review run: got %v, want ErrInvalidRunState", err)
	}
	if _, err := s.ReviewTask(ctx, terminal.ID, ReviewDecisionInput{
		Action: "approve", Version: sub.Task.Version, RunID: sub.Run.ID,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.HeartbeatTaskAt(ctx, []int64{p.ID}, HeartbeatTaskInput{
		TaskID: terminal.ID, RunID: sub.Run.ID, SessionID: "sess-t",
	}, t0.Add(5*time.Second)); !errors.Is(err, ErrInvalidRunState) {
		t.Fatalf("heartbeat on approved run: got %v, want ErrInvalidRunState", err)
	}
}

func TestSubmitTaskForReviewOwnershipStateAndMetadataPreservation(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "Submit Security")
	tasks := batch(t, s, p, []string{"Approved Task", "Rejected Task", "Failed Task", "Locked Active", "NoRunID Interim"}).Tasks
	approvedTask, rejectedTask, failedTask, lockedActive, interimTask := tasks[0], tasks[1], tasks[2], tasks[3], tasks[4]

	// Terminal runs (approved, rejected, failed) MUST reject resubmission targeting their runId.
	cApp, err := s.ClaimTask(ctx, []int64{p.ID}, ClaimTaskInput{
		TaskID: approvedTask.ID, Version: approvedTask.Version, AgentName: "a", SessionID: "s-app", TTLSeconds: 600,
	})
	if err != nil {
		t.Fatal(err)
	}
	sApp, err := s.SubmitTaskForReview(ctx, []int64{p.ID}, SubmitReviewInput{
		TaskID: approvedTask.ID, RunID: cApp.Run.ID, Version: cApp.Task.Version, SessionID: "s-app",
	})
	if err != nil {
		t.Fatal(err)
	}
	appDone, err := s.ReviewTask(ctx, approvedTask.ID, ReviewDecisionInput{
		Action: "approve", Version: sApp.Task.Version, RunID: sApp.Run.ID, Note: "ok",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SubmitTaskForReview(ctx, []int64{p.ID}, SubmitReviewInput{
		TaskID: approvedTask.ID, RunID: sApp.Run.ID, Version: appDone.Tasks[0].Version, SessionID: "s-app",
	}); !errors.Is(err, ErrInvalidRunState) {
		t.Fatalf("submit on approved run: got %v, want ErrInvalidRunState", err)
	}

	cRej, err := s.ClaimTask(ctx, []int64{p.ID}, ClaimTaskInput{
		TaskID: rejectedTask.ID, Version: rejectedTask.Version, AgentName: "a", SessionID: "s-rej", TTLSeconds: 600,
	})
	if err != nil {
		t.Fatal(err)
	}
	sRej, err := s.SubmitTaskForReview(ctx, []int64{p.ID}, SubmitReviewInput{
		TaskID: rejectedTask.ID, RunID: cRej.Run.ID, Version: cRej.Task.Version, SessionID: "s-rej",
	})
	if err != nil {
		t.Fatal(err)
	}
	rejDone, err := s.ReviewTask(ctx, rejectedTask.ID, ReviewDecisionInput{
		Action: "reject", Version: sRej.Task.Version, RunID: sRej.Run.ID, Note: "fix tests",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SubmitTaskForReview(ctx, []int64{p.ID}, SubmitReviewInput{
		TaskID: rejectedTask.ID, RunID: sRej.Run.ID, Version: rejDone.Tasks[0].Version, SessionID: "s-rej",
	}); !errors.Is(err, ErrInvalidRunState) {
		t.Fatalf("submit on rejected run: got %v, want ErrInvalidRunState", err)
	}

	cFail, err := s.ClaimTask(ctx, []int64{p.ID}, ClaimTaskInput{
		TaskID: failedTask.ID, Version: failedTask.Version, AgentName: "a", SessionID: "s-fail", TTLSeconds: 600,
	})
	if err != nil {
		t.Fatal(err)
	}
	relFail, err := s.AgentReleaseLease(ctx, []int64{p.ID}, AgentReleaseLeaseInput{
		TaskID: failedTask.ID, RunID: cFail.Run.ID, SessionID: "s-fail",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SubmitTaskForReview(ctx, []int64{p.ID}, SubmitReviewInput{
		TaskID: failedTask.ID, RunID: cFail.Run.ID, Version: relFail.Task.Version, SessionID: "s-fail",
	}); !errors.Is(err, ErrInvalidRunState) {
		t.Fatalf("submit on failed run: got %v, want ErrInvalidRunState", err)
	}

	// Wrong/empty sessionId rejected on explicit runId AND refused (ErrLeaseConflict) when runId omitted.
	cLock, err := s.ClaimTask(ctx, []int64{p.ID}, ClaimTaskInput{
		TaskID: lockedActive.ID, Version: lockedActive.Version, AgentName: "agent-owner", SessionID: "owner-sess", TTLSeconds: 600,
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, badSess := range []string{"", "intruder-sess"} {
		if _, err := s.SubmitTaskForReview(ctx, []int64{p.ID}, SubmitReviewInput{
			TaskID: lockedActive.ID, RunID: cLock.Run.ID, Version: cLock.Task.Version, SessionID: badSess,
		}); !errors.Is(err, ErrLeaseOwnershipMismatch) {
			t.Fatalf("submit explicit runId with sessionId=%q: got %v, want ErrLeaseOwnershipMismatch", badSess, err)
		}
		if _, err := s.SubmitTaskForReview(ctx, []int64{p.ID}, SubmitReviewInput{
			TaskID: lockedActive.ID, Version: cLock.Task.Version, SessionID: badSess, DiffSummary: "steal",
		}); !errors.Is(err, ErrLeaseConflict) {
			t.Fatalf("submit omitted runId with sessionId=%q: got %v, want ErrLeaseConflict", badSess, err)
		}
	}
	// Owner's active running lease MUST still be intact and running!
	runs, err := s.TaskRuns(ctx, lockedActive.ID)
	if err != nil || len(runs) != 1 || runs[0].ID != cLock.Run.ID || runs[0].Status != RunRunning {
		t.Fatalf("owner lease was disturbed: %+v (%v)", runs, err)
	}

	// When runId is omitted by the owning session, diffSummary/testSummary/artifactLinks are preserved & merged!
	cInt, err := s.ClaimTask(ctx, []int64{p.ID}, ClaimTaskInput{
		TaskID: interimTask.ID, Version: interimTask.Version, AgentName: "agent-int", SessionID: "int-sess", TTLSeconds: 600, Branch: "feat/x",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.HeartbeatTask(ctx, []int64{p.ID}, HeartbeatTaskInput{
		TaskID: interimTask.ID, RunID: cInt.Run.ID, SessionID: "int-sess",
		CommitSHA: "aaa111", DiffSummary: "interim diff", TestSummary: "interim test",
	}); err != nil {
		t.Fatal(err)
	}
	artifacts := []TaskLink{{URL: "https://example.com/pr/42", Label: "PR #42"}}
	subInt, err := s.SubmitTaskForReview(ctx, []int64{p.ID}, SubmitReviewInput{
		TaskID:        interimTask.ID,
		Version:       cInt.Task.Version,
		SessionID:     "int-sess",
		ArtifactLinks: artifacts,
	})
	if err != nil {
		t.Fatalf("owner submit without runId failed: %v", err)
	}
	if subInt.Run.ID != cInt.Run.ID || subInt.Run.Branch != "feat/x" || subInt.Run.CommitSHA != "aaa111" ||
		subInt.Run.DiffSummary != "interim diff" || subInt.Run.TestSummary != "interim test" ||
		!reflect.DeepEqual(subInt.Run.ArtifactLinks, artifacts) {
		t.Fatalf("omitted runId dropped metadata: %+v", subInt.Run)
	}

	// Direct submit with no running run and no runId also persists diffSummary/testSummary/artifactLinks.
	directTask := batch(t, s, p, []string{"Direct Submit"}).Tasks[0]
	directSub, err := s.SubmitTaskForReview(ctx, []int64{p.ID}, SubmitReviewInput{
		TaskID:        directTask.ID,
		Version:       directTask.Version,
		AgentName:     "direct-agent",
		DiffSummary:   "+42 -1",
		TestSummary:   "ok",
		ArtifactLinks: artifacts,
	})
	if err != nil || directSub.Run.DiffSummary != "+42 -1" || directSub.Run.TestSummary != "ok" ||
		!reflect.DeepEqual(directSub.Run.ArtifactLinks, artifacts) {
		t.Fatalf("direct submit lost metadata: %+v (%v)", directSub, err)
	}
}

func TestClaimAndSubmitReplayResolveExactRun(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "Exact Replay")
	other := project(t, s, "Other")
	task := batch(t, s, p, []string{"Multi-run task"}).Tasks[0]
	t0 := time.Date(2026, 12, 20, 13, 0, 0, 0, time.UTC)

	claimReq1 := "10000000-0000-4000-8000-000000000001"
	c1, err := s.ClaimTaskAt(ctx, []int64{p.ID}, ClaimTaskInput{
		TaskID: task.ID, Version: task.Version, AgentName: "agent-1", SessionID: "s1", TTLSeconds: 60, RequestID: claimReq1,
	}, t0)
	if err != nil {
		t.Fatal(err)
	}
	// Lease expires and a second run is claimed on the same task!
	claimReq2 := "10000000-0000-4000-8000-000000000002"
	c2, err := s.ClaimTaskAt(ctx, []int64{p.ID}, ClaimTaskInput{
		TaskID: task.ID, Version: c1.Task.Version, AgentName: "agent-2", SessionID: "s2", TTLSeconds: 600, RequestID: claimReq2,
	}, t0.Add(61*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	if c2.Run.ID == c1.Run.ID {
		t.Fatal("expected distinct run IDs")
	}

	// Replaying claimReq1 MUST return c1.Run (NOT runs[0] == c2.Run) and Replayed: true!
	replayC1, err := s.ClaimTaskAt(ctx, []int64{p.ID}, ClaimTaskInput{
		TaskID: task.ID, Version: task.Version, AgentName: "agent-1", SessionID: "s1", TTLSeconds: 60, RequestID: claimReq1,
	}, t0)
	if err != nil || !replayC1.Replayed || replayC1.Run.ID != c1.Run.ID || replayC1.Run.AgentName != "agent-1" {
		t.Fatalf("claim replay resolved wrong run: got %+v (want run %d), err=%v", replayC1, c1.Run.ID, err)
	}
	// Foreign project cannot replay claimReq1.
	if _, err := s.ClaimTaskAt(ctx, []int64{other.ID}, ClaimTaskInput{
		TaskID: task.ID, Version: task.Version, AgentName: "agent-1", SessionID: "s1", TTLSeconds: 60, RequestID: claimReq1,
	}, t0); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign claim replay: got %v, want ErrNotFound", err)
	}

	// Submit c2, reject, submit again -> replaying first submit returns FIRST submit run!
	subReq1 := "10000000-0000-4000-8000-000000000003"
	s1, err := s.SubmitTaskForReview(ctx, []int64{p.ID}, SubmitReviewInput{
		TaskID: task.ID, RunID: c2.Run.ID, Version: c2.Task.Version, SessionID: "s2", DiffSummary: "first", RequestID: subReq1,
	})
	if err != nil {
		t.Fatal(err)
	}
	rej, err := s.ReviewTask(ctx, task.ID, ReviewDecisionInput{
		Action: "reject", Version: s1.Task.Version, RunID: s1.Run.ID, Note: "retry",
	})
	if err != nil {
		t.Fatal(err)
	}
	subReq2 := "10000000-0000-4000-8000-000000000004"
	s2, err := s.SubmitTaskForReview(ctx, []int64{p.ID}, SubmitReviewInput{
		TaskID: task.ID, Version: rej.Tasks[0].Version, AgentName: "agent-2", SessionID: "s2", DiffSummary: "second", RequestID: subReq2,
	})
	if err != nil {
		t.Fatal(err)
	}
	if s2.Run.ID == s1.Run.ID {
		t.Fatal("expected distinct submit run IDs")
	}
	replayS1, err := s.SubmitTaskForReview(ctx, []int64{p.ID}, SubmitReviewInput{
		TaskID: task.ID, RunID: c2.Run.ID, Version: c2.Task.Version, SessionID: "s2", DiffSummary: "first", RequestID: subReq1,
	})
	if err != nil || !replayS1.Replayed || replayS1.Run.ID != s1.Run.ID || replayS1.Run.DiffSummary != "first" {
		t.Fatalf("submit replay resolved wrong run: got %+v (want run %d), err=%v", replayS1, s1.Run.ID, err)
	}
}

func TestAgentReleaseLease(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "Release Lease")
	foreign := project(t, s, "Foreign")
	task := batch(t, s, p, []string{"Release Me"}).Tasks[0]

	claimed, err := s.ClaimTask(ctx, []int64{p.ID}, ClaimTaskInput{
		TaskID: task.ID, Version: task.Version, AgentName: "codex", SessionID: "sess-rel", TTLSeconds: 600,
	})
	if err != nil {
		t.Fatal(err)
	}
	// Empty allowed and foreign project rejected with ErrNotFound.
	if _, err := s.AgentReleaseLease(ctx, nil, AgentReleaseLeaseInput{
		TaskID: task.ID, RunID: claimed.Run.ID, SessionID: "sess-rel",
	}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("empty allowed release: got %v, want ErrNotFound", err)
	}
	if _, err := s.AgentReleaseLease(ctx, []int64{foreign.ID}, AgentReleaseLeaseInput{
		TaskID: task.ID, RunID: claimed.Run.ID, SessionID: "sess-rel",
	}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign release: got %v, want ErrNotFound", err)
	}
	// Missing or mismatched sessionId rejected.
	for _, bad := range []string{"", "wrong"} {
		if _, err := s.AgentReleaseLease(ctx, []int64{p.ID}, AgentReleaseLeaseInput{
			TaskID: task.ID, RunID: claimed.Run.ID, SessionID: bad,
		}); !errors.Is(err, ErrLeaseOwnershipMismatch) {
			t.Fatalf("release mismatch %q: got %v, want ErrLeaseOwnershipMismatch", bad, err)
		}
	}

	// Happy path with reason and idempotent requestId.
	reqID := "20000000-0000-4000-8000-000000000001"
	in := AgentReleaseLeaseInput{
		TaskID: task.ID, RunID: claimed.Run.ID, SessionID: "sess-rel", Reason: "blocked on API", RequestID: reqID,
	}
	rel, err := s.AgentReleaseLease(ctx, []int64{p.ID}, in)
	if err != nil {
		t.Fatalf("AgentReleaseLease: %v", err)
	}
	if rel.Run.Status != RunFailed || rel.Run.ReviewNote != "released by agent: blocked on API" || rel.Run.LeaseExpiresAt != "" || rel.Run.FinishedAt == "" {
		t.Fatalf("unexpected released run: %+v", rel.Run)
	}
	if rel.Task.Status != "todo" || rel.Task.ActiveRun != nil {
		t.Fatalf("expected task restored to todo with cleared activeRun, got %+v", rel.Task)
	}
	// Replaying with same requestId returns Replayed: true and exact run.
	replay, err := s.AgentReleaseLease(ctx, []int64{p.ID}, in)
	if err != nil || !replay.Replayed || replay.Run.ID != rel.Run.ID || replay.Run.ReviewNote != rel.Run.ReviewNote {
		t.Fatalf("release replay: %+v (%v)", replay, err)
	}
	// Releasing again without requestId rejects terminal run with ErrInvalidRunState.
	if _, err := s.AgentReleaseLease(ctx, []int64{p.ID}, AgentReleaseLeaseInput{
		TaskID: task.ID, RunID: claimed.Run.ID, SessionID: "sess-rel",
	}); !errors.Is(err, ErrInvalidRunState) {
		t.Fatalf("second release: got %v, want ErrInvalidRunState", err)
	}
	// Version history recorded release-lease.
	history, err := s.TaskVersions(ctx, task.ID, 0)
	if err != nil || len(history.Versions) == 0 || history.Versions[0].Operation != "release-lease" {
		t.Fatalf("expected release-lease version history, got %+v (%v)", history, err)
	}
}

func TestAgentListRunsFilteringAndIsolation(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p1 := project(t, s, "Granted")
	p2 := project(t, s, "Forbidden")
	t1 := batch(t, s, p1, []string{"Active Work", "Pending Review", "Rejected Work", "Expired Work"}).Tasks
	t2 := batch(t, s, p2, []string{"Secret Running"}).Tasks[0]

	criteria := []AcceptanceCriterion{{Text: "Tests green", Done: true}, {Text: "Docs updated", Done: false}}
	if _, err := s.EditTask(ctx, t1[1].ID, TaskEdit{
		Title: t1[1].Title, Version: t1[1].Version,
		TaskFields: TaskFields{ProjectID: p1.ID, Status: "todo", AcceptanceCriteria: criteria},
	}); err != nil {
		t.Fatal(err)
	}
	t1Review, _ := s.Task(ctx, t1[1].ID)

	if _, err := s.ClaimTask(ctx, []int64{p1.ID}, ClaimTaskInput{
		TaskID: t1[0].ID, Version: t1[0].Version, AgentName: "agent-active", SessionID: "s-active", TTLSeconds: 600,
	}); err != nil {
		t.Fatal(err)
	}
	cRev, err := s.ClaimTask(ctx, []int64{p1.ID}, ClaimTaskInput{
		TaskID: t1Review.ID, Version: t1Review.Version, AgentName: "agent-review", SessionID: "s-rev", TTLSeconds: 600,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SubmitTaskForReview(ctx, []int64{p1.ID}, SubmitReviewInput{
		TaskID: t1Review.ID, RunID: cRev.Run.ID, Version: cRev.Task.Version, SessionID: "s-rev", DiffSummary: "+5",
	}); err != nil {
		t.Fatal(err)
	}
	cRej, err := s.ClaimTask(ctx, []int64{p1.ID}, ClaimTaskInput{
		TaskID: t1[2].ID, Version: t1[2].Version, AgentName: "agent-rej", SessionID: "s-rej", TTLSeconds: 600,
	})
	if err != nil {
		t.Fatal(err)
	}
	sRej, err := s.SubmitTaskForReview(ctx, []int64{p1.ID}, SubmitReviewInput{
		TaskID: t1[2].ID, RunID: cRej.Run.ID, Version: cRej.Task.Version, SessionID: "s-rej",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.ReviewTask(ctx, t1[2].ID, ReviewDecisionInput{
		Action: "reject", Version: sRej.Task.Version, RunID: sRej.Run.ID, Note: "add unit test",
	}); err != nil {
		t.Fatal(err)
	}
	// Expired run in the past.
	if _, err := s.ClaimTaskAt(ctx, []int64{p1.ID}, ClaimTaskInput{
		TaskID: t1[3].ID, Version: t1[3].Version, AgentName: "agent-exp", TTLSeconds: 60,
	}, time.Now().UTC().Add(-10*time.Minute)); err != nil {
		t.Fatal(err)
	}
	// Foreign running run in p2 must NEVER appear for allowed=[p1.ID].
	if _, err := s.ClaimTask(ctx, []int64{p2.ID}, ClaimTaskInput{
		TaskID: t2.ID, Version: t2.Version, AgentName: "secret", TTLSeconds: 600,
	}); err != nil {
		t.Fatal(err)
	}

	if _, err := s.AgentListRuns(ctx, nil, 0, "", 10); !errors.Is(err, ErrNotFound) {
		t.Fatalf("empty allowed: got %v, want ErrNotFound", err)
	}
	if _, err := s.AgentListRuns(ctx, []int64{p1.ID}, p2.ID, "", 10); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign projectID: got %v, want ErrNotFound", err)
	}
	var badStatus InvalidInput
	if _, err := s.AgentListRuns(ctx, []int64{p1.ID}, 0, "bogus", 10); !errors.As(err, &badStatus) {
		t.Fatalf("bogus status: got %v, want InvalidInput", err)
	}

	// "" returns running first, then review; excludes expired, rejected, and foreign project!
	both, err := s.AgentListRuns(ctx, []int64{p1.ID}, 0, "", 10)
	if err != nil || both.Total != 2 || len(both.Runs) != 2 {
		t.Fatalf("status='': %+v (%v)", both, err)
	}
	if both.Runs[0].TaskID != t1[0].ID || both.Runs[0].Run.Status != RunRunning || both.Runs[0].RemainingSeconds <= 0 {
		t.Fatalf("first run should be active running: %+v", both.Runs[0])
	}
	if both.Runs[1].TaskID != t1Review.ID || both.Runs[1].Run.Status != RunReview ||
		both.Runs[1].AcceptanceTotal != 2 || both.Runs[1].AcceptanceDone != 1 || both.Runs[1].TaskVersion < 1 {
		t.Fatalf("second run should be review with criteria summary: %+v", both.Runs[1])
	}

	// status="running"
	running, err := s.AgentListRuns(ctx, []int64{p1.ID}, p1.ID, RunRunning, 10)
	if err != nil || running.Total != 1 || running.Runs[0].TaskID != t1[0].ID {
		t.Fatalf("status=running: %+v (%v)", running, err)
	}
	// status="review"
	review, err := s.AgentListRuns(ctx, []int64{p1.ID}, p1.ID, RunReview, 10)
	if err != nil || review.Total != 1 || review.Runs[0].TaskID != t1Review.ID {
		t.Fatalf("status=review: %+v (%v)", review, err)
	}
	// status="rejected" returns feedback note
	rejected, err := s.AgentListRuns(ctx, []int64{p1.ID}, p1.ID, RunRejected, 10)
	if err != nil || rejected.Total != 1 || rejected.Runs[0].ReviewNote != "add unit test" {
		t.Fatalf("status=rejected: %+v (%v)", rejected, err)
	}
	// status="failed" includes lazily expired lease with "lease expired"
	failed, err := s.AgentListRuns(ctx, []int64{p1.ID}, p1.ID, RunFailed, 10)
	if err != nil || failed.Total != 1 || failed.Runs[0].TaskID != t1[3].ID || failed.Runs[0].ReviewNote != "lease expired" {
		t.Fatalf("status=failed: %+v (%v)", failed, err)
	}
}

func TestAgentTaskBacklinksIsolation(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p1 := project(t, s, "Allowed")
	p2 := project(t, s, "Hidden")

	target := batch(t, s, p1, []string{"Target"}).Tasks[0]
	allowedRef, err := s.CreateTasks(ctx, TaskBatch{
		Titles: []string{"Allowed Ref"},
		TaskFields: TaskFields{
			ProjectID: p1.ID, Status: "todo",
			Notes: fmt.Sprintf("See #%d for spec", target.ID),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateTasks(ctx, TaskBatch{
		Titles: []string{"Secret Ref"},
		TaskFields: TaskFields{
			ProjectID: p2.ID, Status: "todo",
			Notes: fmt.Sprintf("Secretly depends on weave://task/%d", target.ID),
		},
	}); err != nil {
		t.Fatal(err)
	}

	if _, err := s.AgentTaskBacklinks(ctx, nil, target.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("empty allowed: got %v, want ErrNotFound", err)
	}
	if _, err := s.AgentTaskBacklinks(ctx, []int64{p2.ID}, target.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign target task: got %v, want ErrNotFound", err)
	}
	res, err := s.AgentTaskBacklinks(ctx, []int64{p1.ID}, target.ID)
	if err != nil || len(res.Backlinks) != 1 || res.Backlinks[0].ID != allowedRef.Tasks[0].ID {
		t.Fatalf("expected only allowed backlink, got %+v (%v)", res, err)
	}
}

func TestAgentLogFocusAtomicBoundsIdempotencyAndIsolation(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p1 := project(t, s, "Focus Allowed")
	p2 := project(t, s, "Focus Foreign")
	task := batch(t, s, p1, []string{"Deep Work"}).Tasks[0]

	if _, err := s.AgentLogFocus(ctx, nil, task.ID, 60, ""); !errors.Is(err, ErrNotFound) {
		t.Fatalf("empty allowed: got %v, want ErrNotFound", err)
	}
	if _, err := s.AgentLogFocus(ctx, []int64{p2.ID}, task.ID, 60, ""); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign task: got %v, want ErrNotFound", err)
	}
	for _, bad := range []int64{0, -10, maxFocusSeconds + 1} {
		var inv InvalidInput
		if _, err := s.AgentLogFocus(ctx, []int64{p1.ID}, task.ID, bad, ""); !errors.As(err, &inv) {
			t.Fatalf("seconds=%d: got %v, want InvalidInput", bad, err)
		}
	}

	reqID := "30000000-0000-4000-8000-000000000001"
	first, err := s.AgentLogFocus(ctx, []int64{p1.ID}, task.ID, 1200, reqID)
	if err != nil || first.Replayed || first.FocusSeconds != 1200 {
		t.Fatalf("first focus log: %+v (%v)", first, err)
	}
	// Idempotent replay does NOT double-increment.
	replay, err := s.AgentLogFocus(ctx, []int64{p1.ID}, task.ID, 1200, reqID)
	if err != nil || !replay.Replayed || replay.FocusSeconds != 1200 {
		t.Fatalf("replayed focus log: %+v (%v)", replay, err)
	}
	// Same requestId with different seconds fails with ErrTaskWriteConflict.
	if _, err := s.AgentLogFocus(ctx, []int64{p1.ID}, task.ID, 300, reqID); !errors.Is(err, ErrTaskWriteConflict) {
		t.Fatalf("conflicting focus requestId: got %v, want ErrTaskWriteConflict", err)
	}
	// Subsequent focus log increments atomically.
	second, err := s.AgentLogFocus(ctx, []int64{p1.ID}, task.ID, 300, "")
	if err != nil || second.FocusSeconds != 1500 {
		t.Fatalf("second focus log: %+v (%v)", second, err)
	}
}

func TestWriteTaskChangeReplayFlagAndBatchMutateReplayDistinction(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "Replay Distinction")
	tasks := batch(t, s, p, []string{"Status Task", "Reorder Task", "Trash Task"}).Tasks
	t1, t2, t3 := tasks[0], tasks[1], tasks[2]

	// writeTaskChangeInProject sets Replayed: true on matching receipt replay.
	editReq := "40000000-0000-4000-8000-000000000001"
	first, err := s.SetStatus(ctx, t1.ID, StatusEdit{Status: "doing", Version: t1.Version, RequestID: editReq})
	if err != nil || first.Replayed {
		t.Fatalf("first SetStatus: %+v (%v)", first, err)
	}
	replayEdit, err := s.SetStatus(ctx, t1.ID, StatusEdit{Status: "doing", Version: t1.Version, RequestID: editReq})
	if err != nil || !replayEdit.Replayed || replayEdit.Revision != first.Revision {
		t.Fatalf("replayed SetStatus: %+v (%v)", replayEdit, err)
	}
	t1 = first.Tasks[0]

	// Mixed AgentBatchMutate preserves CreatedTasks vs UpdatedTasks vs TrashedIDs on replay.
	mixedReq := "40000000-0000-4000-8000-000000000002"
	mixedIn := AgentBatchMutateInput{
		ProjectID: p.ID,
		RequestID: mixedReq,
		CreateSubtree: &AgentPlanInput{
			Items: []PlanItem{
				{Key: "r", Title: "Created Root"},
				{Key: "c", Title: "Created Child", Parent: "r"},
			},
		},
		StatusUpdates: []AgentStatusUpdateItem{{ID: t1.ID, Version: t1.Version, Status: "review"}},
		Reorders:      []AgentReorderItem{{ID: t2.ID, Version: t2.Version, ParentID: 0, BeforeID: t1.ID}},
		Trash:         []AgentTrashItem{{ID: t3.ID, Version: t3.Version}},
	}
	orig, err := s.AgentBatchMutate(ctx, []int64{p.ID}, mixedIn)
	if err != nil || orig.Replayed {
		t.Fatalf("orig batch: %+v (%v)", orig, err)
	}
	replayMixed, err := s.AgentBatchMutate(ctx, []int64{p.ID}, mixedIn)
	if err != nil || !replayMixed.Replayed {
		t.Fatalf("replay batch: %+v (%v)", replayMixed, err)
	}
	if !reflect.DeepEqual(replayMixed.CreatedTasks, orig.CreatedTasks) ||
		!reflect.DeepEqual(replayMixed.UpdatedTasks, orig.UpdatedTasks) ||
		!reflect.DeepEqual(replayMixed.TrashedIDs, orig.TrashedIDs) {
		t.Fatalf("batch replay mismatch:\n orig:   %+v\n replay: %+v", orig, replayMixed)
	}

	// Create-only batch replay MUST put all tasks in CreatedTasks (UpdatedTasks empty!).
	createReq := "40000000-0000-4000-8000-000000000003"
	createIn := AgentBatchMutateInput{
		ProjectID: p.ID,
		RequestID: createReq,
		CreateSubtree: &AgentPlanInput{
			Items: []PlanItem{{Key: "only", Title: "Only Created"}},
		},
	}
	createOrig, err := s.AgentBatchMutate(ctx, []int64{p.ID}, createIn)
	if err != nil {
		t.Fatal(err)
	}
	createReplay, err := s.AgentBatchMutate(ctx, []int64{p.ID}, createIn)
	if err != nil || !createReplay.Replayed || len(createReplay.CreatedTasks) != 1 || len(createReplay.UpdatedTasks) != 0 ||
		!reflect.DeepEqual(createReplay.CreatedTasks, createOrig.CreatedTasks) {
		t.Fatalf("create-only replay mismatch: orig=%+v replay=%+v err=%v", createOrig, createReplay, err)
	}
}
