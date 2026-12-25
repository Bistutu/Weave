package workspace

import (
	"context"
	"database/sql"
)

const trashPageSize = 25

type TrashedBranch struct {
	ID        int64  `json:"id"`
	Version   int    `json:"version"`
	Title     string `json:"title"`
	Project   string `json:"project"`
	TaskCount int    `json:"taskCount"`
	RemovedOn int64  `json:"removedOn"`
	Revision  int64  `json:"revision"`
}

type TrashPage struct {
	Branches   []TrashedBranch `json:"branches"`
	Projects   []TrashedBranch `json:"projects,omitempty"`
	NextBefore int64           `json:"nextBefore,omitempty"`
}

type EmptyTrashResult struct {
	Change
	DeletedTasks        int64 `json:"deletedTasks"`
	DeletedProjects     int64 `json:"deletedProjects"`
	DeletedImages       int64 `json:"deletedImages"`
	DeletedDependencies int64 `json:"deletedDependencies"`
}

// EmptyTrash permanently clears all archived trash tables, bumps the workspace
// revision, and runs VACUUM outside the transaction to reclaim BLOB storage.
func (s *Store) EmptyTrash(ctx context.Context) (EmptyTrashResult, error) {
	var res EmptyTrashResult
	change, err := s.write(ctx, func(tx *sql.Tx) (Change, error) {
		execCount := func(query string) (int64, error) {
			r, err := tx.ExecContext(ctx, query)
			if err != nil {
				return 0, err
			}
			return r.RowsAffected()
		}
		var err error
		if res.DeletedImages, err = execCount("DELETE FROM deleted_images"); err != nil {
			return Change{}, err
		}
		if res.DeletedDependencies, err = execCount("DELETE FROM deleted_dependencies"); err != nil {
			return Change{}, err
		}
		if res.DeletedTasks, err = execCount("DELETE FROM task_deletions"); err != nil {
			return Change{}, err
		}
		if res.DeletedProjects, err = execCount("DELETE FROM project_deletions"); err != nil {
			return Change{}, err
		}
		return Change{}, nil
	})
	if err != nil {
		return EmptyTrashResult{}, err
	}
	res.Change = change
	if res.DeletedImages == 0 && res.DeletedTasks == 0 && res.DeletedProjects == 0 {
		return res, nil
	}
	const (
		vacuumMinFreelistPages = 64
		vacuumMinFreelistBytes = 256 * 1024
	)
	var freelistPages, pageSize int64
	_ = s.db.QueryRowContext(ctx, "PRAGMA freelist_count").Scan(&freelistPages)
	_ = s.db.QueryRowContext(ctx, "PRAGMA page_size").Scan(&pageSize)
	if freelistPages >= vacuumMinFreelistPages || freelistPages*pageSize >= vacuumMinFreelistBytes {
		if _, err := s.db.ExecContext(ctx, "VACUUM"); err != nil {
			return EmptyTrashResult{}, err
		}
		if !s.isMem {
			_, _ = s.db.ExecContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)")
		}
	}
	return res, nil
}

func (s *Store) Trash(ctx context.Context, before int64) (TrashPage, error) {
	page := TrashPage{Branches: []TrashedBranch{}}
	rows, err := s.reader().QueryContext(ctx, `WITH entries AS (
		SELECT d.id, d.version, d.title, COALESCE(p.name, ''),
			(SELECT count(*) FROM task_deletions AS m WHERE m.creation_id = '' AND m.deleted_at = d.deleted_at),
			d.removed_on, d.deleted_at, 0 AS is_project
		FROM task_deletions AS d LEFT JOIN projects AS p ON p.id = d.project_id
		WHERE d.creation_id = '' AND NOT EXISTS (
			SELECT 1 FROM task_deletions AS parent WHERE parent.id = d.parent_id AND parent.deleted_at = d.deleted_at
		) AND NOT EXISTS (
			SELECT 1 FROM project_deletions AS archived WHERE archived.id = d.project_id AND archived.deleted_at = d.deleted_at
		)
		UNION ALL
		SELECT id, version, name, '', task_count, removed_on, deleted_at, 1 FROM project_deletions
	) SELECT * FROM entries WHERE (? = 0 OR deleted_at < ?) ORDER BY deleted_at DESC LIMIT ?`, before, before, trashPageSize+1)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	var last int64
	for rows.Next() {
		if len(page.Branches)+len(page.Projects) == trashPageSize {
			page.NextBefore = last
			break
		}
		var item TrashedBranch
		var project bool
		if err := rows.Scan(&item.ID, &item.Version, &item.Title, &item.Project, &item.TaskCount, &item.RemovedOn, &item.Revision, &project); err != nil {
			return page, err
		}
		last = item.Revision
		if project {
			page.Projects = append(page.Projects, item)
		} else {
			page.Branches = append(page.Branches, item)
		}
	}
	return page, rows.Err()
}

// Moving a deleted branch to the inbox keeps its internal structure and any live
// prerequisites. Unavailable prerequisites cannot be attached to the new tasks.
func relocateTrashToInbox(ctx context.Context, tx *sql.Tx, id int64, change *Change) error {
	project, created, err := inboxProject(ctx, tx)
	if err != nil {
		return err
	}
	if created {
		change.Projects = []Project{project}
	}
	position, _, sortKeys, siblings, err := reservePlacement(ctx, tx, project.ID, 0, Placement{}, 1)
	if err != nil {
		return err
	}
	change.includeTaskPositions(siblings)
	if _, err := tx.ExecContext(ctx, archivedDeletionBranch+` UPDATE task_deletions SET project_id = ?
		WHERE id IN (SELECT id FROM branch)`, id, project.ID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, archivedDeletionBranch+` DELETE FROM deleted_dependencies AS e
		WHERE e.task_id IN (SELECT id FROM branch) AND e.prerequisite_id NOT IN (SELECT id FROM branch)
		AND NOT EXISTS (SELECT 1 FROM tasks WHERE tasks.id = e.prerequisite_id)`, id); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE task_deletions SET parent_id = NULL, position = ?, sort_key = ?, before_id = 0, after_id = 0
		WHERE id = ?`, position, sortKeys[0], id)
	return err
}
