package workspace

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	sqlite3 "github.com/mattn/go-sqlite3"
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
const currentSchemaVersion = 14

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

type sqlitePragmaConnector struct {
	dsn    string
	driver *sqlite3.SQLiteDriver
}

func (c sqlitePragmaConnector) Connect(context.Context) (driver.Conn, error) {
	return c.driver.Open(c.dsn)
}

func (c sqlitePragmaConnector) Driver() driver.Driver {
	return c.driver
}

func openSQLiteWithPragmas(dsn string, readOnly bool) *sql.DB {
	drv := &sqlite3.SQLiteDriver{
		ConnectHook: func(conn *sqlite3.SQLiteConn) error {
			pragmas := []string{
				"PRAGMA cache_size = -65536",
				"PRAGMA mmap_size = 268435456",
				"PRAGMA temp_store = MEMORY",
			}
			if !readOnly {
				pragmas = append(pragmas, "PRAGMA journal_size_limit = 67108864")
			}
			for _, p := range pragmas {
				if _, err := conn.Exec(p, nil); err != nil {
					return err
				}
			}
			return nil
		},
	}
	return sql.OpenDB(sqlitePragmaConnector{dsn: dsn, driver: drv})
}

type writeReceiptEntry struct {
	revision int64
	bytes    int64
}

type Store struct {
	db     *sql.DB
	readDB *sql.DB
	dbPath string
	fts5   bool
	isMem  bool

	clientIDMu sync.RWMutex
	clientID   string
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
		db := openSQLiteWithPragmas(dsn, false)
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
	db := openSQLiteWithPragmas(dsn.String(), false)
	db.SetMaxOpenConns(1)
	s := &Store{db: db, dbPath: path}
	s.fts5 = detectFTS5(ctx, db)
	if err := s.migrate(ctx, example); err != nil {
		db.Close()
		return nil, err
	}
	_, _ = db.ExecContext(ctx, "PRAGMA optimize")

	readDSN := sqliteReadURI(slashPath)
	readDB := openSQLiteWithPragmas(readDSN.String(), true)
	readDB.SetMaxOpenConns(4)
	readDB.SetMaxIdleConns(4)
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
		_, _ = s.db.Exec("PRAGMA optimize")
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
		fallthrough
	case 13:
		if err := migrateToV14(ctx, tx, s.fts5); err != nil {
			return err
		}
	case currentSchemaVersion:
	default:
		return fmt.Errorf("database format %d is newer than this version", version)
	}
	if _, err := tx.ExecContext(ctx, taskWriteReceipts+";"+taskImageHistory+";DROP INDEX IF EXISTS tasks_by_project"); err != nil {
		return err
	}
	if s.fts5 {
		if err := ensureFTS5Schema(ctx, tx); err != nil {
			return err
		}
	}
	if version == 0 && example {
		if _, err := s.revisionedChange(ctx, tx, func(tx *sql.Tx) (Change, error) {
			return Change{}, insertSampleProject(ctx, tx, s.fts5, firstProject)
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
	v14          bool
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

	var tasks *sql.Rows
	if legacy.v14 {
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
		tasks, err = tx.QueryContext(ctx, "SELECT "+columns+" FROM tasks ORDER BY id")
	} else {
		if detail {
			tasks, err = tx.QueryContext(ctx, "SELECT "+taskDetailColumns+" FROM "+taskDetailJoin+" ORDER BY t.id")
		} else {
			tasks, err = tx.QueryContext(ctx, "SELECT "+taskSummaryColumns+" FROM tasks AS t ORDER BY t.id")
		}
	}
	if err != nil {
		return data, false, err
	}
	byID := make(map[int64]int, taskCount)
	for tasks.Next() {
		var t Task
		if legacy.v14 {
			err = scanLegacyTask(tasks, &t, detail)
		} else {
			err = scanTaskV14(tasks, &t, detail)
		}
		if err != nil {
			tasks.Close()
			return data, false, err
		}
		byID[t.ID] = len(data.Tasks)
		data.Tasks = append(data.Tasks, t)
	}
	if err := tasks.Err(); err != nil {
		return data, false, err
	}

	if legacy.v14 {
		if err := fillSnapshotImageStats(ctx, tx, data.Tasks, byID); err != nil {
			return data, false, err
		}
	}

	edgeQuery := "SELECT task_id, prerequisite_id, CASE kind WHEN 'blocks' THEN 0 WHEN 'waits_for' THEN 1 WHEN 'discovered_from' THEN 2 ELSE 0 END FROM dependencies ORDER BY task_id, prerequisite_id"
	if legacy.v11 {
		edgeQuery = "SELECT task_id, prerequisite_id, 0 FROM dependencies ORDER BY task_id, prerequisite_id"
	}
	edges, err := tx.QueryContext(ctx, edgeQuery)
	if err != nil {
		return data, false, err
	}
	var edgeCollector taskEdgeCollector
	var lastTo int64
	lastIdx := -1
	for edges.Next() {
		var to, from int64
		var kindCode int
		if err := edges.Scan(&to, &from, &kindCode); err != nil {
			edges.Close()
			return data, false, err
		}
		var index int
		if to == lastTo && lastIdx >= 0 {
			index = lastIdx
		} else {
			var found bool
			index, found = byID[to]
			if !found {
				edges.Close()
				return data, false, fmt.Errorf("dependency belongs to missing task %d", to)
			}
			lastTo = to
			lastIdx = index
		}
		edgeCollector.addCode(index, &data.Tasks[index], from, kindCode)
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

var (
	emptyDependencies = []int64{}
	statusByCode      = [...]string{"todo", "doing", "waiting", "review", "done"}
	priorityByCode    = [...]string{"", "urgent", "high", "medium", "low"}
	recurrenceByCode  = [...]string{"", "daily", "weekdays", "weekly", "monthly"}
)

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

func applyPackedTaskFlags(t *Task, flags int64) {
	if code := int(flags & 0x7); code < len(statusByCode) {
		t.Status = statusByCode[code]
	}
	if code := int((flags >> 3) & 0x7); code < len(priorityByCode) {
		t.Priority = priorityByCode[code]
	}
	if code := int((flags >> 6) & 0x7); code < len(recurrenceByCode) {
		t.RecurrenceRule = recurrenceByCode[code]
	}
	t.HasLink = (flags & (1 << 9)) != 0
	t.AcceptanceTotal = int((flags >> 10) & 0xFFFF)
	t.AcceptanceDone = int((flags >> 26) & 0xFFFF)
	t.ImageCount = int((flags >> 42) & 0xFFFF)
}

type taskV14RawFields struct {
	markers  string
	tags     string
	notes    string
	link     string
	links    string
	criteria string
}

func scanTaskV14Raw(row scanner, t *Task, detail bool) (taskV14RawFields, error) {
	t.DependsOn = emptyDependencies
	var flags int64
	var rawMarkers, owner, updatedAt, completedAt, dueAt, deferUntil, rawTags, snippet sql.NullString
	var raw taskV14RawFields
	if detail {
		var notes, link, rawLinks, rawCriteria sql.NullString
		if err := row.Scan(&t.ID, &t.ProjectID, &t.Title, &flags, &rawMarkers, &owner,
			&t.Version, &t.ParentID, &t.Position, &t.SortKey, &t.CreatedAt, &updatedAt, &completedAt,
			&dueAt, &deferUntil, &rawTags, &t.FocusSeconds, &snippet, &t.CoverImageID,
			&notes, &link, &rawLinks, &rawCriteria); err != nil {
			return raw, err
		}
		if notes.Valid {
			raw.notes = notes.String
		}
		if link.Valid {
			raw.link = link.String
		}
		if rawLinks.Valid {
			raw.links = rawLinks.String
		}
		if rawCriteria.Valid {
			raw.criteria = rawCriteria.String
		}
	} else {
		if err := row.Scan(&t.ID, &t.ProjectID, &t.Title, &flags, &rawMarkers, &owner,
			&t.Version, &t.ParentID, &t.Position, &t.SortKey, &t.CreatedAt, &updatedAt, &completedAt,
			&dueAt, &deferUntil, &rawTags, &t.FocusSeconds, &snippet, &t.CoverImageID); err != nil {
			return raw, err
		}
	}
	applyPackedTaskFlags(t, flags)
	if owner.Valid {
		t.Owner = owner.String
	}
	if updatedAt.Valid {
		t.UpdatedAt = updatedAt.String
	} else {
		t.UpdatedAt = t.CreatedAt
	}
	if completedAt.Valid {
		t.CompletedAt = completedAt.String
	}
	if dueAt.Valid {
		t.DueAt = dueAt.String
	}
	if deferUntil.Valid {
		t.DeferUntil = deferUntil.String
	}
	if snippet.Valid {
		t.NoteSnippet = snippet.String
	}
	if rawMarkers.Valid {
		raw.markers = rawMarkers.String
	}
	if rawTags.Valid {
		raw.tags = rawTags.String
	}
	return raw, nil
}

func scanTaskV14(row scanner, t *Task, detail bool) error {
	raw, err := scanTaskV14Raw(row, t, detail)
	if err != nil {
		return err
	}
	if raw.markers != "" {
		t.Markers = decodeMarkers(raw.markers)
	}
	if raw.tags != "" {
		t.Tags = decodeTags(raw.tags)
	}
	if detail {
		t.Notes = raw.notes
		t.Link = raw.link
		if raw.links != "" {
			t.Links = decodeTaskLinks(raw.links)
		}
		if raw.criteria != "" {
			t.AcceptanceCriteria = decodeAcceptanceCriteria(raw.criteria)
		}
	}
	return nil
}

func scanLegacyTask(row scanner, t *Task, detail bool) error {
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
	query := "SELECT " + taskDetailColumns + " FROM " + taskDetailJoin + " WHERE t.id = ?"
	args := []any{id}
	if projectID != 0 {
		query += " AND t.project_id = ?"
		args = append(args, projectID)
	}
	row := tx.QueryRowContext(ctx, query, args...)
	if err := scanTaskV14(row, &task, true); err != nil {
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
		return s.revisionedChange(ctx, tx, mutate)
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

func (s *Store) revisionedChange(ctx context.Context, tx *sql.Tx, mutate func(*sql.Tx) (Change, error)) (Change, error) {
	change, err := mutate(tx)
	if err != nil {
		return Change{}, err
	}
	if !change.Replayed {
		if err := s.recordChangeOpsTx(ctx, tx, change); err != nil {
			return Change{}, err
		}
	}
	revision := "UPDATE workspace_meta SET revision = revision + 1 RETURNING revision"
	if change.Replayed {
		revision = "SELECT revision FROM workspace_meta"
	}
	if err := tx.QueryRowContext(ctx, revision).Scan(&change.Revision); err != nil {
		return Change{}, err
	}
	if !change.Replayed {
		if change.Reload || change.RemovedProject != 0 || (len(change.Tasks) == 0 && len(change.Projects) == 0 && change.RemovedTask == 0 && len(change.RemovedTasks) == 0) {
			if err := bumpAllProjectRevisionsTx(ctx, tx); err != nil {
				return Change{}, err
			}
		} else {
			seenProj := make(map[int64]struct{}, 4)
			for _, p := range change.Projects {
				if p.ID > 0 {
					seenProj[p.ID] = struct{}{}
				}
			}
			for _, t := range change.Tasks {
				if t.ProjectID > 0 {
					seenProj[t.ProjectID] = struct{}{}
				}
			}
			if change.PreviousPlacement != nil && change.PreviousPlacement.ProjectID > 0 {
				seenProj[change.PreviousPlacement.ProjectID] = struct{}{}
			}
			for _, pm := range change.PreviousMoves {
				if pm.ProjectID > 0 {
					seenProj[pm.ProjectID] = struct{}{}
				}
			}
			if change.ImageChange != nil && change.ImageChange.TaskID > 0 {
				var pid int64
				if err := tx.QueryRowContext(ctx, "SELECT project_id FROM tasks WHERE id = ?", change.ImageChange.TaskID).Scan(&pid); err == nil {
					seenProj[pid] = struct{}{}
				}
			}
			if len(seenProj) == 0 && (change.RemovedTask != 0 || len(change.RemovedTasks) > 0) {
				if err := bumpAllProjectRevisionsTx(ctx, tx); err != nil {
					return Change{}, err
				}
			} else {
				for pid := range seenProj {
					if err := bumpProjectRevisionTx(ctx, tx, pid); err != nil {
						return Change{}, err
					}
				}
			}
		}
	}
	return change, nil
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

type typedDepEdge struct {
	taskID         int64
	prerequisiteID int64
	kind           string
}

func insertEdges(ctx context.Context, tx *sql.Tx, id int64, prerequisites []int64) error {
	if len(prerequisites) == 0 {
		return nil
	}
	if len(prerequisites) == 1 {
		_, err := tx.ExecContext(ctx, "INSERT INTO dependencies(task_id, prerequisite_id, kind) VALUES (?, ?, 'blocks')", id, prerequisites[0])
		return err
	}
	for start := 0; start < len(prerequisites); start += sqlPairBatchSize {
		end := min(start+sqlPairBatchSize, len(prerequisites))
		chunk := prerequisites[start:end]
		var b strings.Builder
		b.Grow(64 + len(chunk)*16)
		b.WriteString("INSERT INTO dependencies(task_id, prerequisite_id, kind) VALUES ")
		args := make([]any, 0, len(chunk)*2)
		for i, dep := range chunk {
			if i > 0 {
				b.WriteByte(',')
			}
			b.WriteString("(?,?,'blocks')")
			args = append(args, id, dep)
		}
		if _, err := tx.ExecContext(ctx, b.String(), args...); err != nil {
			return err
		}
	}
	return nil
}

func batchInsertTypedEdgesTx(ctx context.Context, tx *sql.Tx, edges []typedDepEdge) error {
	for start := 0; start < len(edges); start += sqlPairBatchSize {
		end := min(start+sqlPairBatchSize, len(edges))
		chunk := edges[start:end]
		var b strings.Builder
		b.Grow(96 + len(chunk)*10)
		b.WriteString("INSERT INTO dependencies(task_id, prerequisite_id, kind) VALUES ")
		args := make([]any, 0, len(chunk)*3)
		for i, e := range chunk {
			if i > 0 {
				b.WriteByte(',')
			}
			b.WriteString("(?,?,?)")
			k := e.kind
			if k == "" {
				k = DepKindBlocks
			}
			args = append(args, e.taskID, e.prerequisiteID, k)
		}
		b.WriteString(" ON CONFLICT(task_id, prerequisite_id) DO UPDATE SET kind = excluded.kind")
		if _, err := tx.ExecContext(ctx, b.String(), args...); err != nil {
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

// batchTaskInserter prepares hot INSERT statements once per batch transaction and
// accumulates CJK bigrams, backlinks, and dependency edges for multi-row flushes.
type batchTaskInserter struct {
	tx        *sql.Tx
	fts5      bool
	taskStmt  *sql.Stmt
	bodyStmt  *sql.Stmt
	ftsStmt   *sql.Stmt
	bigrams   []bigramTaskPair
	backlinks []backlinkPair
	deps      []typedDepEdge
}

func newBatchTaskInserter(tx *sql.Tx, fts5 bool) *batchTaskInserter {
	return &batchTaskInserter{tx: tx, fts5: fts5}
}

func (bi *batchTaskInserter) close() {
	if bi.taskStmt != nil {
		bi.taskStmt.Close()
		bi.taskStmt = nil
	}
	if bi.bodyStmt != nil {
		bi.bodyStmt.Close()
		bi.bodyStmt = nil
	}
	if bi.ftsStmt != nil {
		bi.ftsStmt.Close()
		bi.ftsStmt = nil
	}
}

func (bi *batchTaskInserter) flush(ctx context.Context) error {
	if len(bi.bigrams) > 0 {
		if err := batchInsertBigramsTx(ctx, bi.tx, bi.bigrams); err != nil {
			return err
		}
		bi.bigrams = bi.bigrams[:0]
	}
	if len(bi.backlinks) > 0 {
		if err := batchInsertBacklinksTx(ctx, bi.tx, bi.backlinks); err != nil {
			return err
		}
		bi.backlinks = bi.backlinks[:0]
	}
	if len(bi.deps) > 0 {
		if err := batchInsertTypedEdgesTx(ctx, bi.tx, bi.deps); err != nil {
			return err
		}
		bi.deps = bi.deps[:0]
	}
	return nil
}

func (bi *batchTaskInserter) insert(ctx context.Context, title string, fields TaskFields, parentID, position int64, sortKey, createdAt, updatedAt, completedAt string) (Task, error) {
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
		err := bi.tx.QueryRowContext(ctx, `SELECT COALESCE((SELECT sort_key FROM tasks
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
	rawMarkers := encodeMarkers(fields.Markers)
	rawTags := encodeTags(fields.Tags)
	rawLinks := encodeTaskLinks(fields.Links)
	rawCriteria := encodeAcceptanceCriteria(criteriaCopy)
	snippet := noteSnippet(fields.Notes)
	hasLink := 0
	if fields.Link != "" || len(fields.Links) > 0 {
		hasLink = 1
	}

	if bi.taskStmt == nil {
		var err error
		bi.taskStmt, err = bi.tx.PrepareContext(ctx, `INSERT INTO tasks(project_id, title, status, priority, markers, owner, notes, link, links, tags,
			acceptance_criteria, focus_seconds, note_snippet, has_link, acceptance_total, acceptance_done,
			created_at, updated_at, completed_at, due_at, defer_until, recurrence_rule, parent_id, position, sort_key)
			VALUES (?, ?, ?, ?, ?, ?, '', '', '[]', ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, 0), ?, ?) RETURNING id`)
		if err != nil {
			return Task{}, err
		}
	}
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
		NoteSnippet:        snippet,
		HasLink:            hasLink != 0,
		DependsOn:          append([]int64{}, fields.DependsOn...),
		Version:            1,
	}
	if err := bi.taskStmt.QueryRowContext(ctx, task.ProjectID, task.Title, task.Status, task.Priority,
		rawMarkers, task.Owner, rawTags, task.FocusSeconds,
		snippet, hasLink, accTotal, accDone,
		task.CreatedAt, task.UpdatedAt, task.CompletedAt, task.DueAt,
		task.DeferUntil, task.RecurrenceRule, parentID, position, sortKey).Scan(&task.ID); err != nil {
		return task, err
	}
	if task.Notes != "" || task.Link != "" || rawLinks != "[]" || rawCriteria != "[]" {
		if bi.bodyStmt == nil {
			var err error
			bi.bodyStmt, err = bi.tx.PrepareContext(ctx, `INSERT INTO task_bodies(task_id, notes, link, links, acceptance_criteria)
				VALUES (?, ?, ?, ?, ?)
				ON CONFLICT(task_id) DO UPDATE SET notes = excluded.notes, link = excluded.link,
				links = excluded.links, acceptance_criteria = excluded.acceptance_criteria`)
			if err != nil {
				return task, err
			}
		}
		if _, err := bi.bodyStmt.ExecContext(ctx, task.ID, task.Notes, task.Link, rawLinks, rawCriteria); err != nil {
			return task, err
		}
	}
	txt := taskSearchText{
		title: task.Title, notes: task.Notes, owner: task.Owner,
		rawMarkers: rawMarkers, rawTags: rawTags, link: task.Link, rawLinks: rawLinks,
	}
	if bi.fts5 {
		if bi.ftsStmt == nil {
			var err error
			bi.ftsStmt, err = bi.tx.PrepareContext(ctx, `INSERT INTO tasks_fts(rowid, title, notes, owner, markers, tags, link, links) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
			if err != nil {
				return task, err
			}
		}
		if _, err := bi.ftsStmt.ExecContext(ctx, task.ID,
			normalizeSearchText(txt.title),
			normalizeSearchText(txt.notes),
			normalizeSearchText(txt.owner),
			normalizeSearchText(txt.rawMarkers),
			normalizeSearchText(txt.rawTags),
			normalizeSearchText(txt.link),
			normalizeSearchText(txt.rawLinks)); err != nil {
			return task, err
		}
	}
	for bg := range extractCJKBigramSet(txt) {
		bi.bigrams = append(bi.bigrams, bigramTaskPair{bigram: bg, taskID: task.ID})
	}
	for targetID := range extractBacklinkTargets(task.ID, txt.notes, txt.link, txt.rawLinks) {
		bi.backlinks = append(bi.backlinks, backlinkPair{targetID: targetID, sourceID: task.ID})
	}
	for _, dep := range task.DependsOn {
		bi.deps = append(bi.deps, typedDepEdge{taskID: task.ID, prerequisiteID: dep, kind: DepKindBlocks})
	}
	if len(bi.bigrams) >= sqlPairBatchSize*4 {
		if err := batchInsertBigramsTx(ctx, bi.tx, bi.bigrams); err != nil {
			return task, err
		}
		bi.bigrams = bi.bigrams[:0]
	}
	return task, nil
}

func insertTask(ctx context.Context, tx *sql.Tx, fts5 bool, title string, fields TaskFields, parentID, position int64) (Task, error) {
	return insertTaskWithSortKey(ctx, tx, fts5, title, fields, parentID, position, "")
}

func insertTaskWithSortKey(ctx context.Context, tx *sql.Tx, fts5 bool, title string, fields TaskFields, parentID, position int64, sortKey string) (Task, error) {
	now := nowUTC()
	completedAt := ""
	if fields.Status == "done" {
		completedAt = now
	}
	return insertTaskWithTimestampsAndSortKey(ctx, tx, fts5, title, fields, parentID, position, sortKey, now, now, completedAt)
}

func insertTaskWithTimestamps(ctx context.Context, tx *sql.Tx, fts5 bool, title string, fields TaskFields, parentID, position int64, createdAt, updatedAt, completedAt string) (Task, error) {
	return insertTaskWithTimestampsAndSortKey(ctx, tx, fts5, title, fields, parentID, position, "", createdAt, updatedAt, completedAt)
}

func insertTaskWithTimestampsAndSortKey(ctx context.Context, tx *sql.Tx, fts5 bool, title string, fields TaskFields, parentID, position int64, sortKey, createdAt, updatedAt, completedAt string) (Task, error) {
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
	rawMarkers := encodeMarkers(fields.Markers)
	rawTags := encodeTags(fields.Tags)
	rawLinks := encodeTaskLinks(fields.Links)
	rawCriteria := encodeAcceptanceCriteria(criteriaCopy)
	snippet := noteSnippet(fields.Notes)
	hasLink := 0
	if fields.Link != "" || len(fields.Links) > 0 {
		hasLink = 1
	}

	q := `INSERT INTO tasks(project_id, title, status, priority, markers, owner, notes, link, links, tags,
		acceptance_criteria, focus_seconds, note_snippet, has_link, acceptance_total, acceptance_done,
		created_at, updated_at, completed_at, due_at, defer_until, recurrence_rule, parent_id, position, sort_key)
		VALUES (?, ?, ?, ?, ?, ?, '', '', '[]', ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, 0), ?, ?) RETURNING id`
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
		NoteSnippet:        snippet,
		HasLink:            hasLink != 0,
		DependsOn:          append([]int64{}, fields.DependsOn...),
		Version:            1,
	}
	err := tx.QueryRowContext(ctx, q, task.ProjectID, task.Title, task.Status, task.Priority,
		rawMarkers, task.Owner, rawTags, task.FocusSeconds,
		snippet, hasLink, accTotal, accDone,
		task.CreatedAt, task.UpdatedAt, task.CompletedAt, task.DueAt,
		task.DeferUntil, task.RecurrenceRule, parentID, position, sortKey).Scan(&task.ID)
	if err != nil {
		return task, err
	}
	if task.Notes != "" || task.Link != "" || rawLinks != "[]" || rawCriteria != "[]" {
		if err := upsertTaskBodyTx(ctx, tx, task.ID, task.Notes, task.Link, rawLinks, rawCriteria); err != nil {
			return task, err
		}
	}
	if err := syncTaskSearchAndRefsTx(ctx, tx, fts5, task.ID, nil, taskSearchText{
		title: task.Title, notes: task.Notes, owner: task.Owner,
		rawMarkers: rawMarkers, rawTags: rawTags, link: task.Link, rawLinks: rawLinks,
	}); err != nil {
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

func sameInt64Slice(a, b []int64) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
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
		oldTask, err := readTask(ctx, tx, id)
		if err != nil {
			return Change{}, err
		}
		if oldTask.Version != input.Version {
			return Change{}, ErrConflict
		}
		if err := rememberTaskVersionTask(ctx, tx, oldTask, "edit"); err != nil {
			return Change{}, err
		}
		from := topicLocation{projectID: oldTask.ProjectID, parentID: oldTask.ParentID, position: oldTask.Position, sortKey: oldTask.SortKey}
		return editTask(ctx, tx, s.fts5, id, from, &oldTask, title, input, false)
	})
}

func editTask(ctx context.Context, tx *sql.Tx, fts5 bool, id int64, from topicLocation, oldTask *Task, title string, input TaskEdit, skipDeps bool) (Change, error) {
	if !skipDeps {
		if err := validateReferences(ctx, tx, id, input.TaskFields); err != nil {
			return Change{}, err
		}
	} else if from.projectID != input.ProjectID {
		var projectExists bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?)", input.ProjectID).Scan(&projectExists); err != nil {
			return Change{}, err
		}
		if !projectExists {
			return Change{}, InvalidInput("项目已不存在，请选择其他项目。")
		}
	}

	var cur Task
	if oldTask != nil {
		cur = *oldTask
	} else {
		var err error
		cur, err = readTask(ctx, tx, id)
		if err != nil {
			return Change{}, err
		}
	}

	var change Change
	var err error
	parentID, position, sortKey := from.parentID, from.position, from.sortKey
	moved := input.Placement != nil || from.projectID != input.ProjectID
	if moved {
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
	completedAt := nextCompletedTimestamp(cur.Status, input.Status, cur.CompletedAt, nowStr)
	focusSeconds := cur.FocusSeconds
	if input.FocusSeconds != nil {
		focusSeconds = *input.FocusSeconds
	}

	oldRawMarkers := encodeMarkers(cur.Markers)
	newRawMarkers := encodeMarkers(input.Markers)
	oldRawTags := encodeTags(cur.Tags)
	newRawTags := encodeTags(input.Tags)
	oldRawLinks := encodeTaskLinks(cur.Links)
	newRawLinks := encodeTaskLinks(input.Links)
	oldRawCriteria := encodeAcceptanceCriteria(cur.AcceptanceCriteria)
	newRawCriteria := encodeAcceptanceCriteria(input.AcceptanceCriteria)
	criteriaCopy := append([]AcceptanceCriterion(nil), input.AcceptanceCriteria...)
	accTotal, accDone := cur.AcceptanceTotal, cur.AcceptanceDone
	snippet := cur.NoteSnippet
	hasLink := cur.HasLink

	bodyChanged := cur.Notes != input.Notes || cur.Link != input.Link || oldRawLinks != newRawLinks || oldRawCriteria != newRawCriteria
	if bodyChanged {
		var hasLinkInt int
		snippet, hasLinkInt, accTotal, accDone = recomputeTaskDenorm(input.Notes, input.Link, newRawLinks, newRawCriteria)
		hasLink = hasLinkInt != 0
		if err := upsertTaskBodyTx(ctx, tx, id, input.Notes, input.Link, newRawLinks, newRawCriteria); err != nil {
			return Change{}, err
		}
	}

	// Dynamic column-only UPDATE avoids touching unchanged indexed columns.
	setClauses := make([]string, 0, 20)
	args := make([]any, 0, 21)
	if cur.ProjectID != input.ProjectID {
		setClauses = append(setClauses, "project_id = ?")
		args = append(args, input.ProjectID)
	}
	if cur.ParentID != parentID {
		setClauses = append(setClauses, "parent_id = NULLIF(?, 0)")
		args = append(args, parentID)
	}
	if cur.Position != position {
		setClauses = append(setClauses, "position = ?")
		args = append(args, position)
	}
	if cur.SortKey != sortKey {
		setClauses = append(setClauses, "sort_key = ?")
		args = append(args, sortKey)
	}
	if cur.Title != title {
		setClauses = append(setClauses, "title = ?")
		args = append(args, title)
	}
	if cur.Status != input.Status {
		setClauses = append(setClauses, "status = ?")
		args = append(args, input.Status)
	}
	if cur.Priority != input.Priority {
		setClauses = append(setClauses, "priority = ?")
		args = append(args, input.Priority)
	}
	if oldRawMarkers != newRawMarkers {
		setClauses = append(setClauses, "markers = ?")
		args = append(args, newRawMarkers)
	}
	if cur.Owner != input.Owner {
		setClauses = append(setClauses, "owner = ?")
		args = append(args, input.Owner)
	}
	if oldRawTags != newRawTags {
		setClauses = append(setClauses, "tags = ?")
		args = append(args, newRawTags)
	}
	if cur.FocusSeconds != focusSeconds {
		setClauses = append(setClauses, "focus_seconds = ?")
		args = append(args, focusSeconds)
	}
	if cur.DueAt != input.DueAt {
		setClauses = append(setClauses, "due_at = ?")
		args = append(args, input.DueAt)
	}
	if cur.DeferUntil != input.DeferUntil {
		setClauses = append(setClauses, "defer_until = ?")
		args = append(args, input.DeferUntil)
	}
	if cur.RecurrenceRule != input.RecurrenceRule {
		setClauses = append(setClauses, "recurrence_rule = ?")
		args = append(args, input.RecurrenceRule)
	}
	if cur.CompletedAt != completedAt {
		setClauses = append(setClauses, "completed_at = ?")
		args = append(args, completedAt)
	}
	if bodyChanged {
		hasLinkInt := 0
		if hasLink {
			hasLinkInt = 1
		}
		setClauses = append(setClauses, "note_snippet = ?", "has_link = ?", "acceptance_total = ?", "acceptance_done = ?")
		args = append(args, snippet, hasLinkInt, accTotal, accDone)
	}
	setClauses = append(setClauses, "updated_at = ?", "version = version + 1")
	args = append(args, nowStr, id)
	if _, err := tx.ExecContext(ctx, "UPDATE tasks SET "+strings.Join(setClauses, ", ")+" WHERE id = ?", args...); err != nil {
		return Change{}, err
	}

	oldText := taskSearchText{
		title: cur.Title, notes: cur.Notes, owner: cur.Owner,
		rawMarkers: oldRawMarkers, rawTags: oldRawTags, link: cur.Link, rawLinks: oldRawLinks,
	}
	newText := taskSearchText{
		title: title, notes: input.Notes, owner: input.Owner,
		rawMarkers: newRawMarkers, rawTags: newRawTags, link: input.Link, rawLinks: newRawLinks,
	}
	if err := syncTaskSearchAndRefsTx(ctx, tx, fts5, id, &oldText, newText); err != nil {
		return Change{}, err
	}

	depsOut := cur.DependsOn
	edgesOut := cur.DependencyEdges
	if !skipDeps && !sameInt64Slice(cur.DependsOn, input.DependsOn) {
		existingKinds := make(map[int64]string, len(cur.DependencyEdges)+len(cur.DependsOn))
		if len(cur.DependencyEdges) > 0 {
			for _, e := range cur.DependencyEdges {
				if isBlockingDependencyKind(e.Kind) {
					existingKinds[e.PrerequisiteID] = e.Kind
				}
			}
		} else {
			for _, pid := range cur.DependsOn {
				existingKinds[pid] = DepKindBlocks
			}
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM dependencies WHERE task_id = ? AND kind IN ('blocks', 'waits_for')", id); err != nil {
			return Change{}, err
		}
		depsOut = make([]int64, 0, len(input.DependsOn))
		var keptBlocking []DependencyEdge
		hasNonBlocks := false
		for _, dep := range input.DependsOn {
			kind := existingKinds[dep]
			if kind == "" {
				kind = DepKindBlocks
			}
			if err := insertTypedEdge(ctx, tx, id, dep, kind); err != nil {
				return Change{}, err
			}
			depsOut = append(depsOut, dep)
			keptBlocking = append(keptBlocking, DependencyEdge{PrerequisiteID: dep, Kind: kind})
			if kind != DepKindBlocks {
				hasNonBlocks = true
			}
		}
		// Preserve informational 'discovered_from' lineage edges.
		var infoEdges []DependencyEdge
		for _, e := range cur.DependencyEdges {
			if !isBlockingDependencyKind(e.Kind) {
				infoEdges = append(infoEdges, e)
				hasNonBlocks = true
			}
		}
		if hasNonBlocks {
			edgesOut = append(keptBlocking, infoEdges...)
		} else {
			edgesOut = nil
		}
	}

	if len(depsOut) == 0 {
		depsOut = emptyDependencies
	}
	task := Task{
		ID:                 id,
		ProjectID:          input.ProjectID,
		ParentID:           parentID,
		Position:           position,
		SortKey:            sortKey,
		Title:              title,
		Status:             input.Status,
		Priority:           input.Priority,
		Markers:            append([]string(nil), input.Markers...),
		Owner:              input.Owner,
		Notes:              input.Notes,
		Link:               input.Link,
		Links:              append([]TaskLink(nil), input.Links...),
		Tags:               append([]string(nil), input.Tags...),
		CreatedAt:          cur.CreatedAt,
		UpdatedAt:          nowStr,
		CompletedAt:        completedAt,
		DueAt:              input.DueAt,
		DeferUntil:         input.DeferUntil,
		RecurrenceRule:     input.RecurrenceRule,
		NoteSnippet:        snippet,
		ImageCount:         cur.ImageCount,
		CoverImageID:       cur.CoverImageID,
		HasLink:            hasLink,
		AcceptanceCriteria: criteriaCopy,
		AcceptanceTotal:    accTotal,
		AcceptanceDone:     accDone,
		FocusSeconds:       focusSeconds,
		DependsOn:          depsOut,
		DependencyEdges:    edgesOut,
		ActiveRun:          cur.ActiveRun,
		Version:            cur.Version + 1,
	}
	change.Tasks = []Task{task}
	if cur.Status != "done" && task.Status == "done" && task.RecurrenceRule != "" && shouldAdvanceRecurrence(input.AdvanceRecurrence) {
		spawned, positions, err := spawnNextRecurrence(ctx, tx, fts5, task, nowTime)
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
		oldTask, err := readTask(ctx, tx, id)
		if err != nil {
			return Change{}, err
		}
		if input.Version < 1 || oldTask.Version != input.Version {
			return Change{}, ErrConflict
		}
		if err := rememberTaskVersionTask(ctx, tx, oldTask, "status"); err != nil {
			return Change{}, err
		}
		nowTime := time.Now().UTC()
		nowStr := nowTime.Format(time.RFC3339)
		completedAt := nextCompletedTimestamp(oldTask.Status, input.Status, oldTask.CompletedAt, nowStr)
		if _, err := tx.ExecContext(ctx, "UPDATE tasks SET status = ?, updated_at = ?, completed_at = ?, version = version + 1 WHERE id = ?",
			input.Status, nowStr, completedAt, id); err != nil {
			return Change{}, err
		}
		task := oldTask
		task.Status = input.Status
		task.UpdatedAt = nowStr
		task.CompletedAt = completedAt
		task.Version = oldTask.Version + 1
		change := Change{Tasks: []Task{task}}
		if oldTask.Status != "done" && task.Status == "done" && task.RecurrenceRule != "" && shouldAdvanceRecurrence(input.AdvanceRecurrence) {
			spawned, positions, err := spawnNextRecurrence(ctx, tx, s.fts5, task, nowTime)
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
		oldTask, err := readTask(ctx, tx, id)
		if err != nil {
			return Change{}, err
		}
		if input.Version < 1 || oldTask.Version != input.Version {
			return Change{}, ErrConflict
		}
		if err := rememberTaskVersionTask(ctx, tx, oldTask, "marks"); err != nil {
			return Change{}, err
		}
		nowStr := nowUTC()
		task := oldTask
		task.UpdatedAt = nowStr
		task.Version = oldTask.Version + 1
		oldRawMarkers := encodeMarkers(oldTask.Markers)
		newRawMarkers := oldRawMarkers
		switch {
		case input.Priority != nil && input.Markers != nil:
			newRawMarkers = encodeMarkers(cleanedMarkers)
			task.Priority = *input.Priority
			task.Markers = cleanedMarkers
			if _, err := tx.ExecContext(ctx, "UPDATE tasks SET priority = ?, markers = ?, updated_at = ?, version = version + 1 WHERE id = ?",
				task.Priority, newRawMarkers, nowStr, id); err != nil {
				return Change{}, err
			}
		case input.Priority != nil:
			task.Priority = *input.Priority
			if _, err := tx.ExecContext(ctx, "UPDATE tasks SET priority = ?, updated_at = ?, version = version + 1 WHERE id = ?",
				task.Priority, nowStr, id); err != nil {
				return Change{}, err
			}
		default:
			newRawMarkers = encodeMarkers(cleanedMarkers)
			task.Markers = cleanedMarkers
			if _, err := tx.ExecContext(ctx, "UPDATE tasks SET markers = ?, updated_at = ?, version = version + 1 WHERE id = ?",
				newRawMarkers, nowStr, id); err != nil {
				return Change{}, err
			}
		}
		if input.Markers != nil && oldRawMarkers != newRawMarkers {
			rawTags := encodeTags(task.Tags)
			rawLinks := encodeTaskLinks(task.Links)
			oldText := taskSearchText{
				title: oldTask.Title, notes: oldTask.Notes, owner: oldTask.Owner,
				rawMarkers: oldRawMarkers, rawTags: rawTags, link: oldTask.Link, rawLinks: rawLinks,
			}
			newText := oldText
			newText.rawMarkers = newRawMarkers
			if err := syncTaskSearchAndRefsTx(ctx, tx, s.fts5, id, &oldText, newText); err != nil {
				return Change{}, err
			}
		}
		return Change{Tasks: []Task{task}}, nil
	})
}
