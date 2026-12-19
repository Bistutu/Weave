package workspace

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
)

// Receipts belong to the live workspace service and are excluded from backups.
const taskWriteReceipts = `CREATE TEMP TABLE task_write_receipts (
	revision INTEGER PRIMARY KEY,
	request_id TEXT NOT NULL UNIQUE,
	fingerprint BLOB NOT NULL,
	payload BLOB NOT NULL
)`

const (
	maxTaskWriteReceipts  = 64
	taskWriteReceiptBytes = 8 * 1024 * 1024
	taskWriteReceiptQuery = "SELECT fingerprint, payload FROM temp.task_write_receipts WHERE request_id = ?"
)

var ErrTaskWriteConflict = errors.New("这次提交编号已用于另一项任务修改。")

func (s *Store) writeTaskChange(ctx context.Context, requestID, operation string, taskID int64, input any,
	mutate func(*sql.Tx) (Change, error)) (Change, error) {
	return s.writeTaskChangeInProject(ctx, requestID, operation, taskID, 0, input, mutate)
}

func (s *Store) writeTaskChangeInProject(ctx context.Context, requestID, operation string, taskID, scope int64, input any,
	mutate func(*sql.Tx) (Change, error)) (Change, error) {
	switch operation {
	case "title", "status", "marks", "edit", "placement", "patch", "restore-version",
		"claim", "submit-review", "review-approve", "review-reject":
		apply := mutate
		mutate = func(tx *sql.Tx) (Change, error) {
			if err := rememberTaskVersion(ctx, tx, taskID, operation); err != nil {
				return Change{}, err
			}
			return apply(tx)
		}
	}
	if requestID == "" {
		return s.write(ctx, mutate)
	}
	if !taskOperationUUID.MatchString(requestID) {
		return Change{}, InvalidInput("任务操作编号格式不正确。")
	}
	payload, err := json.Marshal(struct {
		Operation string
		TaskID    int64
		ProjectID int64 `json:",omitempty"`
		Input     any
	}{operation, taskID, scope, input})
	if err != nil {
		return Change{}, err
	}
	fingerprint := sha256.Sum256(payload)
	return s.changeTransaction(ctx, func(tx *sql.Tx) (Change, error) {
		if scope != 0 {
			if err := requireProjectTasks(ctx, tx, scope, taskID); err != nil {
				return Change{}, err
			}
		}
		stored, change, err := readTaskWriteReceipt(tx.QueryRowContext(ctx, taskWriteReceiptQuery, requestID))
		if err != nil {
			return Change{}, err
		}
		if stored != nil {
			if !bytes.Equal(stored, fingerprint[:]) {
				return Change{}, ErrTaskWriteConflict
			}
			return change, nil
		}
		change, err = revisionedChange(ctx, tx, mutate)
		if err != nil {
			return Change{}, err
		}
		return change, saveTaskWriteReceipt(ctx, tx, requestID, fingerprint, change)
	})
}

func (s *Store) TaskWriteReceipt(ctx context.Context, id string) (Change, bool, error) {
	if !taskOperationUUID.MatchString(id) {
		return Change{}, false, InvalidInput("任务操作编号格式不正确。")
	}
	fingerprint, change, err := readTaskWriteReceipt(s.db.QueryRowContext(ctx, taskWriteReceiptQuery, id))
	return change, fingerprint != nil && err == nil, err
}

func readTaskWriteReceipt(row *sql.Row) ([]byte, Change, error) {
	var fingerprint, payload []byte
	if err := row.Scan(&fingerprint, &payload); errors.Is(err, sql.ErrNoRows) {
		return nil, Change{}, nil
	} else if err != nil {
		return nil, Change{}, err
	}
	var change Change
	err := json.Unmarshal(payload, &change)
	return fingerprint, change, err
}

func saveTaskWriteReceipt(ctx context.Context, tx *sql.Tx, id string, fingerprint [sha256.Size]byte, change Change) error {
	payload, err := json.Marshal(change)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO temp.task_write_receipts VALUES (?, ?, ?, ?)",
		change.Revision, id, fingerprint[:], payload); err != nil {
		return err
	}
	// Retain the latest result even if one very large branch exceeds the budget.
	_, err = tx.ExecContext(ctx, `DELETE FROM temp.task_write_receipts WHERE revision IN (
		SELECT revision FROM (
			SELECT revision, row_number() OVER newest AS rank, sum(length(payload)) OVER newest AS bytes
			FROM temp.task_write_receipts
			WINDOW newest AS (ORDER BY revision DESC ROWS UNBOUNDED PRECEDING)
		) WHERE rank > ? OR (rank > 1 AND bytes > ?)
	)`, maxTaskWriteReceipts, taskWriteReceiptBytes)
	return err
}
