package sync

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	gosync "sync"
	"testing"

	"parallel/internal/workspace"
)

func openDeviceStore(t *testing.T, name string) *workspace.Store {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), name+".db")
	s, err := workspace.Open(context.Background(), dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

func makeTestPNG(t *testing.T, c color.RGBA) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 24, 24))
	for y := 0; y < 24; y++ {
		for x := 0; x < 24; x++ {
			img.Set(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestVectorClockCompareMergeAndPruneCap20(t *testing.T) {
	a := VectorClock{"c1": 2, "c2": 1}
	b := VectorClock{"c1": 2, "c2": 1}
	if a.Compare(b) != ClockEqual {
		t.Fatalf("expected EQUAL, got %v", a.Compare(b))
	}
	b["c2"] = 2
	if a.Compare(b) != ClockLessThan || b.Compare(a) != ClockGreaterThan {
		t.Fatalf("expected LESS/GREATER, got %v / %v", a.Compare(b), b.Compare(a))
	}
	a["c1"] = 3
	if a.Compare(b) != ClockConcurrent {
		t.Fatalf("expected CONCURRENT, got %v", a.Compare(b))
	}
	merged := a.Merge(b)
	if merged["c1"] != 3 || merged["c2"] != 2 {
		t.Fatalf("unexpected merge: %+v", merged)
	}

	// Cap at 20 peers while preserving local peer even if its counter is low.
	large := make(VectorClock)
	for i := 0; i < 25; i++ {
		large[string(rune('a'+i))] = uint64(10 + i)
	}
	large["local"] = 1
	pruned := large.Prune("local")
	if len(pruned) != MaxVectorClockSize {
		t.Fatalf("pruned size = %d, want %d", len(pruned), MaxVectorClockSize)
	}
	if pruned["local"] != 1 {
		t.Fatalf("preserved local peer dropped: %+v", pruned)
	}
}

func TestDualDeviceOfflineConvergenceEditsReordersCyclesDeletesAndBlobDedup(t *testing.T) {
	ctx := context.Background()
	syncDir := filepath.Join(t.TempDir(), "shared-sync-folder")
	adapter, err := NewLocalDirAdapter(syncDir)
	if err != nil {
		t.Fatal(err)
	}

	devA := openDeviceStore(t, "device-a")
	devB := openDeviceStore(t, "device-b")
	engA, err := NewEngine(devA, adapter)
	if err != nil {
		t.Fatal(err)
	}
	engB, err := NewEngine(devB, adapter)
	if err != nil {
		t.Fatal(err)
	}

	// --- Step 1: Device A creates a project with 5 tasks + deduplicated PNG image on 2 tasks ---
	pCh, err := devA.SaveProject(ctx, 0, workspace.ProjectInput{Name: "Roadmap", Color: "blue"})
	if err != nil {
		t.Fatal(err)
	}
	projA := pCh.Projects[0]
	tCh, err := devA.CreateTasks(ctx, workspace.TaskBatch{
		Titles:     []string{"Node A", "Node B", "Sibling 1", "Sibling 2", "To Be Deleted"},
		TaskFields: workspace.TaskFields{ProjectID: projA.ID, Status: "todo"},
	})
	if err != nil {
		t.Fatal(err)
	}
	nodeA, nodeB, sib1, _, toDel := tCh.Tasks[0], tCh.Tasks[1], tCh.Tasks[2], tCh.Tasks[3], tCh.Tasks[4]

	// Attach IDENTICAL PNG bytes to two tasks -> SHA-256 dedup should upload only ONE blob!
	sharedPNG := makeTestPNG(t, color.RGBA{R: 40, G: 110, B: 220, A: 255})
	sum := sha256.Sum256(sharedPNG)
	expectedHash := hex.EncodeToString(sum[:])
	if _, err := devA.AddTaskImage(ctx, nodeA.ID, "arch.png", sharedPNG); err != nil {
		t.Fatal(err)
	}
	if _, err := devA.AddTaskImage(ctx, nodeB.ID, "arch-copy.png", sharedPNG); err != nil {
		t.Fatal(err)
	}

	resA1, err := engA.Sync(ctx)
	if err != nil {
		t.Fatalf("devA initial sync: %v", err)
	}
	if resA1.UploadedBlobs != 1 {
		t.Fatalf("expected SHA-256 dedup to upload 1 blob for 2 identical images, got %d", resA1.UploadedBlobs)
	}
	// Verify NEVER syncing live .db files.
	_ = filepath.Walk(syncDir, func(path string, info os.FileInfo, err error) error {
		if err == nil && !info.IsDir() {
			if strings.HasSuffix(path, ".db") || strings.HasSuffix(path, ".db-wal") || strings.HasSuffix(path, ".sqlite") {
				t.Fatalf("CRITICAL: live database file found in sync folder: %s", path)
			}
		}
		return nil
	})
	if _, err := os.Stat(filepath.Join(syncDir, "blobs", expectedHash)); err != nil {
		t.Fatalf("expected deduplicated blob file blobs/%s: %v", expectedHash, err)
	}

	// Device B syncs initial state.
	resB1, err := engB.Sync(ctx)
	if err != nil {
		t.Fatalf("devB initial sync: %v", err)
	}
	if resB1.AppliedProjects != 1 || resB1.AppliedTasks != 5 || resB1.DownloadedBlobs != 2 {
		t.Fatalf("unexpected devB initial sync metrics: %+v", resB1)
	}

	// Helper to locate local task by title on a store.
	findByTitle := func(s *workspace.Store, title string) workspace.Task {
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

	nodeAOnB := findByTitle(devB, "Node A")
	nodeBOnB := findByTitle(devB, "Node B")
	sib1OnB := findByTitle(devB, "Sibling 1")
	sib2OnB := findByTitle(devB, "Sibling 2")
	toDelOnB := findByTitle(devB, "To Be Deleted")

	// Verify image content arrived intact on Device B.
	fullNodeAOnB, err := devB.Task(ctx, nodeAOnB.ID)
	if err != nil || len(fullNodeAOnB.Images) != 1 {
		t.Fatalf("expected 1 synced image on devB Node A, got %+v (%v)", fullNodeAOnB.Images, err)
	}
	_, _, gotBytes, err := devB.TaskImage(ctx, nodeAOnB.ID, fullNodeAOnB.Images[0].ID, false)
	if err != nil || !bytes.Equal(gotBytes, sharedPNG) {
		t.Fatalf("synced image bytes mismatch on devB (%v)", err)
	}

	// --- Step 2: Offline concurrent divergent mutations on BOTH devices ---
	// 2a. Concurrent edits to the SAME task (Sibling 1).
	if _, err := devA.RenameTopic(ctx, sib1.ID, workspace.TitleEdit{Title: "Sibling 1 (Edited A)", Version: sib1.Version}); err != nil {
		t.Fatal(err)
	}
	if _, err := devB.RenameTopic(ctx, sib1OnB.ID, workspace.TitleEdit{Title: "Sibling 1 (Edited B)", Version: sib1OnB.Version}); err != nil {
		t.Fatal(err)
	}

	// 2b. Concurrent sibling reorder: Device B moves Sibling 2 BEFORE Node A (different entity -> no conflict!).
	if _, err := devB.MoveTopic(ctx, sib2OnB.ID, workspace.TopicMove{
		ProjectID: sib2OnB.ProjectID,
		Placement: workspace.Placement{ParentID: 0, BeforeID: nodeAOnB.ID},
		Version:   sib2OnB.Version,
	}); err != nil {
		t.Fatal(err)
	}

	// 2c. Concurrent cycle-forming reparents: Device A moves Node A under Node B, while Device B moves Node B under Node A!
	nodeALatest, _ := devA.Task(ctx, nodeA.ID)
	if _, err := devA.MoveTopic(ctx, nodeALatest.ID, workspace.TopicMove{
		ProjectID: nodeALatest.ProjectID,
		Placement: workspace.Placement{ParentID: nodeB.ID},
		Version:   nodeALatest.Version,
	}); err != nil {
		t.Fatal(err)
	}
	nodeBLatestOnB, _ := devB.Task(ctx, nodeBOnB.ID)
	if _, err := devB.MoveTopic(ctx, nodeBLatestOnB.ID, workspace.TopicMove{
		ProjectID: nodeBLatestOnB.ProjectID,
		Placement: workspace.Placement{ParentID: nodeAOnB.ID},
		Version:   nodeBLatestOnB.Version,
	}); err != nil {
		t.Fatal(err)
	}

	// 2d. Delete vs concurrent Edit: Device A deletes "To Be Deleted", Device B concurrently edits it -> Delete-Wins!
	if _, err := devA.DeleteTask(ctx, toDel.ID, workspace.TaskArchiveRequest{Version: toDel.Version}); err != nil {
		t.Fatal(err)
	}
	if _, err := devB.RenameTopic(ctx, toDelOnB.ID, workspace.TitleEdit{Title: "Edited While Deleted", Version: toDelOnB.Version}); err != nil {
		t.Fatal(err)
	}

	// --- Step 3: Both devices sync (A -> B -> A) and MUST converge identically! ---
	if _, err := engA.Sync(ctx); err != nil {
		t.Fatalf("devA sync 2: %v", err)
	}
	resB2, err := engB.Sync(ctx)
	if err != nil {
		t.Fatalf("devB sync 2: %v", err)
	}
	resA3, err := engA.Sync(ctx)
	if err != nil {
		t.Fatalf("devA sync 3: %v", err)
	}

	if resB2.CyclesPrevented < 1 || resA3.CyclesPrevented < 1 {
		t.Fatalf("expected cycle prevention on concurrent A->B vs B->A reparent, got B=%d A=%d", resB2.CyclesPrevented, resA3.CyclesPrevented)
	}
	if resB2.ResolvedConflicts < 2 || resA3.ResolvedConflicts < 2 {
		t.Fatalf("expected conflicts resolved (edit+delete), got B=%d A=%d", resB2.ResolvedConflicts, resA3.ResolvedConflicts)
	}

	// Compare normalized snapshots on Device A and Device B -> MUST BE IDENTICAL!
	type normTask struct {
		Title       string
		ParentTitle string
		SortKey     string
		Status      string
	}
	normalize := func(s *workspace.Store) []normTask {
		snap, err := s.Snapshot(ctx, true)
		if err != nil {
			t.Fatal(err)
		}
		byID := make(map[int64]workspace.Task, len(snap.Tasks))
		for _, tk := range snap.Tasks {
			byID[tk.ID] = tk
		}
		// Verify zero parent cycles!
		for _, tk := range snap.Tasks {
			seen := map[int64]bool{tk.ID: true}
			cur := tk.ParentID
			for cur != 0 {
				if seen[cur] {
					t.Fatalf("parent cycle detected at task %d!", tk.ID)
				}
				seen[cur] = true
				cur = byID[cur].ParentID
			}
		}
		out := make([]normTask, 0, len(snap.Tasks))
		for _, tk := range snap.Tasks {
			pt := ""
			if tk.ParentID != 0 {
				pt = byID[tk.ParentID].Title
			}
			out = append(out, normTask{Title: tk.Title, ParentTitle: pt, SortKey: tk.SortKey, Status: tk.Status})
		}
		slices.SortFunc(out, func(x, y normTask) int {
			if x.SortKey != y.SortKey {
				return strings.Compare(x.SortKey, y.SortKey)
			}
			return strings.Compare(x.Title, y.Title)
		})
		return out
	}

	normA := normalize(devA)
	normB := normalize(devB)
	if len(normA) != 4 || len(normB) != 4 {
		t.Fatalf("expected 4 active tasks (Delete-Wins removed 5th), got A=%+v B=%+v", normA, normB)
	}
	if !slices.Equal(normA, normB) {
		t.Fatalf("DEVICES DIVERGED!\nDevice A: %+v\nDevice B: %+v", normA, normB)
	}
	// Verify Sibling 2 reorder survived before Node A/B at root!
	if normA[0].Title != "Sibling 2" {
		t.Fatalf("expected Sibling 2 first by sort_key, got %+v", normA)
	}
	// Verify exactly one of Node A / Node B is child of the other (cycle broken deterministically).
	var childLinks int
	for _, nt := range normA {
		if (nt.Title == "Node A" && nt.ParentTitle == "Node B") || (nt.Title == "Node B" && nt.ParentTitle == "Node A") {
			childLinks++
		}
	}
	if childLinks != 1 {
		t.Fatalf("expected exactly 1 acyclic parent link between Node A and Node B, got %d (%+v)", childLinks, normA)
	}
}

func TestTreeParentDeletedTrashUnificationAndRestoreAfterDelete(t *testing.T) {
	// Scenario A: Parent deleted on device A while Child concurrently moved under Parent on device B.
	// TreeParentDeleted unification ensures Child is also placed in deleted trash on both devices!
	ops := []OpRecord{
		{
			OpID: "cA:1", ClientID: "cA", EntityType: "project", EntityID: 1, Action: "upsert",
			Payload:   []byte(`{"uid":"p1","id":1,"name":"P","color":"blue","position":1}`),
			VClock:    VectorClock{"cA": 1},
			CreatedAt: "2026-12-19T10:00:00Z",
		},
		{
			OpID: "cA:2", ClientID: "cA", EntityType: "task", EntityID: 1, Action: "upsert",
			Payload:   []byte(`{"uid":"tParent","id":1,"projectUid":"p1","parentUid":"","sortKey":"a0","title":"Parent","status":"todo"}`),
			VClock:    VectorClock{"cA": 2},
			CreatedAt: "2026-12-19T10:00:01Z",
		},
		{
			OpID: "cA:3", ClientID: "cA", EntityType: "task", EntityID: 2, Action: "upsert",
			Payload:   []byte(`{"uid":"tChild","id":2,"projectUid":"p1","parentUid":"","sortKey":"a1","title":"Child","status":"todo"}`),
			VClock:    VectorClock{"cA": 3},
			CreatedAt: "2026-12-19T10:00:02Z",
		},
		// Device A deletes tParent concurrently with Device B moving tChild under tParent!
		{
			OpID: "cA:4", ClientID: "cA", EntityType: "task", EntityID: 1, Action: "delete",
			Payload:   []byte(`{"uid":"tParent","id":1,"parentUid":"__DELETED__"}`),
			VClock:    VectorClock{"cA": 4},
			CreatedAt: "2026-12-19T10:01:00Z",
		},
		{
			OpID: "cB:1", ClientID: "cB", EntityType: "task", EntityID: 2, Action: "move",
			Payload:   []byte(`{"uid":"tChild","id":2,"projectUid":"p1","parentUid":"tParent","sortKey":"a0","title":"Child","status":"todo"}`),
			VClock:    VectorClock{"cA": 3, "cB": 1},
			CreatedAt: "2026-12-19T10:02:00Z",
		},
	}
	res := ResolveWorkspaceOps(ops, "cA")
	byUID := make(map[string]workspace.SyncedTask, len(res.Tasks))
	for _, tk := range res.Tasks {
		byUID[tk.UID] = tk
	}
	if !byUID["tParent"].Deleted || byUID["tParent"].ParentUID != TreeParentDeleted {
		t.Fatalf("expected tParent deleted via TreeParentDeleted, got %+v", byUID["tParent"])
	}
	if !byUID["tChild"].Deleted || byUID["tChild"].ParentUID != TreeParentDeleted {
		t.Fatalf("expected tChild unified into deleted trash under deleted parent, got %+v", byUID["tChild"])
	}

	// Scenario B: Causally newer restore (vclock > delete) revives tParent cleanly!
	opsWithRestore := append(slices.Clone(ops), OpRecord{
		OpID: "cA:5", ClientID: "cA", EntityType: "task", EntityID: 1, Action: "restore",
		Payload:   []byte(`{"uid":"tParent","id":1,"projectUid":"p1","parentUid":"","sortKey":"a0","title":"Parent Restored","status":"todo"}`),
		VClock:    VectorClock{"cA": 5, "cB": 1},
		CreatedAt: "2026-12-19T10:05:00Z",
	})
	res2 := ResolveWorkspaceOps(opsWithRestore, "cA")
	byUID2 := make(map[string]workspace.SyncedTask, len(res2.Tasks))
	for _, tk := range res2.Tasks {
		byUID2[tk.UID] = tk
	}
	if byUID2["tParent"].Deleted || byUID2["tParent"].Title != "Parent Restored" {
		t.Fatalf("expected causally newer restore to revive tParent, got %+v", byUID2["tParent"])
	}
}

func TestCorruptedImageBlobRejectedBySHA256Verification(t *testing.T) {
	ctx := context.Background()
	syncDir := filepath.Join(t.TempDir(), "tampered-sync")
	adapter, err := NewLocalDirAdapter(syncDir)
	if err != nil {
		t.Fatal(err)
	}
	devA := openDeviceStore(t, "blob-a")
	devB := openDeviceStore(t, "blob-b")
	pCh, _ := devA.SaveProject(ctx, 0, workspace.ProjectInput{Name: "P", Color: "blue"})
	tCh, _ := devA.CreateTasks(ctx, workspace.TaskBatch{Titles: []string{"Pic"}, TaskFields: workspace.TaskFields{ProjectID: pCh.Projects[0].ID, Status: "todo"}})
	pngBytes := makeTestPNG(t, color.RGBA{R: 10, G: 200, B: 80, A: 255})
	if _, err := devA.AddTaskImage(ctx, tCh.Tasks[0].ID, "pic.png", pngBytes); err != nil {
		t.Fatal(err)
	}
	engA, _ := NewEngine(devA, adapter)
	if _, err := engA.Sync(ctx); err != nil {
		t.Fatal(err)
	}

	// Tamper with remote blob bytes.
	sum := sha256.Sum256(pngBytes)
	hash := hex.EncodeToString(sum[:])
	if err := adapter.WriteFile(ctx, "blobs/"+hash, []byte("corrupted bytes")); err != nil {
		t.Fatal(err)
	}
	engB, _ := NewEngine(devB, adapter)
	if _, err := engB.Sync(ctx); err == nil || !strings.Contains(err.Error(), "SHA-256") {
		t.Fatalf("expected SHA-256 verification error, got %v", err)
	}
}

func TestEncryptedAdapterAES256GCMRoundTripAndSync(t *testing.T) {
	ctx := context.Background()
	dir := filepath.Join(t.TempDir(), "enc-sync")
	rawAdapter, err := NewLocalDirAdapter(dir)
	if err != nil {
		t.Fatal(err)
	}
	enc, err := NewEncryptedAdapterWithIterations(rawAdapter, "correct-horse-battery-staple", 10_000)
	if err != nil {
		t.Fatal(err)
	}
	plaintext := []byte("super-secret-weave-task-payload")
	if err := enc.WriteFile(ctx, "ops/c1.jsonl", plaintext); err != nil {
		t.Fatal(err)
	}
	disk1, err := rawAdapter.ReadFile(ctx, "ops/c1.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(disk1, []byte(encryptedMagicV2)) || bytes.Contains(disk1, plaintext) {
		t.Fatalf("ciphertext not properly encrypted with WVENC2")
	}

	// Writing same plaintext again produces distinct ciphertext (random salt + random nonce).
	if err := enc.WriteFile(ctx, "ops/c1.jsonl", plaintext); err != nil {
		t.Fatal(err)
	}
	disk2, _ := rawAdapter.ReadFile(ctx, "ops/c1.jsonl")
	if bytes.Equal(disk1, disk2) {
		t.Fatal("expected random salt and nonce per write")
	}

	got, err := enc.ReadFile(ctx, "ops/c1.jsonl")
	if err != nil || !bytes.Equal(got, plaintext) {
		t.Fatalf("decrypt mismatch: %q (%v)", got, err)
	}

	// Wrong passphrase fails authentication.
	wrongEnc, _ := NewEncryptedAdapterWithIterations(rawAdapter, "wrong-passphrase", 10_000)
	if _, err := wrongEnc.ReadFile(ctx, "ops/c1.jsonl"); err == nil {
		t.Fatal("expected decryption failure with wrong passphrase")
	}

	// Relocating ciphertext to another path fails AAD verification.
	if err := rawAdapter.WriteFile(ctx, "ops/other.jsonl", disk2); err != nil {
		t.Fatal(err)
	}
	if _, err := enc.ReadFile(ctx, "ops/other.jsonl"); err == nil {
		t.Fatal("expected AAD mismatch when ciphertext relocated across paths")
	}

	// Full dual-device sync through EncryptedAdapter.
	devA := openDeviceStore(t, "enc-a")
	devB := openDeviceStore(t, "enc-b")
	pCh, _ := devA.SaveProject(ctx, 0, workspace.ProjectInput{Name: "Secret Project", Color: "violet"})
	_, _ = devA.CreateTasks(ctx, workspace.TaskBatch{Titles: []string{"Encrypted Task"}, TaskFields: workspace.TaskFields{ProjectID: pCh.Projects[0].ID, Status: "todo"}})

	engA, _ := NewEngine(devA, enc)
	engB, _ := NewEngine(devB, enc)
	if _, err := engA.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := engB.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	snapB, err := devB.Snapshot(ctx, false)
	if err != nil || len(snapB.Tasks) != 1 || snapB.Tasks[0].Title != "Encrypted Task" {
		t.Fatalf("encrypted sync failed: %+v (%v)", snapB, err)
	}
}

func TestWebDAVAdapterWithMockServer(t *testing.T) {
	ctx := context.Background()
	var mu gosync.Mutex
	files := make(map[string][]byte)
	dirs := map[string]bool{"/dav": true}
	var sawMKCOL, sawPROPFIND bool

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, pass, ok := r.BasicAuth()
		if !ok || user != "alice" || pass != "s3cret" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		switch r.Method {
		case "PROPFIND":
			sawPROPFIND = true
			if dirs[r.URL.Path] {
				w.WriteHeader(http.StatusMultiStatus)
				return
			}
			w.WriteHeader(http.StatusNotFound)
		case "MKCOL":
			sawMKCOL = true
			dirs[r.URL.Path] = true
			w.WriteHeader(http.StatusCreated)
		case http.MethodPut:
			body, _ := io.ReadAll(r.Body)
			files[r.URL.Path] = body
			w.WriteHeader(http.StatusCreated)
		case http.MethodGet:
			data, ok := files[r.URL.Path]
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(data)
		case http.MethodDelete:
			delete(files, r.URL.Path)
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer srv.Close()

	adapter, err := NewWebDAVAdapter(WebDAVOptions{
		BaseURL:  srv.URL + "/dav",
		Username: "alice",
		Password: "s3cret",
		Client:   srv.Client(),
	})
	if err != nil {
		t.Fatal(err)
	}

	devA := openDeviceStore(t, "dav-a")
	devB := openDeviceStore(t, "dav-b")
	pCh, _ := devA.SaveProject(ctx, 0, workspace.ProjectInput{Name: "WebDAV Proj", Color: "amber"})
	_, _ = devA.CreateTasks(ctx, workspace.TaskBatch{Titles: []string{"WebDAV Task"}, TaskFields: workspace.TaskFields{ProjectID: pCh.Projects[0].ID, Status: "doing"}})

	engA, _ := NewEngine(devA, adapter)
	engB, _ := NewEngine(devB, adapter)
	if _, err := engA.Sync(ctx); err != nil {
		t.Fatalf("webdav sync A: %v", err)
	}
	if _, err := engB.Sync(ctx); err != nil {
		t.Fatalf("webdav sync B: %v", err)
	}
	if !sawPROPFIND || !sawMKCOL {
		t.Fatalf("expected PROPFIND and MKCOL calls, got propfind=%v mkcol=%v", sawPROPFIND, sawMKCOL)
	}
	snapB, err := devB.Snapshot(ctx, false)
	if err != nil || len(snapB.Tasks) != 1 || snapB.Tasks[0].Title != "WebDAV Task" {
		t.Fatalf("webdav synced state mismatch: %+v (%v)", snapB, err)
	}
	if err := adapter.DeleteFile(ctx, "manifest.json"); err != nil {
		t.Fatalf("webdav delete: %v", err)
	}
}

func TestS3AdapterSigV4WithMockServer(t *testing.T) {
	ctx := context.Background()
	var mu gosync.Mutex
	objects := make(map[string][]byte)
	var sawSigV4 bool

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth := r.Header.Get("Authorization")
		if !strings.HasPrefix(auth, "AWS4-HMAC-SHA256 Credential=AKIAWEAVE/") ||
			r.Header.Get("X-Amz-Date") == "" || r.Header.Get("X-Amz-Content-Sha256") == "" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		sawSigV4 = true
		mu.Lock()
		defer mu.Unlock()
		switch r.Method {
		case http.MethodPut:
			body, _ := io.ReadAll(r.Body)
			sum := sha256.Sum256(body)
			if r.Header.Get("X-Amz-Content-Sha256") != hex.EncodeToString(sum[:]) {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			objects[r.URL.Path] = body
			w.WriteHeader(http.StatusOK)
		case http.MethodGet:
			data, ok := objects[r.URL.Path]
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(data)
		case http.MethodDelete:
			delete(objects, r.URL.Path)
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer srv.Close()

	adapter, err := NewS3Adapter(S3Options{
		Endpoint:     srv.URL,
		Region:       "us-west-2",
		Bucket:       "weave-bucket",
		Prefix:       "vault",
		AccessKey:    "AKIAWEAVE",
		SecretKey:    "super-secret-key",
		UsePathStyle: true,
		Client:       srv.Client(),
	})
	if err != nil {
		t.Fatal(err)
	}

	devA := openDeviceStore(t, "s3-a")
	devB := openDeviceStore(t, "s3-b")
	pCh, _ := devA.SaveProject(ctx, 0, workspace.ProjectInput{Name: "S3 Proj", Color: "green"})
	_, _ = devA.CreateTasks(ctx, workspace.TaskBatch{Titles: []string{"S3 Task"}, TaskFields: workspace.TaskFields{ProjectID: pCh.Projects[0].ID, Status: "review"}})

	engA, _ := NewEngine(devA, adapter)
	engB, _ := NewEngine(devB, adapter)
	if _, err := engA.Sync(ctx); err != nil {
		t.Fatalf("s3 sync A: %v", err)
	}
	if _, err := engB.Sync(ctx); err != nil {
		t.Fatalf("s3 sync B: %v", err)
	}
	if !sawSigV4 {
		t.Fatal("expected AWS SigV4 signed requests")
	}
	snapB, err := devB.Snapshot(ctx, false)
	if err != nil || len(snapB.Tasks) != 1 || snapB.Tasks[0].Title != "S3 Task" {
		t.Fatalf("s3 synced state mismatch: %+v (%v)", snapB, err)
	}
	if err := adapter.DeleteFile(ctx, "manifest.json"); err != nil {
		t.Fatalf("s3 delete: %v", err)
	}
}

func TestGitFriendlyJSONLDeterministicDiffAndRoundTrip(t *testing.T) {
	ctx := context.Background()
	src := openDeviceStore(t, "jsonl-src")
	pCh, _ := src.SaveProject(ctx, 0, workspace.ProjectInput{Name: "Git Sync", Color: "slate"})
	p := pCh.Projects[0]
	tCh, err := src.CreateTasks(ctx, workspace.TaskBatch{
		Titles:     []string{"Task One", "Task Two", "Task Three"},
		TaskFields: workspace.TaskFields{ProjectID: p.ID, Status: "todo", Tags: []string{"git"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	// Make Task Three a child of Task One, and Task Two depend on Task One.
	if _, err := src.MoveTopic(ctx, tCh.Tasks[2].ID, workspace.TopicMove{
		ProjectID: p.ID, Placement: workspace.Placement{ParentID: tCh.Tasks[0].ID}, Version: tCh.Tasks[2].Version,
	}); err != nil {
		t.Fatal(err)
	}
	t2, _ := src.Task(ctx, tCh.Tasks[1].ID)
	if _, err := src.EditTask(ctx, t2.ID, workspace.TaskEdit{
		Title: t2.Title, Version: t2.Version,
		TaskFields: workspace.TaskFields{ProjectID: p.ID, Status: "doing", DependsOn: []int64{tCh.Tasks[0].ID}},
	}); err != nil {
		t.Fatal(err)
	}

	dir := filepath.Join(t.TempDir(), "git-jsonl")
	exp1, err := ExportJSONL(ctx, src, dir)
	if err != nil {
		t.Fatal(err)
	}
	exp2, err := ExportJSONL(ctx, src, dir)
	if err != nil {
		t.Fatal(err)
	}
	if exp1.ProjectsJSONL != exp2.ProjectsJSONL || exp1.TasksJSONL != exp2.TasksJSONL || exp1.DependenciesJSONL != exp2.DependenciesJSONL {
		t.Fatal("JSONL export is not deterministic across repeated runs")
	}

	// Edit ONLY 1 task -> verify ONLY 1 line changes in tasks.jsonl!
	t1, _ := src.Task(ctx, tCh.Tasks[0].ID)
	if _, err := src.RenameTopic(ctx, t1.ID, workspace.TitleEdit{Title: "Task One Updated", Version: t1.Version}); err != nil {
		t.Fatal(err)
	}
	exp3, err := ExportJSONL(ctx, src, dir)
	if err != nil {
		t.Fatal(err)
	}
	linesBefore := strings.Split(strings.TrimSpace(exp1.TasksJSONL), "\n")
	linesAfter := strings.Split(strings.TrimSpace(exp3.TasksJSONL), "\n")
	if len(linesBefore) != 3 || len(linesAfter) != 3 {
		t.Fatalf("expected 3 JSONL task lines, got %d/%d", len(linesBefore), len(linesAfter))
	}
	diffLines := 0
	for i := range linesBefore {
		if linesBefore[i] != linesAfter[i] {
			diffLines++
		}
	}
	if diffLines != 1 {
		t.Fatalf("expected exactly 1 changed JSONL line for 1 task edit, got %d", diffLines)
	}

	// Import directory back into a brand new store -> lossless round-trip!
	dest := openDeviceStore(t, "jsonl-dest")
	imp, err := ImportJSONL(ctx, dest, JSONLImportInput{Directory: dir})
	if err != nil || imp.Projects != 1 || imp.Tasks != 3 || imp.Dependencies != 1 {
		t.Fatalf("JSONL import result: %+v (%v)", imp, err)
	}
	snap, err := dest.Snapshot(ctx, true)
	if err != nil || len(snap.Tasks) != 3 {
		t.Fatalf("imported snapshot: %+v (%v)", snap, err)
	}
	byTitle := map[string]workspace.Task{}
	for _, tk := range snap.Tasks {
		byTitle[tk.Title] = tk
	}
	if byTitle["Task Three"].ParentID != byTitle["Task One Updated"].ID {
		t.Fatalf("JSONL import lost parent relationship: %+v", byTitle)
	}
	if !slices.Equal(byTitle["Task Two"].DependsOn, []int64{byTitle["Task One Updated"].ID}) {
		t.Fatalf("JSONL import lost dependency: %+v", byTitle["Task Two"].DependsOn)
	}
}
