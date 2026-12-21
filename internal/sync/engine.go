package sync

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strconv"
	"sync"
	"time"

	"parallel/internal/workspace"
)

const (
	manifestPath     = "manifest.json"
	opsDir           = "ops"
	blobsDir         = "blobs"
	manifestVersion  = 1
	maxBlobWorkers   = 6
	gzipMinBytes     = 512
)

var gzipWriterPool = sync.Pool{
	New: func() any {
		w, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
		return w
	},
}

func compressOpLogIfBeneficial(data []byte) []byte {
	if len(data) < gzipMinBytes {
		return data
	}
	var buf bytes.Buffer
	buf.Grow(len(data) / 4)
	w := gzipWriterPool.Get().(*gzip.Writer)
	w.Reset(&buf)
	_, werr := w.Write(data)
	cerr := w.Close()
	w.Reset(io.Discard)
	gzipWriterPool.Put(w)
	if werr != nil || cerr != nil || buf.Len() >= len(data) {
		return data
	}
	return buf.Bytes()
}

func maybeGunzip(data []byte) ([]byte, error) {
	if len(data) < 2 || data[0] != 0x1f || data[1] != 0x8b {
		return data, nil
	}
	gr, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	defer gr.Close()
	return readBounded(gr, maxSyncReadBytes, "gzip oplog")
}

type remoteManifest struct {
	Version   int         `json:"version"`
	Peers     []string    `json:"peers"`
	VClock    VectorClock `json:"vclock"`
	Blobs     []string    `json:"blobs,omitempty"`
	UpdatedAt string      `json:"updatedAt"`
}

// SyncResult reports metrics from a completed sync run.
type SyncResult struct {
	PushedOps         int    `json:"pushedOps"`
	PulledOps         int    `json:"pulledOps"`
	AppliedProjects   int    `json:"appliedProjects"`
	AppliedTasks      int    `json:"appliedTasks"`
	DeletedTasks      int    `json:"deletedTasks"`
	ResolvedConflicts int    `json:"resolvedConflicts"`
	CyclesPrevented   int    `json:"cyclesPrevented"`
	UploadedBlobs     int    `json:"uploadedBlobs"`
	DownloadedBlobs   int    `json:"downloadedBlobs"`
	Revision          int64  `json:"revision"`
	SyncedAt          string `json:"syncedAt"`
}

// Status describes the current local-first sync configuration and health.
type Status struct {
	Configured    bool          `json:"configured"`
	Enabled       bool          `json:"enabled"`
	ClientID      string        `json:"clientId"`
	Provider      string        `json:"provider,omitempty"`
	Encrypted     bool          `json:"encrypted"`
	Config        *PublicConfig `json:"config,omitempty"`
	VClock        VectorClock   `json:"vclock"`
	PendingOps    int64         `json:"pendingOps"`
	TotalOps      int64         `json:"totalOps"`
	LastSyncAt    string        `json:"lastSyncAt,omitempty"`
	LastSyncError string        `json:"lastSyncError,omitempty"`
	LastResult    *SyncResult   `json:"lastResult,omitempty"`
}

// Engine executes serverless local-first Op-Log synchronization between a
// workspace.Store and any FileAdapter (never touching or syncing the live .db).
type Engine struct {
	store   *workspace.Store
	adapter FileAdapter
}

// NewEngine creates a sync Engine bound to store and adapter.
func NewEngine(store *workspace.Store, adapter FileAdapter) (*Engine, error) {
	if store == nil {
		return nil, errors.New("workspace store is required")
	}
	if adapter == nil {
		return nil, errors.New("FileAdapter is required")
	}
	return &Engine{store: store, adapter: adapter}, nil
}

// Sync performs one full bidirectional Op-Log + SHA-256 blob sync cycle.
func (e *Engine) Sync(ctx context.Context) (SyncResult, error) {
	res, _, err := e.syncInternal(ctx, nil, false)
	return res, err
}

// SyncAndStatus runs Sync and returns the updated Status built directly from
// in-memory results without issuing redundant post-sync status queries.
func (e *Engine) SyncAndStatus(ctx context.Context, cfg *Config) (SyncResult, Status, error) {
	return e.syncInternal(ctx, cfg, true)
}

func runBounded[T any](ctx context.Context, items []T, maxWorkers int, fn func(context.Context, int, T) error) error {
	if len(items) == 0 {
		return nil
	}
	if len(items) == 1 || maxWorkers <= 1 {
		for i, item := range items {
			if err := fn(ctx, i, item); err != nil {
				return err
			}
		}
		return nil
	}
	workers := min(maxWorkers, len(items))
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	jobs := make(chan int, len(items))
	for i := range items {
		jobs <- i
	}
	close(jobs)

	var (
		wg       sync.WaitGroup
		errOnce  sync.Once
		firstErr error
	)
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				if runCtx.Err() != nil {
					return
				}
				if err := fn(runCtx, idx, items[idx]); err != nil {
					errOnce.Do(func() {
						firstErr = err
						cancel()
					})
					return
				}
			}
		}()
	}
	wg.Wait()
	return firstErr
}

func (e *Engine) syncInternal(ctx context.Context, cfg *Config, buildStatus bool) (SyncResult, Status, error) {
	// 1. Ensure existing local workspace rows are represented in op_log.
	if err := e.store.BootstrapOpLog(ctx); err != nil {
		return SyncResult{}, Status{}, err
	}
	clientID, err := e.store.EnsureClientID(ctx)
	if err != nil {
		return SyncResult{}, Status{}, err
	}

	// 2. Ensure remote directories exist (cached per session on WebDAVAdapter).
	if err := e.adapter.EnsureDir(ctx, opsDir); err != nil {
		return SyncResult{}, Status{}, err
	}
	if err := e.adapter.EnsureDir(ctx, blobsDir); err != nil {
		return SyncResult{}, Status{}, err
	}

	// 3. Load remote manifest (or initialize empty if first sync).
	manifest, manifestExisted, err := e.readManifest(ctx)
	if err != nil {
		return SyncResult{}, Status{}, err
	}
	knownBlobs := make(map[string]bool, len(manifest.Blobs))
	for _, h := range manifest.Blobs {
		knownBlobs[h] = true
	}

	// 4. Inspect image metadata ONLY (zero BLOB reads for already-uploaded hashes),
	// then upload missing deduplicated SHA-256 blobs concurrently.
	var result SyncResult
	localRefs, err := e.store.ListTaskImageRefs(ctx)
	if err != nil {
		return SyncResult{}, Status{}, err
	}
	localRefByHash := make(map[string]workspace.ImageRef, len(localRefs))
	var missingUploads []workspace.ImageRef
	for _, ref := range localRefs {
		if ref.SHA256 == "" {
			raw, rerr := e.store.ReadTaskImageBlob(ctx, ref.ID)
			if rerr != nil {
				return SyncResult{}, Status{}, rerr
			}
			ref.SHA256 = raw.SHA256
		}
		if _, seen := localRefByHash[ref.SHA256]; !seen {
			localRefByHash[ref.SHA256] = ref
		}
		if !knownBlobs[ref.SHA256] {
			knownBlobs[ref.SHA256] = true
			missingUploads = append(missingUploads, ref)
		}
	}
	if err := runBounded(ctx, missingUploads, maxBlobWorkers, func(wctx context.Context, _ int, ref workspace.ImageRef) error {
		raw, rerr := e.store.ReadTaskImageBlob(wctx, ref.ID)
		if rerr != nil {
			return fmt.Errorf("read image blob %s: %w", ref.SHA256[:min(12, len(ref.SHA256))], rerr)
		}
		blobPath := blobsDir + "/" + ref.SHA256
		if werr := e.adapter.WriteFile(wctx, blobPath, raw.Original); werr != nil {
			return fmt.Errorf("upload image blob %s: %w", ref.SHA256[:min(12, len(ref.SHA256))], werr)
		}
		return nil
	}); err != nil {
		return SyncResult{}, Status{}, err
	}
	result.UploadedBlobs = len(missingUploads)

	// 5. Read local op_log entries and push this peer's own op log only when changed
	// (or not yet registered in the remote manifest).
	localEntries, err := e.store.ListOpLog(ctx, 0, 0)
	if err != nil {
		return SyncResult{}, Status{}, err
	}
	syncedSeq := int64(0)
	if rawSeq, ok, err := e.store.GetSyncState(ctx, "synced_seq"); err == nil && ok {
		if parsed, parseErr := strconv.ParseInt(rawSeq, 10, 64); parseErr == nil {
			syncedSeq = parsed
		}
	}

	allOps := make([]OpRecord, 0, len(localEntries))
	ownOps := make([]OpRecord, 0, len(localEntries))
	localSeenOpIDs := make(map[string]bool, len(localEntries))
	var maxLocalSeq int64
	for _, entry := range localEntries {
		if entry.Seq > maxLocalSeq {
			maxLocalSeq = entry.Seq
		}
		rec, err := entryToOpRecord(entry)
		if err != nil {
			continue
		}
		allOps = append(allOps, rec)
		localSeenOpIDs[rec.OpID] = true
		if entry.ClientID == clientID {
			ownOps = append(ownOps, rec)
			if entry.Seq > syncedSeq {
				result.PushedOps++
			}
		}
	}
	hasLocalPeerInManifest := slices.Contains(manifest.Peers, clientID)
	ownChanged := result.PushedOps > 0 || !hasLocalPeerInManifest
	if ownChanged {
		ownData, err := encodeOpLogJSONL(ownOps)
		if err != nil {
			return SyncResult{}, Status{}, err
		}
		ownWire := compressOpLogIfBeneficial(ownData)
		if err := e.adapter.WriteFile(ctx, opsDir+"/"+clientID+".jsonl", ownWire); err != nil {
			return SyncResult{}, Status{}, fmt.Errorf("write peer oplog: %w", err)
		}
	}

	// 6. Pull op logs from all other remote peers concurrently, then fold deterministically.
	var otherPeers []string
	for _, peerID := range manifest.Peers {
		if peerID != "" && peerID != clientID {
			otherPeers = append(otherPeers, peerID)
		}
	}
	peerPayloads := make([][]byte, len(otherPeers))
	if err := runBounded(ctx, otherPeers, maxBlobWorkers, func(wctx context.Context, i int, peerID string) error {
		peerData, rerr := e.adapter.ReadFile(wctx, opsDir+"/"+peerID+".jsonl")
		if errors.Is(rerr, ErrNotFound) {
			return nil
		}
		if rerr != nil {
			return fmt.Errorf("read peer %s oplog: %w", peerID, rerr)
		}
		peerPayloads[i] = peerData
		return nil
	}); err != nil {
		return SyncResult{}, Status{}, err
	}
	var remoteNewEntries []workspace.OpLogEntry
	for i, peerID := range otherPeers {
		if len(peerPayloads[i]) == 0 {
			continue
		}
		peerOps, err := decodeOpLogJSONL(peerPayloads[i])
		if err != nil {
			return SyncResult{}, Status{}, fmt.Errorf("parse peer %s oplog: %w", peerID, err)
		}
		for _, rec := range peerOps {
			allOps = append(allOps, rec)
			if !localSeenOpIDs[rec.OpID] {
				localSeenOpIDs[rec.OpID] = true
				result.PulledOps++
				remoteNewEntries = append(remoteNewEntries, opRecordToEntry(rec))
			}
		}
	}

	// 7. Deterministically resolve conflicts (VectorClock + LWW + Delete-Wins) & cycle-free tree.
	resolved := ResolveWorkspaceOps(allOps, clientID)
	result.ResolvedConflicts = resolved.ResolvedConflicts
	result.CyclesPrevented = resolved.CyclesPrevented

	// 8. Fetch & SHA-256 verify any referenced remote image blobs not yet stored locally.
	// When no remote ops arrived, all local tasks already hold their local images in SQLite.
	if result.PulledOps > 0 {
		neededRemoteSet := make(map[string]bool)
		var neededRemote []string
		for i := range resolved.Tasks {
			st := &resolved.Tasks[i]
			if st.Deleted {
				continue
			}
			for _, ref := range resolved.TaskImagesByUID[st.UID] {
				if ref.SHA256 == "" {
					continue
				}
				if _, ok := localRefByHash[ref.SHA256]; ok {
					continue
				}
				if !neededRemoteSet[ref.SHA256] {
					neededRemoteSet[ref.SHA256] = true
					neededRemote = append(neededRemote, ref.SHA256)
				}
			}
		}
		downloadedSlices := make([][]byte, len(neededRemote))
		if err := runBounded(ctx, neededRemote, maxBlobWorkers, func(wctx context.Context, i int, hash string) error {
			fetched, rerr := e.adapter.ReadFile(wctx, blobsDir+"/"+hash)
			if rerr != nil {
				return fmt.Errorf("download image blob %s: %w", hash, rerr)
			}
			actual := sha256.Sum256(fetched)
			if hex.EncodeToString(actual[:]) != hash {
				return fmt.Errorf("image blob %s failed SHA-256 integrity verification", hash)
			}
			downloadedSlices[i] = fetched
			return nil
		}); err != nil {
			return SyncResult{}, Status{}, err
		}
		downloadedCache := make(map[string][]byte, len(neededRemote))
		for i, hash := range neededRemote {
			downloadedCache[hash] = downloadedSlices[i]
		}
		localBlobCache := make(map[string][]byte)
		for i := range resolved.Tasks {
			st := &resolved.Tasks[i]
			if st.Deleted {
				continue
			}
			refs := resolved.TaskImagesByUID[st.UID]
			if len(refs) == 0 {
				continue
			}
			for _, ref := range refs {
				if ref.SHA256 == "" {
					continue
				}
				data, ok := downloadedCache[ref.SHA256]
				if !ok {
					if cached, cok := localBlobCache[ref.SHA256]; cok {
						data = cached
					} else if lref, lok := localRefByHash[ref.SHA256]; lok {
						raw, rerr := e.store.ReadTaskImageBlob(ctx, lref.ID)
						if rerr != nil {
							return SyncResult{}, Status{}, rerr
						}
						data = raw.Original
						localBlobCache[ref.SHA256] = data
					}
				}
				st.Images = append(st.Images, workspace.SyncedImageBlob{
					Name:   ref.Name,
					Mime:   ref.Mime,
					SHA256: ref.SHA256,
					Data:   data,
				})
			}
		}
	}

	// 9. Atomically apply converged workspace state into SQLite.
	applyRes, err := e.store.ApplySyncedState(ctx, workspace.SyncApplyPayload{
		Projects:  resolved.Projects,
		Tasks:     resolved.Tasks,
		RemoteOps: remoteNewEntries,
		MergedVC:  map[string]uint64(resolved.MergedClock),
		SyncedSeq: maxLocalSeq,
	})
	if err != nil {
		return SyncResult{}, Status{}, err
	}
	result.AppliedProjects = applyRes.AppliedProjects
	result.AppliedTasks = applyRes.AppliedTasks
	result.DeletedTasks = applyRes.DeletedTasks
	result.DownloadedBlobs = applyRes.DownloadedBlobs
	result.Revision = applyRes.Revision
	result.SyncedAt = time.Now().UTC().Format(time.RFC3339)

	// 10. Update remote manifest only when peers, blobs, or local ops changed;
	// re-read and union right before writing to prevent concurrent-peer RMW drops.
	nextVC := manifest.VClock.Merge(resolved.MergedClock).Prune(clientID)
	needManifestWrite := !manifestExisted || result.UploadedBlobs > 0 || ownChanged ||
		manifest.VClock.Compare(nextVC) != ClockEqual
	if needManifestWrite {
		peerSet := make(map[string]bool, len(manifest.Peers)+1)
		for _, p := range manifest.Peers {
			if p != "" {
				peerSet[p] = true
			}
		}
		peerSet[clientID] = true
		mergedVC := nextVC
		if manifestExisted {
			if latest, exists, rerr := e.readManifest(ctx); rerr == nil && exists {
				for _, p := range latest.Peers {
					if p != "" {
						peerSet[p] = true
					}
				}
				for _, h := range latest.Blobs {
					knownBlobs[h] = true
				}
				mergedVC = mergedVC.Merge(latest.VClock).Prune(clientID)
			}
		}
		peers := make([]string, 0, len(peerSet))
		for p := range peerSet {
			peers = append(peers, p)
		}
		slices.Sort(peers)

		blobs := make([]string, 0, len(knownBlobs))
		for h := range knownBlobs {
			blobs = append(blobs, h)
		}
		slices.Sort(blobs)

		nextManifest := remoteManifest{
			Version:   manifestVersion,
			Peers:     peers,
			VClock:    mergedVC,
			Blobs:     blobs,
			UpdatedAt: result.SyncedAt,
		}
		if err := e.writeManifest(ctx, nextManifest); err != nil {
			return SyncResult{}, Status{}, fmt.Errorf("write manifest: %w", err)
		}
	}

	// 11. Persist sync metadata in a single batched transaction.
	syncEntries := map[string]string{
		"last_sync_at":    result.SyncedAt,
		"last_sync_error": "",
	}
	if rawRes, err := json.Marshal(result); err == nil {
		syncEntries["last_sync_result"] = string(rawRes)
	}
	_ = e.store.SetSyncStates(ctx, syncEntries)

	var st Status
	if buildStatus {
		resCopy := result
		st = Status{
			ClientID:   clientID,
			VClock:     resolved.MergedClock,
			PendingOps: 0,
			TotalOps:   int64(len(localEntries) + len(remoteNewEntries)),
			LastSyncAt: result.SyncedAt,
			LastResult: &resCopy,
		}
		if cfg != nil {
			pub := cfg.Public()
			st.Configured = true
			st.Enabled = cfg.Enabled
			st.Provider = cfg.Provider
			st.Encrypted = cfg.Encrypted
			st.Config = &pub
		}
	}
	return result, st, nil
}

func (e *Engine) readManifest(ctx context.Context) (remoteManifest, bool, error) {
	raw, err := e.adapter.ReadFile(ctx, manifestPath)
	if errors.Is(err, ErrNotFound) {
		return remoteManifest{Version: manifestVersion, VClock: make(VectorClock)}, false, nil
	}
	if err != nil {
		return remoteManifest{}, false, err
	}
	var m remoteManifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return remoteManifest{}, false, fmt.Errorf("parse remote manifest: %w", err)
	}
	if m.VClock == nil {
		m.VClock = make(VectorClock)
	}
	return m, true, nil
}

func (e *Engine) writeManifest(ctx context.Context, m remoteManifest) error {
	raw, err := json.Marshal(m)
	if err != nil {
		return err
	}
	raw = append(raw, '\n')
	return e.adapter.WriteFile(ctx, manifestPath, raw)
}

func entryToOpRecord(e workspace.OpLogEntry) (OpRecord, error) {
	vc, err := ParseVectorClock(e.VClock)
	if err != nil {
		vc = make(VectorClock)
	}
	return OpRecord{
		OpID:       e.OpID,
		ClientID:   e.ClientID,
		EntityType: e.EntityType,
		EntityID:   e.EntityID,
		Action:     e.Action,
		Payload:    json.RawMessage(e.Payload),
		VClock:     vc,
		CreatedAt:  e.CreatedAt,
	}, nil
}

func opRecordToEntry(r OpRecord) workspace.OpLogEntry {
	return workspace.OpLogEntry{
		OpID:       r.OpID,
		ClientID:   r.ClientID,
		EntityType: r.EntityType,
		EntityID:   r.EntityID,
		Action:     r.Action,
		Payload:    string(r.Payload),
		VClock:     r.VClock.Encode(),
		CreatedAt:  r.CreatedAt,
	}
}

func encodeOpLogJSONL(ops []OpRecord) ([]byte, error) {
	var buf bytes.Buffer
	buf.Grow(len(ops) * 220)
	enc := json.NewEncoder(&buf)
	for _, op := range ops {
		if err := enc.Encode(op); err != nil {
			return nil, err
		}
	}
	return buf.Bytes(), nil
}

func decodeOpLogJSONL(data []byte) ([]OpRecord, error) {
	plain, err := maybeGunzip(data)
	if err != nil {
		return nil, err
	}
	var ops []OpRecord
	scanner := bufio.NewScanner(bytes.NewReader(plain))
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var op OpRecord
		if err := json.Unmarshal(line, &op); err != nil {
			return nil, err
		}
		if op.VClock == nil {
			op.VClock = make(VectorClock)
		}
		ops = append(ops, op)
	}
	return ops, scanner.Err()
}

// ReadStatus computes the current sync Status from store and optional config.
func ReadStatus(ctx context.Context, store *workspace.Store, cfg *Config) (Status, error) {
	clientID, err := store.EnsureClientID(ctx)
	if err != nil {
		return Status{}, err
	}
	vc := make(VectorClock)
	if rawVC, ok, err := store.GetSyncState(ctx, "vclock"); err == nil && ok {
		if parsed, err := ParseVectorClock(rawVC); err == nil {
			vc = parsed
		}
	}
	totalOps, _, err := store.CountOpLog(ctx)
	if err != nil {
		return Status{}, err
	}
	var syncedSeq int64
	if rawSeq, ok, err := store.GetSyncState(ctx, "synced_seq"); err == nil && ok {
		if parsed, err := strconv.ParseInt(rawSeq, 10, 64); err == nil {
			syncedSeq = parsed
		}
	}
	pendingOps, err := store.CountPendingLocalOps(ctx, clientID, syncedSeq)
	if err != nil {
		return Status{}, err
	}
	lastSyncAt, _, _ := store.GetSyncState(ctx, "last_sync_at")
	lastSyncErr, _, _ := store.GetSyncState(ctx, "last_sync_error")
	var lastResult *SyncResult
	if rawRes, ok, err := store.GetSyncState(ctx, "last_sync_result"); err == nil && ok && rawRes != "" {
		var r SyncResult
		if json.Unmarshal([]byte(rawRes), &r) == nil {
			lastResult = &r
		}
	}
	st := Status{
		ClientID:      clientID,
		VClock:        vc,
		PendingOps:    pendingOps,
		TotalOps:      totalOps,
		LastSyncAt:    lastSyncAt,
		LastSyncError: lastSyncErr,
		LastResult:    lastResult,
	}
	if cfg != nil {
		pub := cfg.Public()
		st.Configured = true
		st.Enabled = cfg.Enabled
		st.Provider = cfg.Provider
		st.Encrypted = cfg.Encrypted
		st.Config = &pub
	}
	return st, nil
}
