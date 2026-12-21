package workspace

import (
	"context"
	"database/sql"
	"errors"
)

const (
	maxRecentDeletions = 64
	maxArchivedTasks   = 256
	maxUndoImageBytes  = 128 * 1024 * 1024
)

const deletionArchive = `
CREATE TABLE task_deletions (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, parent_id INTEGER, position INTEGER NOT NULL,
  before_id INTEGER NOT NULL, after_id INTEGER NOT NULL,
  title TEXT NOT NULL, status TEXT NOT NULL, owner TEXT NOT NULL, notes TEXT NOT NULL, link TEXT NOT NULL,
  version INTEGER NOT NULL, deleted_at INTEGER NOT NULL, image_bytes INTEGER NOT NULL, creation_id TEXT NOT NULL,
  removed_on INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE deleted_dependencies (
  task_id INTEGER NOT NULL REFERENCES task_deletions(id) ON DELETE CASCADE,
  prerequisite_id INTEGER NOT NULL,
  PRIMARY KEY (task_id, prerequisite_id)
) WITHOUT ROWID;
CREATE TABLE deleted_images (
  id INTEGER PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES task_deletions(id) ON DELETE CASCADE,
  name TEXT NOT NULL, mime TEXT NOT NULL, original BLOB NOT NULL, thumbnail BLOB NOT NULL
);
CREATE INDEX deleted_images_by_task ON deleted_images(task_id);
CREATE INDEX task_deletions_by_action ON task_deletions(creation_id, deleted_at DESC);
`

func (s *Store) DeleteTask(ctx context.Context, id int64, input TaskArchiveRequest) (Change, error) {
	if input.ToInbox {
		return Change{}, InvalidInput("删除任务时不用选择恢复位置。")
	}
	return s.writeTaskArchive(ctx, id, input, false, func(tx *sql.Tx) (Change, error) {
		if input.Descendants != nil {
			return deleteBranch(ctx, tx, s.fts5, id, input)
		}
		budget := int64(maxUndoImageBytes)
		if err := deleteArchivedTask(ctx, tx, s.fts5, TopicVersion{ID: id, Version: input.Version}, "", &budget); err != nil {
			return Change{}, err
		}
		return Change{RemovedTask: id}, nil
	})
}

func deleteArchivedTask(ctx context.Context, tx *sql.Tx, fts5 bool, task TopicVersion, creationID string, budget *int64) error {
	id := task.ID
	location, err := checkedTopicLocation(ctx, tx, id, task.Version)
	if err != nil {
		return err
	}
	var hasChildren, hasDependents, hasImages bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM tasks WHERE parent_id = ?),
		EXISTS(SELECT 1 FROM dependencies WHERE prerequisite_id = ?),
		EXISTS(SELECT 1 FROM task_images WHERE task_id = ?)`, id, id, id).Scan(&hasChildren, &hasDependents, &hasImages); err != nil {
		return err
	}
	if hasChildren {
		return InvalidInput("请先移动子主题，再删除这个主题。")
	}
	if hasDependents {
		return InvalidInput("其他任务仍依赖这一项，请先移除这些关联。")
	}
	if hasImages && creationID != "" {
		return InvalidInput("任务中已有图片。移除图片后可以撤销这次新建。")
	}
	oldText, err := readTaskSearchTextTx(ctx, tx, id)
	if err != nil {
		return err
	}
	if err := archiveTaskRow(ctx, tx, id, location, creationID, budget); err != nil {
		return err
	}
	if err := deleteTaskSearchAndRefsTx(ctx, tx, fts5, id, oldText); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "DELETE FROM tasks WHERE id = ?", id)
	return err
}

func archiveTaskRow(ctx context.Context, tx *sql.Tx, id int64, location topicLocation, creationID string, budget *int64) error {
	before, after, err := siblingAnchors(ctx, tx, id, location)
	if err != nil {
		return err
	}
	var imageBytes int64
	if err := tx.QueryRowContext(ctx, `INSERT INTO task_deletions (
		id, project_id, parent_id, position, sort_key, before_id, after_id, title, status, priority, markers, owner, notes, link,
		links, tags, acceptance_criteria, focus_seconds, created_at, updated_at, completed_at, due_at, defer_until, recurrence_rule, version, deleted_at, image_bytes, creation_id
	) SELECT t.id, t.project_id, t.parent_id, t.position, t.sort_key, ?, ?, t.title, t.status, t.priority, t.markers, t.owner, COALESCE(b.notes, ''), COALESCE(b.link, ''),
		COALESCE(b.links, '[]'), t.tags, COALESCE(b.acceptance_criteria, '[]'), t.focus_seconds, t.created_at, t.updated_at, t.completed_at, t.due_at, t.defer_until, t.recurrence_rule, t.version + 1,
		(SELECT revision FROM workspace_meta),
		(SELECT COALESCE(SUM(length(original) + length(thumbnail)), 0) FROM task_images WHERE task_id = t.id), ?
	FROM tasks AS t LEFT JOIN task_bodies AS b ON b.task_id = t.id WHERE t.id = ? RETURNING image_bytes`, before, after, creationID, id).Scan(&imageBytes); err != nil {
		return err
	}
	if imageBytes > *budget {
		return InvalidInput("这次操作的图片超过可恢复的容量。")
	}
	*budget -= imageBytes
	if _, err := tx.ExecContext(ctx, `INSERT INTO deleted_dependencies (task_id, prerequisite_id, kind)
		SELECT task_id, prerequisite_id, kind FROM dependencies WHERE task_id = ?`, id); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO deleted_images (id, task_id, name, mime, original, thumbnail)
		SELECT id, task_id, name, mime, original, thumbnail FROM task_images WHERE task_id = ?`, id); err != nil {
		return err
	}
	return nil
}

func trimCreationArchive(ctx context.Context, tx *sql.Tx) error {
	// Expire undone creations as whole actions. Tasks in the recycle bin remain available.
	_, err := tx.ExecContext(ctx, `DELETE FROM task_deletions WHERE creation_id <> '' AND deleted_at IN (
		SELECT deleted_at FROM (
			SELECT deleted_at, row_number() OVER newest AS actions,
				sum(count(*)) OVER newest AS tasks, sum(sum(image_bytes)) OVER newest AS bytes
			FROM task_deletions WHERE creation_id <> '' GROUP BY deleted_at
			WINDOW newest AS (ORDER BY deleted_at DESC ROWS UNBOUNDED PRECEDING)
		) WHERE actions > ? OR tasks > ? OR bytes > ?
	)`, maxRecentDeletions, maxArchivedTasks, maxUndoImageBytes)
	return err
}

// RestoreTask consumes the exact deletion receipt. Both deletion and restoration
// advance the task version so a stale edit or stale undo cannot reuse that ID.
func (s *Store) RestoreTask(ctx context.Context, id int64, input TaskArchiveRequest) (Change, error) {
	return s.writeTaskArchive(ctx, id, input, true, func(tx *sql.Tx) (Change, error) {
		members, err := readDeletionBranch(ctx, tx, archivedDeletionBranch, id)
		if err != nil {
			return Change{}, err
		}
		if len(members) == 0 {
			return Change{}, ErrNotFound
		}
		if members[0].Version != input.Version {
			return Change{}, ErrConflict
		}
		change := Change{}
		if input.ToInbox {
			if err := relocateTrashToInbox(ctx, tx, id, &change); err != nil {
				return Change{}, err
			}
		}
		for _, member := range members {
			// Descendants have no live siblings under their restored parent.
			positions, err := restoreArchivedRow(ctx, tx, s.fts5, member, "", member.ID != id)
			if err != nil {
				return Change{}, err
			}
			change.includeTaskPositions(positions)
		}
		// All members must exist before links within the branch can be inserted.
		for _, member := range members {
			if err := restoreArchivedContents(ctx, tx, member.ID); err != nil {
				return Change{}, err
			}
		}
		change.Tasks, err = readVersionedTasks(ctx, tx, members, 1)
		return change, err
	})
}

func restoreArchivedRow(ctx context.Context, tx *sql.Tx, fts5 bool, deleted TopicVersion, creationID string, fixedPosition bool) ([]TaskPosition, error) {
	id := deleted.ID
	location, placement, err := restorationPlacement(ctx, tx, deleted, creationID)
	if err != nil {
		return nil, err
	}
	position := location.position
	sortKey := location.sortKey
	var positions []TaskPosition
	if !fixedPosition && (placement.BeforeID != 0 || placement.AfterID != 0) {
		var sortKeys []string
		position, _, sortKeys, positions, err = reservePlacement(ctx, tx, location.projectID, id, placement, 1)
		if err != nil {
			return nil, err
		}
		// Keep the original sort_key if it still sits strictly between the restored neighbors
		// so deleting and restoring a task preserves its exact sort_key.
		if sortKey == "" || ValidateSortKey(sortKey) != nil {
			sortKey = sortKeys[0]
		} else {
			keepOriginal := true
			if placement.BeforeID != 0 {
				var nextKey string
				if err := tx.QueryRowContext(ctx, "SELECT sort_key FROM tasks WHERE id = ?", placement.BeforeID).Scan(&nextKey); err == nil {
					if nextKey != "" && sortKey >= nextKey {
						keepOriginal = false
					}
					var prevKey string
					if err := tx.QueryRowContext(ctx, `SELECT COALESCE((SELECT sort_key FROM tasks
						WHERE project_id = ? AND parent_id IS NULLIF(?, 0) AND id <> ? AND sort_key < ?
						ORDER BY sort_key DESC, position DESC, id DESC LIMIT 1), '')`,
						location.projectID, location.parentID, id, nextKey).Scan(&prevKey); err == nil && prevKey != "" && sortKey <= prevKey {
						keepOriginal = false
					}
				}
			} else if placement.AfterID != 0 {
				var prevKey string
				if err := tx.QueryRowContext(ctx, "SELECT sort_key FROM tasks WHERE id = ?", placement.AfterID).Scan(&prevKey); err == nil {
					if prevKey != "" && sortKey <= prevKey {
						keepOriginal = false
					}
					var nextKey string
					if err := tx.QueryRowContext(ctx, `SELECT COALESCE((SELECT sort_key FROM tasks
						WHERE project_id = ? AND parent_id IS NULLIF(?, 0) AND id <> ? AND sort_key > ?
						ORDER BY sort_key, position, id LIMIT 1), '')`,
						location.projectID, location.parentID, id, prevKey).Scan(&nextKey); err == nil && nextKey != "" && sortKey >= nextKey {
						keepOriginal = false
					}
				}
			}
			if !keepOriginal {
				sortKey = sortKeys[0]
			}
		}
	} else if sortKey == "" || ValidateSortKey(sortKey) != nil {
		sortKeys, err := reserveSortKeys(ctx, tx, location.projectID, id, Placement{ParentID: location.parentID}, 1)
		if err != nil {
			return nil, err
		}
		sortKey = sortKeys[0]
	}
	var title, owner, rawMarkers, rawTags, notes, link, rawLinks, rawCriteria string
	if err := tx.QueryRowContext(ctx, `SELECT title, owner, markers, tags, notes, link, links, acceptance_criteria FROM task_deletions WHERE id = ?`, id).
		Scan(&title, &owner, &rawMarkers, &rawTags, &notes, &link, &rawLinks, &rawCriteria); err != nil {
		return nil, err
	}
	snippet, hasLinkInt, accTotal, accDone := recomputeTaskDenorm(notes, link, rawLinks, rawCriteria)
	if _, err := tx.ExecContext(ctx, `INSERT INTO tasks (id, project_id, parent_id, position, sort_key, title, status, priority, markers, owner, notes, link,
			links, tags, acceptance_criteria, focus_seconds, note_snippet, has_link, acceptance_total, acceptance_done,
			created_at, updated_at, completed_at, due_at, defer_until, recurrence_rule, version)
			SELECT id, project_id, parent_id, ?, ?, title, status, priority, markers, owner, '', '',
				'[]', tags, '[]', focus_seconds, ?, ?, ?, ?,
				created_at, updated_at, completed_at, due_at, defer_until, recurrence_rule, version + 1 FROM task_deletions WHERE id = ?`,
		position, sortKey, snippet, hasLinkInt, accTotal, accDone, id); err != nil {
		return nil, err
	}
	if notes != "" || link != "" || (rawLinks != "" && rawLinks != "[]") || (rawCriteria != "" && rawCriteria != "[]") {
		if rawLinks == "" {
			rawLinks = "[]"
		}
		if rawCriteria == "" {
			rawCriteria = "[]"
		}
		if err := upsertTaskBodyTx(ctx, tx, id, notes, link, rawLinks, rawCriteria); err != nil {
			return nil, err
		}
	}
	if err := syncTaskSearchAndRefsTx(ctx, tx, fts5, id, nil, taskSearchText{
		title: title, notes: notes, owner: owner,
		rawMarkers: rawMarkers, rawTags: rawTags, link: link, rawLinks: rawLinks,
	}); err != nil {
		return nil, err
	}
	return positions, nil
}

func restoreArchivedContents(ctx context.Context, tx *sql.Tx, id int64) error {
	if _, err := tx.ExecContext(ctx, `INSERT INTO dependencies (task_id, prerequisite_id, kind)
			SELECT task_id, prerequisite_id, kind FROM deleted_dependencies WHERE task_id = ?`, id); err != nil {
		return err
	}
	imgRows, err := tx.QueryContext(ctx, `SELECT id, task_id, name, mime, original, thumbnail FROM deleted_images WHERE task_id = ?`, id)
	if err != nil {
		return err
	}
	type delImg struct {
		id, taskID  int64
		name, mime  string
		orig, thumb []byte
	}
	var imgs []delImg
	for imgRows.Next() {
		var di delImg
		if err := imgRows.Scan(&di.id, &di.taskID, &di.name, &di.mime, &di.orig, &di.thumb); err != nil {
			imgRows.Close()
			return err
		}
		imgs = append(imgs, di)
	}
	if err := imgRows.Err(); err != nil {
		imgRows.Close()
		return err
	}
	imgRows.Close()
	for _, di := range imgs {
		if _, err := tx.ExecContext(ctx, `INSERT INTO task_images (id, task_id, name, mime, original, thumbnail, sha256, size_bytes)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, di.id, di.taskID, di.name, di.mime, di.orig, di.thumb, computeSHA256Hex(di.orig), int64(len(di.orig))); err != nil {
			return err
		}
	}
	if len(imgs) > 0 {
		if err := updateTaskImageStatsTx(ctx, tx, id); err != nil {
			return err
		}
	}
	_, err = tx.ExecContext(ctx, "DELETE FROM task_deletions WHERE id = ?", id)
	return err
}

func restorationPlacement(ctx context.Context, tx *sql.Tx, deleted TopicVersion, creationID string) (topicLocation, Placement, error) {
	var location topicLocation
	var placement Placement
	var version int
	var validReferences bool
	err := tx.QueryRowContext(ctx, `SELECT d.project_id, COALESCE(d.parent_id, 0), d.position, d.sort_key, d.version,
		COALESCE(next.id, 0), COALESCE(previous.id, 0),
		p.id IS NOT NULL AND (d.parent_id IS NULL OR parent.id IS NOT NULL) AND NOT EXISTS(
			SELECT 1 FROM deleted_dependencies AS e LEFT JOIN tasks AS t ON t.id = e.prerequisite_id
			WHERE e.task_id = d.id AND t.id IS NULL AND NOT EXISTS(
				SELECT 1 FROM task_deletions AS prerequisite
				WHERE prerequisite.deleted_at = d.deleted_at AND prerequisite.id = e.prerequisite_id
			)
		)
		FROM task_deletions AS d
		LEFT JOIN projects AS p ON p.id = d.project_id
		LEFT JOIN tasks AS parent ON parent.id = d.parent_id AND parent.project_id = d.project_id
		LEFT JOIN tasks AS next ON next.id = d.before_id AND next.project_id = d.project_id AND next.parent_id IS d.parent_id
		LEFT JOIN tasks AS previous ON previous.id = d.after_id AND previous.project_id = d.project_id AND previous.parent_id IS d.parent_id
		WHERE d.id = ? AND d.creation_id = ?`, deleted.ID, creationID).Scan(&location.projectID, &location.parentID, &location.position, &location.sortKey, &version,
		&placement.BeforeID, &placement.AfterID, &validReferences)
	if errors.Is(err, sql.ErrNoRows) {
		return topicLocation{}, Placement{}, ErrNotFound
	}
	if err != nil {
		return topicLocation{}, Placement{}, err
	}
	if version != deleted.Version {
		return topicLocation{}, Placement{}, ErrConflict
	}
	if !validReferences {
		return topicLocation{}, Placement{}, InvalidInput("无法恢复任务，原项目、上级主题或前置任务已改变。")
	}
	placement.ParentID = location.parentID
	if placement.BeforeID != 0 {
		placement.AfterID = 0
	}
	return location, placement, nil
}
