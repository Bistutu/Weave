package workspace

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

const taskVersionSchema = `
CREATE TABLE task_versions (
  task_id INTEGER NOT NULL, version INTEGER NOT NULL, operation TEXT NOT NULL,
  saved_on INTEGER NOT NULL DEFAULT (unixepoch()), payload TEXT NOT NULL,
  PRIMARY KEY (task_id, version)
) WITHOUT ROWID;
PRAGMA user_version = 7;
`

const (
	versionPageSize        = 25
	maxTaskVersionsPerTask = 100
)

type TaskRevision struct {
	Task      Task   `json:"task"`
	Operation string `json:"operation"`
	SavedOn   int64  `json:"savedOn"`
}

type TaskRevisionPage struct {
	// CurrentVersion is zero when the task is no longer in the workspace.
	CurrentVersion int            `json:"currentVersion"`
	Versions       []TaskRevision `json:"versions"`
	NextBefore     int            `json:"nextBefore,omitempty"`
}

type RestoreVersionRequest struct {
	Version     int    `json:"version"`
	RequestID   string `json:"requestId"`
	ContentOnly bool   `json:"contentOnly,omitempty"`
}

func rememberTaskVersion(ctx context.Context, tx *sql.Tx, id int64, operation string) error {
	task, err := readTask(ctx, tx, id)
	if err != nil {
		return err
	}
	payload, err := json.Marshal(task)
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO task_versions (task_id, version, operation, payload) VALUES (?, ?, ?, ?)",
		id, task.Version, operation, payload); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `DELETE FROM task_versions
		WHERE task_id = ? AND version NOT IN (
			SELECT version FROM task_versions WHERE task_id = ? ORDER BY version DESC LIMIT ?
		)`, id, id, maxTaskVersionsPerTask)
	return err
}

func (s *Store) TaskVersions(ctx context.Context, id int64, before int) (TaskRevisionPage, error) {
	page := TaskRevisionPage{Versions: []TaskRevision{}}
	// Read the displayed history and the expected restore version from the same snapshot.
	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return page, err
	}
	defer tx.Rollback()
	if err := tx.QueryRowContext(ctx, "SELECT COALESCE((SELECT version FROM tasks WHERE id = ?), 0)", id).
		Scan(&page.CurrentVersion); err != nil {
		return page, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT operation, saved_on, payload FROM task_versions
		WHERE task_id = ? AND (? = 0 OR version < ?) ORDER BY version DESC LIMIT ?`,
		id, before, before, versionPageSize+1)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	for rows.Next() {
		if len(page.Versions) == versionPageSize {
			page.NextBefore = page.Versions[len(page.Versions)-1].Task.Version
			break
		}
		var item TaskRevision
		var payload []byte
		if err := rows.Scan(&item.Operation, &item.SavedOn, &payload); err != nil {
			return page, err
		}
		if err := json.Unmarshal(payload, &item.Task); err != nil {
			return page, err
		}
		page.Versions = append(page.Versions, item)
	}
	if err := rows.Err(); err != nil {
		return page, err
	}
	if err := rows.Close(); err != nil {
		return page, err
	}
	return page, tx.Commit()
}

func (s *Store) RestoreTaskVersion(ctx context.Context, id int64, target int, input RestoreVersionRequest) (Change, error) {
	if target < 1 || input.Version < 1 || !taskOperationUUID.MatchString(input.RequestID) {
		return Change{}, InvalidInput("请提供有效的任务版本和操作编号。")
	}
	return s.writeTaskChange(ctx, input.RequestID, "restore-version", id, struct {
		Target int
		RestoreVersionRequest
	}{target, input}, func(tx *sql.Tx) (Change, error) {
		from, err := checkedTopicLocation(ctx, tx, id, input.Version)
		if err != nil {
			return Change{}, err
		}
		var payload []byte
		err = tx.QueryRowContext(ctx, "SELECT payload FROM task_versions WHERE task_id = ? AND version = ?", id, target).Scan(&payload)
		if errors.Is(err, sql.ErrNoRows) {
			return Change{}, ErrNotFound
		}
		if err != nil {
			return Change{}, err
		}
		var task Task
		if err := json.Unmarshal(payload, &task); err != nil {
			return Change{}, err
		}
		if input.ContentOnly {
			var oldStatus, oldCompletedAt string
			if err := tx.QueryRowContext(ctx, "SELECT status, completed_at FROM tasks WHERE id = ?", id).Scan(&oldStatus, &oldCompletedAt); err != nil {
				return Change{}, err
			}
			nowStr := nowUTC()
			completedAt := task.CompletedAt
			if task.Status == "done" && completedAt == "" {
				completedAt = nextCompletedTimestamp(oldStatus, task.Status, oldCompletedAt, nowStr)
			} else if task.Status != "done" {
				completedAt = ""
			}
			_, err := tx.ExecContext(ctx, `UPDATE tasks SET title = ?, status = ?, priority = ?, markers = ?, owner = ?, notes = ?,
				link = ?, links = ?, tags = ?, acceptance_criteria = ?, due_at = ?, defer_until = ?, recurrence_rule = ?, updated_at = ?, completed_at = ?,
				version = version + 1 WHERE id = ?`,
				task.Title, task.Status, task.Priority, encodeMarkers(task.Markers), task.Owner, task.Notes,
				task.Link, encodeTaskLinks(task.Links), encodeTags(task.Tags), encodeAcceptanceCriteria(task.AcceptanceCriteria), task.DueAt, task.DeferUntil,
				task.RecurrenceRule, nowStr, completedAt, id)
			if err != nil {
				return Change{}, err
			}
			restored, err := readTask(ctx, tx, id)
			return Change{Tasks: []Task{restored}}, err
		}
		skipRecurrence := false
		edit := TaskEdit{
			AdvanceRecurrence: &skipRecurrence,
			TaskFields: TaskFields{
				ProjectID: task.ProjectID, Status: task.Status, Priority: task.Priority,
				Markers: task.Markers, Owner: task.Owner, Notes: task.Notes, Link: task.Link,
				Links: task.Links, Tags: task.Tags, DueAt: task.DueAt, DeferUntil: task.DeferUntil,
				RecurrenceRule: task.RecurrenceRule, AcceptanceCriteria: task.AcceptanceCriteria,
				DependsOn: task.DependsOn,
			},
		}
		if from.projectID != task.ProjectID || from.parentID != task.ParentID || from.position != task.Position {
			destination := Placement{ParentID: task.ParentID}
			err = tx.QueryRowContext(ctx, `SELECT id FROM tasks WHERE project_id = ? AND parent_id IS NULLIF(?, 0)
				AND id <> ? AND (position, id) > (?, ?) ORDER BY position, id LIMIT 1`,
				task.ProjectID, task.ParentID, id, task.Position, id).Scan(&destination.BeforeID)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return Change{}, err
			}
			edit.Placement = &destination
		}
		return editTask(ctx, tx, id, from, task.Title, edit)
	})
}
