package workspace

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
)

const creationReceiptSchema = `
CREATE TABLE task_creation_receipts (
  request_id TEXT PRIMARY KEY,
  fingerprint BLOB NOT NULL CHECK (length(fingerprint) = 32),
  task_ids TEXT NOT NULL
) WITHOUT ROWID;
PRAGMA user_version = 4;
`

var taskOperationUUID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
var ErrCreationConflict = errors.New("这次提交编号已用于另一批任务，请先核对工作区。")

const maxCreationTasks = 200
const inboxProjectName = "收集箱"

func (s *Store) CreateTasks(ctx context.Context, input TaskBatch) (Change, error) {
	if len(input.Titles) < 1 || len(input.Titles) > maxCreationTasks {
		return Change{}, InvalidInput("每次可创建 1 到 200 项任务。")
	}
	if input.Inbox && (input.ProjectID != 0 || input.Placement != (Placement{})) {
		return Change{}, InvalidInput("收集箱任务须创建在项目根目录。")
	}
	if err := input.TaskFields.validateForDestination(input.Inbox); err != nil {
		return Change{}, err
	}
	titles := make([]string, len(input.Titles))
	for i, title := range input.Titles {
		clean, err := validateTitle(title)
		if err != nil {
			return Change{}, err
		}
		titles[i] = clean
	}
	input.Titles = titles
	var fingerprint [sha256.Size]byte
	if input.RequestID != "" {
		if !taskOperationUUID.MatchString(input.RequestID) {
			return Change{}, InvalidInput("提交编号格式不正确。")
		}
		canonical := input
		canonical.DependsOn = append([]int64{}, input.DependsOn...)
		slices.Sort(canonical.DependsOn)
		body, err := json.Marshal(canonical)
		if err != nil {
			return Change{}, err
		}
		fingerprint = sha256.Sum256(body)
	}
	return s.write(ctx, func(tx *sql.Tx) (Change, error) {
		// Check the receipt first. Its project, branch or tasks may have changed
		// since this batch committed.
		if input.RequestID != "" {
			existing, err := replayCreation(ctx, tx, input.RequestID, fingerprint[:])
			if err != nil || existing.Replayed {
				return existing, err
			}
		}
		fields := input.TaskFields
		change := Change{Tasks: make([]Task, 0, len(titles))}
		if input.Inbox {
			project, created, err := inboxProject(ctx, tx)
			if err != nil {
				return Change{}, err
			}
			fields.ProjectID = project.ID
			if created {
				change.Projects = []Project{project}
			}
		}
		if err := validateReferences(ctx, tx, 0, fields); err != nil {
			return Change{}, err
		}
		first, gap, sortKeys, positions, err := reservePlacement(ctx, tx, fields.ProjectID, 0, input.Placement, int64(len(titles)))
		if err != nil {
			return Change{}, err
		}
		change.includeTaskPositions(positions)
		if len(titles) == 1 {
			task, err := insertTaskWithSortKey(ctx, tx, s.fts5, titles[0], fields, input.ParentID, first, sortKeys[0])
			if err != nil {
				return Change{}, err
			}
			change.Tasks = append(change.Tasks, task)
		} else {
			now := nowUTC()
			completedAt := ""
			if fields.Status == "done" {
				completedAt = now
			}
			inserter := newBatchTaskInserter(tx, s.fts5)
			defer inserter.close()
			for i, title := range titles {
				task, err := inserter.insert(ctx, title, fields, input.ParentID, first+int64(i)*gap, sortKeys[i], now, now, completedAt)
				if err != nil {
					return Change{}, err
				}
				change.Tasks = append(change.Tasks, task)
			}
			if err := inserter.flush(ctx); err != nil {
				return Change{}, err
			}
		}
		if input.RequestID != "" {
			err = saveCreationReceipt(ctx, tx, input.RequestID, fingerprint[:], change.Tasks)
		}
		return change, err
	})
}

func inboxProject(ctx context.Context, tx *sql.Tx) (Project, bool, error) {
	var project Project
	var archivedInt int
	err := tx.QueryRowContext(ctx, "SELECT id, name, color, archived, version, position FROM projects WHERE name = ? ORDER BY id LIMIT 1", inboxProjectName).
		Scan(&project.ID, &project.Name, &project.Color, &archivedInt, &project.Version, &project.Position)
	if !errors.Is(err, sql.ErrNoRows) {
		project.Archived = archivedInt != 0
		return project, false, err
	}
	project, err = insertProject(ctx, tx, ProjectInput{Name: inboxProjectName, Color: "blue"})
	return project, err == nil, err
}

func saveCreationReceipt(ctx context.Context, tx *sql.Tx, requestID string, fingerprint []byte, tasks []Task) error {
	ids := make([]int64, len(tasks))
	for i, task := range tasks {
		ids[i] = task.ID
	}
	payload, err := json.Marshal(ids)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO task_creation_receipts VALUES (?, ?, ?)", requestID, fingerprint, string(payload))
	return err
}

func readCreationReceipt(ctx context.Context, tx *sql.Tx, requestID string) ([]byte, []int64, error) {
	var stored []byte
	var payload string
	err := tx.QueryRowContext(ctx, "SELECT fingerprint, task_ids FROM task_creation_receipts WHERE request_id = ?", requestID).
		Scan(&stored, &payload)
	if err != nil {
		return nil, nil, err
	}
	var ids []int64
	err = json.Unmarshal([]byte(payload), &ids)
	return stored, ids, err
}

func replayCreation(ctx context.Context, tx *sql.Tx, requestID string, fingerprint []byte) (Change, error) {
	stored, ids, err := readCreationReceipt(ctx, tx, requestID)
	if errors.Is(err, sql.ErrNoRows) {
		return Change{}, nil
	}
	if err != nil {
		return Change{}, err
	}
	if !bytes.Equal(fingerprint, stored) {
		return Change{}, ErrCreationConflict
	}
	change := Change{Replayed: true, Reload: true}
	for _, id := range ids {
		task, err := readTask(ctx, tx, id)
		switch {
		case errors.Is(err, ErrNotFound):
			continue
		case err != nil:
			return Change{}, err
		default:
			change.Tasks = append(change.Tasks, task)
		}
	}
	return change, nil
}
