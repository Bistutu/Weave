package workspace

import (
	"context"
	"database/sql"
)

const maxGroupMove = 200

func (s *Store) MoveTopicGroups(ctx context.Context, input TopicGroupEdit) (Change, error) {
	const operation = "group-placement"
	groups := input.Moves
	versions, err := moveVersions(groups)
	if err != nil {
		return Change{}, err
	}
	return s.writeTaskChange(ctx, input.RequestID, operation, 0, input, func(tx *sql.Tx) (Change, error) {
		sources, err := groupMoveSources(ctx, tx, groups, versions)
		if err != nil {
			return Change{}, err
		}
		previous, err := previousMoveGroups(ctx, tx, groups, sources, versions)
		if err != nil {
			return Change{}, err
		}
		// Capture every selected root before the first move can change sibling positions.
		for _, group := range groups {
			for _, task := range group.Tasks {
				if err := rememberTaskVersion(ctx, tx, task.ID, operation); err != nil {
					return Change{}, err
				}
			}
		}
		change := Change{PreviousMoves: previous}
		for _, group := range groups {
			first, gap, sortKeys, positions, err := reservePlacement(ctx, tx, group.ProjectID, 0, group.Placement, int64(len(group.Tasks)))
			if err != nil {
				return Change{}, err
			}
			change.includeTaskPositions(positions)
			for i, task := range group.Tasks {
				if sources[task.ID].projectID != group.ProjectID {
					moved, err := moveDescendants(ctx, tx, task.ID, group.ProjectID)
					if err != nil {
						return Change{}, err
					}
					change.MovedDescendants = append(change.MovedDescendants, moved...)
				}
				if err := placeTopic(ctx, tx, task.ID, group.ProjectID, group.ParentID, first+int64(i)*gap, sortKeys[i]); err != nil {
					return Change{}, err
				}
			}
		}
		if len(change.MovedDescendants) != 0 {
			change.TaskPositions = nil
			change.Reload = true
		}
		for _, group := range groups {
			for _, moved := range group.Tasks {
				task, err := readTask(ctx, tx, moved.ID)
				if err != nil {
					return Change{}, err
				}
				change.Tasks = append(change.Tasks, task)
			}
		}
		return change, nil
	})
}

func moveVersions(groups []TopicMoveGroup) (map[int64]int, error) {
	versions := make(map[int64]int)
	for _, group := range groups {
		if len(group.Tasks) == 0 || len(versions)+len(group.Tasks) > maxGroupMove {
			return nil, InvalidInput("每次可移动 1 到 200 个分支。")
		}
		for _, task := range group.Tasks {
			if task.ID < 1 || task.Version < 1 || versions[task.ID] != 0 {
				return nil, InvalidInput("要移动的主题无效或重复。")
			}
			versions[task.ID] = task.Version
		}
	}
	if len(versions) == 0 {
		return nil, InvalidInput("请选择要移动的分支。")
	}
	return versions, nil
}

func movingAncestor(ctx context.Context, tx *sql.Tx, id int64, versions map[int64]int) (bool, error) {
	if id == 0 {
		return false, nil
	}
	rows, err := tx.QueryContext(ctx, topicAncestors+" SELECT id FROM ancestors", id)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var ancestor int64
		if err := rows.Scan(&ancestor); err != nil {
			return false, err
		}
		if versions[ancestor] != 0 {
			return true, nil
		}
	}
	return false, rows.Err()
}

func groupMoveSources(ctx context.Context, tx *sql.Tx, groups []TopicMoveGroup, versions map[int64]int) (map[int64]topicLocation, error) {
	sources := make(map[int64]topicLocation, len(versions))
	for _, group := range groups {
		var exists bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?)", group.ProjectID).Scan(&exists); err != nil {
			return nil, err
		}
		if !exists {
			return nil, InvalidInput("目标项目已不存在。")
		}
		if versions[group.BeforeID] != 0 || versions[group.AfterID] != 0 {
			return nil, InvalidInput("请选择所选分支以外的落点。")
		}
		nested, err := movingAncestor(ctx, tx, group.ParentID, versions)
		if err != nil {
			return nil, err
		}
		if nested {
			return nil, InvalidInput("主题不能移动到自己的分支内。")
		}
		for _, task := range group.Tasks {
			from, err := checkedTopicLocation(ctx, tx, task.ID, task.Version)
			if err != nil {
				return nil, err
			}
			nested, err := movingAncestor(ctx, tx, from.parentID, versions)
			if err != nil {
				return nil, err
			}
			if nested {
				return nil, InvalidInput("每个分支只需选中一次。")
			}
			sources[task.ID] = from
		}
	}
	return sources, nil
}

func previousMoveGroups(ctx context.Context, tx *sql.Tx, groups []TopicMoveGroup,
	sources map[int64]topicLocation, versions map[int64]int) ([]TopicMoveGroup, error) {
	type siblings struct{ project, parent int64 }
	visited := make(map[siblings]bool)
	var previous []TopicMoveGroup
	for _, group := range groups {
		for _, task := range group.Tasks {
			from := sources[task.ID]
			key := siblings{from.projectID, from.parentID}
			if visited[key] {
				continue
			}
			visited[key] = true
			runs, err := siblingMoveRuns(ctx, tx, from, versions)
			if err != nil {
				return nil, err
			}
			previous = append(previous, runs...)
		}
	}
	return previous, nil
}

// Each run can be restored next to a stationary sibling. An entire sibling
// list restores in order at the end of its original parent.
func siblingMoveRuns(ctx context.Context, tx *sql.Tx, from topicLocation, versions map[int64]int) ([]TopicMoveGroup, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id FROM tasks WHERE project_id = ? AND parent_id IS NULLIF(?, 0)
		ORDER BY CASE WHEN sort_key = '' THEN 1 ELSE 0 END, sort_key, position, id`, from.projectID, from.parentID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var previous []TopicMoveGroup
	var run []TopicVersion
	var stationary int64
	add := func(before, after int64) {
		if len(run) != 0 {
			previous = append(previous, TopicMoveGroup{
				TopicPlacement: TopicPlacement{ProjectID: from.projectID,
					Placement: Placement{ParentID: from.parentID, BeforeID: before, AfterID: after}},
				Tasks: run,
			})
			run = nil
		}
	}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		if version := versions[id]; version != 0 {
			run = append(run, TopicVersion{ID: id, Version: version + 1})
		} else {
			add(id, 0)
			stationary = id
		}
	}
	add(0, stationary)
	return previous, rows.Err()
}
