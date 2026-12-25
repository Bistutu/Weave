package workspace

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/binary"
	"fmt"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"unicode/utf8"
)

const backupApplicationID = 0x50415241
const backupSchemaVersion = 9
const backupSchemaV8 = 8
const backupSchemaV7 = 7
const backupSchemaV6 = 6
const backupSchemaV5 = 5
const backupSchemaBeforeMarks = 4
const backupSchemaBeforeProjectOrder = 3
const maxBackupThumbnail = 1024 * 1024
const BackupHeaderSize = 100
const ErrInvalidBackup = InvalidInput("无法读取备份，请选择由 Weave 保存的 .parallel 文件。")

func HasBackupHeader(header []byte) bool {
	return len(header) >= BackupHeaderSize && string(header[:16]) == "SQLite format 3\x00" &&
		binary.BigEndian.Uint32(header[68:72]) == backupApplicationID
}

type BackupImport struct {
	Revision int64 `json:"revision"`
	Projects int   `json:"projects"`
	Tasks    int   `json:"tasks"`
	Images   int   `json:"images"`
}

// SaveBackup creates a consistent, standalone copy of an open workspace in a
// single pass via ATTACH (never copying op_log, task_versions, task_deletions,
// task_bodies, tasks_fts, or other live-only tables). filename must be a
// private, empty file reserved by the caller.
func (s *Store) SaveBackup(ctx context.Context, filename string) error {
	path, err := filepath.Abs(filename)
	if err != nil {
		return err
	}
	// Initialize the target file with the portable v9 backup schema in DELETE journal mode.
	bakDSN := sqliteURI(filepath.ToSlash(path))
	bakDSN.RawQuery = "_journal_mode=DELETE&_synchronous=OFF&_foreign_keys=off"
	bakDB, err := sql.Open("sqlite3", bakDSN.String())
	if err != nil {
		return err
	}
	bakInit := fmt.Sprintf(`
CREATE TABLE workspace_meta (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL);
CREATE TABLE projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, color TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  title TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('todo','doing','waiting','review','done')),
  priority TEXT NOT NULL DEFAULT '' CHECK (priority IN ('','urgent','high','medium','low')),
  markers TEXT NOT NULL DEFAULT '',
  owner TEXT NOT NULL, notes TEXT NOT NULL, link TEXT NOT NULL, links TEXT NOT NULL DEFAULT '[]',
  tags TEXT NOT NULL DEFAULT '[]',
  acceptance_criteria TEXT NOT NULL DEFAULT '[]',
  focus_seconds INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '',
  completed_at TEXT NOT NULL DEFAULT '', due_at TEXT NOT NULL DEFAULT '',
  defer_until TEXT NOT NULL DEFAULT '', recurrence_rule TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  parent_id INTEGER REFERENCES tasks(id) ON DELETE RESTRICT,
  position INTEGER NOT NULL DEFAULT 0,
  sort_key TEXT NOT NULL DEFAULT ''
);
CREATE INDEX tasks_by_project ON tasks(project_id);
CREATE INDEX tasks_by_outline ON tasks(project_id, parent_id, position, id);
CREATE INDEX tasks_by_parent ON tasks(parent_id);
CREATE TABLE dependencies (
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  prerequisite_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL DEFAULT 'blocks',
  CHECK (task_id <> prerequisite_id),
  PRIMARY KEY (task_id, prerequisite_id)
) WITHOUT ROWID;
CREATE INDEX dependents_by_prerequisite ON dependencies(prerequisite_id);
CREATE TABLE task_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  name TEXT NOT NULL, mime TEXT NOT NULL, original BLOB NOT NULL, thumbnail BLOB NOT NULL
);
CREATE INDEX task_images_by_task ON task_images(task_id, id);
CREATE TABLE saved_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, query TEXT NOT NULL,
  project_id INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX saved_views_by_position ON saved_views(position, id);
CREATE TABLE task_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  agent_name TEXT NOT NULL DEFAULT '', session_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('running','review','approved','rejected','failed')),
  branch TEXT NOT NULL DEFAULT '', commit_sha TEXT NOT NULL DEFAULT '',
  diff_summary TEXT NOT NULL DEFAULT '', test_summary TEXT NOT NULL DEFAULT '',
  artifact_links TEXT NOT NULL DEFAULT '[]', review_note TEXT NOT NULL DEFAULT '',
  lease_expires_at TEXT NOT NULL DEFAULT '', heartbeat_at TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL DEFAULT '', finished_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX task_runs_by_task ON task_runs(task_id, id DESC);
CREATE INDEX task_runs_by_status ON task_runs(status, lease_expires_at);
PRAGMA user_version = %d;
PRAGMA application_id = %d;
`, backupSchemaVersion, backupApplicationID)
	if _, err := bakDB.ExecContext(ctx, bakInit); err != nil {
		bakDB.Close()
		return err
	}
	if err := bakDB.Close(); err != nil {
		return err
	}

	// Copy from a single consistent read snapshot on the writer connection.
	// Disable foreign_keys during the copy so rows with parent_id > id succeed,
	// then restore foreign_keys = ON before returning conn to the pool.
	conn, err := s.db.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	if _, err := conn.ExecContext(ctx, "PRAGMA foreign_keys = OFF"); err != nil {
		return err
	}
	defer func() {
		_, _ = conn.ExecContext(context.Background(), "PRAGMA foreign_keys = ON")
	}()
	if _, err := conn.ExecContext(ctx, "ATTACH DATABASE ? AS weave_bak", path); err != nil {
		return err
	}
	defer func() {
		_, _ = conn.ExecContext(context.Background(), "DETACH DATABASE weave_bak")
	}()
	if _, err := conn.ExecContext(ctx, "PRAGMA weave_bak.synchronous = OFF"); err != nil {
		return err
	}
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, stmt := range []string{
		`INSERT INTO weave_bak.workspace_meta(id, revision) SELECT id, revision FROM main.workspace_meta`,
		`INSERT INTO weave_bak.projects(id, name, color, archived, position, version)
			SELECT id, name, color, archived, position, version FROM main.projects ORDER BY id`,
		`INSERT INTO weave_bak.tasks(id, project_id, title, status, priority, markers, owner, notes, link, links,
			tags, acceptance_criteria, focus_seconds, created_at, updated_at, completed_at, due_at, defer_until,
			recurrence_rule, version, parent_id, position, sort_key)
			SELECT t.id, t.project_id, t.title, t.status, t.priority, t.markers, t.owner,
				COALESCE(b.notes, ''), COALESCE(b.link, ''), COALESCE(b.links, '[]'),
				t.tags, COALESCE(b.acceptance_criteria, '[]'), t.focus_seconds,
				t.created_at, t.updated_at, t.completed_at, t.due_at, t.defer_until,
				t.recurrence_rule, t.version, t.parent_id, t.position, t.sort_key
			FROM main.tasks AS t LEFT JOIN main.task_bodies AS b ON b.task_id = t.id ORDER BY t.id`,
		`INSERT INTO weave_bak.dependencies(task_id, prerequisite_id, kind)
			SELECT task_id, prerequisite_id, kind FROM main.dependencies`,
		`INSERT INTO weave_bak.task_images(id, task_id, name, mime, original, thumbnail)
			SELECT id, task_id, name, mime, original, thumbnail FROM main.task_images ORDER BY id`,
		`INSERT INTO weave_bak.saved_views(id, name, query, project_id, position, created_at, updated_at)
			SELECT id, name, query, project_id, position, created_at, updated_at FROM main.saved_views ORDER BY id`,
		`INSERT INTO weave_bak.task_runs(id, task_id, agent_name, session_id, status, branch, commit_sha, diff_summary,
			test_summary, artifact_links, review_note, lease_expires_at, heartbeat_at, started_at, finished_at)
			SELECT id, task_id, agent_name, session_id, status, branch, commit_sha, diff_summary,
				test_summary, artifact_links, review_note, lease_expires_at, heartbeat_at, started_at, finished_at
			FROM main.task_runs ORDER BY id`,
	} {
		if _, err := tx.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if _, err := conn.ExecContext(ctx, "DETACH DATABASE weave_bak"); err != nil {
		return err
	}
	// Single final fsync on the finished standalone backup file.
	f, err := os.OpenFile(path, os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	syncErr := f.Sync()
	closeErr := f.Close()
	if syncErr != nil {
		return syncErr
	}
	return closeErr
}

// ImportBackup copies a standalone backup into new projects in one transaction.
// filename must remain unchanged for the duration of the import.
func (s *Store) ImportBackup(ctx context.Context, filename string) (BackupImport, error) {
	return s.ImportBackupWithReceipt(ctx, filename, BackupImportRequest{})
}

// ImportBackupWithReceipt identifies a repeat upload of the same operation by its
// ID and fingerprint. The caller computed the fingerprint over the private input file.
func (s *Store) ImportBackupWithReceipt(ctx context.Context, filename string, request BackupImportRequest) (BackupImport, error) {
	if request.ID != "" {
		if err := ValidateBackupImportID(request.ID); err != nil {
			return BackupImport{}, err
		}
		if receipt, found, err := replayBackupImport(ctx, s.db, request); found || err != nil {
			return receipt, err
		}
	}
	path, err := filepath.Abs(filename)
	if err != nil {
		return BackupImport{}, err
	}
	dsn := sqliteURI(filepath.ToSlash(path))
	dsn.RawQuery = "mode=ro&immutable=1&_query_only=on"
	source, err := sql.Open("sqlite3", dsn.String())
	if err != nil {
		return BackupImport{}, err
	}
	defer source.Close()
	source.SetMaxOpenConns(1)
	version, err := verifyBackup(ctx, source)
	if err != nil {
		return BackupImport{}, err
	}
	backup := &Store{db: source, readDB: source}
	snapshot, _, err := backup.snapshot(ctx, true, nil, snapshotLegacy{
		projectOrder: version == backupSchemaBeforeProjectOrder,
		marks:        version < backupSchemaV5,
		v10:          version < backupSchemaV6,
		v11:          version < backupSchemaV7,
		v12:          version < backupSchemaV8,
		v13:          version < backupSchemaVersion,
		v14:          true,
	})
	if err != nil {
		return BackupImport{}, badBackup(ctx)
	}
	if err := validateBackupTasks(snapshot); err != nil {
		return BackupImport{}, err
	}
	var backupRuns []TaskRun
	if version >= backupSchemaV7 {
		backupRuns, err = readBackupTaskRuns(ctx, source, snapshot.Tasks)
		if err != nil {
			return BackupImport{}, err
		}
	}
	// Decode images before reserving the connection used by the active workspace.
	if err := validateBackupImages(ctx, source); err != nil {
		return BackupImport{}, err
	}
	result := BackupImport{Projects: len(snapshot.Projects), Tasks: len(snapshot.Tasks)}
	if result.Projects == 0 && request.ID == "" {
		err := s.db.QueryRowContext(ctx, "SELECT revision FROM workspace_meta").Scan(&result.Revision)
		return result, err
	}
	var replayed bool
	change, err := s.write(ctx, func(tx *sql.Tx) (Change, error) {
		if request.ID != "" {
			receipt, found, err := replayBackupImport(ctx, tx, request)
			if err != nil {
				return Change{}, err
			}
			if found {
				replayed = true
				result = receipt
				return Change{Replayed: true}, nil
			}
		}
		if result.Projects > 0 {
			tasks, err := insertBackupProjects(ctx, tx, s.fts5, snapshot)
			if err != nil {
				return Change{}, err
			}
			if len(backupRuns) > 0 {
				if err := insertBackupTaskRuns(ctx, tx, backupRuns, tasks); err != nil {
					return Change{}, err
				}
			}
			result.Images, err = insertBackupImages(ctx, source, tx, tasks)
			if err != nil {
				return Change{}, err
			}
		}
		if request.ID != "" {
			if err := saveBackupReceipt(ctx, tx, request, result); err != nil {
				return Change{}, err
			}
		}
		return Change{Replayed: result.Projects == 0, Reload: result.Projects > 0}, nil
	})
	if err != nil {
		return BackupImport{}, err
	}
	if !replayed {
		result.Revision = change.Revision
	}
	return result, nil
}

func badBackup(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return ErrInvalidBackup
}

func verifyBackup(ctx context.Context, source *sql.DB) (int, error) {
	if _, err := source.ExecContext(ctx, "PRAGMA trusted_schema = OFF"); err != nil {
		return 0, badBackup(ctx)
	}
	var marker, version, tables int
	if err := source.QueryRowContext(ctx, "PRAGMA application_id").Scan(&marker); err != nil || marker != backupApplicationID {
		return 0, badBackup(ctx)
	}
	if err := source.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return 0, badBackup(ctx)
	}
	if version > backupSchemaVersion {
		return 0, InvalidInput("这份备份由新版 Weave 保存，请更新应用后导入。")
	}
	if version != backupSchemaVersion && version != backupSchemaV8 && version != backupSchemaV7 && version != backupSchemaV6 && version != backupSchemaV5 && version != backupSchemaBeforeMarks && version != backupSchemaBeforeProjectOrder {
		return 0, badBackup(ctx)
	}
	err := source.QueryRowContext(ctx, `SELECT count(*) FROM sqlite_schema
		WHERE type = 'table' AND rootpage > 0
		AND name IN ('workspace_meta','projects','tasks','dependencies','task_images')`).Scan(&tables)
	if err != nil || tables != 5 {
		return 0, badBackup(ctx)
	}
	var invalidImages bool
	err = source.QueryRowContext(ctx, `SELECT EXISTS(
	  SELECT 1 FROM task_images AS i LEFT JOIN tasks AS t ON i.task_id = t.id
	  WHERE t.id IS NULL OR typeof(i.original) != 'blob' OR typeof(i.thumbnail) != 'blob'
	  OR length(i.original) NOT BETWEEN 1 AND ?
	  OR length(i.thumbnail) NOT BETWEEN 1 AND ?
	) OR EXISTS(SELECT 1 FROM task_images GROUP BY task_id HAVING count(*) > ?)`,
		MaxImageBytes, maxBackupThumbnail, maxImages).Scan(&invalidImages)
	if err != nil || invalidImages {
		return 0, badBackup(ctx)
	}
	return version, nil
}

func validateBackupTasks(snapshot Snapshot) error {
	invalid := InvalidInput("备份内的项目、任务或关系不完整，无法导入。")
	projects := make(map[int64]bool, len(snapshot.Projects))
	for _, p := range snapshot.Projects {
		input := ProjectInput{Name: p.Name, Color: p.Color}
		if p.ID < 1 || projects[p.ID] || input.validate() != nil {
			return invalid
		}
		projects[p.ID] = true
	}
	tasks := make(map[int64]Task, len(snapshot.Tasks))
	for _, task := range snapshot.Tasks {
		focus := task.FocusSeconds
		fields := TaskFields{ProjectID: task.ProjectID, Status: task.Status, Priority: task.Priority, Markers: task.Markers,
			Owner: task.Owner, Notes: task.Notes, Link: task.Link, Links: task.Links, Tags: task.Tags,
			DueAt: task.DueAt, DeferUntil: task.DeferUntil, RecurrenceRule: task.RecurrenceRule,
			AcceptanceCriteria: task.AcceptanceCriteria, FocusSeconds: &focus, DependsOn: task.DependsOn}
		if _, err := validateTitle(task.Title); task.ID < 1 || tasks[task.ID].ID != 0 ||
			!projects[task.ProjectID] || err != nil || fields.validate() != nil {
			return invalid
		}
		tasks[task.ID] = task
	}
	for _, task := range snapshot.Tasks {
		if task.ParentID != 0 && tasks[task.ParentID].ProjectID != task.ProjectID {
			return invalid
		}
		for _, dep := range task.DependsOn {
			if tasks[dep].ID == 0 {
				return invalid
			}
		}
		for _, edge := range task.DependencyEdges {
			if edge.PrerequisiteID == task.ID || tasks[edge.PrerequisiteID].ID == 0 || validateDependencyKind(edge.Kind) != nil {
				return invalid
			}
		}
	}
	parent := func(t Task) []int64 {
		if t.ParentID == 0 {
			return nil
		}
		return []int64{t.ParentID}
	}
	dependencies := func(t Task) []int64 { return t.DependsOn }
	if !backupGraphIsAcyclic(snapshot.Tasks, parent) || !backupGraphIsAcyclic(snapshot.Tasks, dependencies) {
		return invalid
	}
	return nil
}

func backupGraphIsAcyclic(tasks []Task, prerequisites func(Task) []int64) bool {
	remaining := make(map[int64]int, len(tasks))
	next := make(map[int64][]int64)
	ready := make([]int64, 0, len(tasks))
	for _, task := range tasks {
		refs := prerequisites(task)
		remaining[task.ID] = len(refs)
		if len(refs) == 0 {
			ready = append(ready, task.ID)
		}
		for _, ref := range refs {
			next[ref] = append(next[ref], task.ID)
		}
	}
	for i := 0; i < len(ready); i++ {
		for _, id := range next[ready[i]] {
			remaining[id]--
			if remaining[id] == 0 {
				ready = append(ready, id)
			}
		}
	}
	return len(ready) == len(tasks)
}

func insertBackupProjects(ctx context.Context, tx *sql.Tx, fts5 bool, snapshot Snapshot) (map[int64]int64, error) {
	existing, err := tx.QueryContext(ctx, "SELECT name FROM projects")
	if err != nil {
		return nil, err
	}
	defer existing.Close()
	names := make(map[string]bool)
	for existing.Next() {
		var name string
		if err := existing.Scan(&name); err != nil {
			return nil, err
		}
		names[name] = true
	}
	if err := existing.Err(); err != nil {
		return nil, err
	}
	projects := make(map[int64]int64, len(snapshot.Projects))
	importedProjIDs := make([]int64, 0, len(snapshot.Projects))
	for _, p := range snapshot.Projects {
		name := backupProjectName(p.Name, names)
		archived := p.Archived
		copy, err := insertProject(ctx, tx, ProjectInput{Name: name, Color: p.Color, Archived: &archived})
		if err != nil {
			return nil, err
		}
		projects[p.ID] = copy.ID
		importedProjIDs = append(importedProjIDs, copy.ID)
		names[name] = true
	}
	tasks := make(map[int64]int64, len(snapshot.Tasks))
	inserter := newBatchTaskInserter(tx, fts5)
	defer inserter.close()
	for _, t := range snapshot.Tasks {
		sk := t.SortKey
		if sk != "" && ValidateSortKey(sk) != nil {
			sk = ""
		}
		focus := t.FocusSeconds
		added, err := inserter.insert(ctx, t.Title, TaskFields{ProjectID: projects[t.ProjectID], Status: t.Status,
			Priority: t.Priority, Markers: t.Markers, Owner: t.Owner, Notes: t.Notes, Link: t.Link, Links: t.Links,
			Tags: t.Tags, DueAt: t.DueAt, DeferUntil: t.DeferUntil, RecurrenceRule: t.RecurrenceRule,
			AcceptanceCriteria: t.AcceptanceCriteria, FocusSeconds: &focus},
			0, t.Position, sk, t.CreatedAt, t.UpdatedAt, t.CompletedAt)
		if err != nil {
			return nil, err
		}
		tasks[t.ID] = added.ID
	}
	if err := inserter.flush(ctx); err != nil {
		return nil, err
	}
	var parentStmt *sql.Stmt
	defer func() {
		if parentStmt != nil {
			parentStmt.Close()
		}
	}()
	var allEdges []typedDepEdge
	for _, t := range snapshot.Tasks {
		if t.ParentID != 0 {
			if parentStmt == nil {
				parentStmt, err = tx.PrepareContext(ctx, "UPDATE tasks SET parent_id = ? WHERE id = ?")
				if err != nil {
					return nil, err
				}
			}
			if _, err := parentStmt.ExecContext(ctx, tasks[t.ParentID], tasks[t.ID]); err != nil {
				return nil, err
			}
		}
		if len(t.DependencyEdges) > 0 {
			for _, edge := range t.DependencyEdges {
				kind := edge.Kind
				if kind == "" {
					kind = DepKindBlocks
				}
				allEdges = append(allEdges, typedDepEdge{taskID: tasks[t.ID], prerequisiteID: tasks[edge.PrerequisiteID], kind: kind})
			}
		} else {
			for _, dep := range t.DependsOn {
				allEdges = append(allEdges, typedDepEdge{taskID: tasks[t.ID], prerequisiteID: tasks[dep], kind: DepKindBlocks})
			}
		}
	}
	if len(allEdges) > 0 {
		if err := batchInsertTypedEdgesTx(ctx, tx, allEdges); err != nil {
			return nil, err
		}
	}
	if len(importedProjIDs) > 0 {
		if err := backfillMissingSortKeysForProjects(ctx, tx, importedProjIDs...); err != nil {
			return nil, err
		}
	}
	return tasks, nil
}

func backupProjectName(name string, used map[string]bool) string {
	if !used[name] {
		return name
	}
	runes := []rune(name)
	for i := 1; ; i++ {
		suffix := "（副本）"
		if i > 1 {
			suffix = fmt.Sprintf("（副本 %d）", i)
		}
		candidate := string(runes[:min(len(runes), 60-utf8.RuneCountInString(suffix))]) + suffix
		if !used[candidate] {
			return candidate
		}
	}
}

func insertBackupImages(ctx context.Context, source *sql.DB, tx *sql.Tx, tasks map[int64]int64) (int, error) {
	rows, err := source.QueryContext(ctx, "SELECT task_id, name, mime, original, thumbnail FROM task_images ORDER BY id")
	if err != nil {
		return 0, badBackup(ctx)
	}
	defer rows.Close()
	stmt, err := tx.PrepareContext(ctx, "INSERT INTO task_images(task_id, name, mime, original, thumbnail, sha256, size_bytes) VALUES (?, ?, ?, ?, ?, ?, ?)")
	if err != nil {
		return 0, err
	}
	defer stmt.Close()
	touched := make(map[int64]struct{})
	count := 0
	for rows.Next() {
		var id int64
		var name, mime string
		var original, thumbnail []byte
		if err := rows.Scan(&id, &name, &mime, &original, &thumbnail); err != nil {
			return 0, badBackup(ctx)
		}
		newTaskID := tasks[id]
		if newTaskID == 0 {
			return 0, badBackup(ctx)
		}
		if _, err := stmt.ExecContext(ctx, newTaskID, imageName(name), mime, original, thumbnail, computeSHA256Hex(original), int64(len(original))); err != nil {
			return 0, err
		}
		touched[newTaskID] = struct{}{}
		count++
	}
	if err := rows.Err(); err != nil {
		return 0, badBackup(ctx)
	}
	for tid := range touched {
		if err := updateTaskImageStatsTx(ctx, tx, tid); err != nil {
			return 0, err
		}
	}
	return count, nil
}

func validateBackupImages(ctx context.Context, source *sql.DB) error {
	rows, err := source.QueryContext(ctx, "SELECT name, mime, original, thumbnail FROM task_images ORDER BY id")
	if err != nil {
		return badBackup(ctx)
	}
	defer rows.Close()
	for rows.Next() {
		var name, mime string
		var original, thumbnail sql.RawBytes
		if err := rows.Scan(&name, &mime, &original, &thumbnail); err != nil {
			return badBackup(ctx)
		}
		valid := validBackupImage(mime, original, thumbnail)
		if err := ctx.Err(); err != nil {
			return err
		}
		if !valid {
			return InvalidInput(fmt.Sprintf("备份中的图片「%s」无法打开，请检查图片后重新保存备份。", imageName(name)))
		}
	}
	if err := rows.Err(); err != nil {
		return badBackup(ctx)
	}
	return nil
}

func validBackupImage(mime string, original, thumbnail []byte) bool {
	if _, detected, err := taskImageConfig(original); err != nil || detected != mime {
		return false
	}
	preview, err := png.DecodeConfig(bytes.NewReader(thumbnail))
	if err != nil || preview.Width < 1 || preview.Width > thumbnailSide ||
		preview.Height < 1 || preview.Height > thumbnailSide {
		return false
	}
	if _, err := png.Decode(bytes.NewReader(thumbnail)); err != nil {
		return false
	}
	_, _, err = image.Decode(bytes.NewReader(original))
	return err == nil
}
