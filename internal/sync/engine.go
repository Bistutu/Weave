package sync

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"parallel/internal/workspace"
)

const (
	manifestPath    = "manifest.json"
	opsDir          = "ops"
	blobsDir        = "blobs"
	manifestVersion = 1
)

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
	// 1. Ensure existing local workspace rows are represented in op_log.
	if err := e.store.BootstrapOpLog(ctx); err != nil {
		return SyncResult{}, err
	}
	clientID, err := e.store.EnsureClientID(ctx)
	if err != nil {
		return SyncResult{}, err
	}

	// 2. Ensure remote directories exist.
	if err := e.adapter.EnsureDir(ctx, opsDir); err != nil {
		return SyncResult{}, err
	}
	if err := e.adapter.EnsureDir(ctx, blobsDir); err != nil {
		return SyncResult{}, err
	}

	// 3. Load remote manifest (or initialize empty if first sync).
	manifest, err := e.readManifest(ctx)
	if err != nil {
		return SyncResult{}, err
	}
	knownBlobs := make(map[string]bool, len(manifest.Blobs))
	for _, h := range manifest.Blobs {
		knownBlobs[h] = true
	}

	// 4. Upload deduplicated SHA-256 image blobs for any local task images not yet on remote.
	var result SyncResult
	localImages, err := e.store.ReadAllTaskImagesRaw(ctx)
	if err != nil {
		return SyncResult{}, err
	}
	for _, img := range localImages {
		if knownBlobs[img.SHA256] {
			continue
		}
		blobPath := blobsDir + "/" + img.SHA256
		if err := e.adapter.WriteFile(ctx, blobPath, img.Original); err != nil {
			return SyncResult{}, fmt.Errorf("upload image blob %s: %w", img.SHA256[:12], err)
		}
		knownBlobs[img.SHA256] = true
		result.UploadedBlobs++
	}

	// 5. Read local op_log entries and push this peer's own op log file (ops/<clientID>.jsonl).
	localEntries, err := e.store.ListOpLog(ctx, 0, 0)
	if err != nil {
		return SyncResult{}, err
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
	ownData, err := encodeOpLogJSONL(ownOps)
	if err != nil {
		return SyncResult{}, err
	}
	if err := e.adapter.WriteFile(ctx, opsDir+"/"+clientID+".jsonl", ownData); err != nil {
		return SyncResult{}, fmt.Errorf("write peer oplog: %w", err)
	}

	// 6. Pull op logs from all other remote peers.
	var remoteNewEntries []workspace.OpLogEntry
	for _, peerID := range manifest.Peers {
		if peerID == "" || peerID == clientID {
			continue
		}
		peerData, err := e.adapter.ReadFile(ctx, opsDir+"/"+peerID+".jsonl")
		if errors.Is(err, ErrNotFound) {
			continue
		}
		if err != nil {
			return SyncResult{}, fmt.Errorf("read peer %s oplog: %w", peerID, err)
		}
		peerOps, err := decodeOpLogJSONL(peerData)
		if err != nil {
			return SyncResult{}, fmt.Errorf("parse peer %s oplog: %w", peerID, err)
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
	localBlobByHash := make(map[string][]byte, len(localImages))
	for _, img := range localImages {
		localBlobByHash[img.SHA256] = img.Original
	}
	downloadedCache := make(map[string][]byte)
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
			data, ok := localBlobByHash[ref.SHA256]
			if !ok {
				data, ok = downloadedCache[ref.SHA256]
			}
			if !ok {
				fetched, err := e.adapter.ReadFile(ctx, blobsDir+"/"+ref.SHA256)
				if err != nil {
					return SyncResult{}, fmt.Errorf("download image blob %s: %w", ref.SHA256, err)
				}
				actual := sha256.Sum256(fetched)
				if hex.EncodeToString(actual[:]) != ref.SHA256 {
					return SyncResult{}, fmt.Errorf("image blob %s failed SHA-256 integrity verification", ref.SHA256)
				}
				data = fetched
				downloadedCache[ref.SHA256] = data
			}
			st.Images = append(st.Images, workspace.SyncedImageBlob{
				Name:   ref.Name,
				Mime:   ref.Mime,
				SHA256: ref.SHA256,
				Data:   data,
			})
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
		return SyncResult{}, err
	}
	result.AppliedProjects = applyRes.AppliedProjects
	result.AppliedTasks = applyRes.AppliedTasks
	result.DeletedTasks = applyRes.DeletedTasks
	result.DownloadedBlobs = applyRes.DownloadedBlobs
	result.Revision = applyRes.Revision
	result.SyncedAt = time.Now().UTC().Format(time.RFC3339)

	// 10. Update remote manifest with merged peers, vector clock, and blob index.
	peerSet := make(map[string]bool, len(manifest.Peers)+1)
	for _, p := range manifest.Peers {
		if p != "" {
			peerSet[p] = true
		}
	}
	peerSet[clientID] = true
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
		VClock:    manifest.VClock.Merge(resolved.MergedClock).Prune(clientID),
		Blobs:     blobs,
		UpdatedAt: result.SyncedAt,
	}
	if err := e.writeManifest(ctx, nextManifest); err != nil {
		return SyncResult{}, fmt.Errorf("write manifest: %w", err)
	}

	// 11. Persist sync metadata in sync_state.
	_ = e.store.SetSyncState(ctx, "last_sync_at", result.SyncedAt)
	_ = e.store.SetSyncState(ctx, "last_sync_error", "")
	if rawRes, err := json.Marshal(result); err == nil {
		_ = e.store.SetSyncState(ctx, "last_sync_result", string(rawRes))
	}
	return result, nil
}

func (e *Engine) readManifest(ctx context.Context) (remoteManifest, error) {
	raw, err := e.adapter.ReadFile(ctx, manifestPath)
	if errors.Is(err, ErrNotFound) {
		return remoteManifest{Version: manifestVersion, VClock: make(VectorClock)}, nil
	}
	if err != nil {
		return remoteManifest{}, err
	}
	var m remoteManifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return remoteManifest{}, fmt.Errorf("parse remote manifest: %w", err)
	}
	if m.VClock == nil {
		m.VClock = make(VectorClock)
	}
	return m, nil
}

func (e *Engine) writeManifest(ctx context.Context, m remoteManifest) error {
	raw, err := json.MarshalIndent(m, "", "  ")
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
	for _, op := range ops {
		line, err := json.Marshal(op)
		if err != nil {
			return nil, err
		}
		buf.Write(line)
		buf.WriteByte('\n')
	}
	return buf.Bytes(), nil
}

func decodeOpLogJSONL(data []byte) ([]OpRecord, error) {
	var ops []OpRecord
	scanner := bufio.NewScanner(bytes.NewReader(data))
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var op OpRecord
		if err := json.Unmarshal([]byte(line), &op); err != nil {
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
