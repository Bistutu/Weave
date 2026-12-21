package workspace

import (
	"context"
	"database/sql"
)

const liveDeletionBranch = `WITH RECURSIVE branch(id, version, depth) AS (
	SELECT id, version, 0 FROM tasks WHERE id = ?
	UNION ALL
	SELECT child.id, child.version, branch.depth + 1
	FROM tasks AS child JOIN branch ON child.parent_id = branch.id
)`

const archivedDeletionBranch = `WITH RECURSIVE branch(id, version, depth, deleted_at) AS (
	SELECT root.id, root.version, 0, root.deleted_at
	FROM task_deletions AS root WHERE root.id = ? AND root.creation_id = '' AND NOT EXISTS (
		SELECT 1 FROM task_deletions AS parent
		WHERE parent.id = root.parent_id AND parent.deleted_at = root.deleted_at
	) AND NOT EXISTS (
		SELECT 1 FROM project_deletions AS project
		WHERE project.id = root.project_id AND project.deleted_at = root.deleted_at
	)
	UNION ALL
	SELECT child.id, child.version, branch.depth + 1, branch.deleted_at
	FROM task_deletions AS child JOIN branch ON child.parent_id = branch.id AND child.deleted_at = branch.deleted_at
)`

func readDeletionBranch(ctx context.Context, tx *sql.Tx, tree string, id int64) ([]TopicVersion, error) {
	rows, err := tx.QueryContext(ctx, tree+` SELECT id, version FROM branch ORDER BY depth, id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var branch []TopicVersion
	for rows.Next() {
		var task TopicVersion
		if err := rows.Scan(&task.ID, &task.Version); err != nil {
			return nil, err
		}
		branch = append(branch, task)
	}
	return branch, rows.Err()
}

func checkDeletionBranch(branch []TopicVersion, input TaskArchiveRequest, advance int) error {
	if len(branch) == 0 {
		return ErrNotFound
	}
	if branch[0].Version != input.Version+advance || len(branch) != 1+len(input.Descendants) {
		return ErrConflict
	}
	versions := make(map[int64]int, len(input.Descendants))
	for _, task := range branch[1:] {
		versions[task.ID] = task.Version
	}
	for _, expected := range input.Descendants {
		if expected.Version < 1 || versions[expected.ID] != expected.Version+advance {
			return ErrConflict
		}
		delete(versions, expected.ID)
	}
	return nil
}

func deletionChange(branch []TopicVersion) Change {
	change := Change{RemovedTask: branch[0].ID}
	if len(branch) > 1 {
		change.RemovedTasks = make([]int64, len(branch))
		for i, task := range branch {
			change.RemovedTasks[i] = task.ID
		}
	}
	return change
}

func deleteBranch(ctx context.Context, tx *sql.Tx, fts5 bool, id int64, input TaskArchiveRequest) (Change, error) {
	if len(input.Descendants) >= maxArchivedTasks {
		return Change{}, InvalidInput("这个分支超过一次可恢复的任务数量。请分几次删除。")
	}
	branch, err := readDeletionBranch(ctx, tx, liveDeletionBranch, id)
	if err != nil {
		return Change{}, err
	}
	if err := checkDeletionBranch(branch, input, 0); err != nil {
		return Change{}, err
	}
	var outside bool
	if err := tx.QueryRowContext(ctx, liveDeletionBranch+` SELECT EXISTS (
		SELECT 1 FROM dependencies
		WHERE prerequisite_id IN (SELECT id FROM branch) AND task_id NOT IN (SELECT id FROM branch)
	)`, id).Scan(&outside); err != nil {
		return Change{}, err
	}
	if outside {
		if len(branch) == 1 {
			return Change{}, InvalidInput("其他任务仍依赖这一项，请先移除这些关联。")
		}
		return Change{}, InvalidInput("其他任务仍依赖这个分支，请先移除这些关联。")
	}
	budget := int64(maxUndoImageBytes)
	oldTexts := make([]taskSearchText, len(branch))
	for i, member := range branch {
		location, err := checkedTopicLocation(ctx, tx, member.ID, member.Version)
		if err != nil {
			return Change{}, err
		}
		oldTexts[i], err = readTaskSearchTextTx(ctx, tx, member.ID)
		if err != nil {
			return Change{}, err
		}
		if err := archiveTaskRow(ctx, tx, member.ID, location, "", &budget); err != nil {
			return Change{}, err
		}
	}
	// Clear links owned by the branch before deleting children and then parents.
	if _, err := tx.ExecContext(ctx, liveDeletionBranch+
		" DELETE FROM dependencies WHERE task_id IN (SELECT id FROM branch)", id); err != nil {
		return Change{}, err
	}
	for i := len(branch) - 1; i >= 0; i-- {
		member := branch[i]
		if err := deleteTaskSearchAndRefsTx(ctx, tx, fts5, member.ID, oldTexts[i]); err != nil {
			return Change{}, err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM tasks WHERE id = ?", member.ID); err != nil {
			return Change{}, err
		}
	}
	return deletionChange(branch), nil
}

func readVersionedTasks(ctx context.Context, tx *sql.Tx, members []TopicVersion, advance int) ([]Task, error) {
	tasks := make([]Task, len(members))
	for i, member := range members {
		task, err := readTask(ctx, tx, member.ID)
		if err != nil {
			return nil, err
		}
		if task.Version != member.Version+advance {
			return nil, ErrConflict
		}
		tasks[i] = task
	}
	return tasks, nil
}
