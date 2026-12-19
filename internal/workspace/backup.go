package workspace

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/binary"
	"fmt"
	"image"
	"image/png"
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

// SaveBackup creates a consistent, standalone copy of an open workspace.
// filename must be a private, empty file reserved by the caller.
func (s *Store) SaveBackup(ctx context.Context, filename string) error {
	path, err := filepath.Abs(filename)
	if err != nil {
		return err
	}
	if _, err := s.db.ExecContext(ctx, "VACUUM INTO ?", path); err != nil {
		return err
	}
	dsn := sqliteURI(filepath.ToSlash(path))
	dsn.RawQuery = "mode=rw&_synchronous=FULL"
	backup, err := sql.Open("sqlite3", dsn.String())
	if err != nil {
		return err
	}
	defer backup.Close()
	tx, err := backup.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Backups import active projects as copies. The source workspace keeps its local recovery history
	// and derived full-text index structures (virtual/shadow tables and triggers).
	_, err = tx.ExecContext(ctx, fmt.Sprintf(`DROP TRIGGER IF EXISTS tasks_fts_ai;
		DROP TRIGGER IF EXISTS tasks_fts_ad;
		DROP TRIGGER IF EXISTS tasks_fts_au;
		DROP TABLE IF EXISTS tasks_fts;
		DROP TABLE IF EXISTS task_creation_receipts;
		DROP TABLE IF EXISTS agent_access;
		DROP TABLE IF EXISTS backup_import_receipts;
		DROP TABLE IF EXISTS task_versions;
		DROP TABLE IF EXISTS project_deletions;
		DROP TABLE IF EXISTS deleted_images;
		DROP TABLE IF EXISTS deleted_dependencies;
		DROP TABLE IF EXISTS task_deletions;
		DROP TABLE IF EXISTS op_log;
		DROP TABLE IF EXISTS sync_state;
		PRAGMA user_version = %d;
		PRAGMA application_id = %d;`, backupSchemaVersion, backupApplicationID))
	if err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	// Ensure portable backup uses DELETE journal mode and has no free pages from dropped tables.
	if _, err = backup.ExecContext(ctx, "PRAGMA journal_mode = DELETE"); err != nil {
		return err
	}
	_, err = backup.ExecContext(ctx, "VACUUM")
	return err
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
			tasks, err := insertBackupProjects(ctx, tx, snapshot)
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
		return Change{Replayed: result.Projects == 0}, nil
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

func insertBackupProjects(ctx context.Context, tx *sql.Tx, snapshot Snapshot) (map[int64]int64, error) {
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
	for _, p := range snapshot.Projects {
		name := backupProjectName(p.Name, names)
		archived := p.Archived
		copy, err := insertProject(ctx, tx, ProjectInput{Name: name, Color: p.Color, Archived: &archived})
		if err != nil {
			return nil, err
		}
		projects[p.ID] = copy.ID
		names[name] = true
	}
	tasks := make(map[int64]int64, len(snapshot.Tasks))
	for _, t := range snapshot.Tasks {
		sk := t.SortKey
		if sk != "" && ValidateSortKey(sk) != nil {
			sk = ""
		}
		focus := t.FocusSeconds
		added, err := insertTaskWithTimestampsAndSortKey(ctx, tx, t.Title, TaskFields{ProjectID: projects[t.ProjectID], Status: t.Status,
			Priority: t.Priority, Markers: t.Markers, Owner: t.Owner, Notes: t.Notes, Link: t.Link, Links: t.Links,
			Tags: t.Tags, DueAt: t.DueAt, DeferUntil: t.DeferUntil, RecurrenceRule: t.RecurrenceRule,
			AcceptanceCriteria: t.AcceptanceCriteria, FocusSeconds: &focus},
			0, t.Position, sk, t.CreatedAt, t.UpdatedAt, t.CompletedAt)
		if err != nil {
			return nil, err
		}
		tasks[t.ID] = added.ID
	}
	for _, t := range snapshot.Tasks {
		if t.ParentID != 0 {
			if _, err := tx.ExecContext(ctx, "UPDATE tasks SET parent_id = ? WHERE id = ?", tasks[t.ParentID], tasks[t.ID]); err != nil {
				return nil, err
			}
		}
		if len(t.DependencyEdges) > 0 {
			for _, edge := range t.DependencyEdges {
				if err := insertTypedEdge(ctx, tx, tasks[t.ID], tasks[edge.PrerequisiteID], edge.Kind); err != nil {
					return nil, err
				}
			}
		} else {
			refs := make([]int64, len(t.DependsOn))
			for i, dep := range t.DependsOn {
				refs[i] = tasks[dep]
			}
			if err := insertEdges(ctx, tx, tasks[t.ID], refs); err != nil {
				return nil, err
			}
		}
	}
	if err := backfillMissingSortKeys(ctx, tx); err != nil {
		return nil, err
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
	count := 0
	for rows.Next() {
		var id int64
		var name, mime string
		var original, thumbnail []byte
		if err := rows.Scan(&id, &name, &mime, &original, &thumbnail); err != nil {
			return 0, badBackup(ctx)
		}
		if tasks[id] == 0 {
			return 0, badBackup(ctx)
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO task_images(task_id, name, mime, original, thumbnail) VALUES (?, ?, ?, ?, ?)",
			tasks[id], imageName(name), mime, original, thumbnail); err != nil {
			return 0, err
		}
		count++
	}
	if err := rows.Err(); err != nil {
		return 0, badBackup(ctx)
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
