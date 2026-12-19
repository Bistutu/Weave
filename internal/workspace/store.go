package workspace

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "github.com/mattn/go-sqlite3"
)

const schema = `
CREATE TABLE workspace_meta (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL);
INSERT INTO workspace_meta VALUES (1, 0);
CREATE TABLE projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, color TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  title TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('todo','doing','waiting','review','done')),
  owner TEXT NOT NULL, notes TEXT NOT NULL, link TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX tasks_by_project ON tasks(project_id);
CREATE TABLE dependencies (
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  prerequisite_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  CHECK (task_id <> prerequisite_id),
  PRIMARY KEY (task_id, prerequisite_id)
) WITHOUT ROWID;
CREATE INDEX dependents_by_prerequisite ON dependencies(prerequisite_id);
PRAGMA user_version = 1;
`

const outlineSchema = `
ALTER TABLE tasks ADD COLUMN parent_id INTEGER REFERENCES tasks(id) ON DELETE RESTRICT;
ALTER TABLE tasks ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
UPDATE tasks SET position = id * 1048576;
CREATE INDEX tasks_by_outline ON tasks(project_id, parent_id, position, id);
CREATE INDEX tasks_by_parent ON tasks(parent_id);
PRAGMA user_version = 2;
`

const taskColumns = "id, project_id, title, status, priority, markers, owner, version, COALESCE(parent_id, 0), position, sort_key, created_at, updated_at, completed_at, due_at, defer_until, recurrence_rule, tags, acceptance_criteria, focus_seconds"
const legacyV12TaskColumns = "id, project_id, title, status, priority, markers, owner, version, COALESCE(parent_id, 0), position, sort_key, created_at, updated_at, completed_at, due_at, defer_until, recurrence_rule, tags, '[]', 0"
const legacyV11TaskColumns = "id, project_id, title, status, priority, markers, owner, version, COALESCE(parent_id, 0), position, '', created_at, updated_at, completed_at, due_at, defer_until, recurrence_rule, tags, '[]', 0"
const legacyV10TaskColumns = "id, project_id, title, status, priority, markers, owner, version, COALESCE(parent_id, 0), position, '', '', '', '', '', '', '', '[]', '[]', 0"
const legacyMarksTaskColumns = "id, project_id, title, status, '', '', owner, version, COALESCE(parent_id, 0), position, '', '', '', '', '', '', '', '[]', '[]', 0"
const taskSummaryColumns = taskColumns + ", SUBSTR(notes, 1, 200), (link != '' OR (links != '' AND links != '[]'))"
const currentSchemaVersion = 13

// SchemaVersion returns the current SQLite schema version supported by this build.
func SchemaVersion() int {
	return currentSchemaVersion
}

const taskRunsSchema = `
CREATE TABLE IF NOT EXISTS task_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  agent_name TEXT NOT NULL DEFAULT '',
  session_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('running','review','approved','rejected','failed')),
  branch TEXT NOT NULL DEFAULT '',
  commit_sha TEXT NOT NULL DEFAULT '',
  diff_summary TEXT NOT NULL DEFAULT '',
  test_summary TEXT NOT NULL DEFAULT '',
  artifact_links TEXT NOT NULL DEFAULT '[]',
  review_note TEXT NOT NULL DEFAULT '',
  lease_expires_at TEXT NOT NULL DEFAULT '',
  heartbeat_at TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL DEFAULT '',
  finished_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS task_runs_by_task ON task_runs(task_id, id DESC);
CREATE INDEX IF NOT EXISTS task_runs_by_status ON task_runs(status, lease_expires_at);
`

const taskMarksSchema = `
ALTER TABLE tasks ADD COLUMN priority TEXT NOT NULL DEFAULT '' CHECK (priority IN ('','urgent','high','medium','low'));
ALTER TABLE tasks ADD COLUMN markers TEXT NOT NULL DEFAULT '';
`

const taskDeletionMarksSchema = `
ALTER TABLE task_deletions ADD COLUMN priority TEXT NOT NULL DEFAULT '';
ALTER TABLE task_deletions ADD COLUMN markers TEXT NOT NULL DEFAULT '';
PRAGMA user_version = 9;
`

type Store struct {
	db     *sql.DB
	readDB *sql.DB
	dbPath string
	fts5   bool
	isMem  bool
}

func (s *Store) reader() *sql.DB {
	if s.readDB != nil {
		return s.readDB
	}
	return s.db
}

// DBPath returns the absolute database file path, or "" for in-memory stores.
func (s *Store) DBPath() string {
	if s == nil || s.isMem {
		return ""
	}
	return s.dbPath
}

func Open(ctx context.Context, filename string) (*Store, error) {
	return open(ctx, filename, false)
}

// OpenWithExample adds an editable example only when initializing a new database.
func OpenWithExample(ctx context.Context, filename string) (*Store, error) {
	return open(ctx, filename, true)
}

func isMemoryFilename(filename string) bool {
	return filename == ":memory:" || strings.HasPrefix(filename, "file::memory:")
}

func open(ctx context.Context, filename string, example bool) (*Store, error) {
	if isMemoryFilename(filename) {
		dsn := ":memory:?_foreign_keys=on&_busy_timeout=5000&_txlock=immediate"
		db, err := sql.Open("sqlite3", dsn)
		if err != nil {
			return nil, err
		}
		db.SetMaxOpenConns(1)
		s := &Store{db: db, readDB: db, isMem: true}
		s.fts5 = detectFTS5(ctx, db)
		if err := s.migrate(ctx, example); err != nil {
			db.Close()
			return nil, err
		}
		return s, nil
	}

	path, err := filepath.Abs(filename)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	// Create the database file with private permissions before the driver opens it.
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err := file.Close(); err != nil {
		return nil, err
	}

	slashPath := filepath.ToSlash(path)
	dsn := sqliteURI(slashPath)
	db, err := sql.Open("sqlite3", dsn.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	s := &Store{db: db, dbPath: path}
	s.fts5 = detectFTS5(ctx, db)
	if err := s.migrate(ctx, example); err != nil {
		db.Close()
		return nil, err
	}

	readDSN := sqliteReadURI(slashPath)
	readDB, err := sql.Open("sqlite3", readDSN.String())
	if err != nil {
		db.Close()
		return nil, err
	}
	readDB.SetMaxOpenConns(4)
	if err := readDB.PingContext(ctx); err != nil {
		readDB.Close()
		db.Close()
		return nil, err
	}
	s.readDB = readDB
	return s, nil
}

func sqliteURI(path string) url.URL {
	// A drive letter belongs to the URI path. Otherwise url.URL treats it as the authority.
	if len(path) >= 3 && path[1:3] == ":/" {
		path = "/" + path
	}
	return url.URL{Scheme: "file", Path: path,
		RawQuery: "_foreign_keys=on&_busy_timeout=5000&_txlock=immediate&_journal_mode=WAL&_synchronous=NORMAL"}
}

func sqliteReadURI(path string) url.URL {
	u := sqliteURI(path)
	u.RawQuery = "mode=ro&_foreign_keys=on&_busy_timeout=5000&_query_only=on"
	return u
}

func (s *Store) Close() error {
	var readErr error
	if s.readDB != nil && s.readDB != s.db {
		readErr = s.readDB.Close()
	}
	if s.db == nil {
		return readErr
	}
	if !s.isMem {
		// Flush WAL frames into the main database file so ?mode=ro readers see a clean single file.
		_, _ = s.db.Exec("PRAGMA wal_checkpoint(TRUNCATE)")
	}
	writeErr := s.db.Close()
	return errors.Join(readErr, writeErr)
}

func tableHasColumn(ctx context.Context, tx *sql.Tx, table, column string) (bool, error) {
	rows, err := tx.QueryContext(ctx, "PRAGMA table_info("+table+")")
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var (
			cid        int
			name, kind string
			notNull    int
			dflt       sql.NullString
			pk         int
		)
		if err := rows.Scan(&cid, &name, &kind, &notNull, &dflt, &pk); err != nil {
			return false, err
		}
		if name == column {
			return true, nil
		}
	}
	return false, rows.Err()
}

func ensureColumn(ctx context.Context, tx *sql.Tx, table, column, alterSQL string) error {
	exists, err := tableHasColumn(ctx, tx, table, column)
	if err != nil || exists {
		return err
	}
	_, err = tx.ExecContext(ctx, alterSQL)
	return err
}

func migrateToV10(ctx context.Context, tx *sql.Tx) error {
	taskCols := []struct {
		col, ddl string
	}{
		{"created_at", "ALTER TABLE tasks ADD COLUMN created_at TEXT NOT NULL DEFAULT ''"},
		{"updated_at", "ALTER TABLE tasks ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''"},
		{"completed_at", "ALTER TABLE tasks ADD COLUMN completed_at TEXT NOT NULL DEFAULT ''"},
		{"due_at", "ALTER TABLE tasks ADD COLUMN due_at TEXT NOT NULL DEFAULT ''"},
		{"defer_until", "ALTER TABLE tasks ADD COLUMN defer_until TEXT NOT NULL DEFAULT ''"},
		{"recurrence_rule", "ALTER TABLE tasks ADD COLUMN recurrence_rule TEXT NOT NULL DEFAULT '' CHECK (recurrence_rule IN ('','daily','weekdays','weekly','monthly'))"},
		{"tags", "ALTER TABLE tasks ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'"},
		{"links", "ALTER TABLE tasks ADD COLUMN links TEXT NOT NULL DEFAULT '[]'"},
	}
	for _, c := range taskCols {
		if err := ensureColumn(ctx, tx, "tasks", c.col, c.ddl); err != nil {
			return err
		}
	}
	deletionCols := []struct {
		col, ddl string
	}{
		{"created_at", "ALTER TABLE task_deletions ADD COLUMN created_at TEXT NOT NULL DEFAULT ''"},
		{"updated_at", "ALTER TABLE task_deletions ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''"},
		{"completed_at", "ALTER TABLE task_deletions ADD COLUMN completed_at TEXT NOT NULL DEFAULT ''"},
		{"due_at", "ALTER TABLE task_deletions ADD COLUMN due_at TEXT NOT NULL DEFAULT ''"},
		{"defer_until", "ALTER TABLE task_deletions ADD COLUMN defer_until TEXT NOT NULL DEFAULT ''"},
		{"recurrence_rule", "ALTER TABLE task_deletions ADD COLUMN recurrence_rule TEXT NOT NULL DEFAULT ''"},
		{"tags", "ALTER TABLE task_deletions ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'"},
		{"links", "ALTER TABLE task_deletions ADD COLUMN links TEXT NOT NULL DEFAULT '[]'"},
	}
	for _, c := range deletionCols {
		if err := ensureColumn(ctx, tx, "task_deletions", c.col, c.ddl); err != nil {
			return err
		}
	}
	if err := ensureColumn(ctx, tx, "projects", "archived", "ALTER TABLE projects ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1))"); err != nil {
		return err
	}
	if err := ensureColumn(ctx, tx, "project_deletions", "archived", "ALTER TABLE project_deletions ADD COLUMN archived INTEGER NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, savedViewsSchema); err != nil {
		return err
	}
	now := nowUTC()
	if _, err := tx.ExecContext(ctx, `UPDATE tasks SET created_at = ? WHERE created_at = ''`, now); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE tasks SET updated_at = created_at WHERE updated_at = ''`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE tasks SET completed_at = updated_at WHERE status = 'done' AND completed_at = ''`); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "PRAGMA user_version = 10")
	return err
}

func migrateToV11(ctx context.Context, tx *sql.Tx) error {
	if err := ensureColumn(ctx, tx, "dependencies", "kind",
		"ALTER TABLE dependencies ADD COLUMN kind TEXT NOT NULL DEFAULT 'blocks' CHECK (kind IN ('blocks','discovered_from','waits_for'))"); err != nil {
		return err
	}
	if err := ensureColumn(ctx, tx, "deleted_dependencies", "kind",
		"ALTER TABLE deleted_dependencies ADD COLUMN kind TEXT NOT NULL DEFAULT 'blocks'"); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, taskRunsSchema); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "PRAGMA user_version = 11")
	return err
}

func migrateToV13(ctx context.Context, tx *sql.Tx) error {
	if err := ensureColumn(ctx, tx, "tasks", "acceptance_criteria",
		"ALTER TABLE tasks ADD COLUMN acceptance_criteria TEXT NOT NULL DEFAULT '[]'"); err != nil {
		return err
	}
	if err := ensureColumn(ctx, tx, "tasks", "focus_seconds",
		"ALTER TABLE tasks ADD COLUMN focus_seconds INTEGER NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	if err := ensureColumn(ctx, tx, "task_deletions", "acceptance_criteria",
		"ALTER TABLE task_deletions ADD COLUMN acceptance_criteria TEXT NOT NULL DEFAULT '[]'"); err != nil {
		return err
	}
	if err := ensureColumn(ctx, tx, "task_deletions", "focus_seconds",
		"ALTER TABLE task_deletions ADD COLUMN focus_seconds INTEGER NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "PRAGMA user_version = 13")
	return err
}

func (s *Store) migrate(ctx context.Context, example bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var version int
	if err := tx.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	var orderedBackup, markedBackup bool
	if version == backupSchemaVersion || version == backupSchemaV8 || version == backupSchemaV7 || version == backupSchemaV6 || version == backupSchemaV5 || version == backupSchemaBeforeMarks {
		var applicationID int
		if err := tx.QueryRowContext(ctx, "PRAGMA application_id").Scan(&applicationID); err != nil {
			return err
		}
		if applicationID == backupApplicationID {
			orderedBackup = true
			markedBackup = version >= backupSchemaV5
			// A portable backup has project positions (and marks in v5+) but no local write receipts.
			version = backupSchemaBeforeProjectOrder
		}
	}
	switch version {
	case 0:
		if _, err := tx.ExecContext(ctx, schema); err != nil {
			return err
		}
		fallthrough
	case 1:
		if _, err := tx.ExecContext(ctx, outlineSchema); err != nil {
			return err
		}
		fallthrough
	case 2:
		if _, err := tx.ExecContext(ctx, imageSchema); err != nil {
			return err
		}
		fallthrough
	case 3:
		if _, err := tx.ExecContext(ctx, creationReceiptSchema); err != nil {
			return err
		}
		fallthrough
	case 4:
		if _, err := tx.ExecContext(ctx, backupReceiptSchema); err != nil {
			return err
		}
		fallthrough
	case 5:
		if _, err := tx.ExecContext(ctx, agentAccessSchema); err != nil {
			return err
		}
		fallthrough
	case 6:
		if _, err := tx.ExecContext(ctx, deletionArchive+taskVersionSchema); err != nil {
			return err
		}
		fallthrough
	case 7:
		if !orderedBackup {
			if _, err := tx.ExecContext(ctx, projectOrderSchema); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, projectArchiveSchema); err != nil {
			return err
		}
		fallthrough
	case 8:
		if !markedBackup {
			if _, err := tx.ExecContext(ctx, taskMarksSchema); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, taskDeletionMarksSchema); err != nil {
			return err
		}
		fallthrough
	case 9:
		if err := migrateToV10(ctx, tx); err != nil {
			return err
		}
		fallthrough
	case 10:
		if err := migrateToV11(ctx, tx); err != nil {
			return err
		}
		fallthrough
	case 11:
		if err := migrateToV12(ctx, tx); err != nil {
			return err
		}
		fallthrough
	case 12:
		if err := migrateToV13(ctx, tx); err != nil {
			return err
		}
	case currentSchemaVersion:
	default:
		return fmt.Errorf("database format %d is newer than this version", version)
	}
	if _, err := tx.ExecContext(ctx, taskWriteReceipts+";"+taskImageHistory); err != nil {
		return err
	}
	if s.fts5 {
		if err := ensureFTS5Schema(ctx, tx); err != nil {
			return err
		}
	}
	if version == 0 && example {
		if _, err := revisionedChange(ctx, tx, func(tx *sql.Tx) (Change, error) {
			return Change{}, insertSampleProject(ctx, tx, firstProject)
		}); err != nil {
			return err
		}
	}
	return tx.Commit()
}

type snapshotLegacy struct {
	projectOrder bool
	marks        bool
	v10          bool
	v11          bool
	v12          bool
	v13          bool
}

func (s *Store) Snapshot(ctx context.Context, detail bool) (Snapshot, error) {
	data, _, err := s.snapshot(ctx, detail, nil, snapshotLegacy{})
	return data, err
}

// SnapshotIfChanged omits the workspace data when its revision matches a known revision.
func (s *Store) SnapshotIfChanged(ctx context.Context, knownRevisions ...int64) (data Snapshot, changed bool, err error) {
	return s.snapshot(ctx, false, knownRevisions, snapshotLegacy{})
}

func (s *Store) snapshot(ctx context.Context, detail bool, knownRevisions []int64, legacy snapshotLegacy) (Snapshot, bool, error) {
	data := Snapshot{Format: 2, Projects: []Project{}, Tasks: []Task{}}
	// The revision, tasks and dependencies must describe the same database state.
	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return data, false, err
	}
	defer tx.Rollback()
	if err := tx.QueryRowContext(ctx, "SELECT revision FROM workspace_meta").Scan(&data.Revision); err != nil {
		return data, false, err
	}
	for _, known := range knownRevisions {
		if data.Revision == known {
			return data, false, tx.Commit()
		}
	}

	data.Projects, err = readProjectsWithLegacy(ctx, tx, legacy.projectOrder, legacy.v10)
	if err != nil {
		return data, false, err
	}

	var taskCount int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM tasks").Scan(&taskCount); err != nil {
		return data, false, err
	}
	data.Tasks = make([]Task, 0, taskCount)

	baseCols := taskColumns
	switch {
	case legacy.marks:
		baseCols = legacyMarksTaskColumns
	case legacy.v10:
		baseCols = legacyV10TaskColumns
	case legacy.v12:
		baseCols = legacyV11TaskColumns
	case legacy.v13:
		baseCols = legacyV12TaskColumns
	}
	var columns string
	if detail {
		if legacy.v10 {
			columns = baseCols + ", notes, link, '[]'"
		} else {
			columns = baseCols + ", notes, link, links"
		}
	} else {
		if legacy.v10 {
			columns = baseCols + ", SUBSTR(notes, 1, 200), link != ''"
		} else {
			columns = baseCols + ", SUBSTR(notes, 1, 200), (link != '' OR (links != '' AND links != '[]'))"
		}
	}
	tasks, err := tx.QueryContext(ctx, "SELECT "+columns+" FROM tasks ORDER BY id")
	if err != nil {
		return data, false, err
	}
	byID := make(map[int64]int, taskCount)
	for tasks.Next() {
		var t Task
		if err := scanTask(tasks, &t, detail); err != nil {
			tasks.Close()
			return data, false, err
		}
		byID[t.ID] = len(data.Tasks)
		data.Tasks = append(data.Tasks, t)
	}
	if err := tasks.Err(); err != nil {
		return data, false, err
	}

	if err := fillSnapshotImageStats(ctx, tx, data.Tasks, byID); err != nil {
		return data, false, err
	}

	edgeQuery := "SELECT task_id, prerequisite_id, kind FROM dependencies ORDER BY task_id, prerequisite_id"
	if legacy.v11 {
		edgeQuery = "SELECT task_id, prerequisite_id, 'blocks' FROM dependencies ORDER BY task_id, prerequisite_id"
	}
	edges, err := tx.QueryContext(ctx, edgeQuery)
	if err != nil {
		return data, false, err
	}
	edgeCollector := newTaskEdgeCollector()
	for edges.Next() {
		var to, from int64
		var kind string
		if err := edges.Scan(&to, &from, &kind); err != nil {
			edges.Close()
			return data, false, err
		}
		index, found := byID[to]
		if !found {
			edges.Close()
			return data, false, fmt.Errorf("dependency belongs to missing task %d", to)
		}
		edgeCollector.add(index, &data.Tasks[index], from, kind)
	}
	if err := edges.Err(); err != nil {
		return data, false, err
	}
	edgeCollector.finalize(data.Tasks)
	if !legacy.v11 {
		if err := fillSnapshotActiveRuns(ctx, tx, data.Tasks, byID, nowUTC()); err != nil {
			return data, false, err
		}
	}
	if !legacy.v10 {
		views, err := readSavedViews(ctx, tx)
		if err != nil {
			return data, false, err
		}
		if len(views) > 0 {
			data.SavedViews = views
		}
	}
	return data, true, tx.Commit()
}

type scanner interface{ Scan(...any) error }

var emptyDependencies = []int64{}

func noteSnippet(notes string) string {
	collapsed := strings.Join(strings.Fields(notes), " ")
	if collapsed == "" {
		return ""
	}
	runes := []rune(collapsed)
	if len(runes) <= 64 {
		return collapsed
	}
	return string(runes[:63]) + "…"
}

func fillSnapshotImageStats(ctx context.Context, tx *sql.Tx, tasks []Task, byID map[int64]int) error {
	rows, err := tx.QueryContext(ctx, "SELECT task_id, count(*), min(id) FROM task_images GROUP BY task_id")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var taskID, coverID int64
		var count int
		if err := rows.Scan(&taskID, &count, &coverID); err != nil {
			return err
		}
		if index, ok := byID[taskID]; ok {
			tasks[index].ImageCount = count
			tasks[index].CoverImageID = coverID
		}
	}
	return rows.Err()
}

func readTaskImageStats(ctx context.Context, tx *sql.Tx, taskID int64) (int, int64, error) {
	var count int
	var cover sql.NullInt64
	err := tx.QueryRowContext(ctx, "SELECT count(*), min(id) FROM task_images WHERE task_id = ?", taskID).Scan(&count, &cover)
	return count, cover.Int64, err
}

func scanTask(row scanner, t *Task, detail bool) error {
	t.DependsOn = emptyDependencies
	var rawMarkers, rawTags, rawCriteria string
	if detail {
		var rawLinks string
		if err := row.Scan(&t.ID, &t.ProjectID, &t.Title, &t.Status, &t.Priority, &rawMarkers, &t.Owner,
			&t.Version, &t.ParentID, &t.Position, &t.SortKey, &t.CreatedAt, &t.UpdatedAt, &t.CompletedAt,
			&t.DueAt, &t.DeferUntil, &t.RecurrenceRule, &rawTags, &rawCriteria, &t.FocusSeconds, &t.Notes, &t.Link, &rawLinks); err != nil {
			return err
		}
		t.Markers = decodeMarkers(rawMarkers)
		t.Tags = decodeTags(rawTags)
		t.Links = decodeTaskLinks(rawLinks)
		t.AcceptanceCriteria = decodeAcceptanceCriteria(rawCriteria)
		t.AcceptanceTotal, t.AcceptanceDone = countAcceptanceCriteria(t.AcceptanceCriteria)
		t.NoteSnippet = noteSnippet(t.Notes)
		t.HasLink = t.Link != "" || len(t.Links) > 0
		return nil
	}
	var rawNotes string
	var hasLink bool
	if err := row.Scan(&t.ID, &t.ProjectID, &t.Title, &t.Status, &t.Priority, &rawMarkers, &t.Owner,
		&t.Version, &t.ParentID, &t.Position, &t.SortKey, &t.CreatedAt, &t.UpdatedAt, &t.CompletedAt,
		&t.DueAt, &t.DeferUntil, &t.RecurrenceRule, &rawTags, &rawCriteria, &t.FocusSeconds, &rawNotes, &hasLink); err != nil {
		return err
	}
	t.Markers = decodeMarkers(rawMarkers)
	t.Tags = decodeTags(rawTags)
	criteria := decodeAcceptanceCriteria(rawCriteria)
	t.AcceptanceTotal, t.AcceptanceDone = countAcceptanceCriteria(criteria)
	t.NoteSnippet = noteSnippet(rawNotes)
	t.HasLink = hasLink
	return nil
}

func readTask(ctx context.Context, tx *sql.Tx, id int64) (Task, error) {
	task, err := readTaskDetails(ctx, tx, id, 0)
	if err != nil {
		return task, err
	}
	task.ImageCount, task.CoverImageID, err = readTaskImageStats(ctx, tx, id)
	if err != nil {
		return task, err
	}
	rows, err := tx.QueryContext(ctx, "SELECT prerequisite_id, kind FROM dependencies WHERE task_id = ? ORDER BY prerequisite_id", id)
	if err != nil {
		return task, err
	}
	defer rows.Close()
	var allEdges []DependencyEdge
	hasNonBlocks := false
	for rows.Next() {
		var dep int64
		var kind string
		if err := rows.Scan(&dep, &kind); err != nil {
			return task, err
		}
		if isBlockingDependencyKind(kind) {
			task.DependsOn = append(task.DependsOn, dep)
		}
		if kind != "" && kind != DepKindBlocks {
			hasNonBlocks = true
		}
		if kind == "" {
			kind = DepKindBlocks
		}
		allEdges = append(allEdges, DependencyEdge{PrerequisiteID: dep, Kind: kind})
	}
	if err := rows.Err(); err != nil {
		return task, err
	}
	if hasNonBlocks {
		task.DependencyEdges = allEdges
	}
	activeRun, err := readTaskActiveRun(ctx, tx, id, nowUTC())
	if err != nil {
		return task, err
	}
	task.ActiveRun = activeRun
	return task, nil
}

func readTaskDetails(ctx context.Context, tx *sql.Tx, id, projectID int64) (Task, error) {
	var task Task
	query := "SELECT " + taskColumns + ", notes, link, links FROM tasks WHERE id = ?"
	args := []any{id}
	if projectID != 0 {
		query += " AND project_id = ?"
		args = append(args, projectID)
	}
	row := tx.QueryRowContext(ctx, query, args...)
	if err := scanTask(row, &task, true); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return task, ErrNotFound
		}
		return task, err
	}
	return task, nil
}

func (s *Store) Task(ctx context.Context, id int64) (Task, error) {
	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return Task{}, err
	}
	defer tx.Rollback()
	t, err := readTask(ctx, tx, id)
	if err != nil {
		return t, err
	}
	t.Images, err = readTaskImages(ctx, tx, id)
	if err != nil {
		return t, err
	}
	return t, tx.Commit()
}

func (s *Store) write(ctx context.Context, mutate func(*sql.Tx) (Change, error)) (Change, error) {
	return s.changeTransaction(ctx, func(tx *sql.Tx) (Change, error) {
		return revisionedChange(ctx, tx, mutate)
	})
}

func (s *Store) changeTransaction(ctx context.Context, apply func(*sql.Tx) (Change, error)) (Change, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Change{}, err
	}
	defer tx.Rollback()
	change, err := apply(tx)
	if err != nil {
		return Change{}, err
	}
	if err := tx.Commit(); err != nil {
		return Change{}, err
	}
	return change, nil
}

func revisionedChange(ctx context.Context, tx *sql.Tx, mutate func(*sql.Tx) (Change, error)) (Change, error) {
	change, err := mutate(tx)
	if err != nil {
		return Change{}, err
	}
	if !change.Replayed {
		if err := recordChangeOpsTx(ctx, tx, change); err != nil {
			return Change{}, err
		}
	}
	revision := "UPDATE workspace_meta SET revision = revision + 1 RETURNING revision"
	if change.Replayed {
		revision = "SELECT revision FROM workspace_meta"
	}
	err = tx.QueryRowContext(ctx, revision).Scan(&change.Revision)
	return change, err
}

func checkVersion(row *sql.Row, expected int) error {
	var actual int
	if err := row.Scan(&actual); errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	if expected < 1 || actual != expected {
		return ErrConflict
	}
	return nil
}

func insertProject(ctx context.Context, tx *sql.Tx, input ProjectInput) (Project, error) {
	archived := input.Archived != nil && *input.Archived
	archivedInt := 0
	if archived {
		archivedInt = 1
	}
	project := Project{Name: input.Name, Color: input.Color, Archived: archived, Version: 1}
	err := tx.QueryRowContext(ctx, `INSERT INTO projects(name, color, archived, position)
		VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM projects)) RETURNING id, position`,
		project.Name, project.Color, archivedInt).Scan(&project.ID, &project.Position)
	return project, err
}

func (s *Store) SaveProject(ctx context.Context, id int64, input ProjectInput) (Change, error) {
	if err := input.validate(); err != nil {
		return Change{}, err
	}
	return s.write(ctx, func(tx *sql.Tx) (Change, error) {
		if id == 0 {
			p, err := insertProject(ctx, tx, input)
			return Change{Projects: []Project{p}}, err
		}
		p := Project{ID: id, Name: input.Name, Color: input.Color}
		if err := checkVersion(tx.QueryRowContext(ctx, "SELECT version FROM projects WHERE id = ?", id), input.Version); err != nil {
			return Change{}, err
		}
		var archivedInt int
		if input.Archived != nil {
			if *input.Archived {
				archivedInt = 1
			}
			err := tx.QueryRowContext(ctx, "UPDATE projects SET name = ?, color = ?, archived = ?, version = version + 1 WHERE id = ? RETURNING version, position, archived",
				p.Name, p.Color, archivedInt, p.ID).Scan(&p.Version, &p.Position, &archivedInt)
			p.Archived = archivedInt != 0
			return Change{Projects: []Project{p}}, err
		}
		err := tx.QueryRowContext(ctx, "UPDATE projects SET name = ?, color = ?, version = version + 1 WHERE id = ? RETURNING version, position, archived",
			p.Name, p.Color, p.ID).Scan(&p.Version, &p.Position, &archivedInt)
		p.Archived = archivedInt != 0
		return Change{Projects: []Project{p}}, err
	})
}

func (s *Store) DeleteProject(ctx context.Context, id int64, version int) (Change, error) {
	return s.write(ctx, func(tx *sql.Tx) (Change, error) {
		if err := checkVersion(tx.QueryRowContext(ctx, "SELECT version FROM projects WHERE id = ?", id), version); err != nil {
			return Change{}, err
		}
		var hasTasks bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM tasks WHERE project_id = ?)", id).Scan(&hasTasks); err != nil {
			return Change{}, err
		}
		if hasTasks {
			return Change{}, InvalidInput("请先移走或删除项目中的任务。")
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM projects WHERE id = ?", id)
		return Change{RemovedProject: id}, err
	})
}

func validateReferences(ctx context.Context, tx *sql.Tx, id int64, fields TaskFields) error {
	var projectExists bool
	err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?)", fields.ProjectID).Scan(&projectExists)
	if err != nil {
		return err
	}
	if !projectExists {
		return InvalidInput("项目已不存在，请选择其他项目。")
	}
	if len(fields.DependsOn) == 0 {
		return nil
	}
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(fields.DependsOn)), ",")
	args := make([]any, 0, len(fields.DependsOn)+1)
	for _, dep := range fields.DependsOn {
		args = append(args, dep)
	}
	var count int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM tasks WHERE id IN ("+placeholders+")", args...).Scan(&count); err != nil {
		return err
	}
	if count != len(fields.DependsOn) {
		return InvalidInput("有前置任务已不存在，请刷新后再试。")
	}
	if id == 0 {
		return nil
	}
	// Starting at the proposed blocking dependencies, follow their blocking prerequisites.
	// Informational 'discovered_from' edges do not block execution or create blocking cycles.
	var cycle bool
	query := `WITH RECURSIVE ancestors(id) AS (
		SELECT id FROM tasks WHERE id IN (` + placeholders + `)
		UNION SELECT dependencies.prerequisite_id FROM dependencies JOIN ancestors ON dependencies.task_id = ancestors.id
		WHERE dependencies.kind IN ('blocks', 'waits_for')
	) SELECT EXISTS(SELECT 1 FROM ancestors WHERE id = ?)`
	if err := tx.QueryRowContext(ctx, query, append(args, id)...).Scan(&cycle); err != nil {
		return err
	}
	if cycle {
		return InvalidInput("这项依赖会形成循环，请选择其他前置任务。")
	}
	return nil
}

func insertEdges(ctx context.Context, tx *sql.Tx, id int64, prerequisites []int64) error {
	for _, dep := range prerequisites {
		if _, err := tx.ExecContext(ctx, "INSERT INTO dependencies(task_id, prerequisite_id, kind) VALUES (?, ?, 'blocks')", id, dep); err != nil {
			return err
		}
	}
	return nil
}

func insertTypedEdge(ctx context.Context, tx *sql.Tx, taskID, prerequisiteID int64, kind string) error {
	if kind == "" {
		kind = DepKindBlocks
	}
	if err := validateDependencyKind(kind); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx,
		"INSERT INTO dependencies(task_id, prerequisite_id, kind) VALUES (?, ?, ?) ON CONFLICT(task_id, prerequisite_id) DO UPDATE SET kind = excluded.kind",
		taskID, prerequisiteID, kind)
	return err
}

func insertTask(ctx context.Context, tx *sql.Tx, title string, fields TaskFields, parentID, position int64) (Task, error) {
	return insertTaskWithSortKey(ctx, tx, title, fields, parentID, position, "")
}

func insertTaskWithSortKey(ctx context.Context, tx *sql.Tx, title string, fields TaskFields, parentID, position int64, sortKey string) (Task, error) {
	now := nowUTC()
	completedAt := ""
	if fields.Status == "done" {
		completedAt = now
	}
	return insertTaskWithTimestampsAndSortKey(ctx, tx, title, fields, parentID, position, sortKey, now, now, completedAt)
}

func insertTaskWithTimestamps(ctx context.Context, tx *sql.Tx, title string, fields TaskFields, parentID, position int64, createdAt, updatedAt, completedAt string) (Task, error) {
	return insertTaskWithTimestampsAndSortKey(ctx, tx, title, fields, parentID, position, "", createdAt, updatedAt, completedAt)
}

func insertTaskWithTimestampsAndSortKey(ctx context.Context, tx *sql.Tx, title string, fields TaskFields, parentID, position int64, sortKey, createdAt, updatedAt, completedAt string) (Task, error) {
	if createdAt == "" {
		createdAt = nowUTC()
	}
	if updatedAt == "" {
		updatedAt = createdAt
	}
	if fields.Status == "done" && completedAt == "" {
		completedAt = updatedAt
	} else if fields.Status != "done" {
		completedAt = ""
	}
	if sortKey == "" {
		var lastKey string
		err := tx.QueryRowContext(ctx, `SELECT COALESCE((SELECT sort_key FROM tasks
			WHERE project_id = ? AND parent_id IS NULLIF(?, 0) AND sort_key <> ''
			ORDER BY sort_key DESC, position DESC, id DESC LIMIT 1), '')`, fields.ProjectID, parentID).Scan(&lastKey)
		if err == nil {
			if lastKey != "" && ValidateSortKey(lastKey) != nil {
				lastKey = ""
			}
			if gen, genErr := GenerateSortKeyBetween(lastKey, ""); genErr == nil {
				sortKey = gen
			}
		}
		if sortKey == "" {
			sortKey = "a0"
		}
	}
	focusSeconds := int64(0)
	if fields.FocusSeconds != nil && *fields.FocusSeconds > 0 {
		focusSeconds = *fields.FocusSeconds
	}
	criteriaCopy := append([]AcceptanceCriterion(nil), fields.AcceptanceCriteria...)
	accTotal, accDone := countAcceptanceCriteria(criteriaCopy)
	q := `INSERT INTO tasks(project_id, title, status, priority, markers, owner, notes, link, links, tags,
		acceptance_criteria, focus_seconds,
		created_at, updated_at, completed_at, due_at, defer_until, recurrence_rule, parent_id, position, sort_key)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, 0), ?, ?) RETURNING id`
	task := Task{
		ProjectID:          fields.ProjectID,
		ParentID:           parentID,
		Position:           position,
		SortKey:            sortKey,
		Title:              title,
		Status:             fields.Status,
		Priority:           fields.Priority,
		Markers:            append([]string(nil), fields.Markers...),
		Owner:              fields.Owner,
		Notes:              fields.Notes,
		Link:               fields.Link,
		Links:              append([]TaskLink(nil), fields.Links...),
		Tags:               append([]string(nil), fields.Tags...),
		AcceptanceCriteria: criteriaCopy,
		AcceptanceTotal:    accTotal,
		AcceptanceDone:     accDone,
		FocusSeconds:       focusSeconds,
		CreatedAt:          createdAt,
		UpdatedAt:          updatedAt,
		CompletedAt:        completedAt,
		DueAt:              fields.DueAt,
		DeferUntil:         fields.DeferUntil,
		RecurrenceRule:     fields.RecurrenceRule,
		NoteSnippet:        noteSnippet(fields.Notes),
		HasLink:            fields.Link != "" || len(fields.Links) > 0,
		DependsOn:          append([]int64{}, fields.DependsOn...),
		Version:            1,
	}
	err := tx.QueryRowContext(ctx, q, task.ProjectID, task.Title, task.Status, task.Priority,
		encodeMarkers(task.Markers), task.Owner, task.Notes, task.Link, encodeTaskLinks(task.Links),
		encodeTags(task.Tags), encodeAcceptanceCriteria(task.AcceptanceCriteria), task.FocusSeconds,
		task.CreatedAt, task.UpdatedAt, task.CompletedAt, task.DueAt,
		task.DeferUntil, task.RecurrenceRule, parentID, position, sortKey).Scan(&task.ID)
	if err != nil {
		return task, err
	}
	return task, insertEdges(ctx, tx, task.ID, task.DependsOn)
}

func nextCompletedTimestamp(oldStatus, newStatus, oldCompletedAt, now string) string {
	if newStatus != "done" {
		return ""
	}
	if oldStatus == "done" && oldCompletedAt != "" {
		return oldCompletedAt
	}
	return now
}

func (s *Store) EditTask(ctx context.Context, id int64, input TaskEdit) (Change, error) {
	title, err := validateTitle(input.Title)
	if err != nil {
		return Change{}, err
	}
	if err := input.TaskFields.validate(); err != nil {
		return Change{}, err
	}
	return s.writeTaskChange(ctx, input.RequestID, "edit", id, input, func(tx *sql.Tx) (Change, error) {
		from, err := checkedTopicLocation(ctx, tx, id, input.Version)
		if err != nil {
			return Change{}, err
		}
		return editTask(ctx, tx, id, from, title, input)
	})
}

func editTask(ctx context.Context, tx *sql.Tx, id int64, from topicLocation, title string, input TaskEdit) (Change, error) {
	if err := validateReferences(ctx, tx, id, input.TaskFields); err != nil {
		return Change{}, err
	}
	var oldStatus, oldCompletedAt string
	var oldFocusSeconds int64
	if err := tx.QueryRowContext(ctx, "SELECT status, completed_at, focus_seconds FROM tasks WHERE id = ?", id).Scan(&oldStatus, &oldCompletedAt, &oldFocusSeconds); err != nil {
		return Change{}, err
	}
	var change Change
	var err error
	parentID, position, sortKey := from.parentID, from.position, from.sortKey
	if input.Placement != nil || from.projectID != input.ProjectID {
		to := TopicPlacement{ProjectID: input.ProjectID}
		if input.Placement != nil {
			to.Placement = *input.Placement
		}
		position, sortKey, change, err = prepareTopicMove(ctx, tx, id, from, to)
		if err != nil {
			return Change{}, err
		}
		parentID = to.ParentID
	}
	nowTime := time.Now().UTC()
	nowStr := nowTime.Format(time.RFC3339)
	completedAt := nextCompletedTimestamp(oldStatus, input.Status, oldCompletedAt, nowStr)
	focusSeconds := oldFocusSeconds
	if input.FocusSeconds != nil {
		focusSeconds = *input.FocusSeconds
	}
	_, err = tx.ExecContext(ctx, `UPDATE tasks SET project_id = ?, parent_id = NULLIF(?, 0), position = ?, sort_key = ?,
		title = ?, status = ?, priority = ?, markers = ?, owner = ?, notes = ?, link = ?, links = ?,
		tags = ?, acceptance_criteria = ?, focus_seconds = ?, due_at = ?, defer_until = ?, recurrence_rule = ?, updated_at = ?, completed_at = ?,
		version = version + 1 WHERE id = ?`,
		input.ProjectID, parentID, position, sortKey, title, input.Status, input.Priority, encodeMarkers(input.Markers),
		input.Owner, input.Notes, input.Link, encodeTaskLinks(input.Links), encodeTags(input.Tags),
		encodeAcceptanceCriteria(input.AcceptanceCriteria), focusSeconds,
		input.DueAt, input.DeferUntil, input.RecurrenceRule, nowStr, completedAt, id)
	if err != nil {
		return Change{}, err
	}
	// Preserve existing 'waits_for' kinds on retained blocking dependencies and keep 'discovered_from' lineage intact.
	existingKinds := make(map[int64]string)
	if kindRows, kerr := tx.QueryContext(ctx, "SELECT prerequisite_id, kind FROM dependencies WHERE task_id = ? AND kind IN ('blocks', 'waits_for')", id); kerr == nil {
		for kindRows.Next() {
			var pid int64
			var k string
			if scanErr := kindRows.Scan(&pid, &k); scanErr == nil {
				existingKinds[pid] = k
			}
		}
		kindRows.Close()
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM dependencies WHERE task_id = ? AND kind IN ('blocks', 'waits_for')", id); err != nil {
		return Change{}, err
	}
	for _, dep := range input.DependsOn {
		kind := existingKinds[dep]
		if kind == "" {
			kind = DepKindBlocks
		}
		if err := insertTypedEdge(ctx, tx, id, dep, kind); err != nil {
			return Change{}, err
		}
	}
	task, err := readTask(ctx, tx, id)
	if err != nil {
		return Change{}, err
	}
	change.Tasks = []Task{task}
	if oldStatus != "done" && task.Status == "done" && task.RecurrenceRule != "" && shouldAdvanceRecurrence(input.AdvanceRecurrence) {
		spawned, positions, err := spawnNextRecurrence(ctx, tx, task, nowTime)
		if err != nil {
			return Change{}, err
		}
		if spawned.ID != 0 {
			change.includeTaskPositions(positions)
			change.Tasks = append(change.Tasks, spawned)
			change.SpawnedTask = &spawned
		}
	}
	return change, nil
}

func (s *Store) SetStatus(ctx context.Context, id int64, input StatusEdit) (Change, error) {
	if err := validateStatus(input.Status); err != nil {
		return Change{}, err
	}
	return s.writeTaskChange(ctx, input.RequestID, "status", id, input, func(tx *sql.Tx) (Change, error) {
		var actual int
		var oldStatus, oldCompletedAt string
		err := tx.QueryRowContext(ctx, "SELECT version, status, completed_at FROM tasks WHERE id = ?", id).Scan(&actual, &oldStatus, &oldCompletedAt)
		if errors.Is(err, sql.ErrNoRows) {
			return Change{}, ErrNotFound
		}
		if err != nil {
			return Change{}, err
		}
		if input.Version < 1 || actual != input.Version {
			return Change{}, ErrConflict
		}
		nowTime := time.Now().UTC()
		nowStr := nowTime.Format(time.RFC3339)
		completedAt := nextCompletedTimestamp(oldStatus, input.Status, oldCompletedAt, nowStr)
		if _, err := tx.ExecContext(ctx, "UPDATE tasks SET status = ?, updated_at = ?, completed_at = ?, version = version + 1 WHERE id = ?",
			input.Status, nowStr, completedAt, id); err != nil {
			return Change{}, err
		}
		task, err := readTask(ctx, tx, id)
		if err != nil {
			return Change{}, err
		}
		change := Change{Tasks: []Task{task}}
		if oldStatus != "done" && task.Status == "done" && task.RecurrenceRule != "" && shouldAdvanceRecurrence(input.AdvanceRecurrence) {
			spawned, positions, err := spawnNextRecurrence(ctx, tx, task, nowTime)
			if err != nil {
				return Change{}, err
			}
			if spawned.ID != 0 {
				change.includeTaskPositions(positions)
				change.Tasks = append(change.Tasks, spawned)
				change.SpawnedTask = &spawned
			}
		}
		return change, nil
	})
}

func (s *Store) SetMarks(ctx context.Context, id int64, input MarksEdit) (Change, error) {
	if input.Priority == nil && input.Markers == nil {
		return Change{}, InvalidInput("请提供要更新的重要等级或表情标记。")
	}
	if input.Priority != nil {
		if err := validatePriority(*input.Priority); err != nil {
			return Change{}, err
		}
	}
	var cleanedMarkers []string
	if input.Markers != nil {
		var err error
		cleanedMarkers, err = validateMarkers(*input.Markers)
		if err != nil {
			return Change{}, err
		}
		input.Markers = &cleanedMarkers
	}
	return s.writeTaskChange(ctx, input.RequestID, "marks", id, input, func(tx *sql.Tx) (Change, error) {
		if err := checkVersion(tx.QueryRowContext(ctx, "SELECT version FROM tasks WHERE id = ?", id), input.Version); err != nil {
			return Change{}, err
		}
		nowStr := nowUTC()
		switch {
		case input.Priority != nil && input.Markers != nil:
			if _, err := tx.ExecContext(ctx, "UPDATE tasks SET priority = ?, markers = ?, updated_at = ?, version = version + 1 WHERE id = ?",
				*input.Priority, encodeMarkers(cleanedMarkers), nowStr, id); err != nil {
				return Change{}, err
			}
		case input.Priority != nil:
			if _, err := tx.ExecContext(ctx, "UPDATE tasks SET priority = ?, updated_at = ?, version = version + 1 WHERE id = ?",
				*input.Priority, nowStr, id); err != nil {
				return Change{}, err
			}
		default:
			if _, err := tx.ExecContext(ctx, "UPDATE tasks SET markers = ?, updated_at = ?, version = version + 1 WHERE id = ?",
				encodeMarkers(cleanedMarkers), nowStr, id); err != nil {
				return Change{}, err
			}
		}
		task, err := readTask(ctx, tx, id)
		return Change{Tasks: []Task{task}}, err
	})
}
