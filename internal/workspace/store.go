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

const taskColumns = "id, project_id, title, status, priority, markers, owner, version, COALESCE(parent_id, 0), position"
const legacyMarksTaskColumns = "id, project_id, title, status, '', '', owner, version, COALESCE(parent_id, 0), position"
const taskSummaryColumns = taskColumns + ", SUBSTR(notes, 1, 200), link != ''"
const currentSchemaVersion = 9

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
	db *sql.DB
}

func Open(ctx context.Context, filename string) (*Store, error) {
	return open(ctx, filename, false)
}

// OpenWithExample adds an editable example only when initializing a new database.
func OpenWithExample(ctx context.Context, filename string) (*Store, error) {
	return open(ctx, filename, true)
}

func open(ctx context.Context, filename string, example bool) (*Store, error) {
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

	dsn := sqliteURI(filepath.ToSlash(path))
	db, err := sql.Open("sqlite3", dsn.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	s := &Store{db: db}
	if err := s.migrate(ctx, example); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func sqliteURI(path string) url.URL {
	// A drive letter belongs to the URI path. Otherwise url.URL treats it as the authority.
	if len(path) >= 3 && path[1:3] == ":/" {
		path = "/" + path
	}
	return url.URL{Scheme: "file", Path: path,
		RawQuery: "_foreign_keys=on&_busy_timeout=5000&_txlock=immediate&_journal_mode=DELETE&_synchronous=FULL"}
}

func (s *Store) Close() error { return s.db.Close() }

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
	if version == backupSchemaVersion || version == backupSchemaBeforeMarks {
		var applicationID int
		if err := tx.QueryRowContext(ctx, "PRAGMA application_id").Scan(&applicationID); err != nil {
			return err
		}
		if applicationID == backupApplicationID {
			orderedBackup = true
			markedBackup = version == backupSchemaVersion
			// A portable backup has project positions (and marks in v5) but no local write receipts.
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
	case currentSchemaVersion:
	default:
		return fmt.Errorf("database format %d is newer than this version", version)
	}
	if _, err := tx.ExecContext(ctx, taskWriteReceipts+";"+taskImageHistory); err != nil {
		return err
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

func (s *Store) Snapshot(ctx context.Context, detail bool) (Snapshot, error) {
	data, _, err := s.snapshot(ctx, detail, nil, false, false)
	return data, err
}

// SnapshotIfChanged omits the workspace data when its revision matches a known revision.
func (s *Store) SnapshotIfChanged(ctx context.Context, knownRevisions ...int64) (data Snapshot, changed bool, err error) {
	return s.snapshot(ctx, false, knownRevisions, false, false)
}

func (s *Store) snapshot(ctx context.Context, detail bool, knownRevisions []int64, legacyProjectOrder, legacyMarks bool) (Snapshot, bool, error) {
	data := Snapshot{Format: 2, Projects: []Project{}, Tasks: []Task{}}
	// The revision, tasks and dependencies must describe the same database state.
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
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

	data.Projects, err = readProjects(ctx, tx, legacyProjectOrder)
	if err != nil {
		return data, false, err
	}

	var taskCount int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM tasks").Scan(&taskCount); err != nil {
		return data, false, err
	}
	data.Tasks = make([]Task, 0, taskCount)

	baseCols := taskColumns
	if legacyMarks {
		baseCols = legacyMarksTaskColumns
	}
	columns := baseCols + ", SUBSTR(notes, 1, 200), link != ''"
	if detail {
		columns = baseCols + ", notes, link"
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

	edges, err := tx.QueryContext(ctx, "SELECT task_id, prerequisite_id FROM dependencies ORDER BY task_id, prerequisite_id")
	if err != nil {
		return data, false, err
	}
	for edges.Next() {
		var to, from int64
		if err := edges.Scan(&to, &from); err != nil {
			edges.Close()
			return data, false, err
		}
		index, found := byID[to]
		if !found {
			edges.Close()
			return data, false, fmt.Errorf("dependency belongs to missing task %d", to)
		}
		task := &data.Tasks[index]
		task.DependsOn = append(task.DependsOn, from)
	}
	if err := edges.Err(); err != nil {
		return data, false, err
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
	var rawMarkers string
	if detail {
		if err := row.Scan(&t.ID, &t.ProjectID, &t.Title, &t.Status, &t.Priority, &rawMarkers, &t.Owner, &t.Version, &t.ParentID, &t.Position, &t.Notes, &t.Link); err != nil {
			return err
		}
		t.Markers = decodeMarkers(rawMarkers)
		t.NoteSnippet = noteSnippet(t.Notes)
		t.HasLink = t.Link != ""
		return nil
	}
	var rawNotes string
	var hasLink bool
	if err := row.Scan(&t.ID, &t.ProjectID, &t.Title, &t.Status, &t.Priority, &rawMarkers, &t.Owner, &t.Version, &t.ParentID, &t.Position, &rawNotes, &hasLink); err != nil {
		return err
	}
	t.Markers = decodeMarkers(rawMarkers)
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
	rows, err := tx.QueryContext(ctx, "SELECT prerequisite_id FROM dependencies WHERE task_id = ? ORDER BY prerequisite_id", id)
	if err != nil {
		return task, err
	}
	defer rows.Close()
	for rows.Next() {
		var dep int64
		if err := rows.Scan(&dep); err != nil {
			return task, err
		}
		task.DependsOn = append(task.DependsOn, dep)
	}
	return task, rows.Err()
}

func readTaskDetails(ctx context.Context, tx *sql.Tx, id, projectID int64) (Task, error) {
	var task Task
	query := "SELECT " + taskColumns + ", notes, link FROM tasks WHERE id = ?"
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
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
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
	project := Project{Name: input.Name, Color: input.Color, Version: 1}
	err := tx.QueryRowContext(ctx, `INSERT INTO projects(name, color, position)
		VALUES (?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM projects)) RETURNING id, position`,
		project.Name, project.Color).Scan(&project.ID, &project.Position)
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
		err := tx.QueryRowContext(ctx, "UPDATE projects SET name = ?, color = ?, version = version + 1 WHERE id = ? RETURNING version, position",
			p.Name, p.Color, p.ID).Scan(&p.Version, &p.Position)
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
	// Starting at the proposed dependencies, follow their prerequisites. Reaching
	// the edited task means the change would form a self-loop or a longer cycle.
	var cycle bool
	query := `WITH RECURSIVE ancestors(id) AS (
		SELECT id FROM tasks WHERE id IN (` + placeholders + `)
		UNION SELECT dependencies.prerequisite_id FROM dependencies JOIN ancestors ON dependencies.task_id = ancestors.id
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
		if _, err := tx.ExecContext(ctx, "INSERT INTO dependencies VALUES (?, ?)", id, dep); err != nil {
			return err
		}
	}
	return nil
}

func insertTask(ctx context.Context, tx *sql.Tx, title string, fields TaskFields, parentID, position int64) (Task, error) {
	q := "INSERT INTO tasks(project_id, title, status, priority, markers, owner, notes, link, parent_id, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, 0), ?) RETURNING id"
	task := Task{ProjectID: fields.ProjectID, ParentID: parentID, Position: position, Title: title, Status: fields.Status,
		Priority: fields.Priority, Markers: append([]string(nil), fields.Markers...), Owner: fields.Owner,
		Notes: fields.Notes, Link: fields.Link, NoteSnippet: noteSnippet(fields.Notes), HasLink: fields.Link != "",
		DependsOn: append([]int64{}, fields.DependsOn...), Version: 1}
	err := tx.QueryRowContext(ctx, q, task.ProjectID, task.Title, task.Status, task.Priority, encodeMarkers(task.Markers), task.Owner, task.Notes, task.Link, parentID, position).Scan(&task.ID)
	if err != nil {
		return task, err
	}
	return task, insertEdges(ctx, tx, task.ID, task.DependsOn)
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
	var change Change
	var err error
	parentID, position := from.parentID, from.position
	if input.Placement != nil || from.projectID != input.ProjectID {
		to := TopicPlacement{ProjectID: input.ProjectID}
		if input.Placement != nil {
			to.Placement = *input.Placement
		}
		position, change, err = prepareTopicMove(ctx, tx, id, from, to)
		if err != nil {
			return Change{}, err
		}
		parentID = to.ParentID
	}
	_, err = tx.ExecContext(ctx, `UPDATE tasks SET project_id = ?, parent_id = NULLIF(?, 0), position = ?,
		title = ?, status = ?, priority = ?, markers = ?, owner = ?, notes = ?, link = ?, version = version + 1 WHERE id = ?`,
		input.ProjectID, parentID, position, title, input.Status, input.Priority, encodeMarkers(input.Markers), input.Owner, input.Notes, input.Link, id)
	if err != nil {
		return Change{}, err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM dependencies WHERE task_id = ?", id); err != nil {
		return Change{}, err
	}
	if err := insertEdges(ctx, tx, id, input.DependsOn); err != nil {
		return Change{}, err
	}
	task, err := readTask(ctx, tx, id)
	change.Tasks = []Task{task}
	return change, err
}

func (s *Store) SetStatus(ctx context.Context, id int64, input StatusEdit) (Change, error) {
	if err := validateStatus(input.Status); err != nil {
		return Change{}, err
	}
	return s.writeTaskChange(ctx, input.RequestID, "status", id, input, func(tx *sql.Tx) (Change, error) {
		if err := checkVersion(tx.QueryRowContext(ctx, "SELECT version FROM tasks WHERE id = ?", id), input.Version); err != nil {
			return Change{}, err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE tasks SET status = ?, version = version + 1 WHERE id = ?", input.Status, id); err != nil {
			return Change{}, err
		}
		task, err := readTask(ctx, tx, id)
		return Change{Tasks: []Task{task}}, err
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
		switch {
		case input.Priority != nil && input.Markers != nil:
			if _, err := tx.ExecContext(ctx, "UPDATE tasks SET priority = ?, markers = ?, version = version + 1 WHERE id = ?",
				*input.Priority, encodeMarkers(cleanedMarkers), id); err != nil {
				return Change{}, err
			}
		case input.Priority != nil:
			if _, err := tx.ExecContext(ctx, "UPDATE tasks SET priority = ?, version = version + 1 WHERE id = ?",
				*input.Priority, id); err != nil {
				return Change{}, err
			}
		default:
			if _, err := tx.ExecContext(ctx, "UPDATE tasks SET markers = ?, version = version + 1 WHERE id = ?",
				encodeMarkers(cleanedMarkers), id); err != nil {
				return Change{}, err
			}
		}
		task, err := readTask(ctx, tx, id)
		return Change{Tasks: []Task{task}}, err
	})
}
