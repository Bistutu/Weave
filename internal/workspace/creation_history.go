package workspace

import (
	"context"
	"database/sql"
	"errors"
	"slices"
)

const creationMembers = `
	SELECT CAST(entry.key AS INTEGER) AS ordinal, entry.value AS id
	FROM task_creation_receipts AS receipt, json_each(receipt.task_ids) AS entry
	WHERE receipt.request_id = ?
`

func checkedCreation(ctx context.Context, tx *sql.Tx, requestID string, tasks []TopicVersion) ([]int64, error) {
	if !taskOperationUUID.MatchString(requestID) || len(tasks) < 1 || len(tasks) > maxCreationTasks {
		return nil, InvalidInput("任务创建记录无效。")
	}
	_, ids, err := readCreationReceipt(ctx, tx, requestID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if len(ids) != len(tasks) {
		return nil, ErrConflict
	}
	for i, task := range tasks {
		if task.ID != ids[i] || task.Version < 1 {
			return nil, ErrConflict
		}
	}
	return ids, nil
}

func (s *Store) UndoTaskCreation(ctx context.Context, requestID string, tasks []TopicVersion) (Change, error) {
	return s.write(ctx, func(tx *sql.Tx) (Change, error) {
		ids, err := checkedCreation(ctx, tx, requestID, tasks)
		if err != nil {
			return Change{}, err
		}
		var live bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM tasks WHERE id = ?)", ids[0]).Scan(&live); err != nil {
			return Change{}, err
		}
		if !live {
			// A previous reply may have been lost after the archive committed.
			for _, task := range tasks {
				err := checkVersion(tx.QueryRowContext(ctx,
					"SELECT version FROM task_deletions WHERE id = ? AND creation_id = ?", task.ID, requestID), task.Version+1)
				if err != nil {
					return Change{}, err
				}
			}
			return Change{RemovedTasks: ids, Replayed: true, Reload: true}, nil
		}
		order, err := creationRemovalOrder(ctx, tx, requestID, tasks, false)
		if err != nil {
			return Change{}, err
		}
		edges, err := detachCreationDependencies(ctx, tx, requestID)
		if err != nil {
			return Change{}, err
		}
		budget := int64(maxUndoImageBytes)
		for _, task := range order {
			if err := deleteArchivedTask(ctx, tx, s.fts5, task, requestID, &budget); err != nil {
				return Change{}, err
			}
		}
		for _, edge := range edges {
			if _, err := tx.ExecContext(ctx, "INSERT INTO deleted_dependencies(task_id, prerequisite_id, kind) VALUES (?, ?, ?)", edge.task, edge.prerequisite, edge.kind); err != nil {
				return Change{}, err
			}
		}
		return Change{RemovedTasks: ids}, trimCreationArchive(ctx, tx)
	})
}

func (s *Store) RedoTaskCreation(ctx context.Context, requestID string, tasks []TopicVersion) (Change, error) {
	return s.write(ctx, func(tx *sql.Tx) (Change, error) {
		if _, err := checkedCreation(ctx, tx, requestID, tasks); err != nil {
			return Change{}, err
		}
		var archived bool
		if err := tx.QueryRowContext(ctx,
			"SELECT EXISTS(SELECT 1 FROM task_deletions WHERE id = ? AND creation_id = ?)", tasks[0].ID, requestID).Scan(&archived); err != nil {
			return Change{}, err
		}
		change := Change{Tasks: make([]Task, len(tasks)), Replayed: !archived, Reload: !archived}
		// Restore in reverse deletion order. Each task then sees the same remaining
		// siblings it had when its neighboring positions were recorded.
		if archived {
			order, err := creationRemovalOrder(ctx, tx, requestID, tasks, true)
			if err != nil {
				return Change{}, err
			}
			slices.Reverse(order)
			for _, task := range order {
				positions, err := restoreArchivedRow(ctx, tx, s.fts5, task, requestID, false)
				if err != nil {
					return Change{}, err
				}
				change.includeTaskPositions(positions)
			}
			for _, task := range order {
				if err := restoreArchivedContents(ctx, tx, task.ID); err != nil {
					return Change{}, err
				}
			}
		}
		for i, expected := range tasks {
			task, err := readTask(ctx, tx, expected.ID)
			if err != nil {
				return Change{}, err
			}
			if task.Version != expected.Version+1 || expected.Version < 2 {
				return Change{}, ErrConflict
			}
			change.Tasks[i] = task
		}
		return change, nil
	})
}

// Parents must outlive their children during removal. The original receipt
// order breaks ties so restoring sibling anchors works in both directions.
func creationRemovalOrder(ctx context.Context, tx *sql.Tx, requestID string, tasks []TopicVersion, archived bool) ([]TopicVersion, error) {
	if len(tasks) == 1 {
		return tasks, nil
	}
	table := "tasks"
	if archived {
		table = "task_deletions"
	}
	rows, err := tx.QueryContext(ctx, `WITH RECURSIVE members AS (`+creationMembers+`),
		tree AS (
			SELECT m.id, m.ordinal, t.parent_id FROM members AS m JOIN `+table+` AS t ON t.id = m.id
		),
		ordered(id, ordinal, depth) AS (
			SELECT id, ordinal, 0 FROM tree WHERE parent_id IS NULL OR parent_id NOT IN (SELECT id FROM tree)
			UNION ALL
			SELECT child.id, child.ordinal, parent.depth + 1 FROM tree AS child JOIN ordered AS parent ON child.parent_id = parent.id
		)
		SELECT ordinal FROM ordered ORDER BY depth DESC, ordinal`, requestID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	order := make([]TopicVersion, 0, len(tasks))
	for rows.Next() {
		var ordinal int
		if err := rows.Scan(&ordinal); err != nil {
			return nil, err
		}
		order = append(order, tasks[ordinal])
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(order) != len(tasks) {
		return nil, ErrNotFound
	}
	return order, nil
}

type creationDependency struct {
	task, prerequisite int64
	kind               string
}

// Dependency order is independent of hierarchy order. Hold links within the
// receipt until all of their owners have an archive row.
func detachCreationDependencies(ctx context.Context, tx *sql.Tx, requestID string) ([]creationDependency, error) {
	rows, err := tx.QueryContext(ctx, `WITH members AS (`+creationMembers+`)
		DELETE FROM dependencies
		WHERE task_id IN (SELECT id FROM members) AND prerequisite_id IN (SELECT id FROM members)
		RETURNING task_id, prerequisite_id, kind`, requestID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var edges []creationDependency
	for rows.Next() {
		var edge creationDependency
		if err := rows.Scan(&edge.task, &edge.prerequisite, &edge.kind); err != nil {
			return nil, err
		}
		edges = append(edges, edge)
	}
	return edges, rows.Err()
}
