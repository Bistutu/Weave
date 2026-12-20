package sync

import (
	"bytes"
	"context"
	"fmt"
	"math"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	gosync "sync"
	"sync/atomic"
	"testing"

	"parallel/internal/workspace"
)

func TestTopologicalCausalSortMatchesKahnReferenceAndOverflowGuard(t *testing.T) {
	rng := rand.New(rand.NewSource(42))
	peers := []string{"pA", "pB", "pC", "pD", "pE"}

	// Random DAGs + concurrent ties + pruned clocks.
	for trial := 0; trial < 20; trial++ {
		n := 40 + rng.Intn(80)
		ops := make([]OpRecord, n)
		clock := make(VectorClock)
		for i := 0; i < n; i++ {
			p := peers[rng.Intn(len(peers))]
			var vc VectorClock
			if rng.Intn(4) == 0 && i > 0 {
				// Concurrent branch from an earlier snapshot.
				vc = ops[rng.Intn(i)].VClock.Clone()
			} else {
				vc = clock.Clone()
			}
			vc.Increment(p)
			if trial%3 == 0 && len(vc) > 3 {
				// Simulate previously pruned clocks.
				delete(vc, peers[rng.Intn(len(peers))])
			}
			clock = clock.Merge(vc)
			ops[i] = OpRecord{
				OpID:      fmt.Sprintf("%s:%d", p, i),
				ClientID:  p,
				VClock:    vc,
				CreatedAt: fmt.Sprintf("2026-12-20T00:00:%02dZ", rng.Intn(5)),
			}
		}
		rng.Shuffle(len(ops), func(i, j int) { ops[i], ops[j] = ops[j], ops[i] })

		fast := topologicalCausalSort(ops)
		ref := topologicalCausalSortKahn(ops)
		if len(fast) != len(ref) {
			t.Fatalf("trial %d len mismatch: %d vs %d", trial, len(fast), len(ref))
		}
		for i := range fast {
			if fast[i].OpID != ref[i].OpID {
				t.Fatalf("trial %d mismatch at %d: fast=%s ref=%s", trial, i, fast[i].OpID, ref[i].OpID)
			}
		}
	}

	// uint64 overflow guard falls back safely to Kahn reference.
	overflowOps := []OpRecord{
		{OpID: "b:1", ClientID: "b", VClock: VectorClock{"a": math.MaxUint64, "b": 10}, CreatedAt: "2026-12-20T00:00:01Z"},
		{OpID: "a:1", ClientID: "a", VClock: VectorClock{"a": math.MaxUint64, "b": 5}, CreatedAt: "2026-12-20T00:00:02Z"},
	}
	fast := topologicalCausalSort(overflowOps)
	ref := topologicalCausalSortKahn(overflowOps)
	if fast[0].OpID != ref[0].OpID || fast[1].OpID != ref[1].OpID {
		t.Fatalf("overflow fallback mismatch: fast=%+v ref=%+v", fast, ref)
	}
	if fast[0].OpID != "a:1" {
		t.Fatalf("expected causal predecessor a:1 before b:1 despite uint64 overflow, got %s", fast[0].OpID)
	}
}

func TestEncryptedAdapterWVENC1FallbackAndBoundedCache(t *testing.T) {
	ctx := context.Background()
	raw, err := NewLocalDirAdapter(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	enc, err := NewEncryptedAdapterWithIterations(raw, "pass-v2-compat", 10_000)
	if err != nil {
		t.Fatal(err)
	}
	// Write a legacy WVENC1 file and confirm ReadFile decrypts it.
	legacyPlain := []byte("legacy-wvenc1-payload")
	if err := enc.writeLegacyV1ForTest(ctx, "ops/legacy.jsonl", legacyPlain); err != nil {
		t.Fatal(err)
	}
	disk, _ := raw.ReadFile(ctx, "ops/legacy.jsonl")
	if !bytes.HasPrefix(disk, []byte(encryptedMagic)) {
		t.Fatalf("expected WVENC1 magic on legacy payload")
	}
	got, err := enc.ReadFile(ctx, "ops/legacy.jsonl")
	if err != nil || !bytes.Equal(got, legacyPlain) {
		t.Fatalf("WVENC1 fallback decrypt failed: %q (%v)", got, err)
	}

	// Verify WVENC2 reuses a single vaultSalt across files while producing unique ciphertexts.
	p1 := []byte("file-one-payload")
	if err := enc.WriteFile(ctx, "ops/f1.jsonl", p1); err != nil {
		t.Fatal(err)
	}
	if err := enc.WriteFile(ctx, "ops/f2.jsonl", p1); err != nil {
		t.Fatal(err)
	}
	c1, _ := raw.ReadFile(ctx, "ops/f1.jsonl")
	c2, _ := raw.ReadFile(ctx, "ops/f2.jsonl")
	if !bytes.HasPrefix(c1, []byte(encryptedMagicV2)) || !bytes.HasPrefix(c2, []byte(encryptedMagicV2)) {
		t.Fatal("expected WVENC2 magic")
	}
	if bytes.Equal(c1, c2) {
		t.Fatal("expected distinct fileSalt/nonce ciphertexts")
	}
	// Same vaultSalt bytes [10:26] across writes -> 1 PBKDF2 derivation.
	if !bytes.Equal(c1[10:26], c2[10:26]) {
		t.Fatal("expected shared vaultSalt within EncryptedAdapter session")
	}
	if dec1, err := enc.ReadFile(ctx, "ops/f1.jsonl"); err != nil || !bytes.Equal(dec1, p1) {
		t.Fatalf("decrypt f1 failed: %q (%v)", dec1, err)
	}

	// Bounded FIFO cache evicts oldest without wiping entire map.
	cache := newBoundedKeyCache[int](3)
	cache.put(1, []byte{1})
	cache.put(2, []byte{2})
	cache.put(3, []byte{3})
	cache.put(4, []byte{4})
	if _, ok := cache.get(1); ok {
		t.Fatal("expected oldest key 1 evicted")
	}
	if _, ok := cache.get(2); !ok {
		t.Fatal("expected key 2 retained")
	}
	if _, ok := cache.get(4); !ok {
		t.Fatal("expected key 4 retained")
	}
}

func TestOpLogGzipRoundTripAndLegacyUncompressedRead(t *testing.T) {
	ops := make([]OpRecord, 30)
	for i := range ops {
		ops[i] = OpRecord{
			OpID:       fmt.Sprintf("c1:%d", i+1),
			ClientID:   "c1",
			EntityType: "task",
			EntityID:   int64(i + 1),
			Action:     "upsert",
			Payload:    []byte(fmt.Sprintf(`{"uid":"t%d","title":"Compressible repeated task title %d"}`, i, i)),
			VClock:     VectorClock{"c1": uint64(i + 1)},
			CreatedAt:  "2026-12-20T00:00:00Z",
		}
	}
	plain, err := encodeOpLogJSONL(ops)
	if err != nil {
		t.Fatal(err)
	}
	compressed := compressOpLogIfBeneficial(plain)
	if len(compressed) >= len(plain) || compressed[0] != 0x1f || compressed[1] != 0x8b {
		t.Fatalf("expected gzip compression benefit: plain=%d compressed=%d", len(plain), len(compressed))
	}
	for name, payload := range map[string][]byte{"plain": plain, "gzip": compressed} {
		decoded, err := decodeOpLogJSONL(payload)
		if err != nil || len(decoded) != len(ops) || decoded[0].OpID != ops[0].OpID {
			t.Fatalf("%s decode failed: len=%d err=%v", name, len(decoded), err)
		}
	}
}

func TestWebDAVNoOpSyncSkipsRedundantPROPFINDAndUploads(t *testing.T) {
	ctx := context.Background()
	var mu gosync.Mutex
	files := make(map[string][]byte)
	dirs := map[string]bool{"/dav": true}
	var propfinds, puts, gets atomic.Int64

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		switch r.Method {
		case "PROPFIND":
			propfinds.Add(1)
			if dirs[r.URL.Path] {
				w.WriteHeader(http.StatusMultiStatus)
				return
			}
			w.WriteHeader(http.StatusNotFound)
		case "MKCOL":
			dirs[r.URL.Path] = true
			w.WriteHeader(http.StatusCreated)
		case http.MethodPut:
			puts.Add(1)
			var buf bytes.Buffer
			_, _ = buf.ReadFrom(r.Body)
			files[r.URL.Path] = buf.Bytes()
			w.WriteHeader(http.StatusCreated)
		case http.MethodGet:
			gets.Add(1)
			data, ok := files[r.URL.Path]
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(data)
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer srv.Close()

	adapter, err := NewWebDAVAdapter(WebDAVOptions{BaseURL: srv.URL + "/dav", Client: srv.Client()})
	if err != nil {
		t.Fatal(err)
	}
	dev := openDeviceStore(t, filepath.Base(t.TempDir()))
	pCh, _ := dev.SaveProject(ctx, 0, workspace.ProjectInput{Name: "P", Color: "blue"})
	_, _ = dev.CreateTasks(ctx, workspace.TaskBatch{Titles: []string{"T1"}, TaskFields: workspace.TaskFields{ProjectID: pCh.Projects[0].ID, Status: "todo"}})

	eng, _ := NewEngine(dev, adapter)
	if _, err := eng.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	// Reset counters before no-op second sync.
	propfinds.Store(0)
	puts.Store(0)
	gets.Store(0)
	if _, err := eng.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	if propfinds.Load() != 0 || puts.Load() != 0 || gets.Load() != 1 {
		t.Fatalf("no-op sync RTTs: propfind=%d put=%d get=%d, want 0/0/1", propfinds.Load(), puts.Load(), gets.Load())
	}
}
