package workspace

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

const archiveReplies = `CREATE TEMP TABLE IF NOT EXISTS task_archive_replies (
	task_id INTEGER PRIMARY KEY, version INTEGER NOT NULL, client_id TEXT NOT NULL,
	restoring BOOLEAN NOT NULL, to_inbox BOOLEAN NOT NULL, revision INTEGER NOT NULL, restored TEXT NOT NULL
) WITHOUT ROWID`

func (s *Store) writeTaskArchive(ctx context.Context, id int64, input TaskArchiveRequest, restoring bool,
	apply func(*sql.Tx) (Change, error)) (Change, error) {
	if input.ClientID != "" && (input.Version < 1 || !taskOperationUUID.MatchString(input.ClientID)) {
		return Change{}, InvalidInput("任务操作编号无效。")
	}
	return s.write(ctx, func(tx *sql.Tx) (Change, error) {
		if input.ClientID == "" {
			return apply(tx)
		}
		if _, err := tx.ExecContext(ctx, archiveReplies); err != nil {
			return Change{}, err
		}
		var restored string
		err := tx.QueryRowContext(ctx, `SELECT restored FROM temp.task_archive_replies
			WHERE task_id = ? AND version = ? AND client_id = ? AND restoring = ? AND to_inbox = ?`,
			id, input.Version, input.ClientID, restoring, input.ToInbox).Scan(&restored)
		if err == nil {
			return replayArchiveReply(ctx, tx, id, input, restoring, restored)
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return Change{}, err
		}
		change, err := apply(tx)
		if err != nil {
			return Change{}, err
		}
		return change, saveArchiveReply(ctx, tx, id, input, restoring, change.Tasks)
	})
}

func replayArchiveReply(ctx context.Context, tx *sql.Tx, id int64, input TaskArchiveRequest, restoring bool, restored string) (Change, error) {
	if restoring {
		var versions []TopicVersion
		if err := json.Unmarshal([]byte(restored), &versions); err != nil {
			return Change{}, err
		}
		tasks, err := readVersionedTasks(ctx, tx, versions, 0)
		return Change{Tasks: tasks, Replayed: true, Reload: true}, err
	}
	branch, err := readDeletionBranch(ctx, tx, archivedDeletionBranch, id)
	if err != nil {
		return Change{}, err
	}
	if err := checkDeletionBranch(branch, input, 1); err != nil {
		return Change{}, err
	}
	change := deletionChange(branch)
	change.Replayed, change.Reload = true, true
	return change, nil
}

func saveArchiveReply(ctx context.Context, tx *sql.Tx, id int64, input TaskArchiveRequest, restoring bool, tasks []Task) error {
	versions := make([]TopicVersion, 0, len(tasks))
	for _, task := range tasks {
		versions = append(versions, TopicVersion{ID: task.ID, Version: task.Version})
	}
	restored, err := json.Marshal(versions)
	if err != nil {
		return err
	}
	// Only the latest action can still match a task's version. Live receipts
	// share the transaction with the archived data.
	if _, err := tx.ExecContext(ctx, `INSERT OR REPLACE INTO temp.task_archive_replies
		VALUES (?, ?, ?, ?, ?, (SELECT revision FROM workspace_meta), ?)`,
		id, input.Version, input.ClientID, restoring, input.ToInbox, string(restored)); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `DELETE FROM temp.task_archive_replies WHERE task_id IN (
		SELECT task_id FROM temp.task_archive_replies ORDER BY revision DESC LIMIT -1 OFFSET ?
	)`, maxArchivedTasks)
	return err
}
