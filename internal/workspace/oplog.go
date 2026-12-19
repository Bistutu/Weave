package workspace

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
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
	type siblingGroup struct {
		projectID int64
		parentID  int64
	}
	rows, err := tx.QueryContext(ctx, `SELECT id, project_id, COALESCE(parent_id, 0), sort_key
		FROM tasks ORDER BY project_id, COALESCE(parent_id, 0), position, id`)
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
		return err
	}
	rows.Close()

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
		for i, item := range items {
			if _, err := tx.ExecContext(ctx, "UPDATE tasks SET sort_key = ? WHERE id = ?", keys[i], item.id); err != nil {
				return err
			}
		}
	}
	return nil
}

func backfillSiblingGroupSortKeys(ctx context.Context, tx *sql.Tx, projectID, parentID int64) error {
	rows, err := tx.QueryContext(ctx, `SELECT id, sort_key FROM tasks
		WHERE project_id = ? AND parent_id IS NULLIF(?, 0)
		ORDER BY CASE WHEN sort_key = '' THEN 1 ELSE 0 END, sort_key, position, id`, projectID, parentID)
	if err != nil {
		return err
	}
	type item struct {
		id      int64
		sortKey string
	}
	var list []item
	needsFix := false
	for rows.Next() {
		var it item
		if err := rows.Scan(&it.id, &it.sortKey); err != nil {
			rows.Close()
			return err
		}
		if it.sortKey == "" || ValidateSortKey(it.sortKey) != nil {
			needsFix = true
		} else if len(list) > 0 && it.sortKey <= list[len(list)-1].sortKey {
			needsFix = true
		}
		list = append(list, it)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	if !needsFix || len(list) == 0 {
		return nil
	}
	keys, err := GenerateNSortKeysBetween("", "", len(list))
	if err != nil {
		return err
	}
	for i, it := range list {
		if _, err := tx.ExecContext(ctx, "UPDATE tasks SET sort_key = ? WHERE id = ?", keys[i], it.id); err != nil {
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

// EnsureClientID returns the persistent client ID for this workspace, creating
// one in sync_state if absent.
func (s *Store) EnsureClientID(ctx context.Context) (string, error) {
	var clientID string
	err := s.reader().QueryRowContext(ctx, "SELECT value FROM sync_state WHERE key = 'client_id'").Scan(&clientID)
	if err == nil && clientID != "" {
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
	return clientID, tx.Commit()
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

// ListSyncStatePrefix returns all sync_state entries whose key starts with prefix.
func (s *Store) ListSyncStatePrefix(ctx context.Context, prefix string) (map[string]string, error) {
	rows, err := s.reader().QueryContext(ctx, "SELECT key, value FROM sync_state WHERE key LIKE ? ORDER BY key", prefix+"%")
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

// recordChangeOpsTx writes compact op_log entries for committed workspace changes
// inside the same SQLite transaction.
func recordChangeOpsTx(ctx context.Context, tx *sql.Tx, change Change) error {
	if change.Replayed {
		return nil
	}
	if len(change.Projects) == 0 && len(change.Tasks) == 0 && change.RemovedProject == 0 &&
		change.RemovedTask == 0 && len(change.RemovedTasks) == 0 {
		return nil
	}
	clientID, err := ensureClientIDTx(ctx, tx)
	if err != nil {
		return err
	}
	vc, err := loadVClockTx(ctx, tx)
	if err != nil {
		return err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	writeOp := func(entityType string, entityID int64, action string, payload any) error {
		vc[clientID]++
		opID := fmt.Sprintf("%s:%d", clientID, vc[clientID])
		rawPayload, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		rawVC, err := json.Marshal(vc)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT OR IGNORE INTO op_log
			(op_id, client_id, entity_type, entity_id, action, payload, vclock, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			opID, clientID, entityType, entityID, action, string(rawPayload), string(rawVC), now)
		return err
	}

	for _, p := range change.Projects {
		uid, err := ensureEntityUIDTx(ctx, tx, clientID, "project", p.ID)
		if err != nil {
			return err
		}
		if err := writeOp("project", p.ID, "upsert", map[string]any{
			"uid":      uid,
			"id":       p.ID,
			"name":     p.Name,
			"color":    p.Color,
			"archived": p.Archived,
			"position": p.Position,
		}); err != nil {
			return err
		}
	}
	if change.RemovedProject != 0 {
		uid, err := ensureEntityUIDTx(ctx, tx, clientID, "project", change.RemovedProject)
		if err != nil {
			return err
		}
		if err := writeOp("project", change.RemovedProject, "delete", map[string]any{
			"uid": uid,
			"id":  change.RemovedProject,
		}); err != nil {
			return err
		}
	}
	for _, t := range change.Tasks {
		fullTask, err := readTask(ctx, tx, t.ID)
		if err != nil {
			fullTask = t
		}
		uid, err := ensureEntityUIDTx(ctx, tx, clientID, "task", fullTask.ID)
		if err != nil {
			return err
		}
		projUID, err := ensureEntityUIDTx(ctx, tx, clientID, "project", fullTask.ProjectID)
		if err != nil {
			return err
		}
		parentUID := ""
		if fullTask.ParentID != 0 {
			parentUID, err = ensureEntityUIDTx(ctx, tx, clientID, "task", fullTask.ParentID)
			if err != nil {
				return err
			}
		}
		imgRefs, err := readTaskImageSyncRefsTx(ctx, tx, fullTask.ID)
		if err != nil {
			return err
		}
		depRefs, err := readTaskDepSyncRefsTx(ctx, tx, clientID, fullTask.ID)
		if err != nil {
			return err
		}
		action := "upsert"
		if change.PreviousPlacement != nil || len(change.PreviousMoves) > 0 {
			action = "move"
		}
		if err := writeOp("task", fullTask.ID, action, map[string]any{
			"uid":            uid,
			"id":             fullTask.ID,
			"projectUid":     projUID,
			"parentUid":      parentUID,
			"sortKey":        fullTask.SortKey,
			"position":       fullTask.Position,
			"title":          fullTask.Title,
			"status":         fullTask.Status,
			"priority":       fullTask.Priority,
			"markers":        fullTask.Markers,
			"owner":          fullTask.Owner,
			"notes":          fullTask.Notes,
			"link":           fullTask.Link,
			"links":          fullTask.Links,
			"tags":               fullTask.Tags,
			"acceptanceCriteria": fullTask.AcceptanceCriteria,
			"focusSeconds":       fullTask.FocusSeconds,
			"createdAt":          fullTask.CreatedAt,
			"updatedAt":      fullTask.UpdatedAt,
			"completedAt":    fullTask.CompletedAt,
			"dueAt":          fullTask.DueAt,
			"deferUntil":     fullTask.DeferUntil,
			"recurrenceRule": fullTask.RecurrenceRule,
			"dependencies":   depRefs,
			"images":         imgRefs,
		}); err != nil {
			return err
		}
	}
	removed := change.RemovedTasks
	if len(removed) == 0 && change.RemovedTask != 0 {
		removed = []int64{change.RemovedTask}
	}
	for _, tid := range removed {
		uid, err := ensureEntityUIDTx(ctx, tx, clientID, "task", tid)
		if err != nil {
			return err
		}
		if err := writeOp("task", tid, "delete", map[string]any{
			"uid":       uid,
			"id":        tid,
			"parentUid": "__DELETED__",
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

func readTaskImageSyncRefsTx(ctx context.Context, tx *sql.Tx, taskID int64) ([]ImageSyncRef, error) {
	rows, err := tx.QueryContext(ctx, "SELECT name, mime, original FROM task_images WHERE task_id = ? ORDER BY id", taskID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var refs []ImageSyncRef
	for rows.Next() {
		var name, mime string
		var original []byte
		if err := rows.Scan(&name, &mime, &original); err != nil {
			return nil, err
		}
		sum := sha256.Sum256(original)
		refs = append(refs, ImageSyncRef{Name: name, Mime: mime, SHA256: hex.EncodeToString(sum[:])})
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

// ReadAllTaskImagesRaw returns every active task image with its SHA-256 digest.
func (s *Store) ReadAllTaskImagesRaw(ctx context.Context) ([]RawTaskImage, error) {
	rows, err := s.reader().QueryContext(ctx, "SELECT id, task_id, name, mime, original FROM task_images ORDER BY id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []RawTaskImage
	for rows.Next() {
		var img RawTaskImage
		if err := rows.Scan(&img.ID, &img.TaskID, &img.Name, &img.Mime, &img.Original); err != nil {
			return nil, err
		}
		sum := sha256.Sum256(img.Original)
		img.SHA256 = hex.EncodeToString(sum[:])
		out = append(out, img)
	}
	return out, rows.Err()
}

// BootstrapOpLog ensures every existing project, task, and image in the store
// has at least one op_log entry with stable UIDs before syncing.
func (s *Store) BootstrapOpLog(ctx context.Context) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	clientID, err := ensureClientIDTx(ctx, tx)
	if err != nil {
		return err
	}
	vc, err := loadVClockTx(ctx, tx)
	if err != nil {
		return err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)

	hasOp := func(entityType string, entityID int64) (bool, error) {
		var exists bool
		err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM op_log WHERE entity_type = ? AND entity_id = ?)", entityType, entityID).Scan(&exists)
		return exists, err
	}
	writeOp := func(entityType string, entityID int64, action string, payload any) error {
		vc[clientID]++
		opID := fmt.Sprintf("%s:%d", clientID, vc[clientID])
		rawPayload, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		rawVC, err := json.Marshal(vc)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT OR IGNORE INTO op_log
			(op_id, client_id, entity_type, entity_id, action, payload, vclock, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			opID, clientID, entityType, entityID, action, string(rawPayload), string(rawVC), now)
		return err
	}

	projects, err := readProjects(ctx, tx, false)
	if err != nil {
		return err
	}
	for _, p := range projects {
		exists, err := hasOp("project", p.ID)
		if err != nil {
			return err
		}
		if exists {
			continue
		}
		uid, err := ensureEntityUIDTx(ctx, tx, clientID, "project", p.ID)
		if err != nil {
			return err
		}
		if err := writeOp("project", p.ID, "upsert", map[string]any{
			"uid":      uid,
			"id":       p.ID,
			"name":     p.Name,
			"color":    p.Color,
			"archived": p.Archived,
			"position": p.Position,
		}); err != nil {
			return err
		}
	}

	taskRows, err := tx.QueryContext(ctx, "SELECT "+taskColumns+", notes, link, links FROM tasks ORDER BY id")
	if err != nil {
		return err
	}
	var allTasks []Task
	for taskRows.Next() {
		var t Task
		if err := scanTask(taskRows, &t, true); err != nil {
			taskRows.Close()
			return err
		}
		allTasks = append(allTasks, t)
	}
	if err := taskRows.Err(); err != nil {
		return err
	}
	taskRows.Close()

	for _, t := range allTasks {
		exists, err := hasOp("task", t.ID)
		if err != nil {
			return err
		}
		if exists {
			// Check if task has images added after its last op_log entry.
			imgRefs, err := readTaskImageSyncRefsTx(ctx, tx, t.ID)
			if err != nil {
				return err
			}
			if len(imgRefs) == 0 {
				continue
			}
			var lastPayload string
			if err := tx.QueryRowContext(ctx, "SELECT payload FROM op_log WHERE entity_type = 'task' AND entity_id = ? ORDER BY seq DESC LIMIT 1", t.ID).Scan(&lastPayload); err == nil {
				allPresent := true
				for _, ir := range imgRefs {
					if !strings.Contains(lastPayload, ir.SHA256) {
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
		imgRefs, err := readTaskImageSyncRefsTx(ctx, tx, t.ID)
		if err != nil {
			return err
		}
		depRefs, err := readTaskDepSyncRefsTx(ctx, tx, clientID, t.ID)
		if err != nil {
			return err
		}
		if err := writeOp("task", t.ID, "upsert", map[string]any{
			"uid":            uid,
			"id":             t.ID,
			"projectUid":     projUID,
			"parentUid":      parentUID,
			"sortKey":        t.SortKey,
			"position":       t.Position,
			"title":          t.Title,
			"status":         t.Status,
			"priority":       t.Priority,
			"markers":        t.Markers,
			"owner":          t.Owner,
			"notes":          t.Notes,
			"link":           t.Link,
			"links":          t.Links,
			"tags":               t.Tags,
			"acceptanceCriteria": t.AcceptanceCriteria,
			"focusSeconds":       t.FocusSeconds,
			"createdAt":          t.CreatedAt,
			"updatedAt":      t.UpdatedAt,
			"completedAt":    t.CompletedAt,
			"dueAt":          t.DueAt,
			"deferUntil":     t.DeferUntil,
			"recurrenceRule": t.RecurrenceRule,
			"dependencies":   depRefs,
			"images":         imgRefs,
		}); err != nil {
			return err
		}
	}
	if err := saveVClockTx(ctx, tx, vc); err != nil {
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
	UID            string
	ProjectUID     string
	ParentUID      string
	SortKey        string
	Position       int64
	Title          string
	Status         string
	Priority       string
	Markers        []string
	Owner          string
	Notes          string
	Link           string
	Links              []TaskLink
	Tags               []string
	AcceptanceCriteria []AcceptanceCriterion
	FocusSeconds       int64
	CreatedAt          string
	UpdatedAt      string
	CompletedAt    string
	DueAt          string
	DeferUntil     string
	RecurrenceRule string
	Dependencies   []DepSyncRef
	Images         []SyncedImageBlob
	Deleted        bool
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
	Projects   []SyncedProject
	Tasks      []SyncedTask
	RemoteOps  []OpLogEntry
	MergedVC   map[string]uint64
	SyncedSeq  int64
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

	// 1. Persist all remote ops idempotently into op_log.
	for _, op := range payload.RemoteOps {
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO op_log
			(op_id, client_id, entity_type, entity_id, action, payload, vclock, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			op.OpID, op.ClientID, op.EntityType, op.EntityID, op.Action, op.Payload, op.VClock, op.CreatedAt); err != nil {
			return SyncApplyResult{}, err
		}
	}

	lookupLocal := func(entityType, uid string) (int64, bool, error) {
		var raw string
		err := tx.QueryRowContext(ctx, "SELECT value FROM sync_state WHERE key = ?", fmt.Sprintf("local:%s:%s", entityType, uid)).Scan(&raw)
		if errors.Is(err, sql.ErrNoRows) {
			return 0, false, nil
		}
		if err != nil {
			return 0, false, err
		}
		id, err := strconv.ParseInt(raw, 10, 64)
		return id, err == nil && id > 0, err
	}
	bindUID := func(entityType, uid string, localID int64) error {
		if _, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO sync_state(key, value) VALUES (?, ?)",
			fmt.Sprintf("uid:%s:%d", entityType, localID), uid); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO sync_state(key, value) VALUES (?, ?)",
			fmt.Sprintf("local:%s:%s", entityType, uid), strconv.FormatInt(localID, 10))
		return err
	}

	// 2. Reconcile active projects first.
	projLocalByUID := make(map[string]int64, len(payload.Projects))
	for _, sp := range payload.Projects {
		if sp.Deleted {
			continue
		}
		localID, found, err := lookupLocal("project", sp.UID)
		if err != nil {
			return SyncApplyResult{}, err
		}
		if found {
			var exists bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?)", localID).Scan(&exists); err != nil {
				return SyncApplyResult{}, err
			}
			if !exists {
				found = false
			}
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
				if err := tx.QueryRowContext(ctx, "SELECT COALESCE(MAX(position), 0) + 1 FROM projects").Scan(&pos); err != nil {
					return SyncApplyResult{}, err
				}
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO projects(name, color, archived, position) VALUES (?, ?, ?, ?) RETURNING id`,
				name, color, archivedInt, pos).Scan(&localID); err != nil {
				return SyncApplyResult{}, err
			}
			if err := bindUID("project", sp.UID, localID); err != nil {
				return SyncApplyResult{}, err
			}
			res.AppliedProjects++
			changed = true
		} else {
			var curName, curColor string
			var curArch int
			var curPos int64
			if err := tx.QueryRowContext(ctx, "SELECT name, color, archived, position FROM projects WHERE id = ?", localID).
				Scan(&curName, &curColor, &curArch, &curPos); err != nil {
				return SyncApplyResult{}, err
			}
			pos := sp.Position
			if pos < 1 {
				pos = curPos
			}
			if curName != name || curColor != color || curArch != archivedInt || curPos != pos {
				if _, err := tx.ExecContext(ctx, "UPDATE projects SET name = ?, color = ?, archived = ?, position = ?, version = version + 1 WHERE id = ?",
					name, color, archivedInt, pos, localID); err != nil {
					return SyncApplyResult{}, err
				}
				res.AppliedProjects++
				changed = true
			}
		}
		projLocalByUID[sp.UID] = localID
	}

	// 3. Remove deleted tasks first (clear parent links on children & dependencies safely).
	for _, st := range payload.Tasks {
		if !st.Deleted {
			continue
		}
		localID, found, err := lookupLocal("task", st.UID)
		if err != nil {
			return SyncApplyResult{}, err
		}
		if !found {
			continue
		}
		var exists bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM tasks WHERE id = ?)", localID).Scan(&exists); err != nil {
			return SyncApplyResult{}, err
		}
		if !exists {
			continue
		}
		if _, err := tx.ExecContext(ctx, "UPDATE tasks SET parent_id = NULL WHERE parent_id = ?", localID); err != nil {
			return SyncApplyResult{}, err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM dependencies WHERE task_id = ? OR prerequisite_id = ?", localID, localID); err != nil {
			return SyncApplyResult{}, err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM tasks WHERE id = ?", localID); err != nil {
			return SyncApplyResult{}, err
		}
		res.DeletedTasks++
		changed = true
	}

	// 4. Upsert active tasks (parent_id set in pass 2 after all local IDs exist).
	// Compute deterministic integer positions ordered by (projectUID, parentUID, sortKey, UID)
	// so legacy position-based views match fractional sort_key order identically.
	type siblingBucket struct {
		projUID   string
		parentUID string
	}
	buckets := make(map[siblingBucket][]string)
	for _, st := range payload.Tasks {
		if st.Deleted {
			continue
		}
		b := siblingBucket{projUID: st.ProjectUID, parentUID: st.ParentUID}
		buckets[b] = append(buckets[b], st.UID)
	}
	taskByUID := make(map[string]SyncedTask, len(payload.Tasks))
	for _, st := range payload.Tasks {
		taskByUID[st.UID] = st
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

	taskLocalByUID := make(map[string]int64, len(payload.Tasks))
	for _, st := range payload.Tasks {
		if st.Deleted {
			continue
		}
		projID, ok := projLocalByUID[st.ProjectUID]
		if !ok || projID == 0 {
			// Skip orphaned task whose project was deleted.
			continue
		}
		localID, found, err := lookupLocal("task", st.UID)
		if err != nil {
			return SyncApplyResult{}, err
		}
		if found {
			var exists bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM tasks WHERE id = ?)", localID).Scan(&exists); err != nil {
				return SyncApplyResult{}, err
			}
			if !exists {
				found = false
			}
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
		if !found {
			err := tx.QueryRowContext(ctx, `INSERT INTO tasks(
				project_id, title, status, priority, markers, owner, notes, link, links, tags,
				acceptance_criteria, focus_seconds,
				created_at, updated_at, completed_at, due_at, defer_until, recurrence_rule,
				parent_id, position, sort_key
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?) RETURNING id`,
				projID, st.Title, status, priority, encodeMarkers(st.Markers), st.Owner, st.Notes,
				st.Link, encodeTaskLinks(st.Links), encodeTags(st.Tags),
				encodeAcceptanceCriteria(st.AcceptanceCriteria), max(st.FocusSeconds, 0),
				createdAt, updatedAt, completedAt, st.DueAt, st.DeferUntil, recRule,
				pos, sortKey).Scan(&localID)
			if err != nil {
				return SyncApplyResult{}, err
			}
			if err := bindUID("task", st.UID, localID); err != nil {
				return SyncApplyResult{}, err
			}
			res.AppliedTasks++
			changed = true
		} else {
			cur, err := readTaskDetails(ctx, tx, localID, 0)
			if err != nil {
				return SyncApplyResult{}, err
			}
			nextFocus := max(st.FocusSeconds, cur.FocusSeconds)
			if cur.ProjectID != projID || cur.Title != st.Title || cur.Status != status ||
				cur.Priority != priority || encodeMarkers(cur.Markers) != encodeMarkers(st.Markers) ||
				cur.Owner != st.Owner || cur.Notes != st.Notes || cur.Link != st.Link ||
				encodeTaskLinks(cur.Links) != encodeTaskLinks(st.Links) ||
				encodeTags(cur.Tags) != encodeTags(st.Tags) ||
				encodeAcceptanceCriteria(cur.AcceptanceCriteria) != encodeAcceptanceCriteria(st.AcceptanceCriteria) ||
				cur.FocusSeconds != nextFocus ||
				cur.DueAt != st.DueAt || cur.DeferUntil != st.DeferUntil ||
				cur.RecurrenceRule != recRule || cur.SortKey != sortKey || cur.Position != pos ||
				cur.CompletedAt != completedAt {
				if _, err := tx.ExecContext(ctx, `UPDATE tasks SET
					project_id = ?, title = ?, status = ?, priority = ?, markers = ?, owner = ?,
					notes = ?, link = ?, links = ?, tags = ?, acceptance_criteria = ?, focus_seconds = ?,
					updated_at = ?, completed_at = ?,
					due_at = ?, defer_until = ?, recurrence_rule = ?, position = ?, sort_key = ?,
					version = version + 1 WHERE id = ?`,
					projID, st.Title, status, priority, encodeMarkers(st.Markers), st.Owner,
					st.Notes, st.Link, encodeTaskLinks(st.Links), encodeTags(st.Tags),
					encodeAcceptanceCriteria(st.AcceptanceCriteria), nextFocus,
					updatedAt, completedAt, st.DueAt, st.DeferUntil, recRule, pos, sortKey, localID); err != nil {
					return SyncApplyResult{}, err
				}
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
		var curParent sql.NullInt64
		if err := tx.QueryRowContext(ctx, "SELECT parent_id FROM tasks WHERE id = ?", localID).Scan(&curParent); err != nil {
			return SyncApplyResult{}, err
		}
		if curParent.Int64 != targetParent {
			if _, err := tx.ExecContext(ctx, "UPDATE tasks SET parent_id = NULLIF(?, 0), version = version + 1 WHERE id = ?", targetParent, localID); err != nil {
				return SyncApplyResult{}, err
			}
			changed = true
		}
	}

	// 6. Reconcile dependencies and deduplicated image blobs.
	for _, st := range payload.Tasks {
		if st.Deleted {
			continue
		}
		localID, ok := taskLocalByUID[st.UID]
		if !ok {
			continue
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM dependencies WHERE task_id = ?", localID); err != nil {
			return SyncApplyResult{}, err
		}
		for _, dep := range st.Dependencies {
			prereqID, exists := taskLocalByUID[dep.PrerequisiteUID]
			if !exists || prereqID == localID {
				continue
			}
			kind := dep.Kind
			if validateDependencyKind(kind) != nil {
				kind = DepKindBlocks
			}
			if err := insertTypedEdge(ctx, tx, localID, prereqID, kind); err != nil {
				return SyncApplyResult{}, err
			}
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
			for _, img := range st.Images {
				if existingHashes[img.SHA256] || len(img.Data) == 0 {
					continue
				}
				mime, thumb, err := makeThumbnail(img.Data)
				if err != nil {
					continue
				}
				if _, err := tx.ExecContext(ctx, `INSERT INTO task_images(task_id, name, mime, original, thumbnail) VALUES (?, ?, ?, ?, ?)`,
					localID, imageName(img.Name), mime, img.Data, thumb); err != nil {
					return SyncApplyResult{}, err
				}
				existingHashes[img.SHA256] = true
				res.DownloadedBlobs++
				changed = true
			}
		}
	}

	// 7. Remove deleted projects (if empty).
	for _, sp := range payload.Projects {
		if !sp.Deleted {
			continue
		}
		localID, found, err := lookupLocal("project", sp.UID)
		if err != nil || !found {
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

	// 8. Save merged vclock & synced seq.
	if payload.MergedVC != nil {
		if err := saveVClockTx(ctx, tx, payload.MergedVC); err != nil {
			return SyncApplyResult{}, err
		}
	}
	if payload.SyncedSeq > 0 {
		if _, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO sync_state(key, value) VALUES ('synced_seq', ?)",
			strconv.FormatInt(payload.SyncedSeq, 10)); err != nil {
			return SyncApplyResult{}, err
		}
	}

	if changed {
		if err := tx.QueryRowContext(ctx, "UPDATE workspace_meta SET revision = revision + 1 RETURNING revision").Scan(&res.Revision); err != nil {
			return SyncApplyResult{}, err
		}
	} else {
		if err := tx.QueryRowContext(ctx, "SELECT revision FROM workspace_meta").Scan(&res.Revision); err != nil {
			return SyncApplyResult{}, err
		}
	}
	return res, tx.Commit()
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
	ID             int64      `json:"id"`
	ProjectID      int64      `json:"projectId"`
	ParentID       int64      `json:"parentId,omitempty"`
	SortKey        string     `json:"sortKey"`
	Position       int64      `json:"position"`
	Title          string     `json:"title"`
	Status         string     `json:"status"`
	Priority       string     `json:"priority,omitempty"`
	Markers        []string   `json:"markers,omitempty"`
	Owner          string     `json:"owner,omitempty"`
	Notes          string     `json:"notes,omitempty"`
	Link           string     `json:"link,omitempty"`
	Links              []TaskLink            `json:"links,omitempty"`
	Tags               []string              `json:"tags,omitempty"`
	AcceptanceCriteria []AcceptanceCriterion `json:"acceptanceCriteria,omitempty"`
	FocusSeconds       int64                 `json:"focusSeconds,omitempty"`
	CreatedAt          string                `json:"createdAt,omitempty"`
	UpdatedAt      string     `json:"updatedAt,omitempty"`
	CompletedAt    string     `json:"completedAt,omitempty"`
	DueAt          string     `json:"dueAt,omitempty"`
	DeferUntil     string     `json:"deferUntil,omitempty"`
	RecurrenceRule string     `json:"recurrenceRule,omitempty"`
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
			created, err := insertTaskWithTimestampsAndSortKey(ctx, tx, t.Title, fields, 0, pos, sk, t.CreatedAt, t.UpdatedAt, t.CompletedAt)
			if err != nil {
				return Change{}, err
			}
			taskIDMap[t.ID] = created.ID
			addedTasks = append(addedTasks, created)
		}
		for _, t := range tasks {
			if t.ParentID != 0 {
				if _, err := tx.ExecContext(ctx, "UPDATE tasks SET parent_id = ? WHERE id = ?", taskIDMap[t.ParentID], taskIDMap[t.ID]); err != nil {
					return Change{}, err
				}
			}
		}
		if err := backfillMissingSortKeys(ctx, tx); err != nil {
			return Change{}, err
		}
		for _, d := range deps {
			kind := d.Kind
			if kind == "" {
				kind = DepKindBlocks
			}
			if err := insertTypedEdge(ctx, tx, taskIDMap[d.TaskID], taskIDMap[d.PrerequisiteID], kind); err != nil {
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
		createdTask, err = insertTaskWithSortKey(ctx, tx, title, fields, 0, first, sortKeys[0])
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
