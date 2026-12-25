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
	manifestPath    = "manifest.json"
	opsDir          = "ops"
	blobsDir        = "blobs"
	manifestVersion = 1
	maxBlobWorkers  = 6
	gzipMinBytes    = 512
	maxPeerSegments = 32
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

type peerLogState struct {
	BaseGen  int64    `json:"baseGen,omitempty"`
	Segments []string `json:"segments,omitempty"`
}

type remoteManifest struct {
	Version   int                     `json:"version"`
	Peers     []string                `json:"peers"`
	PeerLogs  map[string]peerLogState `json:"peerLogs,omitempty"`
	VClock    VectorClock             `json:"vclock"`
	Blobs     []string                `json:"blobs,omitempty"`
	UpdatedAt string                  `json:"updatedAt"`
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

func buildSyncStatus(clientID string, vc VectorClock, totalOps int64, result SyncResult, cfg *Config) Status {
	resCopy := result
	st := Status{
		ClientID:   clientID,
		VClock:     vc,
		PendingOps: 0,
		TotalOps:   totalOps,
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
	return st
}

// tryBuildFastTaskDeltas checks whether all new remote ops form a strictly
// causally-dominating chain of non-structural task upserts with zero images,
// allowing O(K) application without scanning full op_log or tasks tables.
func tryBuildFastTaskDeltas(localVC VectorClock, newOps []OpRecord, clientID string) ([]workspace.SyncedTask, VectorClock, bool) {
	if len(newOps) == 0 || len(localVC) >= MaxVectorClockSize {
		return nil, nil, false
	}
	ordered := topologicalCausalSort(newOps)
	accClock := localVC.Clone()
	byUID := make(map[string]workspace.SyncedTask, len(ordered))
	uidOrder := make([]string, 0, len(ordered))

	for _, rec := range ordered {
		if rec.EntityType != "task" || rec.Action != "upsert" {
			return nil, nil, false
		}
		if accClock.Compare(rec.VClock) != ClockLessThan {
			return nil, nil, false
		}
		var tp taskPayload
		if err := json.Unmarshal(rec.Payload, &tp); err != nil || tp.UID == "" || tp.ProjectUID == "" {
			return nil, nil, false
		}
		if tp.ParentUID == TreeParentDeleted || len(tp.Images) > 0 {
			return nil, nil, false
		}
		accClock = accClock.Merge(rec.VClock)
		if _, seen := byUID[tp.UID]; !seen {
			uidOrder = append(uidOrder, tp.UID)
		}
		byUID[tp.UID] = workspace.SyncedTask{
			UID:                tp.UID,
			ProjectUID:         tp.ProjectUID,
			ParentUID:          tp.ParentUID,
			SortKey:            tp.SortKey,
			Position:           tp.Position,
			Title:              tp.Title,
			Status:             tp.Status,
			Priority:           tp.Priority,
			Markers:            tp.Markers,
			Owner:              tp.Owner,
			Notes:              tp.Notes,
			Link:               tp.Link,
			Links:              tp.Links,
			Tags:               tp.Tags,
			AcceptanceCriteria: tp.AcceptanceCriteria,
			FocusSeconds:       tp.FocusSeconds,
			CreatedAt:          tp.CreatedAt,
			UpdatedAt:          tp.UpdatedAt,
			CompletedAt:        tp.CompletedAt,
			DueAt:              tp.DueAt,
			DeferUntil:         tp.DeferUntil,
			RecurrenceRule:     tp.RecurrenceRule,
			Dependencies:       tp.Dependencies,
		}
	}
	tasks := make([]workspace.SyncedTask, 0, len(uidOrder))
	for _, uid := range uidOrder {
		tasks = append(tasks, byUID[uid])
	}
	return tasks, accClock.Prune(clientID), true
}

func (e *Engine) syncInternal(ctx context.Context, cfg *Config, buildStatus bool) (SyncResult, Status, error) {
	// 1. Ensure existing local workspace rows are represented in op_log (O(1) in steady state).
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

	// 5. Inspect local op counts and cursors via indexed queries (zero full op_log scan!).
	syncedSeq := int64(0)
	if rawSeq, ok, err := e.store.GetSyncState(ctx, "synced_seq"); err == nil && ok {
		if parsed, parseErr := strconv.ParseInt(rawSeq, 10, 64); parseErr == nil {
			syncedSeq = parsed
		}
	}
	localVC := make(VectorClock)
	if rawVC, ok, err := e.store.GetSyncState(ctx, "vclock"); err == nil && ok && rawVC != "" {
		if parsed, perr := ParseVectorClock(rawVC); perr == nil {
			localVC = parsed
		}
	}
	totalLocalOps, maxLocalSeq, pendingOps, err := e.store.SyncLocalOpSummary(ctx, clientID, syncedSeq)
	if err != nil {
		return SyncResult{}, Status{}, err
	}

	hasLocalPeerInManifest := slices.Contains(manifest.Peers, clientID)
	ownLogState := manifest.PeerLogs[clientID]
	// If a legacy peer stripped PeerLogs from manifest.json (BaseGen == 0), force a full
	// base compaction so both legacy and modern peers can read all of our ops.
	ownChanged := pendingOps > 0 || !hasLocalPeerInManifest || ownLogState.BaseGen == 0
	nextOwnLogState := ownLogState
	if ownChanged {
		useDeltaSegment := hasLocalPeerInManifest && ownLogState.BaseGen > 0 && pendingOps > 0 && len(ownLogState.Segments) < maxPeerSegments
		if useDeltaSegment {
			ownNewEntries, err := e.store.ListClientOpLogAfter(ctx, clientID, syncedSeq)
			if err != nil {
				return SyncResult{}, Status{}, err
			}
			if len(ownNewEntries) > 0 {
				ownNewOps := make([]OpRecord, 0, len(ownNewEntries))
				var maxOwnSeq int64
				for _, entry := range ownNewEntries {
					if entry.Seq > maxOwnSeq {
						maxOwnSeq = entry.Seq
					}
					if rec, rerr := entryToOpRecord(entry); rerr == nil {
						ownNewOps = append(ownNewOps, rec)
					}
				}
				result.PushedOps = len(ownNewOps)
				segName := fmt.Sprintf("%s-%d.jsonl", clientID, maxOwnSeq)
				segData, err := encodeOpLogJSONL(ownNewOps)
				if err != nil {
					return SyncResult{}, Status{}, err
				}
				if err := e.adapter.WriteFile(ctx, opsDir+"/"+segName, compressOpLogIfBeneficial(segData)); err != nil {
					return SyncResult{}, Status{}, fmt.Errorf("write peer oplog segment: %w", err)
				}
				segs := slices.Clone(ownLogState.Segments)
				if !slices.Contains(segs, segName) {
					segs = append(segs, segName)
				}
				nextOwnLogState = peerLogState{BaseGen: ownLogState.BaseGen, Segments: segs}
			}
		} else {
			ownAllEntries, err := e.store.ListClientOpLogAfter(ctx, clientID, 0)
			if err != nil {
				return SyncResult{}, Status{}, err
			}
			ownOps := make([]OpRecord, 0, len(ownAllEntries))
			var maxOwnSeq int64
			for _, entry := range ownAllEntries {
				if entry.Seq > maxOwnSeq {
					maxOwnSeq = entry.Seq
				}
				if rec, rerr := entryToOpRecord(entry); rerr == nil {
					ownOps = append(ownOps, rec)
					if entry.Seq > syncedSeq {
						result.PushedOps++
					}
				}
			}
			ownData, err := encodeOpLogJSONL(ownOps)
			if err != nil {
				return SyncResult{}, Status{}, err
			}
			if err := e.adapter.WriteFile(ctx, opsDir+"/"+clientID+".jsonl", compressOpLogIfBeneficial(ownData)); err != nil {
				return SyncResult{}, Status{}, fmt.Errorf("write peer oplog: %w", err)
			}
			nextOwnLogState = peerLogState{BaseGen: max(maxOwnSeq, 1), Segments: nil}
		}
	}

	// 6. Identify ONLY unpulled remote peer base files & incremental segments, then fetch concurrently.
	var otherPeers []string
	for _, peerID := range manifest.Peers {
		if peerID != "" && peerID != clientID {
			otherPeers = append(otherPeers, peerID)
		}
	}
	type pullTarget struct {
		peerID   string
		file     string
		isBase   bool
		hasLog   bool
		baseGen  int64
		segName  string
	}
	var targets []pullTarget
	peerMarkers := make(map[string]string)
	pulledBaseByPeer := make(map[string]bool)
	if len(otherPeers) > 0 {
		pulledSegs, err := e.store.ListSyncStatePrefix(ctx, "pulled_seg:")
		if err != nil {
			return SyncResult{}, Status{}, err
		}
		peerState, err := e.store.ListSyncStatePrefix(ctx, "peer_")
		if err != nil {
			return SyncResult{}, Status{}, err
		}
		for _, peerID := range otherPeers {
			remoteTick := manifest.VClock[peerID]
			pulledTick, _ := strconv.ParseUint(peerState["peer_tick:"+peerID], 10, 64)
			pulledBase, _ := strconv.ParseInt(peerState["peer_base:"+peerID], 10, 64)
			if pLog, hasLog := manifest.PeerLogs[peerID]; hasLog && pLog.BaseGen > 0 {
				if pLog.BaseGen > pulledBase && !(remoteTick > 0 && remoteTick <= pulledTick) {
					targets = append(targets, pullTarget{
						peerID:  peerID,
						file:    opsDir + "/" + peerID + ".jsonl",
						isBase:  true,
						hasLog:  true,
						baseGen: pLog.BaseGen,
					})
					pulledBaseByPeer[peerID] = true
				} else if pLog.BaseGen > pulledBase {
					// Compaction of already-pulled ops: advance local base cursor without re-downloading.
					peerMarkers["peer_base:"+peerID] = strconv.FormatInt(pLog.BaseGen, 10)
				}
				for _, seg := range pLog.Segments {
					if _, done := pulledSegs["pulled_seg:"+seg]; !done {
						targets = append(targets, pullTarget{
							peerID:  peerID,
							file:    opsDir + "/" + seg,
							hasLog:  true,
							segName: seg,
						})
					}
				}
			} else {
				// Legacy peer (or manifest rewritten by legacy peer without PeerLogs metadata).
				if remoteTick > 0 && remoteTick <= pulledTick {
					continue
				}
				if remoteTick == 0 && manifest.UpdatedAt != "" && peerState["peer_at:"+peerID] == manifest.UpdatedAt {
					continue
				}
				targets = append(targets, pullTarget{
					peerID: peerID,
					file:   opsDir + "/" + peerID + ".jsonl",
					isBase: true,
					hasLog: false,
				})
				pulledBaseByPeer[peerID] = true
			}
		}
	}

	targetPayloads := make([][]byte, len(targets))
	targetFound := make([]bool, len(targets))
	if err := runBounded(ctx, targets, maxBlobWorkers, func(wctx context.Context, i int, tgt pullTarget) error {
		peerData, rerr := e.adapter.ReadFile(wctx, tgt.file)
		if errors.Is(rerr, ErrNotFound) {
			return nil
		}
		if rerr != nil {
			return fmt.Errorf("read peer %s oplog: %w", tgt.peerID, rerr)
		}
		targetPayloads[i] = peerData
		targetFound[i] = true
		return nil
	}); err != nil {
		return SyncResult{}, Status{}, err
	}

	// If any manifest-listed segment returned ErrNotFound (e.g., concurrent compaction or replication lag),
	// fall back to fetching that peer's compacted base file without advancing missing-segment markers.
	missingPeers := make(map[string]bool)
	var fallbackBases []pullTarget
	for i, tgt := range targets {
		if !targetFound[i] {
			missingPeers[tgt.peerID] = true
			if tgt.segName != "" && !pulledBaseByPeer[tgt.peerID] {
				pulledBaseByPeer[tgt.peerID] = true
				fallbackBases = append(fallbackBases, pullTarget{
					peerID: tgt.peerID,
					file:   opsDir + "/" + tgt.peerID + ".jsonl",
					isBase: true,
					hasLog: false,
				})
			}
		}
	}
	if len(fallbackBases) > 0 {
		fbPayloads := make([][]byte, len(fallbackBases))
		fbFound := make([]bool, len(fallbackBases))
		if err := runBounded(ctx, fallbackBases, maxBlobWorkers, func(wctx context.Context, i int, tgt pullTarget) error {
			peerData, rerr := e.adapter.ReadFile(wctx, tgt.file)
			if errors.Is(rerr, ErrNotFound) {
				return nil
			}
			if rerr != nil {
				return fmt.Errorf("read peer %s base oplog fallback: %w", tgt.peerID, rerr)
			}
			fbPayloads[i] = peerData
			fbFound[i] = true
			return nil
		}); err != nil {
			return SyncResult{}, Status{}, err
		}
		targets = append(targets, fallbackBases...)
		targetPayloads = append(targetPayloads, fbPayloads...)
		targetFound = append(targetFound, fbFound...)
	}

	var pulledRecords []OpRecord
	pulledOpIDs := make([]string, 0)
	seenInBatch := make(map[string]bool)
	observedTickByPeer := make(map[string]uint64)
	peerTouched := make(map[string]bool)
	peerHasLog := make(map[string]bool)
	for i, tgt := range targets {
		if !targetFound[i] {
			// Never advance pulled_seg / peer_base / peer_tick when ReadFile returned ErrNotFound.
			continue
		}
		peerTouched[tgt.peerID] = true
		if tgt.hasLog {
			peerHasLog[tgt.peerID] = true
		}
		if tgt.segName != "" {
			peerMarkers["pulled_seg:"+tgt.segName] = "1"
		}
		if tgt.isBase && tgt.baseGen > 0 {
			peerMarkers["peer_base:"+tgt.peerID] = strconv.FormatInt(tgt.baseGen, 10)
		}
		if len(targetPayloads[i]) == 0 {
			continue
		}
		ops, err := decodeOpLogJSONL(targetPayloads[i])
		if err != nil {
			return SyncResult{}, Status{}, fmt.Errorf("parse peer %s oplog: %w", tgt.peerID, err)
		}
		for _, rec := range ops {
			if rec.OpID == "" || seenInBatch[rec.OpID] {
				continue
			}
			seenInBatch[rec.OpID] = true
			if tick := rec.VClock[tgt.peerID]; tick > observedTickByPeer[tgt.peerID] {
				observedTickByPeer[tgt.peerID] = tick
			}
			pulledRecords = append(pulledRecords, rec)
			pulledOpIDs = append(pulledOpIDs, rec.OpID)
		}
	}
	for peerID := range peerTouched {
		if missingPeers[peerID] {
			// A segment or base for this peer was missing; only advance tick to what we actually decoded
			// so subsequent syncs retry once replication/compaction completes.
			if obs := observedTickByPeer[peerID]; obs > 0 {
				peerMarkers["peer_tick:"+peerID] = strconv.FormatUint(obs, 10)
			}
			continue
		}
		if peerHasLog[peerID] {
			if tick := manifest.VClock[peerID]; tick > 0 {
				peerMarkers["peer_tick:"+peerID] = strconv.FormatUint(tick, 10)
			} else if manifest.UpdatedAt != "" {
				peerMarkers["peer_at:"+peerID] = manifest.UpdatedAt
			}
		} else {
			// Without PeerLogs (legacy peer or stripped manifest), advance peer_tick ONLY to the
			// max tick actually observed in decoded ops so stale base files never mask uncompacted ops.
			obs := observedTickByPeer[peerID]
			if obs > 0 {
				peerMarkers["peer_tick:"+peerID] = strconv.FormatUint(obs, 10)
			}
			if manifest.VClock[peerID] == 0 && manifest.UpdatedAt != "" {
				peerMarkers["peer_at:"+peerID] = manifest.UpdatedAt
			}
		}
	}

	var newRemoteOps []OpRecord
	var remoteNewEntries []workspace.OpLogEntry
	if len(pulledRecords) > 0 {
		existingIDs, err := e.store.FilterExistingOpIDs(ctx, pulledOpIDs)
		if err != nil {
			return SyncResult{}, Status{}, err
		}
		for _, rec := range pulledRecords {
			if existingIDs[rec.OpID] {
				continue
			}
			newRemoteOps = append(newRemoteOps, rec)
			remoteNewEntries = append(remoteNewEntries, opRecordToEntry(rec))
		}
		result.PulledOps = len(remoteNewEntries)
	}

	// Helper to update remote manifest when peers, blobs, peer logs, or clocks changed.
	writeManifestIfNeeded := func(mergedClock VectorClock) error {
		nextVC := manifest.VClock.Merge(mergedClock).Prune(clientID)
		needManifestWrite := !manifestExisted || result.UploadedBlobs > 0 || ownChanged ||
			manifest.VClock.Compare(nextVC) != ClockEqual
		if !needManifestWrite {
			return nil
		}
		peerSet := make(map[string]bool, len(manifest.Peers)+1)
		for _, p := range manifest.Peers {
			if p != "" {
				peerSet[p] = true
			}
		}
		peerSet[clientID] = true
		mergedLogs := make(map[string]peerLogState, len(manifest.PeerLogs)+1)
		for pid, st := range manifest.PeerLogs {
			mergedLogs[pid] = st
		}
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
				for pid, st := range latest.PeerLogs {
					if pid != clientID {
						mergedLogs[pid] = st
					}
				}
				mergedVC = mergedVC.Merge(latest.VClock).Prune(clientID)
			}
		}
		if nextOwnLogState.BaseGen > 0 {
			mergedLogs[clientID] = nextOwnLogState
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
			PeerLogs:  mergedLogs,
			VClock:    mergedVC,
			Blobs:     blobs,
			UpdatedAt: result.SyncedAt,
		}
		return e.writeManifest(ctx, nextManifest)
	}

	// 7. Short-circuit #1: PulledOps == 0!
	// Zero remote ops arrived, so local SQLite state is already converged:
	// skip ListOpLog(0,0), ResolveWorkspaceOps, and ApplySyncedState completely.
	if result.PulledOps == 0 {
		rev, err := e.store.WorkspaceRevision(ctx)
		if err != nil {
			return SyncResult{}, Status{}, err
		}
		result.Revision = rev
		result.SyncedAt = time.Now().UTC().Format(time.RFC3339)

		if err := writeManifestIfNeeded(localVC); err != nil {
			return SyncResult{}, Status{}, fmt.Errorf("write manifest: %w", err)
		}
		syncEntries := map[string]string{
			"last_sync_at":    result.SyncedAt,
			"last_sync_error": "",
		}
		for k, v := range peerMarkers {
			syncEntries[k] = v
		}
		if maxLocalSeq > syncedSeq {
			syncEntries["synced_seq"] = strconv.FormatInt(maxLocalSeq, 10)
		}
		if rawRes, err := json.Marshal(result); err == nil {
			syncEntries["last_sync_result"] = string(rawRes)
		}
		_ = e.store.SetSyncStates(ctx, syncEntries)

		var st Status
		if buildStatus {
			st = buildSyncStatus(clientID, localVC, totalLocalOps, result, cfg)
		}
		return result, st, nil
	}

	// 8. Short-circuit #2: O(K) fast path for non-structural causally-dominating task upserts
	// when this peer has zero unsynced local ops (guarantees zero conflicts and zero cycles).
	if pendingOps == 0 {
		if fastTasks, fastClock, ok := tryBuildFastTaskDeltas(localVC, newRemoteOps, clientID); ok {
			result.SyncedAt = time.Now().UTC().Format(time.RFC3339)
			extraStates := make(map[string]string, len(peerMarkers)+3)
			for k, v := range peerMarkers {
				extraStates[k] = v
			}
			extraStates["last_sync_at"] = result.SyncedAt
			extraStates["last_sync_error"] = ""

			applyRes, applied, err := e.store.ApplySyncedTaskDeltas(ctx, fastTasks, remoteNewEntries, map[string]uint64(fastClock), maxLocalSeq, extraStates)
			if err != nil {
				return SyncResult{}, Status{}, err
			}
			if applied {
				result.AppliedTasks = applyRes.AppliedTasks
				result.Revision = applyRes.Revision
				if err := writeManifestIfNeeded(fastClock); err != nil {
					return SyncResult{}, Status{}, fmt.Errorf("write manifest: %w", err)
				}
				if rawRes, err := json.Marshal(result); err == nil {
					_ = e.store.SetSyncState(ctx, "last_sync_result", string(rawRes))
				}
				var st Status
				if buildStatus {
					st = buildSyncStatus(clientID, fastClock, totalLocalOps+int64(len(remoteNewEntries)), result, cfg)
				}
				return result, st, nil
			}
		}
	}

	// 9. Full deterministic conflict resolution (VectorClock + LWW + Delete-Wins + cycle-free tree).
	localEntries, err := e.store.ListOpLog(ctx, 0, 0)
	if err != nil {
		return SyncResult{}, Status{}, err
	}
	allOps := make([]OpRecord, 0, len(localEntries)+len(newRemoteOps))
	for _, entry := range localEntries {
		if rec, rerr := entryToOpRecord(entry); rerr == nil {
			allOps = append(allOps, rec)
		}
	}
	allOps = append(allOps, newRemoteOps...)

	resolved := ResolveWorkspaceOps(allOps, clientID)
	result.ResolvedConflicts = resolved.ResolvedConflicts
	result.CyclesPrevented = resolved.CyclesPrevented

	// 10. Fetch & SHA-256 verify any referenced remote image blobs not yet stored locally.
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

	// 11. Atomically apply converged workspace state + peer markers into SQLite.
	result.SyncedAt = time.Now().UTC().Format(time.RFC3339)
	extraStates := make(map[string]string, len(peerMarkers)+2)
	for k, v := range peerMarkers {
		extraStates[k] = v
	}
	extraStates["last_sync_at"] = result.SyncedAt
	extraStates["last_sync_error"] = ""

	applyRes, err := e.store.ApplySyncedState(ctx, workspace.SyncApplyPayload{
		Projects:        resolved.Projects,
		Tasks:           resolved.Tasks,
		RemoteOps:       remoteNewEntries,
		MergedVC:        map[string]uint64(resolved.MergedClock),
		SyncedSeq:       maxLocalSeq,
		ExtraSyncStates: extraStates,
	})
	if err != nil {
		return SyncResult{}, Status{}, err
	}
	result.AppliedProjects = applyRes.AppliedProjects
	result.AppliedTasks = applyRes.AppliedTasks
	result.DeletedTasks = applyRes.DeletedTasks
	result.DownloadedBlobs = applyRes.DownloadedBlobs
	result.Revision = applyRes.Revision

	// 12. Update remote manifest & record last_sync_result.
	if err := writeManifestIfNeeded(resolved.MergedClock); err != nil {
		return SyncResult{}, Status{}, fmt.Errorf("write manifest: %w", err)
	}
	if rawRes, err := json.Marshal(result); err == nil {
		_ = e.store.SetSyncState(ctx, "last_sync_result", string(rawRes))
	}

	var st Status
	if buildStatus {
		st = buildSyncStatus(clientID, resolved.MergedClock, int64(len(localEntries)+len(remoteNewEntries)), result, cfg)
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
