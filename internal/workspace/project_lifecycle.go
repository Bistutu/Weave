package workspace

import (
	"context"
	"database/sql"
	"errors"
	"slices"
)

const projectOrderSchema = `
ALTER TABLE projects ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
UPDATE projects SET position = id;
`

const projectArchiveSchema = `
CREATE TABLE project_deletions (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL, position INTEGER NOT NULL,
  version INTEGER NOT NULL, task_count INTEGER NOT NULL, deleted_at INTEGER NOT NULL,
  removed_on INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX project_deletions_by_revision ON project_deletions(deleted_at DESC);
PRAGMA user_version = 8;
`

type ProjectOrder struct {
	Before []int64 `json:"before"`
	Order  []int64 `json:"order"`
}

type ProjectArchiveRequest struct {
	Version   int  `json:"version"`
	TaskCount *int `json:"taskCount"`
}

func (s *Store) ReorderProjects(ctx context.Context, input ProjectOrder) (Change, error) {
	return s.write(ctx, func(tx *sql.Tx) (Change, error) {
		projects, err := readProjects(ctx, tx, false)
		if err != nil {
			return Change{}, err
		}
		actual := make([]int64, len(projects))
		index := make(map[int64]Project, len(projects))
		for i, project := range projects {
			actual[i] = project.ID
			index[project.ID] = project
		}
		if slices.Equal(input.Order, actual) {
			return Change{Replayed: true}, nil
		}
		if !slices.Equal(input.Before, actual) {
			return Change{}, ErrConflict
		}
		if len(input.Order) != len(projects) {
			return Change{}, InvalidInput("项目排序需要包含当前的所有项目。")
		}
		changed := make([]Project, 0, len(projects))
		for i, id := range input.Order {
			project, found := index[id]
			if !found {
				return Change{}, InvalidInput("项目排序包含重复或不存在的项目。")
			}
			delete(index, id)
			position := int64(i + 1)
			if project.Position == position {
				continue
			}
			if _, err := tx.ExecContext(ctx, "UPDATE projects SET position = ? WHERE id = ?", position, id); err != nil {
				return Change{}, err
			}
			project.Position = position
			changed = append(changed, project)
		}
		return Change{Projects: changed}, nil
	})
}

func (s *Store) ArchiveProject(ctx context.Context, id int64, input ProjectArchiveRequest) (Change, error) {
	if input.TaskCount == nil || *input.TaskCount < 0 {
		return Change{}, InvalidInput("请确认项目当前的任务数量。")
	}
	return s.write(ctx, func(tx *sql.Tx) (Change, error) {
		var version, count int
		var dependedOn bool
		err := tx.QueryRowContext(ctx, `SELECT version,
			(SELECT count(*) FROM tasks WHERE project_id = projects.id),
			EXISTS(SELECT 1 FROM dependencies AS edge
				JOIN tasks AS prerequisite ON prerequisite.id = edge.prerequisite_id
				JOIN tasks AS dependent ON dependent.id = edge.task_id
				WHERE prerequisite.project_id = projects.id AND dependent.project_id <> projects.id)
			FROM projects WHERE id = ?`, id).Scan(&version, &count, &dependedOn)
		if errors.Is(err, sql.ErrNoRows) {
			err = tx.QueryRowContext(ctx, "SELECT version, task_count FROM project_deletions WHERE id = ?", id).Scan(&version, &count)
			if err == nil && version == input.Version+1 && count == *input.TaskCount {
				return Change{RemovedProject: id, Reload: true, Replayed: true}, nil
			}
			if err == nil || errors.Is(err, sql.ErrNoRows) {
				return Change{}, ErrNotFound
			}
			return Change{}, err
		}
		if err != nil {
			return Change{}, err
		}
		if version != input.Version || count != *input.TaskCount {
			return Change{}, ErrConflict
		}
		if dependedOn {
			return Change{}, InvalidInput("其他项目的任务仍依赖此项目。解除这些依赖后再删除。")
		}
		if err := archiveProjectRows(ctx, tx, s.fts5, id, count); err != nil {
			return Change{}, err
		}
		return Change{RemovedProject: id, Reload: true}, nil
	})
}

func (s *Store) PatchProject(ctx context.Context, id int64, patch ProjectPatch) (Change, error) {
	if patch.Name == nil && patch.Color == nil && patch.Archived == nil {
		return Change{}, InvalidInput("请提供要修改的项目字段。")
	}
	return s.write(ctx, func(tx *sql.Tx) (Change, error) {
		var project Project
		var archivedInt int
		err := tx.QueryRowContext(ctx, "SELECT id, name, color, archived, version, position FROM projects WHERE id = ?", id).
			Scan(&project.ID, &project.Name, &project.Color, &archivedInt, &project.Version, &project.Position)
		if errors.Is(err, sql.ErrNoRows) {
			return Change{}, ErrNotFound
		}
		if err != nil {
			return Change{}, err
		}
		if patch.Version < 1 || project.Version != patch.Version {
			return Change{}, ErrConflict
		}
		project.Archived = archivedInt != 0
		if patch.Name != nil {
			project.Name = *patch.Name
		}
		if patch.Color != nil {
			project.Color = *patch.Color
		}
		if patch.Archived != nil {
			project.Archived = *patch.Archived
		}
		check := ProjectInput{Name: project.Name, Color: project.Color, Version: project.Version}
		if err := check.validate(); err != nil {
			return Change{}, err
		}
		project.Name = check.Name
		nextArchived := 0
		if project.Archived {
			nextArchived = 1
		}
		err = tx.QueryRowContext(ctx, `UPDATE projects SET name = ?, color = ?, archived = ?, version = version + 1
			WHERE id = ? RETURNING version`, project.Name, project.Color, nextArchived, project.ID).Scan(&project.Version)
		return Change{Projects: []Project{project}}, err
	})
}

func (s *Store) SetProjectArchived(ctx context.Context, id int64, input ProjectArchiveToggle) (Change, error) {
	return s.write(ctx, func(tx *sql.Tx) (Change, error) {
		var project Project
		var archivedInt int
		err := tx.QueryRowContext(ctx, "SELECT id, name, color, archived, version, position FROM projects WHERE id = ?", id).
			Scan(&project.ID, &project.Name, &project.Color, &archivedInt, &project.Version, &project.Position)
		if errors.Is(err, sql.ErrNoRows) {
			return Change{}, ErrNotFound
		}
		if err != nil {
			return Change{}, err
		}
		if input.Version < 1 || project.Version != input.Version {
			return Change{}, ErrConflict
		}
		if input.Archived != nil {
			project.Archived = *input.Archived
		} else {
			project.Archived = archivedInt == 0
		}
		nextArchived := 0
		if project.Archived {
			nextArchived = 1
		}
		err = tx.QueryRowContext(ctx, `UPDATE projects SET archived = ?, version = version + 1
			WHERE id = ? RETURNING version`, nextArchived, project.ID).Scan(&project.Version)
		return Change{Projects: []Project{project}}, err
	})
}

func archiveProjectRows(ctx context.Context, tx *sql.Tx, fts5 bool, id int64, count int) error {
	rows, err := tx.QueryContext(ctx, `SELECT t.id, t.title, COALESCE(b.notes, ''), t.owner, t.markers, t.tags, COALESCE(b.link, ''), COALESCE(b.links, '[]')
		FROM tasks AS t LEFT JOIN task_bodies AS b ON b.task_id = t.id WHERE t.project_id = ?`, id)
	if err != nil {
		return err
	}
	type projTask struct {
		id  int64
		txt taskSearchText
	}
	var toClean []projTask
	for rows.Next() {
		var pt projTask
		if err := rows.Scan(&pt.id, &pt.txt.title, &pt.txt.notes, &pt.txt.owner, &pt.txt.rawMarkers, &pt.txt.rawTags, &pt.txt.link, &pt.txt.rawLinks); err != nil {
			rows.Close()
			return err
		}
		toClean = append(toClean, pt)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	if _, err := tx.ExecContext(ctx, `INSERT INTO project_deletions (id, name, color, archived, position, version, task_count, deleted_at)
		SELECT id, name, color, archived, position, version + 1, ?, (SELECT revision FROM workspace_meta)
		FROM projects WHERE id = ?`, count, id); err != nil {
		return err
	}
	for _, statement := range []string{
		`INSERT INTO task_deletions (id, project_id, parent_id, position, sort_key, before_id, after_id, title, status, priority, markers, owner, notes, link,
			links, tags, acceptance_criteria, focus_seconds, created_at, updated_at, completed_at, due_at, defer_until, recurrence_rule,
			version, deleted_at, image_bytes, creation_id)
		SELECT t.id, t.project_id, t.parent_id, t.position, t.sort_key, 0, 0, t.title, t.status, t.priority, t.markers, t.owner, COALESCE(b.notes, ''), COALESCE(b.link, ''),
			COALESCE(b.links, '[]'), t.tags, COALESCE(b.acceptance_criteria, '[]'), t.focus_seconds, t.created_at, t.updated_at, t.completed_at, t.due_at, t.defer_until, t.recurrence_rule, t.version + 1,
			(SELECT revision FROM workspace_meta),
			(SELECT COALESCE(sum(length(original) + length(thumbnail)), 0) FROM task_images WHERE task_id = t.id), ''
		FROM tasks AS t LEFT JOIN task_bodies AS b ON b.task_id = t.id WHERE t.project_id = ?`,
		`INSERT INTO deleted_dependencies (task_id, prerequisite_id, kind)
		SELECT edge.task_id, edge.prerequisite_id, edge.kind FROM dependencies AS edge
		JOIN tasks ON tasks.id = edge.task_id WHERE tasks.project_id = ?`,
		`INSERT INTO deleted_images (id, task_id, name, mime, original, thumbnail)
		SELECT images.id, images.task_id, images.name, images.mime, images.original, images.thumbnail
		FROM task_images AS images JOIN tasks ON tasks.id = images.task_id WHERE tasks.project_id = ?`,
		"DELETE FROM dependencies WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?)",
		"UPDATE tasks SET parent_id = NULL WHERE project_id = ?",
		"DELETE FROM tasks WHERE project_id = ?",
		"DELETE FROM projects WHERE id = ?",
	} {
		if _, err := tx.ExecContext(ctx, statement, id); err != nil {
			return err
		}
	}
	for _, pt := range toClean {
		if err := deleteTaskSearchAndRefsTx(ctx, tx, fts5, pt.id, pt.txt); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) RestoreProject(ctx context.Context, id int64, version int) (Change, error) {
	return s.write(ctx, func(tx *sql.Tx) (Change, error) {
		var archivedVersion int
		var revision int64
		err := tx.QueryRowContext(ctx, "SELECT version, deleted_at FROM project_deletions WHERE id = ?", id).Scan(&archivedVersion, &revision)
		if errors.Is(err, sql.ErrNoRows) {
			err = checkVersion(tx.QueryRowContext(ctx, "SELECT version FROM projects WHERE id = ?", id), version+1)
			if err == nil {
				return Change{Reload: true, Replayed: true}, nil
			}
			return Change{}, err
		}
		if err != nil {
			return Change{}, err
		}
		if version != archivedVersion {
			return Change{}, ErrConflict
		}
		missing, err := restoreProjectRows(ctx, tx, s.fts5, id, revision)
		return Change{Reload: true, MissingDependencies: missing}, err
	})
}

func restoreProjectRows(ctx context.Context, tx *sql.Tx, fts5 bool, id int64, revision int64) (int64, error) {
	if _, err := tx.ExecContext(ctx, `INSERT INTO projects (id, name, color, archived, position, version, revision)
		SELECT id, name, color, archived, position, version + 1, (SELECT revision FROM workspace_meta) FROM project_deletions WHERE id = ?`, id); err != nil {
		return 0, err
	}
	const members = "SELECT id FROM task_deletions WHERE project_id = ? AND deleted_at = ?"
	rows, err := tx.QueryContext(ctx, `SELECT id, title, owner, markers, tags, notes, link, links, acceptance_criteria
		FROM task_deletions WHERE project_id = ? AND deleted_at = ?`, id, revision)
	if err != nil {
		return 0, err
	}
	type restTask struct {
		id                             int64
		txt                            taskSearchText
		criteria                       string
		snippet                        string
		hasLink, accTotal, accDone     int
	}
	var restored []restTask
	for rows.Next() {
		var rt restTask
		if err := rows.Scan(&rt.id, &rt.txt.title, &rt.txt.owner, &rt.txt.rawMarkers, &rt.txt.rawTags,
			&rt.txt.notes, &rt.txt.link, &rt.txt.rawLinks, &rt.criteria); err != nil {
			rows.Close()
			return 0, err
		}
		if rt.txt.rawLinks == "" {
			rt.txt.rawLinks = "[]"
		}
		if rt.criteria == "" {
			rt.criteria = "[]"
		}
		rt.snippet, rt.hasLink, rt.accTotal, rt.accDone = recomputeTaskDenorm(rt.txt.notes, rt.txt.link, rt.txt.rawLinks, rt.criteria)
		restored = append(restored, rt)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, err
	}
	rows.Close()

	if _, err := tx.ExecContext(ctx, `INSERT INTO tasks (id, project_id, parent_id, position, sort_key, title, status, priority, markers, owner, notes, link,
		links, tags, acceptance_criteria, focus_seconds, created_at, updated_at, completed_at, due_at, defer_until, recurrence_rule, version)
		SELECT id, project_id, parent_id, position, sort_key, title, status, priority, markers, owner, '', '',
			'[]', tags, '[]', focus_seconds, created_at, updated_at, completed_at, due_at, defer_until, recurrence_rule, version + 1
		FROM task_deletions WHERE id IN (`+members+`)`, id, revision); err != nil {
		return 0, err
	}
	for _, rt := range restored {
		if _, err := tx.ExecContext(ctx, `UPDATE tasks SET note_snippet = ?, has_link = ?, acceptance_total = ?, acceptance_done = ? WHERE id = ?`,
			rt.snippet, rt.hasLink, rt.accTotal, rt.accDone, rt.id); err != nil {
			return 0, err
		}
		if rt.txt.notes != "" || rt.txt.link != "" || rt.txt.rawLinks != "[]" || rt.criteria != "[]" {
			if err := upsertTaskBodyTx(ctx, tx, rt.id, rt.txt.notes, rt.txt.link, rt.txt.rawLinks, rt.criteria); err != nil {
				return 0, err
			}
		}
		if err := syncTaskSearchAndRefsTx(ctx, tx, fts5, rt.id, nil, rt.txt); err != nil {
			return 0, err
		}
	}
	if err := backfillMissingSortKeysForProjects(ctx, tx, id); err != nil {
		return 0, err
	}
	var missing int64
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM deleted_dependencies AS edge
		LEFT JOIN tasks AS prerequisite ON prerequisite.id = edge.prerequisite_id
		WHERE edge.task_id IN (`+members+`) AND prerequisite.id IS NULL`, id, revision).Scan(&missing); err != nil {
		return 0, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO dependencies (task_id, prerequisite_id, kind)
		SELECT edge.task_id, edge.prerequisite_id, edge.kind FROM deleted_dependencies AS edge
		JOIN tasks AS prerequisite ON prerequisite.id = edge.prerequisite_id
		WHERE edge.task_id IN (`+members+`)`, id, revision); err != nil {
		return 0, err
	}
	imgRows, err := tx.QueryContext(ctx, `SELECT id, task_id, name, mime, original, thumbnail
		FROM deleted_images WHERE task_id IN (`+members+`)`, id, revision)
	if err != nil {
		return 0, err
	}
	type rImg struct {
		id, taskID  int64
		name, mime  string
		orig, thumb []byte
	}
	var imgs []rImg
	touchedTasks := make(map[int64]struct{})
	for imgRows.Next() {
		var im rImg
		if err := imgRows.Scan(&im.id, &im.taskID, &im.name, &im.mime, &im.orig, &im.thumb); err != nil {
			imgRows.Close()
			return 0, err
		}
		imgs = append(imgs, im)
		touchedTasks[im.taskID] = struct{}{}
	}
	if err := imgRows.Err(); err != nil {
		imgRows.Close()
		return 0, err
	}
	imgRows.Close()
	for _, im := range imgs {
		if _, err := tx.ExecContext(ctx, `INSERT INTO task_images (id, task_id, name, mime, original, thumbnail, sha256, size_bytes)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, im.id, im.taskID, im.name, im.mime, im.orig, im.thumb, computeSHA256Hex(im.orig), int64(len(im.orig))); err != nil {
			return 0, err
		}
	}
	for tid := range touchedTasks {
		if err := updateTaskImageStatsTx(ctx, tx, tid); err != nil {
			return 0, err
		}
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM task_deletions WHERE id IN ("+members+")", id, revision); err != nil {
		return 0, err
	}
	_, err = tx.ExecContext(ctx, "DELETE FROM project_deletions WHERE id = ?", id)
	return missing, err
}
