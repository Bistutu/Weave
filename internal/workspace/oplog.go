package workspace

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"
)

const opLogSchema = `
CREATE TABLE IF NOT EXISTS op_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  op_id TEXT UNIQUE NOT NULL,
  client_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  payload TEXT NOT NULL,
  vclock TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS op_log_by_entity ON op_log(entity_type, entity_id, seq);
CREATE INDEX IF NOT EXISTS op_log_by_client ON op_log(client_id, seq);
CREATE TABLE IF NOT EXISTS sync_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`

// OpLogEntry represents one durable local or replicated operation in op_log.
type OpLogEntry struct {
	Seq        int64  `json:"seq"`
	OpID       string `json:"opId"`
	ClientID   string `json:"clientId"`
	EntityType string `json:"entityType"`
	EntityID   int64  `json:"entityId"`
	Action     string `json:"action"`
	Payload    string `json:"payload"`
	VClock     string `json:"vclock"`
	CreatedAt  string `json:"createdAt"`
}

// RawTaskImage exposes original attachment bytes for SHA-256 blob sync dedup.
type RawTaskImage struct {
	ID       int64
	TaskID   int64
	Name     string
	Mime     string
	Original []byte
	SHA256   string
}

// ImageRef exposes immutable attachment metadata without loading BLOB bytes.
type ImageRef struct {
	ID        int64
	TaskID    int64
	Name      string
	Mime      string
	SHA256    string
	SizeBytes int64
}

// QuickCaptureInput describes the payload for POST /api/v1/capture.
type QuickCaptureInput struct {
	Title     string   `json:"title"`
	Notes     string   `json:"notes,omitempty"`
	ProjectID int64    `json:"projectId,omitempty"`
	DueAt     string   `json:"dueAt,omitempty"`
	Tags      []string `json:"tags,omitempty"`
	Priority  string   `json:"priority,omitempty"`
}

// QuickCaptureResult returns the newly captured task and target project.
type QuickCaptureResult struct {
	Revision int64     `json:"revision"`
	Project  Project   `json:"project"`
	Task     Task      `json:"task"`
	Projects []Project `json:"projects,omitempty"`
	Tasks    []Task    `json:"tasks"`
}

func migrateToV12(ctx context.Context, tx *sql.Tx) error {
	if err := ensureColumn(ctx, tx, "tasks", "sort_key",
		"ALTER TABLE tasks ADD COLUMN sort_key TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := ensureColumn(ctx, tx, "task_deletions", "sort_key",
		"ALTER TABLE task_deletions ADD COLUMN sort_key TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, opLogSchema); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "CREATE INDEX IF NOT EXISTS tasks_by_sort_key ON tasks(project_id, parent_id, sort_key, position, id)"); err != nil {
		return err
	}
	if err := backfillMissingSortKeys(ctx, tx); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "PRAGMA user_version = 12")
	return err
}

func backfillMissingSortKeys(ctx context.Context, tx *sql.Tx) error {
	return backfillMissingSortKeysForProjects(ctx, tx)
}

func backfillMissingSortKeysForProjects(ctx context.Context, tx *sql.Tx, projectIDs ...int64) error {
	type siblingGroup struct {
		projectID int64
		parentID  int64
	}
	q := `SELECT id, project_id, COALESCE(parent_id, 0), sort_key FROM tasks`
	var args []any
	if len(projectIDs) > 0 {
		ph := strings.TrimSuffix(strings.Repeat("?,", len(projectIDs)), ",")
		q += " WHERE project_id IN (" + ph + ")"
		args = make([]any, len(projectIDs))
		for i, pid := range projectIDs {
			args[i] = pid
		}
	}
	q += " ORDER BY project_id, COALESCE(parent_id, 0), position, id"
	rows, err := tx.QueryContext(ctx, q, args...)
	if err != nil {
		return err
	}
	type taskKeyRow struct {
		id      int64
		sortKey string
	}
	groups := make(map[siblingGroup][]taskKeyRow)
	var groupOrder []siblingGroup
	for rows.Next() {
		var id, projectID, parentID int64
		var sk string
		if err := rows.Scan(&id, &projectID, &parentID, &sk); err != nil {
			rows.Close()
			return err
		}
		g := siblingGroup{projectID: projectID, parentID: parentID}
		if _, exists := groups[g]; !exists {
			groupOrder = append(groupOrder, g)
		}
		groups[g] = append(groups[g], taskKeyRow{id: id, sortKey: sk})
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	var upd *sql.Stmt
	defer func() {
		if upd != nil {
			upd.Close()
		}
	}()
	for _, g := range groupOrder {
		items := groups[g]
		needsBackfill := false
		for i, item := range items {
			if item.sortKey == "" || ValidateSortKey(item.sortKey) != nil {
				needsBackfill = true
				break
			}
			if i > 0 && item.sortKey <= items[i-1].sortKey {
				needsBackfill = true
				break
			}
		}
		if !needsBackfill {
			continue
		}
		keys, err := GenerateNSortKeysBetween("", "", len(items))
		if err != nil {
			return err
		}
		if upd == nil {
			upd, err = tx.PrepareContext(ctx, "UPDATE tasks SET sort_key = ? WHERE id = ?")
			if err != nil {
				return err
			}
		}
		for i, item := range items {
			if _, err := upd.ExecContext(ctx, keys[i], item.id); err != nil {
				return err
			}
		}
	}
	return nil
}

func backfillSiblingGroupSortKeys(ctx context.Context, tx *sql.Tx, projectID, parentID int64) error {
	rows, err := tx.QueryContext(ctx, `SELECT id, sort_key FROM tasks
		WHERE project_id = ? AND parent_id IS NULLIF(?, 0)
		ORDER BY sort_key, position, id`, projectID, parentID)
	if err != nil {
		return err
	}
	type item struct {
		id      int64
		sortKey string
	}
	var list []item
	var empty []item
	needsFix := false
	for rows.Next() {
		var it item
		if err := rows.Scan(&it.id, &it.sortKey); err != nil {
			rows.Close()
			return err
		}
		if it.sortKey == "" {
			needsFix = true
			empty = append(empty, it)
			continue
		}
		if ValidateSortKey(it.sortKey) != nil {
			needsFix = true
		} else if len(list) > 0 && it.sortKey <= list[len(list)-1].sortKey {
			needsFix = true
		}
		list = append(list, it)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()
	if len(empty) > 0 {
		list = append(list, empty...)
	}
	if !needsFix || len(list) == 0 {
		return nil
	}
	keys, err := GenerateNSortKeysBetween("", "", len(list))
	if err != nil {
		return err
	}
	upd, err := tx.PrepareContext(ctx, "UPDATE tasks SET sort_key = ? WHERE id = ?")
	if err != nil {
		return err
	}
	defer upd.Close()
	for i, it := range list {
		if _, err := upd.ExecContext(ctx, keys[i], it.id); err != nil {
			return err
		}
	}
	return nil
}

func ensureClientIDTx(ctx context.Context, tx *sql.Tx) (string, error) {
	var clientID string
	err := tx.QueryRowContext(ctx, "SELECT value FROM sync_state WHERE key = 'client_id'").Scan(&clientID)
	if err == nil && clientID != "" {
		return clientID, nil
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	var raw [6]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	clientID = "c_" + hex.EncodeToString(raw[:])
	if _, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO sync_state(key, value) VALUES ('client_id', ?)", clientID); err != nil {
		return "", err
	}
	return clientID, nil
}

func (s *Store) ensureClientIDCachedTx(ctx context.Context, tx *sql.Tx) (string, error) {
	s.clientIDMu.RLock()
	cached := s.clientID
	s.clientIDMu.RUnlock()
	if cached != "" {
		return cached, nil
	}
	id, err := ensureClientIDTx(ctx, tx)
	if err != nil {
		return "", err
	}
	s.clientIDMu.Lock()
	s.clientID = id
	s.clientIDMu.Unlock()
	return id, nil
}

// EnsureClientID returns the persistent client ID for this workspace, creating
// one in sync_state if absent.
func (s *Store) EnsureClientID(ctx context.Context) (string, error) {
	s.clientIDMu.RLock()
	cached := s.clientID
	s.clientIDMu.RUnlock()
	if cached != "" {
		return cached, nil
	}
	var clientID string
	err := s.reader().QueryRowContext(ctx, "SELECT value FROM sync_state WHERE key = 'client_id'").Scan(&clientID)
	if err == nil && clientID != "" {
		s.clientIDMu.Lock()
		s.clientID = clientID
		s.clientIDMu.Unlock()
		return clientID, nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	clientID, err = ensureClientIDTx(ctx, tx)
	if err != nil {
		return "", err
	}
	if err := tx.Commit(); err != nil {
		return "", err
	}
	s.clientIDMu.Lock()
	s.clientID = clientID
	s.clientIDMu.Unlock()
	return clientID, nil
}

// GetSyncState reads a single key from sync_state.
func (s *Store) GetSyncState(ctx context.Context, key string) (string, bool, error) {
	var val string
	err := s.reader().QueryRowContext(ctx, "SELECT value FROM sync_state WHERE key = ?", key).Scan(&val)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return val, true, nil
}

// SetSyncState writes a single key/value pair into sync_state.
func (s *Store) SetSyncState(ctx context.Context, key, value string) error {
	_, err := s.db.ExecContext(ctx, "INSERT OR REPLACE INTO sync_state(key, value) VALUES (?, ?)", key, value)
	return err
}

// SetSyncStates atomically upserts multiple key/value pairs into sync_state in one transaction.
func (s *Store) SetSyncStates(ctx context.Context, entries map[string]string) error {
	if len(entries) == 0 {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	stmt, err := tx.PrepareContext(ctx, "INSERT OR REPLACE INTO sync_state(key, value) VALUES (?, ?)")
	if err != nil {
		return err
	}
	defer stmt.Close()
	for k, v := range entries {
		if _, err := stmt.ExecContext(ctx, k, v); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// ListSyncStatePrefix returns all sync_state entries whose key starts with prefix
// using a case-sensitive primary-key range seek instead of an unindexed LIKE scan.
func (s *Store) ListSyncStatePrefix(ctx context.Context, prefix string) (map[string]string, error) {
	var rows *sql.Rows
	var err error
	if prefix == "" {
		rows, err = s.reader().QueryContext(ctx, "SELECT key, value FROM sync_state ORDER BY key")
	} else if upper, ok := nextPrefixBound(prefix); ok {
		rows, err = s.reader().QueryContext(ctx, "SELECT key, value FROM sync_state WHERE key >= ? AND key < ? ORDER BY key", prefix, upper)
	} else {
		rows, err = s.reader().QueryContext(ctx, "SELECT key, value FROM sync_state WHERE key >= ? ORDER BY key", prefix)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[string]string)
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		out[k] = v
	}
	return out, rows.Err()
}

// AppendOpLog inserts an op_log entry idempotently (ignoring duplicate op_id).
func (s *Store) AppendOpLog(ctx context.Context, entry OpLogEntry) (OpLogEntry, error) {
	if entry.CreatedAt == "" {
		entry.CreatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	}
	if entry.VClock == "" {
		entry.VClock = "{}"
	}
	if entry.Payload == "" {
		entry.Payload = "{}"
	}
	res, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO op_log
		(op_id, client_id, entity_type, entity_id, action, payload, vclock, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		entry.OpID, entry.ClientID, entry.EntityType, entry.EntityID, entry.Action, entry.Payload, entry.VClock, entry.CreatedAt)
	if err != nil {
		return OpLogEntry{}, err
	}
	if seq, err := res.LastInsertId(); err == nil && seq > 0 {
		entry.Seq = seq
	}
	return entry, nil
}

// ListOpLog returns op_log entries with seq > afterSeq ordered by seq ASC.
func (s *Store) ListOpLog(ctx context.Context, afterSeq int64, limit int) ([]OpLogEntry, error) {
	q := `SELECT seq, op_id, client_id, entity_type, entity_id, action, payload, vclock, created_at
		FROM op_log WHERE seq > ? ORDER BY seq ASC`
	args := []any{afterSeq}
	if limit > 0 {
		q += " LIMIT ?"
		args = append(args, limit)
	}
	rows, err := s.reader().QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]OpLogEntry, 0)
	for rows.Next() {
		var e OpLogEntry
		if err := rows.Scan(&e.Seq, &e.OpID, &e.ClientID, &e.EntityType, &e.EntityID, &e.Action, &e.Payload, &e.VClock, &e.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// ListClientOpLogAfter returns op_log entries authored by clientID with seq > afterSeq
// using the op_log_by_client(client_id, seq) index.
func (s *Store) ListClientOpLogAfter(ctx context.Context, clientID string, afterSeq int64) ([]OpLogEntry, error) {
	rows, err := s.reader().QueryContext(ctx, `SELECT seq, op_id, client_id, entity_type, entity_id, action, payload, vclock, created_at
		FROM op_log WHERE client_id = ? AND seq > ? ORDER BY seq ASC`, clientID, afterSeq)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]OpLogEntry, 0)
	for rows.Next() {
		var e OpLogEntry
		if err := rows.Scan(&e.Seq, &e.OpID, &e.ClientID, &e.EntityType, &e.EntityID, &e.Action, &e.Payload, &e.VClock, &e.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// SyncLocalOpSummary returns total op count, max seq, and pending own-client op count
// in one read-only transaction without scanning payloads.
func (s *Store) SyncLocalOpSummary(ctx context.Context, clientID string, syncedSeq int64) (totalOps, maxSeq, pendingOps int64, err error) {
	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return 0, 0, 0, err
	}
	defer tx.Rollback()
	if err := tx.QueryRowContext(ctx, "SELECT count(*), COALESCE(MAX(seq), 0) FROM op_log").Scan(&totalOps, &maxSeq); err != nil {
		return 0, 0, 0, err
	}
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM op_log WHERE client_id = ? AND seq > ?", clientID, syncedSeq).Scan(&pendingOps); err != nil {
		return 0, 0, 0, err
	}
	return totalOps, maxSeq, pendingOps, tx.Commit()
}

// FilterExistingOpIDs checks which opIDs already exist in op_log using the UNIQUE op_id index.
func (s *Store) FilterExistingOpIDs(ctx context.Context, opIDs []string) (map[string]bool, error) {
	existing := make(map[string]bool)
	if len(opIDs) == 0 {
		return existing, nil
	}
	for start := 0; start < len(opIDs); start += depQueryChunkSize {
		end := min(start+depQueryChunkSize, len(opIDs))
		chunk := opIDs[start:end]
		args := make([]any, len(chunk))
		for i, id := range chunk {
			args[i] = id
		}
		ph := strings.TrimSuffix(strings.Repeat("?,", len(chunk)), ",")
		rows, err := s.reader().QueryContext(ctx, "SELECT op_id FROM op_log WHERE op_id IN ("+ph+")", args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return nil, err
			}
			existing[id] = true
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}
	return existing, nil
}

// WorkspaceRevision returns the current global workspace revision from workspace_meta.
func (s *Store) WorkspaceRevision(ctx context.Context) (int64, error) {
	var rev int64
	err := s.reader().QueryRowContext(ctx, "SELECT revision FROM workspace_meta").Scan(&rev)
	return rev, err
}

// CountOpLog returns the total number of op_log entries and the highest seq.
func (s *Store) CountOpLog(ctx context.Context) (total int64, maxSeq int64, err error) {
	err = s.reader().QueryRowContext(ctx, "SELECT count(*), COALESCE(MAX(seq), 0) FROM op_log").Scan(&total, &maxSeq)
	return
}

// CountPendingLocalOps returns the number of local op_log entries with seq > syncedSeq.
func (s *Store) CountPendingLocalOps(ctx context.Context, clientID string, syncedSeq int64) (int64, error) {
	var count int64
	err := s.reader().QueryRowContext(ctx, "SELECT count(*) FROM op_log WHERE client_id = ? AND seq > ?", clientID, syncedSeq).Scan(&count)
	return count, err
}

type opProjectUpsertPayload struct {
	UID      string `json:"uid"`
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	Color    string `json:"color"`
	Archived bool   `json:"archived"`
	Position int64  `json:"position"`
}

type opProjectDeletePayload struct {
	UID string `json:"uid"`
	ID  int64  `json:"id"`
}

type opTaskUpsertPayload struct {
	UID                string                `json:"uid"`
	ID                 int64                 `json:"id"`
	ProjectUID         string                `json:"projectUid"`
	ParentUID          string                `json:"parentUid"`
	SortKey            string                `json:"sortKey"`
	Position           int64                 `json:"position"`
	Title              string                `json:"title"`
	Status             string                `json:"status"`
	Priority           string                `json:"priority"`
	Markers            []string              `json:"markers"`
	Owner              string                `json:"owner"`
	Notes              string                `json:"notes"`
	Link               string                `json:"link"`
	Links              []TaskLink            `json:"links"`
	Tags               []string              `json:"tags"`
	AcceptanceCriteria []AcceptanceCriterion `json:"acceptanceCriteria"`
	FocusSeconds       int64                 `json:"focusSeconds"`
	CreatedAt          string                `json:"createdAt"`
	UpdatedAt          string                `json:"updatedAt"`
	CompletedAt        string                `json:"completedAt"`
	DueAt              string                `json:"dueAt"`
	DeferUntil         string                `json:"deferUntil"`
	RecurrenceRule     string                `json:"recurrenceRule"`
	Dependencies       []DepSyncRef          `json:"dependencies"`
	Images             []ImageSyncRef        `json:"images"`
}

type opTaskDeletePayload struct {
	UID       string `json:"uid"`
	ID        int64  `json:"id"`
	ParentUID string `json:"parentUid"`
}

type entityUIDKey struct {
	typ string
	id  int64
}

// recordChangeOpsTx writes compact op_log entries for committed workspace changes
// inside the same SQLite transaction using typed structs and prepared statements.
func (s *Store) recordChangeOpsTx(ctx context.Context, tx *sql.Tx, change Change) error {
	if change.Replayed {
		return nil
	}
	if len(change.Projects) == 0 && len(change.Tasks) == 0 && change.RemovedProject == 0 &&
		change.RemovedTask == 0 && len(change.RemovedTasks) == 0 {
		return nil
	}
	clientID, err := s.ensureClientIDCachedTx(ctx, tx)
	if err != nil {
		return err
	}
	vc, err := loadVClockTx(ctx, tx)
	if err != nil {
		return err
	}

	uidSelStmt, err := tx.PrepareContext(ctx, "SELECT value FROM sync_state WHERE key = ?")
	if err != nil {
		return err
	}
	defer uidSelStmt.Close()
	uidSetStmt, err := tx.PrepareContext(ctx, "INSERT OR REPLACE INTO sync_state(key, value) VALUES (?, ?)")
	if err != nil {
		return err
	}
	defer uidSetStmt.Close()
	opInsStmt, err := tx.PrepareContext(ctx, `INSERT OR IGNORE INTO op_log
		(op_id, client_id, entity_type, entity_id, action, payload, vclock, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return err
	}
	defer opInsStmt.Close()

	uidCache := make(map[entityUIDKey]string, len(change.Tasks)*2+len(change.Projects)+2)
	getUID := func(entityType string, localID int64) (string, error) {
		k := entityUIDKey{typ: entityType, id: localID}
		if u, ok := uidCache[k]; ok {
			return u, nil
		}
		idStr := strconv.FormatInt(localID, 10)
		uidKey := "uid:" + entityType + ":" + idStr
		var uid string
		err := uidSelStmt.QueryRowContext(ctx, uidKey).Scan(&uid)
		if err == nil && uid != "" {
			uidCache[k] = uid
			return uid, nil
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return "", err
		}
		uid = clientID + ":" + entityType + ":" + idStr
		if _, err := uidSetStmt.ExecContext(ctx, uidKey, uid); err != nil {
			return "", err
		}
		if _, err := uidSetStmt.ExecContext(ctx, "local:"+entityType+":"+uid, idStr); err != nil {
			return "", err
		}
		uidCache[k] = uid
		return uid, nil
	}

	now := time.Now().UTC().Format(time.RFC3339Nano)
	writeOp := func(entityType string, entityID int64, action string, payload any) error {
		vc[clientID]++
		opID := clientID + ":" + strconv.FormatUint(vc[clientID], 10)
		rawPayload, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		var rawVC string
		if len(vc) == 1 {
			rawVC = `{"` + clientID + `":` + strconv.FormatUint(vc[clientID], 10) + `}`
		} else {
			b, err := json.Marshal(vc)
			if err != nil {
				return err
			}
			rawVC = string(b)
		}
		_, err = opInsStmt.ExecContext(ctx, opID, clientID, entityType, entityID, action, string(rawPayload), rawVC, now)
		return err
	}

	for _, p := range change.Projects {
		uid, err := getUID("project", p.ID)
		if err != nil {
			return err
		}
		if err := writeOp("project", p.ID, "upsert", opProjectUpsertPayload{
			UID:      uid,
			ID:       p.ID,
			Name:     p.Name,
			Color:    p.Color,
			Archived: p.Archived,
			Position: p.Position,
		}); err != nil {
			return err
		}
	}
	if change.RemovedProject != 0 {
		uid, err := getUID("project", change.RemovedProject)
		if err != nil {
			return err
		}
		if err := writeOp("project", change.RemovedProject, "delete", opProjectDeletePayload{
			UID: uid,
			ID:  change.RemovedProject,
		}); err != nil {
			return err
		}
	}
	for _, t := range change.Tasks {
		fullTask := t
		// Reuse already-hydrated Task structs instead of re-running readTask (3 queries/task).
		if fullTask.CreatedAt == "" || fullTask.ProjectID == 0 {
			if loaded, err := readTask(ctx, tx, t.ID); err == nil {
				fullTask = loaded
			}
		}
		uid, err := getUID("task", fullTask.ID)
		if err != nil {
			return err
		}
		projUID, err := getUID("project", fullTask.ProjectID)
		if err != nil {
			return err
		}
		parentUID := ""
		if fullTask.ParentID != 0 {
			parentUID, err = getUID("task", fullTask.ParentID)
			if err != nil {
				return err
			}
		}
		var imgRefs []ImageSyncRef
		if fullTask.ImageCount > 0 || t.CreatedAt == "" {
			imgRefs, err = readTaskImageSyncRefsTx(ctx, tx, fullTask.ID)
			if err != nil {
				return err
			}
		}
		var depRefs []DepSyncRef
		if len(fullTask.DependencyEdges) > 0 {
			depRefs = make([]DepSyncRef, 0, len(fullTask.DependencyEdges))
			for _, e := range fullTask.DependencyEdges {
				puid, err := getUID("task", e.PrerequisiteID)
				if err != nil {
					return err
				}
				k := e.Kind
				if k == "" {
					k = DepKindBlocks
				}
				depRefs = append(depRefs, DepSyncRef{PrerequisiteUID: puid, Kind: k})
			}
		} else if len(fullTask.DependsOn) > 0 {
			depRefs = make([]DepSyncRef, 0, len(fullTask.DependsOn))
			for _, pid := range fullTask.DependsOn {
				puid, err := getUID("task", pid)
				if err != nil {
					return err
				}
				depRefs = append(depRefs, DepSyncRef{PrerequisiteUID: puid, Kind: DepKindBlocks})
			}
		} else if t.CreatedAt == "" {
			depRefs, err = readTaskDepSyncRefsTx(ctx, tx, clientID, fullTask.ID)
			if err != nil {
				return err
			}
		}
		action := "upsert"
		if change.PreviousPlacement != nil || len(change.PreviousMoves) > 0 {
			action = "move"
		}
		if err := writeOp("task", fullTask.ID, action, opTaskUpsertPayload{
			UID:                uid,
			ID:                 fullTask.ID,
			ProjectUID:         projUID,
			ParentUID:          parentUID,
			SortKey:            fullTask.SortKey,
			Position:           fullTask.Position,
			Title:              fullTask.Title,
			Status:             fullTask.Status,
			Priority:           fullTask.Priority,
			Markers:            fullTask.Markers,
			Owner:              fullTask.Owner,
			Notes:              fullTask.Notes,
			Link:               fullTask.Link,
			Links:              fullTask.Links,
			Tags:               fullTask.Tags,
			AcceptanceCriteria: fullTask.AcceptanceCriteria,
			FocusSeconds:       fullTask.FocusSeconds,
			CreatedAt:          fullTask.CreatedAt,
			UpdatedAt:          fullTask.UpdatedAt,
			CompletedAt:        fullTask.CompletedAt,
			DueAt:              fullTask.DueAt,
			DeferUntil:         fullTask.DeferUntil,
			RecurrenceRule:     fullTask.RecurrenceRule,
			Dependencies:       depRefs,
			Images:             imgRefs,
		}); err != nil {
			return err
		}
	}
	removed := change.RemovedTasks
	if len(removed) == 0 && change.RemovedTask != 0 {
		removed = []int64{change.RemovedTask}
	}
	for _, tid := range removed {
		uid, err := getUID("task", tid)
		if err != nil {
			return err
		}
		if err := writeOp("task", tid, "delete", opTaskDeletePayload{
			UID:       uid,
			ID:        tid,
			ParentUID: "__DELETED__",
		}); err != nil {
			return err
		}
	}
	return saveVClockTx(ctx, tx, vc)
}

func loadVClockTx(ctx context.Context, tx *sql.Tx) (map[string]uint64, error) {
	vc := make(map[string]uint64)
	var raw string
	err := tx.QueryRowContext(ctx, "SELECT value FROM sync_state WHERE key = 'vclock'").Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) || raw == "" {
		return vc, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal([]byte(raw), &vc); err != nil {
		return make(map[string]uint64), nil
	}
	return vc, nil
}

func saveVClockTx(ctx context.Context, tx *sql.Tx, vc map[string]uint64) error {
	raw, err := json.Marshal(vc)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "INSERT OR REPLACE INTO sync_state(key, value) VALUES ('vclock', ?)", string(raw))
	return err
}

func ensureEntityUIDTx(ctx context.Context, tx *sql.Tx, clientID, entityType string, localID int64) (string, error) {
	uidKey := fmt.Sprintf("uid:%s:%d", entityType, localID)
	var uid string
	err := tx.QueryRowContext(ctx, "SELECT value FROM sync_state WHERE key = ?", uidKey).Scan(&uid)
	if err == nil && uid != "" {
		return uid, nil
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	uid = fmt.Sprintf("%s:%s:%d", clientID, entityType, localID)
	if _, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO sync_state(key, value) VALUES (?, ?)", uidKey, uid); err != nil {
		return "", err
	}
	localKey := fmt.Sprintf("local:%s:%s", entityType, uid)
	if _, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO sync_state(key, value) VALUES (?, ?)", localKey, strconv.FormatInt(localID, 10)); err != nil {
		return "", err
	}
	return uid, nil
}

// ImageSyncRef identifies a deduplicated image blob attached to a task.
type ImageSyncRef struct {
	Name   string `json:"name"`
	Mime   string `json:"mime"`
	SHA256 string `json:"sha256"`
}

// DepSyncRef identifies a dependency edge by stable target UID and kind.
type DepSyncRef struct {
	PrerequisiteUID string `json:"prerequisiteUid"`
	Kind            string `json:"kind"`
}

// readTaskImageSyncRefsTx reads immutable precomputed SHA-256 digests from
// task_images without loading or re-hashing original BLOB bytes.
func readTaskImageSyncRefsTx(ctx context.Context, tx *sql.Tx, taskID int64) ([]ImageSyncRef, error) {
	rows, err := tx.QueryContext(ctx, "SELECT name, mime, sha256 FROM task_images WHERE task_id = ? ORDER BY id", taskID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var refs []ImageSyncRef
	for rows.Next() {
		var name, mime, sha string
		if err := rows.Scan(&name, &mime, &sha); err != nil {
			return nil, err
		}
		refs = append(refs, ImageSyncRef{Name: name, Mime: mime, SHA256: sha})
	}
	return refs, rows.Err()
}

func readTaskDepSyncRefsTx(ctx context.Context, tx *sql.Tx, clientID string, taskID int64) ([]DepSyncRef, error) {
	rows, err := tx.QueryContext(ctx, "SELECT prerequisite_id, kind FROM dependencies WHERE task_id = ? ORDER BY prerequisite_id", taskID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type rawDep struct {
		prereqID int64
		kind     string
	}
	var list []rawDep
	for rows.Next() {
		var d rawDep
		if err := rows.Scan(&d.prereqID, &d.kind); err != nil {
			return nil, err
		}
		list = append(list, d)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	var refs []DepSyncRef
	for _, d := range list {
		puid, err := ensureEntityUIDTx(ctx, tx, clientID, "task", d.prereqID)
		if err != nil {
			return nil, err
		}
		kind := d.kind
		if kind == "" {
			kind = DepKindBlocks
		}
		refs = append(refs, DepSyncRef{PrerequisiteUID: puid, Kind: kind})
	}
	return refs, nil
}

// ListTaskImageRefs returns metadata for every active task image without loading BLOB bytes.
func (s *Store) ListTaskImageRefs(ctx context.Context) ([]ImageRef, error) {
	rows, err := s.reader().QueryContext(ctx, "SELECT id, task_id, name, mime, sha256, size_bytes FROM task_images ORDER BY id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ImageRef
	for rows.Next() {
		var ref ImageRef
		if err := rows.Scan(&ref.ID, &ref.TaskID, &ref.Name, &ref.Mime, &ref.SHA256, &ref.SizeBytes); err != nil {
			return nil, err
		}
		out = append(out, ref)
	}
	return out, rows.Err()
}

// ReadTaskImageBlob loads a single active task image's bytes and immutable SHA-256 digest.
func (s *Store) ReadTaskImageBlob(ctx context.Context, imageID int64) (RawTaskImage, error) {
	var img RawTaskImage
	err := s.reader().QueryRowContext(ctx, "SELECT id, task_id, name, mime, original, sha256 FROM task_images WHERE id = ?", imageID).
		Scan(&img.ID, &img.TaskID, &img.Name, &img.Mime, &img.Original, &img.SHA256)
	if errors.Is(err, sql.ErrNoRows) {
		return RawTaskImage{}, ErrNotFound
	}
	if err != nil {
		return RawTaskImage{}, err
	}
	if img.SHA256 == "" {
		img.SHA256 = computeSHA256Hex(img.Original)
	}
	return img, nil
}

// ReadAllTaskImagesRaw returns every active task image with its stored SHA-256 digest.
func (s *Store) ReadAllTaskImagesRaw(ctx context.Context) ([]RawTaskImage, error) {
	rows, err := s.reader().QueryContext(ctx, "SELECT id, task_id, name, mime, original, sha256 FROM task_images ORDER BY id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []RawTaskImage
	for rows.Next() {
		var img RawTaskImage
		if err := rows.Scan(&img.ID, &img.TaskID, &img.Name, &img.Mime, &img.Original, &img.SHA256); err != nil {
			return nil, err
		}
		if img.SHA256 == "" {
			img.SHA256 = computeSHA256Hex(img.Original)
		}
		out = append(out, img)
	}
	return out, rows.Err()
}

type queryRower interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func readBootstrapWatermark(ctx context.Context, q queryRower) (string, error) {
	var rev, maxProj, maxTask, maxImg, imgCnt int64
	err := q.QueryRowContext(ctx, `SELECT
		(SELECT revision FROM workspace_meta),
		(SELECT COALESCE(MAX(id), 0) FROM projects),
		(SELECT COALESCE(MAX(id), 0) FROM tasks),
		(SELECT COALESCE(MAX(id), 0) FROM task_images),
		(SELECT count(*) FROM task_images)`).Scan(&rev, &maxProj, &maxTask, &maxImg, &imgCnt)
	if err != nil {
		return "", err
	}
	return strconv.FormatInt(rev, 10) + ":" +
		strconv.FormatInt(maxProj, 10) + ":" +
		strconv.FormatInt(maxTask, 10) + ":" +
		strconv.FormatInt(maxImg, 10) + ":" +
		strconv.FormatInt(imgCnt, 10), nil
}

// BootstrapOpLog ensures every existing project, task, and image in the store
// has at least one op_log entry with stable UIDs before syncing.
// In steady state, it verifies a 5-integer watermark in O(1) read-only time.
func (s *Store) BootstrapOpLog(ctx context.Context) error {
	// Fast path: check cached watermark + read-only anti-join before taking a write lock.
	rtx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return err
	}
	mark, err := readBootstrapWatermark(ctx, rtx)
	if err != nil {
		rtx.Rollback()
		return err
	}
	var savedMark string
	err = rtx.QueryRowContext(ctx, "SELECT value FROM sync_state WHERE key = 'bootstrap_mark'").Scan(&savedMark)
	if err == nil && savedMark == mark {
		rtx.Rollback()
		return nil
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		rtx.Rollback()
		return err
	}

	var hasMissingProj, hasMissingTask bool
	if err := rtx.QueryRowContext(ctx, `SELECT EXISTS(
		SELECT 1 FROM projects AS p
		WHERE NOT EXISTS (SELECT 1 FROM op_log AS o WHERE o.entity_type = 'project' AND o.entity_id = p.id)
	)`).Scan(&hasMissingProj); err != nil {
		rtx.Rollback()
		return err
	}
	if !hasMissingProj {
		if err := rtx.QueryRowContext(ctx, `SELECT EXISTS(
			SELECT 1 FROM tasks AS t
			WHERE NOT EXISTS (SELECT 1 FROM op_log AS o WHERE o.entity_type = 'task' AND o.entity_id = t.id)
		)`).Scan(&hasMissingTask); err != nil {
			rtx.Rollback()
			return err
		}
	}
	var imgRefreshTaskIDs []int64
	if !hasMissingProj && !hasMissingTask {
		// Only inspect tasks that actually carry images (0 rows when workspace has no images).
		imgRows, err := rtx.QueryContext(ctx, "SELECT task_id, sha256 FROM task_images ORDER BY task_id, id")
		if err != nil {
			rtx.Rollback()
			return err
		}
		byTask := make(map[int64][]string)
		var taskOrder []int64
		for imgRows.Next() {
			var tid int64
			var sha string
			if err := imgRows.Scan(&tid, &sha); err != nil {
				imgRows.Close()
				rtx.Rollback()
				return err
			}
			if _, ok := byTask[tid]; !ok {
				taskOrder = append(taskOrder, tid)
			}
			byTask[tid] = append(byTask[tid], sha)
		}
		if err := imgRows.Err(); err != nil {
			imgRows.Close()
			rtx.Rollback()
			return err
		}
		imgRows.Close()
		for _, tid := range taskOrder {
			var lastPayload string
			err := rtx.QueryRowContext(ctx, "SELECT payload FROM op_log WHERE entity_type = 'task' AND entity_id = ? ORDER BY seq DESC LIMIT 1", tid).Scan(&lastPayload)
			if err != nil {
				imgRefreshTaskIDs = append(imgRefreshTaskIDs, tid)
				continue
			}
			for _, sha := range byTask[tid] {
				if sha == "" || !strings.Contains(lastPayload, sha) {
					imgRefreshTaskIDs = append(imgRefreshTaskIDs, tid)
					break
				}
			}
		}
	}
	rtx.Rollback()

	if !hasMissingProj && !hasMissingTask && len(imgRefreshTaskIDs) == 0 {
		return s.SetSyncState(ctx, "bootstrap_mark", mark)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	clientID, err := s.ensureClientIDCachedTx(ctx, tx)
	if err != nil {
		return err
	}
	vc, err := loadVClockTx(ctx, tx)
	if err != nil {
		return err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	opStmt, err := tx.PrepareContext(ctx, `INSERT OR IGNORE INTO op_log
		(op_id, client_id, entity_type, entity_id, action, payload, vclock, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return err
	}
	defer opStmt.Close()

	wroteAny := false
	writeOp := func(entityType string, entityID int64, action string, payload any) error {
		vc[clientID]++
		opID := clientID + ":" + strconv.FormatUint(vc[clientID], 10)
		rawPayload, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		var rawVC string
		if len(vc) == 1 {
			rawVC = `{"` + clientID + `":` + strconv.FormatUint(vc[clientID], 10) + `}`
		} else {
			b, err := json.Marshal(vc)
			if err != nil {
				return err
			}
			rawVC = string(b)
		}
		if _, err := opStmt.ExecContext(ctx, opID, clientID, entityType, entityID, action, string(rawPayload), rawVC, now); err != nil {
			return err
		}
		wroteAny = true
		return nil
	}

	// 1. Bootstrap ONLY projects missing from op_log.
	pRows, err := tx.QueryContext(ctx, `SELECT id, name, color, archived, version, position FROM projects AS p
		WHERE NOT EXISTS (SELECT 1 FROM op_log AS o WHERE o.entity_type = 'project' AND o.entity_id = p.id)
		ORDER BY p.position, p.id`)
	if err != nil {
		return err
	}
	var missingProjs []Project
	for pRows.Next() {
		var p Project
		var archivedInt int
		if err := pRows.Scan(&p.ID, &p.Name, &p.Color, &archivedInt, &p.Version, &p.Position); err != nil {
			pRows.Close()
			return err
		}
		p.Archived = archivedInt != 0
		missingProjs = append(missingProjs, p)
	}
	if err := pRows.Err(); err != nil {
		pRows.Close()
		return err
	}
	pRows.Close()
	for _, p := range missingProjs {
		uid, err := ensureEntityUIDTx(ctx, tx, clientID, "project", p.ID)
		if err != nil {
			return err
		}
		if err := writeOp("project", p.ID, "upsert", opProjectUpsertPayload{
			UID:      uid,
			ID:       p.ID,
			Name:     p.Name,
			Color:    p.Color,
			Archived: p.Archived,
			Position: p.Position,
		}); err != nil {
			return err
		}
	}

	// 2. Collect missing tasks + image-bearing tasks whose latest op_log entry lacks an attached image.
	taskRows, err := tx.QueryContext(ctx, "SELECT "+taskDetailColumns+" FROM "+taskDetailJoin+`
		WHERE NOT EXISTS (SELECT 1 FROM op_log AS o WHERE o.entity_type = 'task' AND o.entity_id = t.id)
		   OR t.image_count > 0
		ORDER BY t.id`)
	if err != nil {
		return err
	}
	var candTasks []Task
	for taskRows.Next() {
		var t Task
		if err := scanTaskV14(taskRows, &t, true); err != nil {
			taskRows.Close()
			return err
		}
		candTasks = append(candTasks, t)
	}
	if err := taskRows.Err(); err != nil {
		taskRows.Close()
		return err
	}
	taskRows.Close()

	for _, t := range candTasks {
		var imgRefs []ImageSyncRef
		if t.ImageCount > 0 {
			imgRefs, err = readTaskImageSyncRefsTx(ctx, tx, t.ID)
			if err != nil {
				return err
			}
			var lastPayload string
			if err := tx.QueryRowContext(ctx, "SELECT payload FROM op_log WHERE entity_type = 'task' AND entity_id = ? ORDER BY seq DESC LIMIT 1", t.ID).Scan(&lastPayload); err == nil {
				allPresent := true
				for _, ir := range imgRefs {
					if ir.SHA256 == "" || !strings.Contains(lastPayload, ir.SHA256) {
						allPresent = false
						break
					}
				}
				if allPresent {
					continue
				}
			}
		}
		uid, err := ensureEntityUIDTx(ctx, tx, clientID, "task", t.ID)
		if err != nil {
			return err
		}
		projUID, err := ensureEntityUIDTx(ctx, tx, clientID, "project", t.ProjectID)
		if err != nil {
			return err
		}
		parentUID := ""
		if t.ParentID != 0 {
			parentUID, err = ensureEntityUIDTx(ctx, tx, clientID, "task", t.ParentID)
			if err != nil {
				return err
			}
		}
		depRefs, err := readTaskDepSyncRefsTx(ctx, tx, clientID, t.ID)
		if err != nil {
			return err
		}
		if err := writeOp("task", t.ID, "upsert", opTaskUpsertPayload{
			UID:                uid,
			ID:                 t.ID,
			ProjectUID:         projUID,
			ParentUID:          parentUID,
			SortKey:            t.SortKey,
			Position:           t.Position,
			Title:              t.Title,
			Status:             t.Status,
			Priority:           t.Priority,
			Markers:            t.Markers,
			Owner:              t.Owner,
			Notes:              t.Notes,
			Link:               t.Link,
			Links:              t.Links,
			Tags:               t.Tags,
			AcceptanceCriteria: t.AcceptanceCriteria,
			FocusSeconds:       t.FocusSeconds,
			CreatedAt:          t.CreatedAt,
			UpdatedAt:          t.UpdatedAt,
			CompletedAt:        t.CompletedAt,
			DueAt:              t.DueAt,
			DeferUntil:         t.DeferUntil,
			RecurrenceRule:     t.RecurrenceRule,
			Dependencies:       depRefs,
			Images:             imgRefs,
		}); err != nil {
			return err
		}
	}
	if wroteAny {
		if err := saveVClockTx(ctx, tx, vc); err != nil {
			return err
		}
	}
	finalMark, err := readBootstrapWatermark(ctx, tx)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO sync_state(key, value) VALUES ('bootstrap_mark', ?)", finalMark); err != nil {
		return err
	}
	return tx.Commit()
}

// SyncedProject is the converged state of a project produced by internal/sync.
type SyncedProject struct {
	UID      string
	Name     string
	Color    string
	Archived bool
	Position int64
	Deleted  bool
}

// SyncedTask is the converged state of a task produced by internal/sync.
type SyncedTask struct {
	UID                string
	ProjectUID         string
	ParentUID          string
	SortKey            string
	Position           int64
	Title              string
	Status             string
	Priority           string
	Markers            []string
	Owner              string
	Notes              string
	Link               string
	Links              []TaskLink
	Tags               []string
	AcceptanceCriteria []AcceptanceCriterion
	FocusSeconds       int64
	CreatedAt          string
	UpdatedAt          string
	CompletedAt        string
	DueAt              string
	DeferUntil         string
	RecurrenceRule     string
	Dependencies       []DepSyncRef
	Images             []SyncedImageBlob
	Deleted            bool
}

// SyncedImageBlob carries verified image bytes ready to attach locally.
type SyncedImageBlob struct {
	Name   string
	Mime   string
	SHA256 string
	Data   []byte
}

// SyncApplyPayload bundles all converged entities and remote ops to commit atomically.
type SyncApplyPayload struct {
	Projects        []SyncedProject
	Tasks           []SyncedTask
	RemoteOps       []OpLogEntry
	MergedVC        map[string]uint64
	SyncedSeq       int64
	ExtraSyncStates map[string]string
}

// SyncApplyResult summarizes what changed locally during sync apply.
type SyncApplyResult struct {
	Revision        int64
	AppliedProjects int
	AppliedTasks    int
	DeletedTasks    int
	DownloadedBlobs int
}

// ApplySyncedState atomically reconciles converged projects, tasks, dependencies,
// and verified image blobs into SQLite without emitting duplicate local op_log entries.
func (s *Store) ApplySyncedState(ctx context.Context, payload SyncApplyPayload) (SyncApplyResult, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return SyncApplyResult{}, err
	}
	defer tx.Rollback()

	var res SyncApplyResult
	changed := false

	// 1. Persist all remote ops idempotently into op_log using a prepared statement.
	if len(payload.RemoteOps) > 0 {
		opStmt, err := tx.PrepareContext(ctx, `INSERT OR IGNORE INTO op_log
			(op_id, client_id, entity_type, entity_id, action, payload, vclock, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
		if err != nil {
			return SyncApplyResult{}, err
		}
		for _, op := range payload.RemoteOps {
			if _, err := opStmt.ExecContext(ctx,
				op.OpID, op.ClientID, op.EntityType, op.EntityID, op.Action, op.Payload, op.VClock, op.CreatedAt); err != nil {
				opStmt.Close()
				return SyncApplyResult{}, err
			}
		}
		opStmt.Close()
	}

	// Bulk-preload local:project: and local:task: UID mappings via PK range seeks.
	loadLocalPrefix := func(entityType string) (map[string]int64, error) {
		prefix := "local:" + entityType + ":"
		upper, _ := nextPrefixBound(prefix)
		rows, err := tx.QueryContext(ctx, "SELECT key, value FROM sync_state WHERE key >= ? AND key < ?", prefix, upper)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := make(map[string]int64)
		for rows.Next() {
			var k, v string
			if err := rows.Scan(&k, &v); err != nil {
				return nil, err
			}
			if id, perr := strconv.ParseInt(v, 10, 64); perr == nil && id > 0 {
				out[strings.TrimPrefix(k, prefix)] = id
			}
		}
		return out, rows.Err()
	}
	projUIDToLocal, err := loadLocalPrefix("project")
	if err != nil {
		return SyncApplyResult{}, err
	}
	taskUIDToLocal, err := loadLocalPrefix("task")
	if err != nil {
		return SyncApplyResult{}, err
	}

	syncBindStmt, err := tx.PrepareContext(ctx, "INSERT OR REPLACE INTO sync_state(key, value) VALUES (?, ?)")
	if err != nil {
		return SyncApplyResult{}, err
	}
	defer syncBindStmt.Close()
	bindUID := func(entityType, uid string, localID int64) error {
		if _, err := syncBindStmt.ExecContext(ctx, fmt.Sprintf("uid:%s:%d", entityType, localID), uid); err != nil {
			return err
		}
		_, err := syncBindStmt.ExecContext(ctx, fmt.Sprintf("local:%s:%s", entityType, uid), strconv.FormatInt(localID, 10))
		return err
	}

	// Preload existing projects.
	type curProj struct {
		name, color string
		archived    int
		pos         int64
	}
	existingProjects := make(map[int64]curProj)
	var maxProjPos int64
	pRows, err := tx.QueryContext(ctx, "SELECT id, name, color, archived, position FROM projects")
	if err != nil {
		return SyncApplyResult{}, err
	}
	for pRows.Next() {
		var id int64
		var cp curProj
		if err := pRows.Scan(&id, &cp.name, &cp.color, &cp.archived, &cp.pos); err != nil {
			pRows.Close()
			return SyncApplyResult{}, err
		}
		existingProjects[id] = cp
		if cp.pos > maxProjPos {
			maxProjPos = cp.pos
		}
	}
	if err := pRows.Err(); err != nil {
		pRows.Close()
		return SyncApplyResult{}, err
	}
	pRows.Close()

	// 2. Reconcile active projects first.
	projLocalByUID := make(map[string]int64, len(payload.Projects))
	for _, sp := range payload.Projects {
		if sp.Deleted {
			continue
		}
		localID, found := projUIDToLocal[sp.UID]
		var cp curProj
		if found {
			cp, found = existingProjects[localID]
		}
		archivedInt := 0
		if sp.Archived {
			archivedInt = 1
		}
		name := strings.TrimSpace(sp.Name)
		if name == "" {
			name = "Synced Project"
		}
		color := sp.Color
		if color == "" {
			color = "blue"
		}
		if !found {
			pos := sp.Position
			if pos < 1 {
				maxProjPos++
				pos = maxProjPos
			} else if pos > maxProjPos {
				maxProjPos = pos
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO projects(name, color, archived, position) VALUES (?, ?, ?, ?) RETURNING id`,
				name, color, archivedInt, pos).Scan(&localID); err != nil {
				return SyncApplyResult{}, err
			}
			if err := bindUID("project", sp.UID, localID); err != nil {
				return SyncApplyResult{}, err
			}
			projUIDToLocal[sp.UID] = localID
			existingProjects[localID] = curProj{name: name, color: color, archived: archivedInt, pos: pos}
			res.AppliedProjects++
			changed = true
		} else {
			pos := sp.Position
			if pos < 1 {
				pos = cp.pos
			}
			if cp.name != name || cp.color != color || cp.archived != archivedInt || cp.pos != pos {
				if _, err := tx.ExecContext(ctx, "UPDATE projects SET name = ?, color = ?, archived = ?, position = ?, version = version + 1 WHERE id = ?",
					name, color, archivedInt, pos, localID); err != nil {
					return SyncApplyResult{}, err
				}
				existingProjects[localID] = curProj{name: name, color: color, archived: archivedInt, pos: pos}
				res.AppliedProjects++
				changed = true
			}
		}
		projLocalByUID[sp.UID] = localID
	}

	// Preload existing tasks (hot + task_bodies) and dependencies in 2 bulk queries.
	type curTaskRow struct {
		projectID, parentID, position, focusSeconds int64
		title, status, priority, rawMarkers, owner  string
		rawTags, sortKey, createdAt, updatedAt      string
		completedAt, dueAt, deferUntil, recRule     string
		notes, link, rawLinks, rawCriteria          string
	}
	existingTasks := make(map[int64]curTaskRow)
	tRows, err := tx.QueryContext(ctx, `SELECT t.id, t.project_id, COALESCE(t.parent_id, 0), t.position, t.focus_seconds,
		t.title, t.status, t.priority, t.markers, t.owner, t.tags, t.sort_key,
		t.created_at, t.updated_at, t.completed_at, t.due_at, t.defer_until, t.recurrence_rule,
		COALESCE(b.notes, ''), COALESCE(b.link, ''), COALESCE(b.links, '[]'), COALESCE(b.acceptance_criteria, '[]')
		FROM tasks AS t LEFT JOIN task_bodies AS b ON b.task_id = t.id`)
	if err != nil {
		return SyncApplyResult{}, err
	}
	for tRows.Next() {
		var id int64
		var ct curTaskRow
		if err := tRows.Scan(&id, &ct.projectID, &ct.parentID, &ct.position, &ct.focusSeconds,
			&ct.title, &ct.status, &ct.priority, &ct.rawMarkers, &ct.owner, &ct.rawTags, &ct.sortKey,
			&ct.createdAt, &ct.updatedAt, &ct.completedAt, &ct.dueAt, &ct.deferUntil, &ct.recRule,
			&ct.notes, &ct.link, &ct.rawLinks, &ct.rawCriteria); err != nil {
			tRows.Close()
			return SyncApplyResult{}, err
		}
		existingTasks[id] = ct
	}
	if err := tRows.Err(); err != nil {
		tRows.Close()
		return SyncApplyResult{}, err
	}
	tRows.Close()

	// 3. Remove deleted tasks first (clear parent links, search indexes, and dependencies safely).
	for _, st := range payload.Tasks {
		if !st.Deleted {
			continue
		}
		localID, found := taskUIDToLocal[st.UID]
		if !found {
			continue
		}
		ct, exists := existingTasks[localID]
		if !exists {
			continue
		}
		if _, err := tx.ExecContext(ctx, "UPDATE tasks SET parent_id = NULL WHERE parent_id = ?", localID); err != nil {
			return SyncApplyResult{}, err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM dependencies WHERE task_id = ? OR prerequisite_id = ?", localID, localID); err != nil {
			return SyncApplyResult{}, err
		}
		if err := deleteTaskSearchAndRefsTx(ctx, tx, s.fts5, localID, taskSearchText{
			title: ct.title, notes: ct.notes, owner: ct.owner,
			rawMarkers: ct.rawMarkers, rawTags: ct.rawTags, link: ct.link, rawLinks: ct.rawLinks,
		}); err != nil {
			return SyncApplyResult{}, err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM tasks WHERE id = ?", localID); err != nil {
			return SyncApplyResult{}, err
		}
		delete(existingTasks, localID)
		res.DeletedTasks++
		changed = true
	}

	// 4. Upsert active tasks (parent_id set in pass 2 after all local IDs exist).
	type siblingBucket struct {
		projUID   string
		parentUID string
	}
	buckets := make(map[siblingBucket][]string)
	taskByUID := make(map[string]SyncedTask, len(payload.Tasks))
	for _, st := range payload.Tasks {
		taskByUID[st.UID] = st
		if st.Deleted {
			continue
		}
		b := siblingBucket{projUID: st.ProjectUID, parentUID: st.ParentUID}
		buckets[b] = append(buckets[b], st.UID)
	}
	derivedPos := make(map[string]int64, len(payload.Tasks))
	for _, uids := range buckets {
		slices.SortFunc(uids, func(a, b string) int {
			ta, tb := taskByUID[a], taskByUID[b]
			if ta.SortKey != tb.SortKey {
				return strings.Compare(ta.SortKey, tb.SortKey)
			}
			return strings.Compare(a, b)
		})
		for idx, u := range uids {
			derivedPos[u] = int64(idx+1) * positionStep
		}
	}

	var insTaskStmt, updTaskStmt, updParentStmt *sql.Stmt
	defer func() {
		if insTaskStmt != nil {
			insTaskStmt.Close()
		}
		if updTaskStmt != nil {
			updTaskStmt.Close()
		}
		if updParentStmt != nil {
			updParentStmt.Close()
		}
	}()

	taskLocalByUID := make(map[string]int64, len(payload.Tasks))
	for _, st := range payload.Tasks {
		if st.Deleted {
			continue
		}
		projID, ok := projLocalByUID[st.ProjectUID]
		if !ok || projID == 0 {
			continue
		}
		localID, found := taskUIDToLocal[st.UID]
		var cur curTaskRow
		if found {
			cur, found = existingTasks[localID]
		}
		status := st.Status
		if validateStatus(status) != nil {
			status = "todo"
		}
		priority := st.Priority
		if validatePriority(priority) != nil {
			priority = ""
		}
		recRule := st.RecurrenceRule
		if validateRecurrenceRule(recRule) != nil {
			recRule = ""
		}
		sortKey := st.SortKey
		if sortKey == "" || ValidateSortKey(sortKey) != nil {
			sortKey = "a0"
		}
		pos := derivedPos[st.UID]
		if pos == 0 {
			pos = positionStep
		}
		createdAt := st.CreatedAt
		if createdAt == "" {
			createdAt = nowUTC()
		}
		updatedAt := st.UpdatedAt
		if updatedAt == "" {
			updatedAt = createdAt
		}
		completedAt := st.CompletedAt
		if status != "done" {
			completedAt = ""
		} else if completedAt == "" {
			completedAt = updatedAt
		}
		rawMarkers := encodeMarkers(st.Markers)
		rawTags := encodeTags(st.Tags)
		rawLinks := encodeTaskLinks(st.Links)
		rawCriteria := encodeAcceptanceCriteria(st.AcceptanceCriteria)
		if !found {
			if insTaskStmt == nil {
				insTaskStmt, err = tx.PrepareContext(ctx, `INSERT INTO tasks(
					project_id, title, status, priority, markers, owner, notes, link, links, tags,
					acceptance_criteria, focus_seconds, note_snippet, has_link, acceptance_total, acceptance_done,
					created_at, updated_at, completed_at, due_at, defer_until, recurrence_rule,
					parent_id, position, sort_key
				) VALUES (?, ?, ?, ?, ?, ?, '', '', '[]', ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?) RETURNING id`)
				if err != nil {
					return SyncApplyResult{}, err
				}
			}
			snippet, hasLinkInt, accTotal, accDone := recomputeTaskDenorm(st.Notes, st.Link, rawLinks, rawCriteria)
			focus := max(st.FocusSeconds, 0)
			if err := insTaskStmt.QueryRowContext(ctx,
				projID, st.Title, status, priority, rawMarkers, st.Owner, rawTags, focus,
				snippet, hasLinkInt, accTotal, accDone,
				createdAt, updatedAt, completedAt, st.DueAt, st.DeferUntil, recRule,
				pos, sortKey).Scan(&localID); err != nil {
				return SyncApplyResult{}, err
			}
			if st.Notes != "" || st.Link != "" || rawLinks != "[]" || rawCriteria != "[]" {
				if err := upsertTaskBodyTx(ctx, tx, localID, st.Notes, st.Link, rawLinks, rawCriteria); err != nil {
					return SyncApplyResult{}, err
				}
			}
			if err := syncTaskSearchAndRefsTx(ctx, tx, s.fts5, localID, nil, taskSearchText{
				title: st.Title, notes: st.Notes, owner: st.Owner,
				rawMarkers: rawMarkers, rawTags: rawTags, link: st.Link, rawLinks: rawLinks,
			}); err != nil {
				return SyncApplyResult{}, err
			}
			if err := bindUID("task", st.UID, localID); err != nil {
				return SyncApplyResult{}, err
			}
			taskUIDToLocal[st.UID] = localID
			existingTasks[localID] = curTaskRow{
				projectID: projID, position: pos, focusSeconds: focus,
				title: st.Title, status: status, priority: priority, rawMarkers: rawMarkers,
				owner: st.Owner, rawTags: rawTags, sortKey: sortKey,
				createdAt: createdAt, updatedAt: updatedAt, completedAt: completedAt,
				dueAt: st.DueAt, deferUntil: st.DeferUntil, recRule: recRule,
				notes: st.Notes, link: st.Link, rawLinks: rawLinks, rawCriteria: rawCriteria,
			}
			res.AppliedTasks++
			changed = true
		} else {
			nextFocus := max(st.FocusSeconds, cur.focusSeconds)
			bodyChanged := cur.notes != st.Notes || cur.link != st.Link || cur.rawLinks != rawLinks || cur.rawCriteria != rawCriteria
			if cur.projectID != projID || cur.title != st.Title || cur.status != status ||
				cur.priority != priority || cur.rawMarkers != rawMarkers ||
				cur.owner != st.Owner || bodyChanged ||
				cur.rawTags != rawTags || cur.focusSeconds != nextFocus ||
				cur.dueAt != st.DueAt || cur.deferUntil != st.DeferUntil ||
				cur.recRule != recRule || cur.sortKey != sortKey || cur.position != pos ||
				cur.completedAt != completedAt {
				if updTaskStmt == nil {
					updTaskStmt, err = tx.PrepareContext(ctx, `UPDATE tasks SET
						project_id = ?, title = ?, status = ?, priority = ?, markers = ?, owner = ?,
						tags = ?, focus_seconds = ?, note_snippet = ?, has_link = ?, acceptance_total = ?, acceptance_done = ?,
						updated_at = ?, completed_at = ?,
						due_at = ?, defer_until = ?, recurrence_rule = ?, position = ?, sort_key = ?,
						version = version + 1 WHERE id = ?`)
					if err != nil {
						return SyncApplyResult{}, err
					}
				}
				snippet, hasLinkInt, accTotal, accDone := recomputeTaskDenorm(st.Notes, st.Link, rawLinks, rawCriteria)
				if _, err := updTaskStmt.ExecContext(ctx,
					projID, st.Title, status, priority, rawMarkers, st.Owner,
					rawTags, nextFocus, snippet, hasLinkInt, accTotal, accDone,
					updatedAt, completedAt, st.DueAt, st.DeferUntil, recRule, pos, sortKey, localID); err != nil {
					return SyncApplyResult{}, err
				}
				if bodyChanged {
					if err := upsertTaskBodyTx(ctx, tx, localID, st.Notes, st.Link, rawLinks, rawCriteria); err != nil {
						return SyncApplyResult{}, err
					}
				}
				oldText := taskSearchText{
					title: cur.title, notes: cur.notes, owner: cur.owner,
					rawMarkers: cur.rawMarkers, rawTags: cur.rawTags, link: cur.link, rawLinks: cur.rawLinks,
				}
				newText := taskSearchText{
					title: st.Title, notes: st.Notes, owner: st.Owner,
					rawMarkers: rawMarkers, rawTags: rawTags, link: st.Link, rawLinks: rawLinks,
				}
				if err := syncTaskSearchAndRefsTx(ctx, tx, s.fts5, localID, &oldText, newText); err != nil {
					return SyncApplyResult{}, err
				}
				cur.projectID, cur.position, cur.focusSeconds = projID, pos, nextFocus
				cur.title, cur.status, cur.priority, cur.rawMarkers = st.Title, status, priority, rawMarkers
				cur.owner, cur.rawTags, cur.sortKey = st.Owner, rawTags, sortKey
				cur.updatedAt, cur.completedAt, cur.dueAt, cur.deferUntil, cur.recRule = updatedAt, completedAt, st.DueAt, st.DeferUntil, recRule
				cur.notes, cur.link, cur.rawLinks, cur.rawCriteria = st.Notes, st.Link, rawLinks, rawCriteria
				existingTasks[localID] = cur
				res.AppliedTasks++
				changed = true
			}
		}
		taskLocalByUID[st.UID] = localID
	}

	// 5. Reconcile parent pointers (already guaranteed cycle-free by ResolveTree).
	for _, st := range payload.Tasks {
		if st.Deleted {
			continue
		}
		localID, ok := taskLocalByUID[st.UID]
		if !ok {
			continue
		}
		var targetParent int64
		if st.ParentUID != "" {
			if pid, exists := taskLocalByUID[st.ParentUID]; exists && pid != localID {
				targetParent = pid
			}
		}
		cur := existingTasks[localID]
		if cur.parentID != targetParent {
			if updParentStmt == nil {
				updParentStmt, err = tx.PrepareContext(ctx, "UPDATE tasks SET parent_id = NULLIF(?, 0), version = version + 1 WHERE id = ?")
				if err != nil {
					return SyncApplyResult{}, err
				}
			}
			if _, err := updParentStmt.ExecContext(ctx, targetParent, localID); err != nil {
				return SyncApplyResult{}, err
			}
			cur.parentID = targetParent
			existingTasks[localID] = cur
			changed = true
		}
	}

	// 6. Bulk-preload existing dependencies and diff before rewriting; attach new image blobs.
	existingDeps := make(map[int64]map[int64]string)
	dRows, err := tx.QueryContext(ctx, "SELECT task_id, prerequisite_id, kind FROM dependencies")
	if err != nil {
		return SyncApplyResult{}, err
	}
	for dRows.Next() {
		var tid, pid int64
		var kind string
		if err := dRows.Scan(&tid, &pid, &kind); err != nil {
			dRows.Close()
			return SyncApplyResult{}, err
		}
		if kind == "" {
			kind = DepKindBlocks
		}
		m := existingDeps[tid]
		if m == nil {
			m = make(map[int64]string)
			existingDeps[tid] = m
		}
		m[pid] = kind
	}
	if err := dRows.Err(); err != nil {
		dRows.Close()
		return SyncApplyResult{}, err
	}
	dRows.Close()

	for _, st := range payload.Tasks {
		if st.Deleted {
			continue
		}
		localID, ok := taskLocalByUID[st.UID]
		if !ok {
			continue
		}
		desired := make(map[int64]string, len(st.Dependencies))
		for _, dep := range st.Dependencies {
			prereqID, exists := taskLocalByUID[dep.PrerequisiteUID]
			if !exists || prereqID == localID {
				continue
			}
			kind := dep.Kind
			if validateDependencyKind(kind) != nil {
				kind = DepKindBlocks
			}
			desired[prereqID] = kind
		}
		curDeps := existingDeps[localID]
		depsEqual := len(curDeps) == len(desired)
		if depsEqual {
			for pid, k := range desired {
				if curDeps[pid] != k {
					depsEqual = false
					break
				}
			}
		}
		if !depsEqual {
			if _, err := tx.ExecContext(ctx, "DELETE FROM dependencies WHERE task_id = ?", localID); err != nil {
				return SyncApplyResult{}, err
			}
			for pid, k := range desired {
				if err := insertTypedEdge(ctx, tx, localID, pid, k); err != nil {
					return SyncApplyResult{}, err
				}
			}
			changed = true
		}
		if len(st.Images) > 0 {
			existingRefs, err := readTaskImageSyncRefsTx(ctx, tx, localID)
			if err != nil {
				return SyncApplyResult{}, err
			}
			existingHashes := make(map[string]bool, len(existingRefs))
			for _, ref := range existingRefs {
				existingHashes[ref.SHA256] = true
			}
			addedImg := false
			for _, img := range st.Images {
				if existingHashes[img.SHA256] || len(img.Data) == 0 {
					continue
				}
				mime, thumb, err := makeThumbnail(img.Data)
				if err != nil {
					continue
				}
				sha := img.SHA256
				if sha == "" {
					sha = computeSHA256Hex(img.Data)
				}
				if _, err := tx.ExecContext(ctx, `INSERT INTO task_images(task_id, name, mime, original, thumbnail, sha256, size_bytes) VALUES (?, ?, ?, ?, ?, ?, ?)`,
					localID, imageName(img.Name), mime, img.Data, thumb, sha, int64(len(img.Data))); err != nil {
					return SyncApplyResult{}, err
				}
				existingHashes[sha] = true
				res.DownloadedBlobs++
				addedImg = true
				changed = true
			}
			if addedImg {
				if err := updateTaskImageStatsTx(ctx, tx, localID); err != nil {
					return SyncApplyResult{}, err
				}
			}
		}
	}

	// 7. Remove deleted projects (if empty).
	for _, sp := range payload.Projects {
		if !sp.Deleted {
			continue
		}
		localID, found := projUIDToLocal[sp.UID]
		if !found {
			continue
		}
		var hasTasks bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM tasks WHERE project_id = ?)", localID).Scan(&hasTasks); err != nil {
			return SyncApplyResult{}, err
		}
		if !hasTasks {
			if _, err := tx.ExecContext(ctx, "DELETE FROM projects WHERE id = ?", localID); err != nil {
				return SyncApplyResult{}, err
			}
			changed = true
		}
	}

	// 8. Save merged vclock, synced seq, extra sync markers, and updated bootstrap watermark.
	if payload.MergedVC != nil {
		if err := saveVClockTx(ctx, tx, payload.MergedVC); err != nil {
			return SyncApplyResult{}, err
		}
	}
	if payload.SyncedSeq > 0 {
		if _, err := syncBindStmt.ExecContext(ctx, "synced_seq", strconv.FormatInt(payload.SyncedSeq, 10)); err != nil {
			return SyncApplyResult{}, err
		}
	}
	for k, v := range payload.ExtraSyncStates {
		if _, err := syncBindStmt.ExecContext(ctx, k, v); err != nil {
			return SyncApplyResult{}, err
		}
	}

	if changed {
		if err := tx.QueryRowContext(ctx, "UPDATE workspace_meta SET revision = revision + 1 RETURNING revision").Scan(&res.Revision); err != nil {
			return SyncApplyResult{}, err
		}
		if err := bumpAllProjectRevisionsTx(ctx, tx); err != nil {
			return SyncApplyResult{}, err
		}
	} else {
		if err := tx.QueryRowContext(ctx, "SELECT revision FROM workspace_meta").Scan(&res.Revision); err != nil {
			return SyncApplyResult{}, err
		}
	}
	if mark, merr := readBootstrapWatermark(ctx, tx); merr == nil {
		if _, err := syncBindStmt.ExecContext(ctx, "bootstrap_mark", mark); err != nil {
			return SyncApplyResult{}, err
		}
	}
	return res, tx.Commit()
}

// ApplySyncedTaskDeltas applies a small set of causally-dominating, non-structural
// task updates in O(K) time without scanning the entire tasks table or dependencies table.
// If any task is new, deleted, reparented, moved across projects, reordered, or carries
// new images or unknown prerequisites, it rolls back cleanly and returns applied=false
// so the caller falls back to full ApplySyncedState.
func (s *Store) ApplySyncedTaskDeltas(ctx context.Context, tasks []SyncedTask, remoteOps []OpLogEntry, mergedVC map[string]uint64, syncedSeq int64, extraSyncStates map[string]string) (SyncApplyResult, bool, error) {
	if len(tasks) == 0 {
		return SyncApplyResult{}, false, nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return SyncApplyResult{}, false, err
	}
	defer tx.Rollback()

	lookupLocal := func(entityType, uid string) (int64, bool, error) {
		var raw string
		err := tx.QueryRowContext(ctx, "SELECT value FROM sync_state WHERE key = ?", "local:"+entityType+":"+uid).Scan(&raw)
		if errors.Is(err, sql.ErrNoRows) {
			return 0, false, nil
		}
		if err != nil {
			return 0, false, err
		}
		id, perr := strconv.ParseInt(raw, 10, 64)
		if perr != nil || id <= 0 {
			return 0, false, nil
		}
		return id, true, nil
	}

	type curTaskRow struct {
		projectID, parentID, position, focusSeconds int64
		title, status, priority, rawMarkers, owner  string
		rawTags, sortKey, createdAt, updatedAt      string
		completedAt, dueAt, deferUntil, recRule     string
		notes, link, rawLinks, rawCriteria          string
	}
	type plannedUpdate struct {
		st          SyncedTask
		localID     int64
		projID      int64
		cur         curTaskRow
		desiredDeps map[int64]string
	}

	// Phase 1: validate ALL preconditions before mutating anything.
	plans := make([]plannedUpdate, 0, len(tasks))
	for _, st := range tasks {
		if st.Deleted || len(st.Images) > 0 || st.ParentUID == "__DELETED__" {
			return SyncApplyResult{}, false, nil
		}
		localID, ok, err := lookupLocal("task", st.UID)
		if err != nil {
			return SyncApplyResult{}, false, err
		}
		if !ok {
			return SyncApplyResult{}, false, nil
		}
		projID, ok, err := lookupLocal("project", st.ProjectUID)
		if err != nil {
			return SyncApplyResult{}, false, err
		}
		if !ok {
			return SyncApplyResult{}, false, nil
		}
		var cur curTaskRow
		err = tx.QueryRowContext(ctx, `SELECT t.project_id, COALESCE(t.parent_id, 0), t.position, t.focus_seconds,
			t.title, t.status, t.priority, t.markers, t.owner, t.tags, t.sort_key,
			t.created_at, t.updated_at, t.completed_at, t.due_at, t.defer_until, t.recurrence_rule,
			COALESCE(b.notes, ''), COALESCE(b.link, ''), COALESCE(b.links, '[]'), COALESCE(b.acceptance_criteria, '[]')
			FROM tasks AS t LEFT JOIN task_bodies AS b ON b.task_id = t.id WHERE t.id = ?`, localID).
			Scan(&cur.projectID, &cur.parentID, &cur.position, &cur.focusSeconds,
				&cur.title, &cur.status, &cur.priority, &cur.rawMarkers, &cur.owner, &cur.rawTags, &cur.sortKey,
				&cur.createdAt, &cur.updatedAt, &cur.completedAt, &cur.dueAt, &cur.deferUntil, &cur.recRule,
				&cur.notes, &cur.link, &cur.rawLinks, &cur.rawCriteria)
		if errors.Is(err, sql.ErrNoRows) {
			return SyncApplyResult{}, false, nil
		}
		if err != nil {
			return SyncApplyResult{}, false, err
		}
		if cur.projectID != projID {
			return SyncApplyResult{}, false, nil
		}
		var expectedParent int64
		if st.ParentUID != "" {
			pid, pok, perr := lookupLocal("task", st.ParentUID)
			if perr != nil {
				return SyncApplyResult{}, false, perr
			}
			if !pok {
				return SyncApplyResult{}, false, nil
			}
			expectedParent = pid
		}
		if cur.parentID != expectedParent {
			return SyncApplyResult{}, false, nil
		}
		sortKey := st.SortKey
		if sortKey == "" || ValidateSortKey(sortKey) != nil {
			sortKey = "a0"
		}
		if cur.sortKey != sortKey {
			return SyncApplyResult{}, false, nil
		}
		desiredDeps := make(map[int64]string, len(st.Dependencies))
		for _, dep := range st.Dependencies {
			prereqID, dok, derr := lookupLocal("task", dep.PrerequisiteUID)
			if derr != nil {
				return SyncApplyResult{}, false, derr
			}
			if !dok {
				return SyncApplyResult{}, false, nil
			}
			if prereqID == localID {
				continue
			}
			var prereqExists bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM tasks WHERE id = ?)", prereqID).Scan(&prereqExists); err != nil {
				return SyncApplyResult{}, false, err
			}
			if !prereqExists {
				return SyncApplyResult{}, false, nil
			}
			k := dep.Kind
			if validateDependencyKind(k) != nil {
				k = DepKindBlocks
			}
			desiredDeps[prereqID] = k
		}
		plans = append(plans, plannedUpdate{
			st:          st,
			localID:     localID,
			projID:      projID,
			cur:         cur,
			desiredDeps: desiredDeps,
		})
	}

	// Phase 2: apply remote ops and O(K) task updates atomically.
	var res SyncApplyResult
	changed := false
	touchedProjects := make(map[int64]struct{}, len(plans))

	if len(remoteOps) > 0 {
		opStmt, err := tx.PrepareContext(ctx, `INSERT OR IGNORE INTO op_log
			(op_id, client_id, entity_type, entity_id, action, payload, vclock, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
		if err != nil {
			return SyncApplyResult{}, false, err
		}
		for _, op := range remoteOps {
			if _, err := opStmt.ExecContext(ctx,
				op.OpID, op.ClientID, op.EntityType, op.EntityID, op.Action, op.Payload, op.VClock, op.CreatedAt); err != nil {
				opStmt.Close()
				return SyncApplyResult{}, false, err
			}
		}
		opStmt.Close()
	}

	for _, p := range plans {
		st, cur, localID := p.st, p.cur, p.localID
		status := st.Status
		if validateStatus(status) != nil {
			status = "todo"
		}
		priority := st.Priority
		if validatePriority(priority) != nil {
			priority = ""
		}
		recRule := st.RecurrenceRule
		if validateRecurrenceRule(recRule) != nil {
			recRule = ""
		}
		createdAt := st.CreatedAt
		if createdAt == "" {
			createdAt = cur.createdAt
		}
		updatedAt := st.UpdatedAt
		if updatedAt == "" {
			updatedAt = createdAt
		}
		completedAt := st.CompletedAt
		if status != "done" {
			completedAt = ""
		} else if completedAt == "" {
			completedAt = updatedAt
		}
		rawMarkers := encodeMarkers(st.Markers)
		rawTags := encodeTags(st.Tags)
		rawLinks := encodeTaskLinks(st.Links)
		rawCriteria := encodeAcceptanceCriteria(st.AcceptanceCriteria)
		nextFocus := max(st.FocusSeconds, cur.focusSeconds)
		bodyChanged := cur.notes != st.Notes || cur.link != st.Link || cur.rawLinks != rawLinks || cur.rawCriteria != rawCriteria

		if cur.title != st.Title || cur.status != status || cur.priority != priority ||
			cur.rawMarkers != rawMarkers || cur.owner != st.Owner || bodyChanged ||
			cur.rawTags != rawTags || cur.focusSeconds != nextFocus ||
			cur.dueAt != st.DueAt || cur.deferUntil != st.DeferUntil ||
			cur.recRule != recRule || cur.completedAt != completedAt {
			snippet, hasLinkInt, accTotal, accDone := recomputeTaskDenorm(st.Notes, st.Link, rawLinks, rawCriteria)
			if _, err := tx.ExecContext(ctx, `UPDATE tasks SET
				title = ?, status = ?, priority = ?, markers = ?, owner = ?,
				tags = ?, focus_seconds = ?, note_snippet = ?, has_link = ?, acceptance_total = ?, acceptance_done = ?,
				updated_at = ?, completed_at = ?, due_at = ?, defer_until = ?, recurrence_rule = ?,
				version = version + 1 WHERE id = ?`,
				st.Title, status, priority, rawMarkers, st.Owner,
				rawTags, nextFocus, snippet, hasLinkInt, accTotal, accDone,
				updatedAt, completedAt, st.DueAt, st.DeferUntil, recRule, localID); err != nil {
				return SyncApplyResult{}, false, err
			}
			if bodyChanged {
				if err := upsertTaskBodyTx(ctx, tx, localID, st.Notes, st.Link, rawLinks, rawCriteria); err != nil {
					return SyncApplyResult{}, false, err
				}
			}
			oldText := taskSearchText{
				title: cur.title, notes: cur.notes, owner: cur.owner,
				rawMarkers: cur.rawMarkers, rawTags: cur.rawTags, link: cur.link, rawLinks: cur.rawLinks,
			}
			newText := taskSearchText{
				title: st.Title, notes: st.Notes, owner: st.Owner,
				rawMarkers: rawMarkers, rawTags: rawTags, link: st.Link, rawLinks: rawLinks,
			}
			if err := syncTaskSearchAndRefsTx(ctx, tx, s.fts5, localID, &oldText, newText); err != nil {
				return SyncApplyResult{}, false, err
			}
			res.AppliedTasks++
			touchedProjects[p.projID] = struct{}{}
			changed = true
		}

		// Diff dependencies for this task only.
		curDeps := make(map[int64]string)
		dRows, err := tx.QueryContext(ctx, "SELECT prerequisite_id, kind FROM dependencies WHERE task_id = ?", localID)
		if err != nil {
			return SyncApplyResult{}, false, err
		}
		for dRows.Next() {
			var pid int64
			var k string
			if err := dRows.Scan(&pid, &k); err != nil {
				dRows.Close()
				return SyncApplyResult{}, false, err
			}
			if k == "" {
				k = DepKindBlocks
			}
			curDeps[pid] = k
		}
		if err := dRows.Err(); err != nil {
			dRows.Close()
			return SyncApplyResult{}, false, err
		}
		dRows.Close()

		depsEqual := len(curDeps) == len(p.desiredDeps)
		if depsEqual {
			for pid, k := range p.desiredDeps {
				if curDeps[pid] != k {
					depsEqual = false
					break
				}
			}
		}
		if !depsEqual {
			if _, err := tx.ExecContext(ctx, "DELETE FROM dependencies WHERE task_id = ?", localID); err != nil {
				return SyncApplyResult{}, false, err
			}
			for pid, k := range p.desiredDeps {
				if err := insertTypedEdge(ctx, tx, localID, pid, k); err != nil {
					return SyncApplyResult{}, false, err
				}
			}
			touchedProjects[p.projID] = struct{}{}
			changed = true
		}
	}

	if mergedVC != nil {
		if err := saveVClockTx(ctx, tx, mergedVC); err != nil {
			return SyncApplyResult{}, false, err
		}
	}
	syncStmt, err := tx.PrepareContext(ctx, "INSERT OR REPLACE INTO sync_state(key, value) VALUES (?, ?)")
	if err != nil {
		return SyncApplyResult{}, false, err
	}
	defer syncStmt.Close()
	if syncedSeq > 0 {
		if _, err := syncStmt.ExecContext(ctx, "synced_seq", strconv.FormatInt(syncedSeq, 10)); err != nil {
			return SyncApplyResult{}, false, err
		}
	}
	for k, v := range extraSyncStates {
		if _, err := syncStmt.ExecContext(ctx, k, v); err != nil {
			return SyncApplyResult{}, false, err
		}
	}

	if changed {
		if err := tx.QueryRowContext(ctx, "UPDATE workspace_meta SET revision = revision + 1 RETURNING revision").Scan(&res.Revision); err != nil {
			return SyncApplyResult{}, false, err
		}
		for pid := range touchedProjects {
			if err := bumpProjectRevisionTx(ctx, tx, pid); err != nil {
				return SyncApplyResult{}, false, err
			}
		}
	} else {
		if err := tx.QueryRowContext(ctx, "SELECT revision FROM workspace_meta").Scan(&res.Revision); err != nil {
			return SyncApplyResult{}, false, err
		}
	}
	if mark, merr := readBootstrapWatermark(ctx, tx); merr == nil {
		if _, err := syncStmt.ExecContext(ctx, "bootstrap_mark", mark); err != nil {
			return SyncApplyResult{}, false, err
		}
	}
	return res, true, tx.Commit()
}

// JSONLProjectRecord is a canonical line in projects.jsonl.
type JSONLProjectRecord struct {
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	Color    string `json:"color"`
	Archived bool   `json:"archived,omitempty"`
	Position int64  `json:"position"`
}

// JSONLTaskRecord is a canonical line in tasks.jsonl.
type JSONLTaskRecord struct {
	ID                 int64                 `json:"id"`
	ProjectID          int64                 `json:"projectId"`
	ParentID           int64                 `json:"parentId,omitempty"`
	SortKey            string                `json:"sortKey"`
	Position           int64                 `json:"position"`
	Title              string                `json:"title"`
	Status             string                `json:"status"`
	Priority           string                `json:"priority,omitempty"`
	Markers            []string              `json:"markers,omitempty"`
	Owner              string                `json:"owner,omitempty"`
	Notes              string                `json:"notes,omitempty"`
	Link               string                `json:"link,omitempty"`
	Links              []TaskLink            `json:"links,omitempty"`
	Tags               []string              `json:"tags,omitempty"`
	AcceptanceCriteria []AcceptanceCriterion `json:"acceptanceCriteria,omitempty"`
	FocusSeconds       int64                 `json:"focusSeconds,omitempty"`
	CreatedAt          string                `json:"createdAt,omitempty"`
	UpdatedAt          string                `json:"updatedAt,omitempty"`
	CompletedAt        string                `json:"completedAt,omitempty"`
	DueAt              string                `json:"dueAt,omitempty"`
	DeferUntil         string                `json:"deferUntil,omitempty"`
	RecurrenceRule     string                `json:"recurrenceRule,omitempty"`
}

// JSONLDependencyRecord is a canonical line in dependencies.jsonl.
type JSONLDependencyRecord struct {
	TaskID         int64  `json:"taskId"`
	PrerequisiteID int64  `json:"prerequisiteId"`
	Kind           string `json:"kind"`
}

// JSONLImportResult reports entities imported from Git-friendly JSONL files.
type JSONLImportResult struct {
	Revision     int64 `json:"revision"`
	Projects     int   `json:"projects"`
	Tasks        int   `json:"tasks"`
	Dependencies int   `json:"dependencies"`
}

// ImportJSONLRecords imports canonical JSONL projection records transactionally
// into the workspace as new/merged projects and tasks.
func (s *Store) ImportJSONLRecords(ctx context.Context, projects []JSONLProjectRecord, tasks []JSONLTaskRecord, deps []JSONLDependencyRecord) (JSONLImportResult, error) {
	if len(projects) == 0 && len(tasks) > 0 {
		return JSONLImportResult{}, InvalidInput("JSONL 任务缺少对应的项目定义。")
	}
	for _, p := range projects {
		in := ProjectInput{Name: p.Name, Color: p.Color}
		if err := in.validate(); err != nil {
			return JSONLImportResult{}, err
		}
	}
	projSet := make(map[int64]bool, len(projects))
	for _, p := range projects {
		if p.ID < 1 || projSet[p.ID] {
			return JSONLImportResult{}, InvalidInput("JSONL 项目编号无效或重复。")
		}
		projSet[p.ID] = true
	}
	taskMap := make(map[int64]JSONLTaskRecord, len(tasks))
	for _, t := range tasks {
		if t.ID < 1 || taskMap[t.ID].ID != 0 || !projSet[t.ProjectID] {
			return JSONLImportResult{}, InvalidInput("JSONL 任务编号无效、重复或所属项目不存在。")
		}
		if _, err := validateTitle(t.Title); err != nil {
			return JSONLImportResult{}, err
		}
		focus := t.FocusSeconds
		fields := TaskFields{
			ProjectID: t.ProjectID, Status: t.Status, Priority: t.Priority,
			Markers: t.Markers, Owner: t.Owner, Notes: t.Notes, Link: t.Link,
			Links: t.Links, Tags: t.Tags, DueAt: t.DueAt, DeferUntil: t.DeferUntil,
			RecurrenceRule: t.RecurrenceRule, AcceptanceCriteria: t.AcceptanceCriteria,
			FocusSeconds: &focus,
		}
		if err := fields.validate(); err != nil {
			return JSONLImportResult{}, err
		}
		taskMap[t.ID] = t
	}
	for _, d := range deps {
		if d.TaskID == d.PrerequisiteID || taskMap[d.TaskID].ID == 0 || taskMap[d.PrerequisiteID].ID == 0 {
			return JSONLImportResult{}, InvalidInput("JSONL 依赖关系引用的任务不存在或自环。")
		}
		kind := d.Kind
		if kind == "" {
			kind = DepKindBlocks
		}
		if err := validateDependencyKind(kind); err != nil {
			return JSONLImportResult{}, err
		}
	}
	// Verify parent acyclicity and blocking dependency acyclicity.
	checkTasks := make([]Task, 0, len(tasks))
	depByTask := make(map[int64][]int64)
	for _, d := range deps {
		if isBlockingDependencyKind(d.Kind) {
			depByTask[d.TaskID] = append(depByTask[d.TaskID], d.PrerequisiteID)
		}
	}
	for _, t := range tasks {
		if t.ParentID != 0 && taskMap[t.ParentID].ProjectID != t.ProjectID {
			return JSONLImportResult{}, InvalidInput("JSONL 任务的上级节点无效。")
		}
		checkTasks = append(checkTasks, Task{ID: t.ID, ProjectID: t.ProjectID, ParentID: t.ParentID, DependsOn: depByTask[t.ID]})
	}
	if !backupGraphIsAcyclic(checkTasks, func(t Task) []int64 {
		if t.ParentID == 0 {
			return nil
		}
		return []int64{t.ParentID}
	}) || !backupGraphIsAcyclic(checkTasks, func(t Task) []int64 { return t.DependsOn }) {
		return JSONLImportResult{}, InvalidInput("JSONL 中的任务层级或依赖关系存在循环。")
	}

	var out JSONLImportResult
	change, err := s.write(ctx, func(tx *sql.Tx) (Change, error) {
		if len(projects) == 0 {
			return Change{Replayed: true}, nil
		}
		existingRows, err := tx.QueryContext(ctx, "SELECT name FROM projects")
		if err != nil {
			return Change{}, err
		}
		usedNames := make(map[string]bool)
		for existingRows.Next() {
			var n string
			if err := existingRows.Scan(&n); err != nil {
				existingRows.Close()
				return Change{}, err
			}
			usedNames[n] = true
		}
		if err := existingRows.Err(); err != nil {
			return Change{}, err
		}
		existingRows.Close()

		projIDMap := make(map[int64]int64, len(projects))
		addedProjects := make([]Project, 0, len(projects))
		for _, p := range projects {
			name := backupProjectName(p.Name, usedNames)
			arch := p.Archived
			created, err := insertProject(ctx, tx, ProjectInput{Name: name, Color: p.Color, Archived: &arch})
			if err != nil {
				return Change{}, err
			}
			projIDMap[p.ID] = created.ID
			usedNames[name] = true
			addedProjects = append(addedProjects, created)
		}

		taskIDMap := make(map[int64]int64, len(tasks))
		addedTasks := make([]Task, 0, len(tasks))
		inserter := newBatchTaskInserter(tx, s.fts5)
		defer inserter.close()
		for _, t := range tasks {
			focus := t.FocusSeconds
			fields := TaskFields{
				ProjectID: projIDMap[t.ProjectID], Status: t.Status, Priority: t.Priority,
				Markers: t.Markers, Owner: t.Owner, Notes: t.Notes, Link: t.Link,
				Links: t.Links, Tags: t.Tags, DueAt: t.DueAt, DeferUntil: t.DeferUntil,
				RecurrenceRule: t.RecurrenceRule, AcceptanceCriteria: t.AcceptanceCriteria,
				FocusSeconds: &focus,
			}
			_ = fields.validate()
			sk := t.SortKey
			if sk == "" || ValidateSortKey(sk) != nil {
				sk = ""
			}
			pos := t.Position
			if pos == 0 {
				pos = positionStep
			}
			created, err := inserter.insert(ctx, t.Title, fields, 0, pos, sk, t.CreatedAt, t.UpdatedAt, t.CompletedAt)
			if err != nil {
				return Change{}, err
			}
			taskIDMap[t.ID] = created.ID
			addedTasks = append(addedTasks, created)
		}
		if err := inserter.flush(ctx); err != nil {
			return Change{}, err
		}
		var parentStmt *sql.Stmt
		defer func() {
			if parentStmt != nil {
				parentStmt.Close()
			}
		}()
		for _, t := range tasks {
			if t.ParentID != 0 {
				if parentStmt == nil {
					parentStmt, err = tx.PrepareContext(ctx, "UPDATE tasks SET parent_id = ? WHERE id = ?")
					if err != nil {
						return Change{}, err
					}
				}
				if _, err := parentStmt.ExecContext(ctx, taskIDMap[t.ParentID], taskIDMap[t.ID]); err != nil {
					return Change{}, err
				}
			}
		}
		importedProjIDs := make([]int64, 0, len(projIDMap))
		for _, pid := range projIDMap {
			importedProjIDs = append(importedProjIDs, pid)
		}
		if err := backfillMissingSortKeysForProjects(ctx, tx, importedProjIDs...); err != nil {
			return Change{}, err
		}
		if len(deps) > 0 {
			edges := make([]typedDepEdge, 0, len(deps))
			for _, d := range deps {
				kind := d.Kind
				if kind == "" {
					kind = DepKindBlocks
				}
				edges = append(edges, typedDepEdge{taskID: taskIDMap[d.TaskID], prerequisiteID: taskIDMap[d.PrerequisiteID], kind: kind})
			}
			if err := batchInsertTypedEdgesTx(ctx, tx, edges); err != nil {
				return Change{}, err
			}
		}
		out.Projects = len(projects)
		out.Tasks = len(tasks)
		out.Dependencies = len(deps)
		return Change{Projects: addedProjects, Tasks: addedTasks, Reload: true}, nil
	})
	if err != nil {
		return JSONLImportResult{}, err
	}
	out.Revision = change.Revision
	return out, nil
}

// QuickCapture creates a single task rapidly in the specified project, or the
// first active (non-archived) project if projectId is 0 (creating an inbox
// project automatically if no active project exists).
func (s *Store) QuickCapture(ctx context.Context, input QuickCaptureInput) (QuickCaptureResult, Change, error) {
	title, err := validateTitle(input.Title)
	if err != nil {
		return QuickCaptureResult{}, Change{}, err
	}
	fields := TaskFields{
		ProjectID: max(input.ProjectID, 1),
		Status:    "todo",
		Priority:  input.Priority,
		Notes:     input.Notes,
		Tags:      input.Tags,
		DueAt:     input.DueAt,
	}
	if err := fields.validate(); err != nil {
		return QuickCaptureResult{}, Change{}, err
	}
	var targetProject Project
	var createdTask Task
	change, err := s.write(ctx, func(tx *sql.Tx) (Change, error) {
		var projCreated bool
		if input.ProjectID > 0 {
			var archivedInt int
			err := tx.QueryRowContext(ctx, "SELECT id, name, color, archived, version, position FROM projects WHERE id = ?", input.ProjectID).
				Scan(&targetProject.ID, &targetProject.Name, &targetProject.Color, &archivedInt, &targetProject.Version, &targetProject.Position)
			if errors.Is(err, sql.ErrNoRows) {
				return Change{}, ErrNotFound
			}
			if err != nil {
				return Change{}, err
			}
			targetProject.Archived = archivedInt != 0
		} else {
			var archivedInt int
			err := tx.QueryRowContext(ctx, "SELECT id, name, color, archived, version, position FROM projects WHERE archived = 0 ORDER BY position, id LIMIT 1").
				Scan(&targetProject.ID, &targetProject.Name, &targetProject.Color, &archivedInt, &targetProject.Version, &targetProject.Position)
			if errors.Is(err, sql.ErrNoRows) {
				targetProject, projCreated, err = inboxProject(ctx, tx)
				if err != nil {
					return Change{}, err
				}
			} else if err != nil {
				return Change{}, err
			} else {
				targetProject.Archived = archivedInt != 0
			}
		}
		fields.ProjectID = targetProject.ID
		first, _, sortKeys, positions, err := reservePlacement(ctx, tx, fields.ProjectID, 0, Placement{ParentID: 0}, 1)
		if err != nil {
			return Change{}, err
		}
		createdTask, err = insertTaskWithSortKey(ctx, tx, s.fts5, title, fields, 0, first, sortKeys[0])
		if err != nil {
			return Change{}, err
		}
		ch := Change{Tasks: []Task{createdTask}}
		if projCreated {
			ch.Projects = []Project{targetProject}
		}
		ch.includeTaskPositions(positions)
		return ch, nil
	})
	if err != nil {
		return QuickCaptureResult{}, Change{}, err
	}
	res := QuickCaptureResult{
		Revision: change.Revision,
		Project:  targetProject,
		Task:     createdTask,
		Projects: change.Projects,
		Tasks:    change.Tasks,
	}
	return res, change, nil
}
