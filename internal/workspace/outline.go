package workspace

import (
	"context"
	"database/sql"
	"errors"
)

const positionStep int64 = 1 << 20
const placementSiblings = "project_id = ? AND parent_id IS NULLIF(?, 0) AND id <> ?"
const topicAncestors = `WITH RECURSIVE ancestors(id, parent_id) AS (
	SELECT id, parent_id FROM tasks WHERE id = ?
	UNION ALL SELECT tasks.id, tasks.parent_id FROM tasks JOIN ancestors ON tasks.id = ancestors.parent_id
)`

// reservePositions leaves room between siblings. Only a run of insertions into
// the same gap needs to redistribute existing positions.
func reservePositions(ctx context.Context, tx *sql.Tx, projectID, movingID int64, p Placement, count int64) (first, step int64, positions []TaskPosition, err error) {
	if p.ParentID < 0 || p.BeforeID < 0 || p.AfterID < 0 || (p.BeforeID != 0 && p.AfterID != 0) ||
		(movingID != 0 && (p.BeforeID == movingID || p.AfterID == movingID)) {
		return 0, 0, nil, InvalidInput("主题位置无效。")
	}
	if p.ParentID != 0 {
		var parentProject int64
		err := tx.QueryRowContext(ctx, "SELECT project_id FROM tasks WHERE id = ?", p.ParentID).Scan(&parentProject)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && parentProject != projectID) {
			return 0, 0, nil, InvalidInput("上级主题已移动或不存在。")
		}
		if err != nil {
			return 0, 0, nil, err
		}
	}
	args := []any{projectID, p.ParentID, movingID}

	anchor := p.BeforeID
	if p.AfterID != 0 {
		anchor = p.AfterID
	}
	if anchor == 0 {
		var tail int64
		err := tx.QueryRowContext(ctx, "SELECT COALESCE(MAX(position), 0) FROM tasks WHERE "+placementSiblings, args...).Scan(&tail)
		return tail + positionStep, positionStep, nil, err
	}

	bounds := func() (left, right int64, err error) {
		var key int64
		err = tx.QueryRowContext(ctx, "SELECT position FROM tasks WHERE "+placementSiblings+" AND id = ?", append(args, anchor)...).Scan(&key)
		if errors.Is(err, sql.ErrNoRows) {
			return 0, 0, ErrConflict
		}
		if err != nil {
			return
		}
		if p.BeforeID != 0 {
			err = tx.QueryRowContext(ctx, `SELECT COALESCE((SELECT position FROM tasks WHERE `+placementSiblings+`
				AND (position, id) < (?, ?) ORDER BY position DESC, id DESC LIMIT 1), 0)`,
				append(args, key, anchor)...).Scan(&left)
			return left, key, err
		}
		err = tx.QueryRowContext(ctx, `SELECT COALESCE((SELECT position FROM tasks WHERE `+placementSiblings+`
			AND (position, id) > (?, ?) ORDER BY position, id LIMIT 1), ?)`,
			// The fallback keeps an appended batch spaced like normal root creation.
			append(args, key, anchor, key+(count+1)*positionStep)...).Scan(&right)
		return key, right, err
	}

	left, right, err := bounds()
	if err != nil {
		return 0, 0, nil, err
	}
	if right-left <= count {
		positions, err = respaceSiblings(ctx, tx, projectID, p.ParentID, movingID)
		if err != nil {
			return 0, 0, nil, err
		}
		left, right, err = bounds()
		if err != nil {
			return 0, 0, nil, err
		}
	}
	gap := (right - left) / (count + 1)
	return left + gap, gap, positions, nil
}

func respaceSiblings(ctx context.Context, tx *sql.Tx, projectID, parentID, movingID int64) ([]TaskPosition, error) {
	order := `WITH ranked AS MATERIALIZED (
		SELECT id, row_number() OVER (ORDER BY position, id) * ? AS spaced FROM tasks WHERE ` + placementSiblings + `
	) UPDATE tasks SET position = ranked.spaced FROM ranked
	WHERE tasks.id = ranked.id AND tasks.position <> ranked.spaced
	RETURNING id, position`
	rows, err := tx.QueryContext(ctx, order, positionStep, projectID, parentID, movingID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var positions []TaskPosition
	for rows.Next() {
		var task TaskPosition
		if err := rows.Scan(&task.ID, &task.Position); err != nil {
			return nil, err
		}
		positions = append(positions, task)
	}
	return positions, rows.Err()
}

func moveDescendants(ctx context.Context, tx *sql.Tx, id, projectID int64) ([]int64, error) {
	rows, err := tx.QueryContext(ctx, `WITH RECURSIVE subtree(id) AS (
		SELECT id FROM tasks WHERE parent_id = ?
		UNION ALL SELECT tasks.id FROM tasks JOIN subtree ON tasks.parent_id = subtree.id
	) UPDATE tasks SET project_id = ?, version = version + 1 WHERE id IN (SELECT id FROM subtree) RETURNING id`, id, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var moved []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		moved = append(moved, id)
	}
	return moved, rows.Err()
}

// reservePlacement allocates both integer positions (for backward compatibility)
// and Base-62 fractional sort_keys so single drags/reorders update 1 row and
// never collide across offline devices.
func reservePlacement(ctx context.Context, tx *sql.Tx, projectID, movingID int64, p Placement, count int64) (first, step int64, sortKeys []string, positions []TaskPosition, err error) {
	first, step, positions, err = reservePositions(ctx, tx, projectID, movingID, p, count)
	if err != nil {
		return 0, 0, nil, nil, err
	}
	sortKeys, err = reserveSortKeys(ctx, tx, projectID, movingID, p, int(count))
	if err != nil {
		return 0, 0, nil, nil, err
	}
	return first, step, sortKeys, positions, nil
}

func reserveSortKeys(ctx context.Context, tx *sql.Tx, projectID, movingID int64, p Placement, count int) ([]string, error) {
	if count <= 0 {
		return nil, nil
	}
	// Only repair sort_keys lazily if an uninitialized row exists in this sibling group.
	var hasMissing bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM tasks WHERE project_id = ? AND parent_id IS NULLIF(?, 0) AND sort_key = '' LIMIT 1)`,
		projectID, p.ParentID).Scan(&hasMissing); err != nil {
		return nil, err
	}
	if hasMissing {
		if err := backfillSiblingGroupSortKeys(ctx, tx, projectID, p.ParentID); err != nil {
			return nil, err
		}
	}
	args := []any{projectID, p.ParentID, movingID}
	anchor := p.BeforeID
	if p.AfterID != 0 {
		anchor = p.AfterID
	}
	if anchor == 0 {
		var lastKey string
		err := tx.QueryRowContext(ctx, `SELECT COALESCE((SELECT sort_key FROM tasks WHERE `+placementSiblings+`
			AND sort_key <> '' ORDER BY sort_key DESC, position DESC, id DESC LIMIT 1), '')`, args...).Scan(&lastKey)
		if err != nil {
			return nil, err
		}
		if lastKey != "" && ValidateSortKey(lastKey) != nil {
			lastKey = ""
		}
		return GenerateNSortKeysBetween(lastKey, "", count)
	}

	var anchorKey string
	var anchorPos int64
	err := tx.QueryRowContext(ctx, "SELECT sort_key, position FROM tasks WHERE "+placementSiblings+" AND id = ?", append(args, anchor)...).
		Scan(&anchorKey, &anchorPos)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrConflict
	}
	if err != nil {
		return nil, err
	}
	if anchorKey == "" || ValidateSortKey(anchorKey) != nil {
		if err := backfillSiblingGroupSortKeys(ctx, tx, projectID, p.ParentID); err != nil {
			return nil, err
		}
		if err := tx.QueryRowContext(ctx, "SELECT sort_key, position FROM tasks WHERE "+placementSiblings+" AND id = ?", append(args, anchor)...).
			Scan(&anchorKey, &anchorPos); err != nil {
			return nil, err
		}
	}
	if p.BeforeID != 0 {
		var leftKey string
		err = tx.QueryRowContext(ctx, `SELECT COALESCE((SELECT sort_key FROM tasks WHERE `+placementSiblings+`
			AND (sort_key, position, id) < (?, ?, ?) ORDER BY sort_key DESC, position DESC, id DESC LIMIT 1), '')`,
			append(args, anchorKey, anchorPos, anchor)...).Scan(&leftKey)
		if err != nil {
			return nil, err
		}
		if leftKey != "" && (leftKey >= anchorKey || ValidateSortKey(leftKey) != nil) {
			if err := backfillSiblingGroupSortKeys(ctx, tx, projectID, p.ParentID); err != nil {
				return nil, err
			}
			leftKey = ""
		}
		return GenerateNSortKeysBetween(leftKey, anchorKey, count)
	}
	var rightKey string
	err = tx.QueryRowContext(ctx, `SELECT COALESCE((SELECT sort_key FROM tasks WHERE `+placementSiblings+`
		AND (sort_key, position, id) > (?, ?, ?) ORDER BY sort_key, position, id LIMIT 1), '')`,
		append(args, anchorKey, anchorPos, anchor)...).Scan(&rightKey)
	if err != nil {
		return nil, err
	}
	if rightKey != "" && (anchorKey >= rightKey || ValidateSortKey(rightKey) != nil) {
		rightKey = ""
	}
	return GenerateNSortKeysBetween(anchorKey, rightKey, count)
}

func siblingAnchors(ctx context.Context, tx *sql.Tx, id int64, location topicLocation) (before, after int64, err error) {
	group := "project_id = ? AND parent_id IS NULLIF(?, 0)"
	if location.sortKey != "" {
		err = tx.QueryRowContext(ctx, `SELECT
			COALESCE((SELECT id FROM tasks WHERE `+group+` AND (sort_key, position, id) > (?, ?, ?) ORDER BY sort_key, position, id LIMIT 1), 0),
			COALESCE((SELECT id FROM tasks WHERE `+group+` AND (sort_key, position, id) < (?, ?, ?) ORDER BY sort_key DESC, position DESC, id DESC LIMIT 1), 0)`,
			location.projectID, location.parentID, location.sortKey, location.position, id,
			location.projectID, location.parentID, location.sortKey, location.position, id).
			Scan(&before, &after)
		return
	}
	err = tx.QueryRowContext(ctx, `SELECT
		COALESCE((SELECT id FROM tasks WHERE `+group+` AND (position, id) > (?, ?) ORDER BY position, id LIMIT 1), 0),
		COALESCE((SELECT id FROM tasks WHERE `+group+` AND (position, id) < (?, ?) ORDER BY position DESC, id DESC LIMIT 1), 0)`,
		location.projectID, location.parentID, location.position, id, location.projectID, location.parentID, location.position, id).
		Scan(&before, &after)
	return
}

func previousPlacement(ctx context.Context, tx *sql.Tx, id int64, from topicLocation) (*TopicPlacement, error) {
	before, after, err := siblingAnchors(ctx, tx, id, from)
	previous := &TopicPlacement{ProjectID: from.projectID, Placement: Placement{ParentID: from.parentID, BeforeID: before, AfterID: after}}
	if previous.BeforeID != 0 {
		previous.AfterID = 0
	}
	return previous, err
}

type topicLocation struct {
	projectID, parentID, position int64
	sortKey                       string
}

func checkedTopicLocation(ctx context.Context, tx *sql.Tx, id int64, expected int) (topicLocation, error) {
	var location topicLocation
	var version int
	err := tx.QueryRowContext(ctx, "SELECT project_id, COALESCE(parent_id, 0), position, sort_key, version FROM tasks WHERE id = ?", id).
		Scan(&location.projectID, &location.parentID, &location.position, &location.sortKey, &version)
	if errors.Is(err, sql.ErrNoRows) {
		return topicLocation{}, ErrNotFound
	}
	if err != nil {
		return topicLocation{}, err
	}
	if version != expected {
		return topicLocation{}, ErrConflict
	}
	return location, nil
}

// prepareTopicMove reserves the new position and sort_key and moves descendants inside the
// caller's transaction. The caller updates the root and advances its version.
func prepareTopicMove(ctx context.Context, tx *sql.Tx, id int64, from topicLocation, to TopicPlacement) (int64, string, Change, error) {
	if to.ParentID != 0 {
		var cycle bool
		err := tx.QueryRowContext(ctx, topicAncestors+` SELECT EXISTS(SELECT 1 FROM ancestors WHERE id = ?)`, to.ParentID, id).Scan(&cycle)
		if err != nil {
			return 0, "", Change{}, err
		}
		if cycle {
			return 0, "", Change{}, InvalidInput("主题不能移动到自己的分支内。")
		}
	}
	previous, err := previousPlacement(ctx, tx, id, from)
	if err != nil {
		return 0, "", Change{}, err
	}
	position, _, sortKeys, positions, err := reservePlacement(ctx, tx, to.ProjectID, id, to.Placement, 1)
	if err != nil {
		return 0, "", Change{}, err
	}
	change := Change{PreviousPlacement: previous}
	change.includeTaskPositions(positions)
	if from.projectID != to.ProjectID {
		change.MovedDescendants, err = moveDescendants(ctx, tx, id, to.ProjectID)
		if err != nil {
			return 0, "", Change{}, err
		}
		if len(change.MovedDescendants) != 0 {
			change.TaskPositions = nil
			change.Reload = true
		}
	}
	return position, sortKeys[0], change, nil
}

func (s *Store) MoveTopic(ctx context.Context, id int64, input TopicMove) (Change, error) {
	return s.writeTaskChange(ctx, input.RequestID, "placement", id, input, func(tx *sql.Tx) (Change, error) {
		oldTask, err := readTask(ctx, tx, id)
		if err != nil {
			return Change{}, err
		}
		if oldTask.Version != input.Version {
			return Change{}, ErrConflict
		}
		var projectExists bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?)", input.ProjectID).Scan(&projectExists); err != nil {
			return Change{}, err
		}
		if !projectExists {
			return Change{}, InvalidInput("目标项目已不存在。")
		}
		if err := rememberTaskVersionTask(ctx, tx, oldTask, "placement"); err != nil {
			return Change{}, err
		}
		from := topicLocation{projectID: oldTask.ProjectID, parentID: oldTask.ParentID, position: oldTask.Position, sortKey: oldTask.SortKey}
		position, sortKey, change, err := prepareTopicMove(ctx, tx, id, from,
			TopicPlacement{Placement: input.Placement, ProjectID: input.ProjectID})
		if err != nil {
			return Change{}, err
		}
		nowStr := nowUTC()
		if _, err := tx.ExecContext(ctx, `UPDATE tasks SET project_id = ?, parent_id = NULLIF(?, 0),
			position = ?, sort_key = ?, updated_at = ?, version = version + 1 WHERE id = ?`,
			input.ProjectID, input.ParentID, position, sortKey, nowStr, id); err != nil {
			return Change{}, err
		}
		task := oldTask
		task.ProjectID = input.ProjectID
		task.ParentID = input.ParentID
		task.Position = position
		task.SortKey = sortKey
		task.UpdatedAt = nowStr
		task.Version = oldTask.Version + 1
		change.Tasks = []Task{task}
		return change, nil
	})
}

func placeTopic(ctx context.Context, tx *sql.Tx, id, projectID, parentID, position int64, sortKey string) error {
	_, err := tx.ExecContext(ctx, `UPDATE tasks SET project_id = ?, parent_id = NULLIF(?, 0),
		position = ?, sort_key = ?, updated_at = ?, version = version + 1 WHERE id = ?`,
		projectID, parentID, position, sortKey, nowUTC(), id)
	return err
}

func (s *Store) RenameTopic(ctx context.Context, id int64, input TitleEdit) (Change, error) {
	title, err := validateTitle(input.Title)
	if err != nil {
		return Change{}, err
	}
	return s.writeTaskChange(ctx, input.RequestID, "title", id, input, func(tx *sql.Tx) (Change, error) {
		oldTask, err := readTask(ctx, tx, id)
		if err != nil {
			return Change{}, err
		}
		if input.Version < 1 || oldTask.Version != input.Version {
			return Change{}, ErrConflict
		}
		if err := rememberTaskVersionTask(ctx, tx, oldTask, "title"); err != nil {
			return Change{}, err
		}
		nowStr := nowUTC()
		if _, err := tx.ExecContext(ctx, "UPDATE tasks SET title = ?, updated_at = ?, version = version + 1 WHERE id = ?", title, nowStr, id); err != nil {
			return Change{}, err
		}
		if oldTask.Title != title {
			rawMarkers := encodeMarkers(oldTask.Markers)
			rawTags := encodeTags(oldTask.Tags)
			rawLinks := encodeTaskLinks(oldTask.Links)
			oldText := taskSearchText{
				title: oldTask.Title, notes: oldTask.Notes, owner: oldTask.Owner,
				rawMarkers: rawMarkers, rawTags: rawTags, link: oldTask.Link, rawLinks: rawLinks,
			}
			newText := oldText
			newText.title = title
			if err := syncTaskSearchAndRefsTx(ctx, tx, s.fts5, id, &oldText, newText); err != nil {
				return Change{}, err
			}
		}
		task := oldTask
		task.Title = title
		task.UpdatedAt = nowStr
		task.Version = oldTask.Version + 1
		return Change{Tasks: []Task{task}}, nil
	})
}
