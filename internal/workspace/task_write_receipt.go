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

type taskWriteMeta struct {
	Run          *TaskRun `json:"run,omitempty"`
	CreatedCount int      `json:"createdCount,omitempty"`
}

type taskWritePayload struct {
	Change
	Meta *taskWriteMeta `json:"_meta,omitempty"`
}

func (s *Store) writeTaskChange(ctx context.Context, requestID, operation string, taskID int64, input any,
	mutate func(*sql.Tx) (Change, error)) (Change, error) {
	return s.writeTaskChangeInProject(ctx, requestID, operation, taskID, 0, input, mutate)
}

func (s *Store) writeTaskChangeInProject(ctx context.Context, requestID, operation string, taskID, scope int64, input any,
	mutate func(*sql.Tx) (Change, error)) (Change, error) {
	return s.writeTaskChangeInProjects(ctx, requestID, operation, taskID, scope, nil, input, mutate)
}

func (s *Store) writeTaskChangeInProjects(ctx context.Context, requestID, operation string, taskID, scope int64, allowed []int64, input any,
	mutate func(*sql.Tx) (Change, error)) (Change, error) {
	change, _, err := s.writeTaskChangeWithMeta(ctx, allowed, requestID, operation, taskID, scope, input,
		func(tx *sql.Tx) (Change, *taskWriteMeta, error) {
			ch, err := mutate(tx)
			return ch, nil, err
		})
	return change, err
}

func (s *Store) writeTaskChangeWithMeta(ctx context.Context, allowed []int64, requestID, operation string, taskID, scope int64, input any,
	mutate func(*sql.Tx) (Change, *taskWriteMeta, error)) (Change, *taskWriteMeta, error) {
	switch operation {
	case "claim", "submit-review", "release-lease", "review-approve", "review-reject":
		apply := mutate
		mutate = func(tx *sql.Tx) (Change, *taskWriteMeta, error) {
			if err := rememberTaskVersion(ctx, tx, taskID, operation); err != nil {
				return Change{}, nil, err
			}
			return apply(tx)
		}
	}
	if requestID == "" {
		var meta *taskWriteMeta
		change, err := s.write(ctx, func(tx *sql.Tx) (Change, error) {
			if len(allowed) > 0 && taskID > 0 {
				if err := requireAllowedProjects(ctx, tx, allowed, taskID); err != nil {
					return Change{}, err
				}
			}
			ch, m, err := mutate(tx)
			meta = m
			return ch, err
		})
		if err != nil {
			return Change{}, nil, err
		}
		return change, meta, nil
	}
	if !taskOperationUUID.MatchString(requestID) {
		return Change{}, nil, InvalidInput("任务操作编号格式不正确。")
	}
	payload, err := json.Marshal(struct {
		Operation string
		TaskID    int64
		ProjectID int64 `json:",omitempty"`
		Input     any
	}{operation, taskID, scope, input})
	if err != nil {
		return Change{}, nil, err
	}
	fingerprint := sha256.Sum256(payload)
	var meta *taskWriteMeta
	change, err := s.changeTransaction(ctx, func(tx *sql.Tx) (Change, error) {
		if scope != 0 {
			if err := requireProjectTasks(ctx, tx, scope, taskID); err != nil {
				return Change{}, err
			}
		} else if len(allowed) > 0 && taskID > 0 {
			if err := requireAllowedProjects(ctx, tx, allowed, taskID); err != nil {
				return Change{}, err
			}
		}
		stored, change, storedMeta, err := readTaskWriteReceiptWithMeta(tx.QueryRowContext(ctx, taskWriteReceiptQuery, requestID))
		if err != nil {
			return Change{}, err
		}
		if stored != nil {
			if !bytes.Equal(stored, fingerprint[:]) {
				return Change{}, ErrTaskWriteConflict
			}
			change.Replayed = true
			meta = storedMeta
			return change, nil
		}
		var m *taskWriteMeta
		change, err = s.revisionedChange(ctx, tx, func(tx *sql.Tx) (Change, error) {
			var ch Change
			var err error
			ch, m, err = mutate(tx)
			return ch, err
		})
		if err != nil {
			return Change{}, err
		}
		meta = m
		return change, saveTaskWriteReceiptWithMeta(ctx, tx, requestID, fingerprint, change, m)
	})
	if err != nil {
		return Change{}, nil, err
	}
	return change, meta, nil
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

func readTaskWriteReceiptWithMeta(row *sql.Row) ([]byte, Change, *taskWriteMeta, error) {
	var fingerprint, payload []byte
	if err := row.Scan(&fingerprint, &payload); errors.Is(err, sql.ErrNoRows) {
		return nil, Change{}, nil, nil
	} else if err != nil {
		return nil, Change{}, nil, err
	}
	var stored taskWritePayload
	err := json.Unmarshal(payload, &stored)
	return fingerprint, stored.Change, stored.Meta, err
}

func saveTaskWriteReceiptWithMeta(ctx context.Context, tx *sql.Tx, id string, fingerprint [sha256.Size]byte, change Change, meta *taskWriteMeta) error {
	var value any = change
	if meta != nil {
		value = taskWritePayload{Change: change, Meta: meta}
	}
	payload, err := json.Marshal(value)
	if _, err := tx.ExecContext(ctx, "INSERT INTO temp.task_write_receipts VALUES (?, ?, ?, ?)",
		change.Revision, id, fingerprint[:], payload); err != nil {
		return err
	}
	var count int
	var total int64
	if err := tx.QueryRowContext(ctx, "SELECT count(*), COALESCE(sum(length(payload)), 0) FROM temp.task_write_receipts").
		Scan(&count, &total); err != nil {
		return err
	}
	if count <= maxTaskWriteReceipts && total <= taskWriteReceiptBytes {
		return nil
	}
	// Only read ordered metadata when actually over the count or byte limit.
	rows, err := tx.QueryContext(ctx, "SELECT revision, length(payload) FROM temp.task_write_receipts ORDER BY revision DESC")
	if err != nil {
		return err
	}
	var list []writeReceiptEntry
	for rows.Next() {
		var e writeReceiptEntry
		if err := rows.Scan(&e.revision, &e.bytes); err != nil {
			rows.Close()
			return err
		}
		list = append(list, e)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	// Retain the latest result even if one very large branch exceeds the budget.
	var acc int64
	keep := 0
	for keep < len(list) {
		acc += list[keep].bytes
		if keep >= maxTaskWriteReceipts || (keep >= 1 && acc > taskWriteReceiptBytes) {
			break
		}
		keep++
	}
	if keep < len(list) {
		cutoff := list[keep].revision
		if _, err := tx.ExecContext(ctx, "DELETE FROM temp.task_write_receipts WHERE revision <= ?", cutoff); err != nil {
			return err
		}
	}
	return nil
}
