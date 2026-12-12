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
		if err := archiveProjectRows(ctx, tx, id, count); err != nil {
			return Change{}, err
		}
		return Change{RemovedProject: id, Reload: true}, nil
	})
}

func archiveProjectRows(ctx context.Context, tx *sql.Tx, id int64, count int) error {
	if _, err := tx.ExecContext(ctx, `INSERT INTO project_deletions (id, name, color, position, version, task_count, deleted_at)
		SELECT id, name, color, position, version + 1, ?, (SELECT revision FROM workspace_meta)
		FROM projects WHERE id = ?`, count, id); err != nil {
		return err
	}
	for _, statement := range []string{
		`INSERT INTO task_deletions (id, project_id, parent_id, position, before_id, after_id, title, status, priority, markers, owner, notes, link,
			version, deleted_at, image_bytes, creation_id)
		SELECT id, project_id, parent_id, position, 0, 0, title, status, priority, markers, owner, notes, link, version + 1,
			(SELECT revision FROM workspace_meta),
			(SELECT COALESCE(sum(length(original) + length(thumbnail)), 0) FROM task_images WHERE task_id = tasks.id), ''
		FROM tasks WHERE project_id = ?`,
		`INSERT INTO deleted_dependencies (task_id, prerequisite_id)
		SELECT edge.task_id, edge.prerequisite_id FROM dependencies AS edge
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
		missing, err := restoreProjectRows(ctx, tx, id, revision)
		return Change{Reload: true, MissingDependencies: missing}, err
	})
}

func restoreProjectRows(ctx context.Context, tx *sql.Tx, id int64, revision int64) (int64, error) {
	if _, err := tx.ExecContext(ctx, `INSERT INTO projects (id, name, color, position, version)
		SELECT id, name, color, position, version + 1 FROM project_deletions WHERE id = ?`, id); err != nil {
		return 0, err
	}
	const members = "SELECT id FROM task_deletions WHERE project_id = ? AND deleted_at = ?"
	if _, err := tx.ExecContext(ctx, `INSERT INTO tasks (id, project_id, parent_id, position, title, status, priority, markers, owner, notes, link, version)
		SELECT id, project_id, parent_id, position, title, status, priority, markers, owner, notes, link, version + 1
		FROM task_deletions WHERE id IN (`+members+`)`, id, revision); err != nil {
		return 0, err
	}
	var missing int64
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM deleted_dependencies AS edge
		LEFT JOIN tasks AS prerequisite ON prerequisite.id = edge.prerequisite_id
		WHERE edge.task_id IN (`+members+`) AND prerequisite.id IS NULL`, id, revision).Scan(&missing); err != nil {
		return 0, err
	}
	for _, statement := range []string{
		`INSERT INTO dependencies (task_id, prerequisite_id)
		SELECT edge.task_id, edge.prerequisite_id FROM deleted_dependencies AS edge
		JOIN tasks AS prerequisite ON prerequisite.id = edge.prerequisite_id
		WHERE edge.task_id IN (` + members + `)`,
		`INSERT INTO task_images (id, task_id, name, mime, original, thumbnail)
		SELECT id, task_id, name, mime, original, thumbnail FROM deleted_images WHERE task_id IN (` + members + `)`,
		"DELETE FROM task_deletions WHERE id IN (" + members + ")",
	} {
		if _, err := tx.ExecContext(ctx, statement, id, revision); err != nil {
			return 0, err
		}
	}
	_, err := tx.ExecContext(ctx, "DELETE FROM project_deletions WHERE id = ?", id)
	return missing, err
}
