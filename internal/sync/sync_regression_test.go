package sync

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"image/color"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"parallel/internal/workspace"
)

func TestThreeDeviceConvergenceIncrementalSegmentsCompactionAndFastDeltaApply(t *testing.T) {
	ctx := context.Background()
	syncDir := filepath.Join(t.TempDir(), "three-way-sync")
	adapter, err := NewLocalDirAdapter(syncDir)
	if err != nil {
		t.Fatal(err)
	}

	devA := openDeviceStore(t, "dev-a")
	devB := openDeviceStore(t, "dev-b")
	devC := openDeviceStore(t, "dev-c")
	engA, _ := NewEngine(devA, adapter)
	engB, _ := NewEngine(devB, adapter)
	engC, _ := NewEngine(devC, adapter)

	// 1. Seed initial state on Device A with image blob + 4 tasks.
	pCh, err := devA.SaveProject(ctx, 0, workspace.ProjectInput{Name: "ThreeWay", Color: "violet"})
	if err != nil {
		t.Fatal(err)
	}
	tCh, err := devA.CreateTasks(ctx, workspace.TaskBatch{
		Titles:     []string{"Node 1", "Node 2", "Node 3", "Delete Target"},
		TaskFields: workspace.TaskFields{ProjectID: pCh.Projects[0].ID, Status: "todo"},
	})
	if err != nil {
		t.Fatal(err)
	}
	pngBytes := makeTestPNG(t, color.RGBA{R: 120, G: 90, B: 230, A: 255})
	if _, err := devA.AddTaskImage(ctx, tCh.Tasks[0].ID, "spec.png", pngBytes); err != nil {
		t.Fatal(err)
	}

	// Sync A -> B -> C -> A so all 3 peers start converged.
	if _, err := engA.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := engB.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := engC.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := engA.Sync(ctx); err != nil {
		t.Fatal(err)
	}

	// 2. Test O(K) fast causal delta apply + incremental segment compaction (>maxPeerSegments pushes!).
	findTask := func(s *workspace.Store, title string) workspace.Task {
		t.Helper()
		snap, err := s.Snapshot(ctx, true)
		if err != nil {
			t.Fatal(err)
		}
		for _, tk := range snap.Tasks {
			if tk.Title == title {
				return tk
			}
		}
		t.Fatalf("task %q not found", title)
		return workspace.Task{}
	}

	// Push 35 incremental title edits from Device A (triggers compaction at segment #32!).
	n2 := findTask(devA, "Node 2")
	ver := n2.Version
	for i := 1; i <= maxPeerSegments+3; i++ {
		title := fmt.Sprintf("Node 2 rev-%d", i)
		ch, err := devA.RenameTopic(ctx, n2.ID, workspace.TitleEdit{Title: title, Version: ver})
		if err != nil {
			t.Fatal(err)
		}
		ver = ch.Tasks[0].Version
		resA, err := engA.Sync(ctx)
		if err != nil || resA.PushedOps != 1 || resA.PulledOps != 0 {
			t.Fatalf("iter %d push A: %+v (%v)", i, resA, err)
		}
		// Let Device B pull on step 1 (delta segment + fast ApplySyncedTaskDeltas!) and on step 35 (post-compaction!).
		if i == 1 || i == maxPeerSegments+3 {
			resB, err := engB.Sync(ctx)
			if err != nil || resB.PulledOps == 0 || resB.AppliedTasks != 1 {
				t.Fatalf("iter %d pull B: %+v (%v)", i, resB, err)
			}
			gotB := findTask(devB, title)
			if gotB.Title != title {
				t.Fatalf("iter %d devB title = %q, want %q", i, gotB.Title, title)
			}
		}
	}
	// Device C pulls after compaction and catches up cleanly.
	if _, err := engC.Sync(ctx); err != nil {
		t.Fatalf("devC post-compaction sync: %v", err)
	}
	if got := findTask(devC, fmt.Sprintf("Node 2 rev-%d", maxPeerSegments+3)); got.ID == 0 {
		t.Fatal("devC missed post-compaction title")
	}

	// 3. Offline 3-way concurrent cycle (A: N1->N2, B: N2->N3, C: N3->N1) + Delete-Wins vs Edit!
	n1A, n2A, delA := findTask(devA, "Node 1"), findTask(devA, fmt.Sprintf("Node 2 rev-%d", maxPeerSegments+3)), findTask(devA, "Delete Target")
	n2B, n3B, delB := findTask(devB, fmt.Sprintf("Node 2 rev-%d", maxPeerSegments+3)), findTask(devB, "Node 3"), findTask(devB, "Delete Target")
	n3C, n1C := findTask(devC, "Node 3"), findTask(devC, "Node 1")

	if _, err := devA.MoveTopic(ctx, n1A.ID, workspace.TopicMove{
		ProjectID: n1A.ProjectID, Placement: workspace.Placement{ParentID: n2A.ID}, Version: n1A.Version,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := devA.DeleteTask(ctx, delA.ID, workspace.TaskArchiveRequest{Version: delA.Version}); err != nil {
		t.Fatal(err)
	}
	if _, err := devB.MoveTopic(ctx, n2B.ID, workspace.TopicMove{
		ProjectID: n2B.ProjectID, Placement: workspace.Placement{ParentID: n3B.ID}, Version: n2B.Version,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := devB.RenameTopic(ctx, delB.ID, workspace.TitleEdit{Title: "Edited concurrently", Version: delB.Version}); err != nil {
		t.Fatal(err)
	}
	if _, err := devC.MoveTopic(ctx, n3C.ID, workspace.TopicMove{
		ProjectID: n3C.ProjectID, Placement: workspace.Placement{ParentID: n1C.ID}, Version: n3C.Version,
	}); err != nil {
		t.Fatal(err)
	}

	// Two rounds of sync across A, B, C converge all 3 devices identically with zero cycles!
	for round := 0; round < 2; round++ {
		for _, eng := range []*Engine{engA, engB, engC} {
			if _, err := eng.Sync(ctx); err != nil {
				t.Fatalf("round %d sync failed: %v", round, err)
			}
		}
	}

	// Brand-new 4th device joins post-compaction and converges identically too!
	devD := openDeviceStore(t, "dev-d")
	engD, _ := NewEngine(devD, adapter)
	if _, err := engD.Sync(ctx); err != nil {
		t.Fatalf("devD late-join sync failed: %v", err)
	}

	type norm struct {
		Title       string
		ParentTitle string
		SortKey     string
		Status      string
		ImageCount  int
	}
	normalize := func(s *workspace.Store) []norm {
		snap, err := s.Snapshot(ctx, true)
		if err != nil {
			t.Fatal(err)
		}
		byID := make(map[int64]workspace.Task, len(snap.Tasks))
		for _, tk := range snap.Tasks {
			byID[tk.ID] = tk
		}
		for _, tk := range snap.Tasks {
			seen := map[int64]bool{tk.ID: true}
			for cur := tk.ParentID; cur != 0; cur = byID[cur].ParentID {
				if seen[cur] {
					t.Fatalf("3-way parent cycle survived at task %d!", tk.ID)
				}
				seen[cur] = true
			}
		}
		out := make([]norm, 0, len(snap.Tasks))
		for _, tk := range snap.Tasks {
			pt := ""
			if tk.ParentID != 0 {
				pt = byID[tk.ParentID].Title
			}
			out = append(out, norm{
				Title: tk.Title, ParentTitle: pt, SortKey: tk.SortKey, Status: tk.Status, ImageCount: tk.ImageCount,
			})
		}
		slices.SortFunc(out, func(x, y norm) int {
			if x.Title != y.Title {
				return strings.Compare(x.Title, y.Title)
			}
			return strings.Compare(x.SortKey, y.SortKey)
		})
		return out
	}

	normA, normB, normC, normD := normalize(devA), normalize(devB), normalize(devC), normalize(devD)
	if len(normA) != 3 {
		t.Fatalf("expected 3 surviving tasks (Delete-Wins removed 4th), got %+v", normA)
	}
	if !slices.Equal(normA, normB) || !slices.Equal(normA, normC) || !slices.Equal(normA, normD) {
		t.Fatalf("4-way convergence diverged!\nA=%+v\nB=%+v\nC=%+v\nD=%+v", normA, normB, normC, normD)
	}

	// Steady-state no-op sync reports 0 pushed, 0 pulled, 0 applied.
	noop, err := engA.Sync(ctx)
	if err != nil || noop.PushedOps != 0 || noop.PulledOps != 0 || noop.AppliedTasks != 0 {
		t.Fatalf("expected clean no-op sync, got %+v (%v)", noop, err)
	}
}

func TestEncryptedAdapterCorruptedAndTamperedPayloadsRejected(t *testing.T) {
	ctx := context.Background()
	raw, err := NewLocalDirAdapter(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	enc, err := NewEncryptedAdapterWithIterations(raw, "strong-passphrase", 10_000)
	if err != nil {
		t.Fatal(err)
	}

	// 1. Unknown magic / truncated payloads.
	for name, payload := range map[string][]byte{
		"bad-magic":       []byte("NOT_WVENC_HEADER"),
		"truncated-v1":    []byte(encryptedMagic + "short"),
		"truncated-v2":    []byte(encryptedMagicV2 + "short"),
		"empty":           []byte{},
	} {
		path := "ops/" + name + ".jsonl"
		if err := raw.WriteFile(ctx, path, payload); err != nil {
			t.Fatal(err)
		}
		if _, err := enc.ReadFile(ctx, path); !errors.Is(err, errInvalidCiphertext) {
			t.Fatalf("%s: got %v, want errInvalidCiphertext", name, err)
		}
	}

	// 2. Invalid PBKDF2 iteration counts in WVENC2 header (< min or > max).
	if err := enc.WriteFile(ctx, "ops/valid.jsonl", []byte("secret-data")); err != nil {
		t.Fatal(err)
	}
	validDisk, err := raw.ReadFile(ctx, "ops/valid.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	for _, badIter := range []uint32{0, 100, 9_999, 10_000_001} {
		mut := slices.Clone(validDisk)
		binary.BigEndian.PutUint32(mut[len(encryptedMagicV2):len(encryptedMagicV2)+4], badIter)
		path := fmt.Sprintf("ops/iter-%d.jsonl", badIter)
		_ = raw.WriteFile(ctx, path, mut)
		if _, err := enc.ReadFile(ctx, path); !errors.Is(err, errInvalidCiphertext) {
			t.Fatalf("badIter=%d: got %v, want errInvalidCiphertext", badIter, err)
		}
	}

	// 3. Bit-flip in ciphertext / GCM tag fails authentication cleanly.
	tampered := slices.Clone(validDisk)
	tampered[len(tampered)-1] ^= 0xFF
	_ = raw.WriteFile(ctx, "ops/valid.jsonl", tampered)
	if _, err := enc.ReadFile(ctx, "ops/valid.jsonl"); !errors.Is(err, errDecryptFailed) {
		t.Fatalf("tampered ciphertext: got %v, want errDecryptFailed", err)
	}

	// 4. Constructor rejects empty passphrase or nil adapter.
	if _, err := NewEncryptedAdapter(nil, "pass"); err == nil {
		t.Fatal("expected error for nil inner adapter")
	}
	if _, err := NewEncryptedAdapter(raw, ""); err == nil {
		t.Fatal("expected error for empty passphrase")
	}
}

func TestMalformedJSONLAndRemoteOplogNegativePaths(t *testing.T) {
	ctx := context.Background()
	store := openDeviceStore(t, "neg-jsonl")

	// Malformed JSONL inputs rejected with workspace.InvalidInput.
	for name, in := range map[string]JSONLImportInput{
		"bad-projects": {ProjectsJSONL: "{not-json}\n"},
		"bad-tasks":    {ProjectsJSONL: `{"id":1,"name":"P","color":"blue","position":1}`, TasksJSONL: "{broken"},
		"bad-deps":     {ProjectsJSONL: `{"id":1,"name":"P","color":"blue","position":1}`, DependenciesJSONL: "[]"},
	} {
		if _, err := ImportJSONL(ctx, store, in); !errors.As(err, new(workspace.InvalidInput)) {
			t.Fatalf("%s: expected InvalidInput, got %v", name, err)
		}
	}

	// Corrupted remote manifest.json rejected cleanly on Sync.
	syncDir := filepath.Join(t.TempDir(), "bad-remote")
	adapter, err := NewLocalDirAdapter(syncDir)
	if err != nil {
		t.Fatal(err)
	}
	_ = adapter.WriteFile(ctx, manifestPath, []byte("{corrupt manifest"))
	eng, _ := NewEngine(store, adapter)
	if _, err := eng.Sync(ctx); err == nil {
		t.Fatal("expected error syncing against corrupt manifest.json")
	}

	// Corrupted remote peer oplog rejected cleanly on Sync.
	_ = adapter.WriteFile(ctx, manifestPath, []byte(`{"version":1,"peers":["bad-peer"],"vclock":{"bad-peer":1},"updatedAt":"2026-12-25T00:00:00Z"}`))
	_ = adapter.WriteFile(ctx, "ops/bad-peer.jsonl", []byte("{not valid jsonl}\n"))
	if _, err := eng.Sync(ctx); err == nil {
		t.Fatal("expected error syncing against corrupt peer oplog")
	}

	// Corrupt gzip header in decodeOpLogJSONL rejected cleanly.
	if _, err := decodeOpLogJSONL(append([]byte{0x1f, 0x8b, 0x08}, bytes.Repeat([]byte{0xff}, 10)...)); err == nil {
		t.Fatal("expected error decoding corrupt gzip oplog")
	}
}

func TestSyncRecoversFromLegacyPeerStrippingPeerLogs(t *testing.T) {
	ctx := context.Background()
	syncDir := filepath.Join(t.TempDir(), "legacy-strip")
	adapter, err := NewLocalDirAdapter(syncDir)
	if err != nil {
		t.Fatal(err)
	}
	devA := openDeviceStore(t, "dev-a")
	devB := openDeviceStore(t, "dev-b")
	engA, _ := NewEngine(devA, adapter)
	engB, _ := NewEngine(devB, adapter)

	pCh, err := devA.SaveProject(ctx, 0, workspace.ProjectInput{Name: "Compat", Color: "blue"})
	if err != nil {
		t.Fatal(err)
	}
	tCh, err := devA.CreateTasks(ctx, workspace.TaskBatch{
		Titles:     []string{"Initial Title"},
		TaskFields: workspace.TaskFields{ProjectID: pCh.Projects[0].ID, Status: "todo"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := engA.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := engB.Sync(ctx); err != nil {
		t.Fatal(err)
	}

	// Device A edits the task and pushes an incremental delta segment (base ops/devA.jsonl is now older than segment).
	if _, err := devA.RenameTopic(ctx, tCh.Tasks[0].ID, workspace.TitleEdit{
		Title: "Segment-Only Title", Version: tCh.Tasks[0].Version,
	}); err != nil {
		t.Fatal(err)
	}
	if resA, err := engA.Sync(ctx); err != nil || resA.PushedOps != 1 {
		t.Fatalf("devA delta push: %+v (%v)", resA, err)
	}

	// Simulate a legacy peer overwriting manifest.json without unknown field peerLogs (while keeping vclock!).
	m, exists, err := engA.readManifest(ctx)
	if err != nil || !exists || len(m.PeerLogs) == 0 {
		t.Fatalf("expected peerLogs in manifest before strip: %+v (%v)", m, err)
	}
	m.PeerLogs = nil
	if err := engA.writeManifest(ctx, m); err != nil {
		t.Fatal(err)
	}

	// Device B syncs while peerLogs is stripped: reads stale base ops/devA.jsonl, MUST NOT poison peer_tick!
	if _, err := engB.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	// Device A syncs with pendingOps == 0: MUST detect BaseGen==0, re-compact ops/devA.jsonl, and restore peerLogs!
	if _, err := engA.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	// Device B syncs again and MUST converge to "Segment-Only Title" (not permanently stranded!).
	if _, err := engB.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	snapB, err := devB.Snapshot(ctx, false)
	if err != nil || len(snapB.Tasks) != 1 || snapB.Tasks[0].Title != "Segment-Only Title" {
		t.Fatalf("devB failed to recover after legacy peer stripped peerLogs: %+v (%v)", snapB.Tasks, err)
	}
}

func TestSyncDoesNotPermanentlySkipMissingSegmentOnErrNotFound(t *testing.T) {
	ctx := context.Background()
	syncDir := filepath.Join(t.TempDir(), "missing-seg")
	adapter, err := NewLocalDirAdapter(syncDir)
	if err != nil {
		t.Fatal(err)
	}
	devA := openDeviceStore(t, "dev-a")
	devB := openDeviceStore(t, "dev-b")
	engA, _ := NewEngine(devA, adapter)
	engB, _ := NewEngine(devB, adapter)

	pCh, err := devA.SaveProject(ctx, 0, workspace.ProjectInput{Name: "Transient404", Color: "green"})
	if err != nil {
		t.Fatal(err)
	}
	tCh, err := devA.CreateTasks(ctx, workspace.TaskBatch{
		Titles:     []string{"Before 404"},
		TaskFields: workspace.TaskFields{ProjectID: pCh.Projects[0].ID, Status: "todo"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := engA.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := engB.Sync(ctx); err != nil {
		t.Fatal(err)
	}

	// Device A pushes an incremental delta segment.
	if _, err := devA.RenameTopic(ctx, tCh.Tasks[0].ID, workspace.TitleEdit{
		Title: "After Lag Recovery", Version: tCh.Tasks[0].Version,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := engA.Sync(ctx); err != nil {
		t.Fatal(err)
	}

	// Locate Device A's delta segment and temporarily delete it to simulate S3/WebDAV replication lag (404).
	m, _, err := engA.readManifest(ctx)
	if err != nil {
		t.Fatal(err)
	}
	clientA, _ := devA.EnsureClientID(ctx)
	segs := m.PeerLogs[clientA].Segments
	if len(segs) != 1 {
		t.Fatalf("expected 1 delta segment for devA, got %v", segs)
	}
	segPath := opsDir + "/" + segs[0]
	savedSeg, err := adapter.ReadFile(ctx, segPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := adapter.DeleteFile(ctx, segPath); err != nil {
		t.Fatal(err)
	}

	// Device B syncs during transient 404: must succeed without poisoning pulled_seg or peer_tick!
	if _, err := engB.Sync(ctx); err != nil {
		t.Fatalf("devB sync during transient 404: %v", err)
	}
	if _, ok, _ := devB.GetSyncState(ctx, "pulled_seg:"+segs[0]); ok {
		t.Fatalf("pulled_seg:%s was erroneously persisted after ErrNotFound", segs[0])
	}

	// Restore segment once replication catches up -> Device B retries and receives the update!
	if err := adapter.WriteFile(ctx, segPath, savedSeg); err != nil {
		t.Fatal(err)
	}
	resB, err := engB.Sync(ctx)
	if err != nil || resB.PulledOps != 1 {
		t.Fatalf("devB recovery sync: %+v (%v)", resB, err)
	}
	snapB, err := devB.Snapshot(ctx, false)
	if err != nil || len(snapB.Tasks) != 1 || snapB.Tasks[0].Title != "After Lag Recovery" {
		t.Fatalf("devB missed recovered segment: %+v (%v)", snapB.Tasks, err)
	}
}
