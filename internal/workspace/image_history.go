package workspace

import (
	"context"
	"database/sql"
	"errors"
)

// Live images have a small ownership record. Detached images retain their bytes
// only for this service session, outside the workspace file and backups.
const taskImageHistory = `CREATE TEMP TABLE task_image_history (
	id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL, client_id TEXT NOT NULL,
	removed_at INTEGER, name TEXT, mime TEXT, original BLOB, thumbnail BLOB
);
CREATE INDEX temp.task_image_history_removed ON task_image_history(removed_at) WHERE removed_at IS NOT NULL`

type ImageWriteRequest struct {
	ClientID  string `json:"clientId"`
	RequestID string `json:"requestId"`
}

func (r ImageWriteRequest) validate(required bool) error {
	if !required && r.ClientID == "" && r.RequestID == "" {
		return nil
	}
	if !taskOperationUUID.MatchString(r.ClientID) || !taskOperationUUID.MatchString(r.RequestID) {
		return InvalidInput("图片操作编号无效。")
	}
	return nil
}

type ImageHistoryRequest struct {
	ImageWriteRequest
	ImageIDs []int64 `json:"imageIds"`
	Attach   bool    `json:"attach"`
}

type ImageChange struct {
	TaskID       int64   `json:"taskId"`
	ImageIDs     []int64 `json:"imageIds"`
	Attached     bool    `json:"attached"`
	ImageCount   int     `json:"imageCount"`
	CoverImageID int64   `json:"coverImageId,omitempty"`
}

func imageChange(ctx context.Context, tx *sql.Tx, taskID int64, ids []int64, attached bool) (Change, error) {
	count, cover, err := readTaskImageStats(ctx, tx, taskID)
	if err != nil {
		return Change{}, err
	}
	return Change{ImageChange: &ImageChange{
		TaskID: taskID, ImageIDs: ids, Attached: attached, ImageCount: count, CoverImageID: cover,
	}}, nil
}

func checkImageRoom(ctx context.Context, tx *sql.Tx, taskID int64, additional int) error {
	var count int
	err := tx.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM task_images WHERE task_id = tasks.id)
		FROM tasks WHERE id = ?`, taskID).Scan(&count)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if count+additional > maxImages {
		return InvalidInput("每项任务最多添加 8 张图片。")
	}
	return nil
}

func (s *Store) ReplayTaskImages(ctx context.Context, taskID int64, request ImageHistoryRequest) (Change, error) {
	if err := request.validate(true); err != nil {
		return Change{}, err
	}
	if len(request.ImageIDs) == 0 || len(request.ImageIDs) > maxImages {
		return Change{}, InvalidInput("请选择这次操作的图片。")
	}
	seen := make(map[int64]bool, len(request.ImageIDs))
	for _, id := range request.ImageIDs {
		if id < 1 || seen[id] {
			return Change{}, InvalidInput("图片编号无效或重复。")
		}
		seen[id] = true
	}
	return s.writeTaskChange(ctx, request.RequestID, "replay-images", taskID, request, func(tx *sql.Tx) (Change, error) {
		additional := 0
		if request.Attach {
			additional = len(request.ImageIDs)
		}
		if err := checkImageRoom(ctx, tx, taskID, additional); err != nil {
			return Change{}, err
		}
		for _, id := range request.ImageIDs {
			if err := checkImageHistory(ctx, tx, taskID, id, request); err != nil {
				return Change{}, err
			}
			if request.Attach {
				if err := restoreImage(ctx, tx, id); err != nil {
					return Change{}, err
				}
			} else if err := detachImage(ctx, tx, taskID, id, request.ClientID); err != nil {
				return Change{}, err
			}
		}
		if err := updateTaskImageStatsTx(ctx, tx, taskID); err != nil {
			return Change{}, err
		}
		change, err := imageChange(ctx, tx, taskID, request.ImageIDs, request.Attach)
		if err != nil || request.Attach {
			return change, err
		}
		return change, trimImageHistory(ctx, tx)
	})
}

func checkImageHistory(ctx context.Context, tx *sql.Tx, taskID, id int64, request ImageHistoryRequest) error {
	var owner string
	var detached bool
	err := tx.QueryRowContext(ctx, `SELECT client_id, removed_at IS NOT NULL FROM temp.task_image_history
		WHERE id = ? AND task_id = ?`, id, taskID).Scan(&owner, &detached)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if owner != request.ClientID || detached != request.Attach {
		return ErrConflict
	}
	return nil
}

func deleteImageRow(ctx context.Context, tx *sql.Tx, taskID, id int64) error {
	result, err := tx.ExecContext(ctx, "DELETE FROM task_images WHERE task_id = ? AND id = ?", taskID, id)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err == nil && count == 0 {
		return ErrNotFound
	}
	return err
}

func detachImage(ctx context.Context, tx *sql.Tx, taskID, id int64, clientID string) error {
	if _, err := tx.ExecContext(ctx, `INSERT INTO temp.task_image_history (id, task_id, client_id, removed_at, name, mime, original, thumbnail)
		SELECT id, task_id, ?, (SELECT revision FROM workspace_meta), name, mime, original, thumbnail
		FROM task_images WHERE task_id = ? AND id = ?
		ON CONFLICT(id) DO UPDATE SET client_id = excluded.client_id, removed_at = excluded.removed_at,
			name = excluded.name, mime = excluded.mime, original = excluded.original, thumbnail = excluded.thumbnail`,
		clientID, taskID, id); err != nil {
		return err
	}
	return deleteImageRow(ctx, tx, taskID, id)
}

func restoreImage(ctx context.Context, tx *sql.Tx, id int64) error {
	var taskID int64
	var name, mime string
	var orig, thumb []byte
	if err := tx.QueryRowContext(ctx, `SELECT task_id, name, mime, original, thumbnail FROM temp.task_image_history WHERE id = ?`, id).
		Scan(&taskID, &name, &mime, &orig, &thumb); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO task_images (id, task_id, name, mime, original, thumbnail, sha256, size_bytes)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, taskID, name, mime, orig, thumb, computeSHA256Hex(orig), int64(len(orig))); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `UPDATE temp.task_image_history SET removed_at = NULL,
		name = NULL, mime = NULL, original = NULL, thumbnail = NULL WHERE id = ?`, id)
	return err
}

func trimImageHistory(ctx context.Context, tx *sql.Tx) error {
	// All images detached in one action share a revision and expire together.
	_, err := tx.ExecContext(ctx, `DELETE FROM temp.task_image_history WHERE removed_at IN (
		SELECT removed_at FROM (
			SELECT removed_at, row_number() OVER newest AS actions,
				sum(sum(length(original) + length(thumbnail))) OVER newest AS bytes
			FROM temp.task_image_history WHERE removed_at IS NOT NULL GROUP BY removed_at
			WINDOW newest AS (ORDER BY removed_at DESC ROWS UNBOUNDED PRECEDING)
		) WHERE actions > ? OR bytes > ?
	)`, maxRecentDeletions, maxUndoImageBytes)
	return err
}
