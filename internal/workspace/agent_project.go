package workspace

import (
	"context"
	"database/sql"
	"errors"
	"strings"
)

type AgentProjectList struct {
	Projects []Project `json:"projects"`
}

type AgentTaskPage struct {
	Tasks     []Task `json:"tasks"`
	NextAfter int64  `json:"nextAfterId,omitempty"`
}

type AgentPlanInput struct {
	ProjectID int64      `json:"projectId,omitempty" jsonschema:"The approved project ID. Omit to use the approved project automatically"`
	ParentID  int64      `json:"parentId,omitempty" jsonschema:"Parent task ID in the approved project. Omit for the project root"`
	RequestID string     `json:"requestId" jsonschema:"UUID for this submission. Reuse with the same input to retry"`
	Items     []PlanItem `json:"items" jsonschema:"Between 1 and 200 tasks, in the desired sibling order"`
}

type AgentTaskRef struct {
	ID              int64    `json:"id"`
	ProjectID       int64    `json:"projectId"`
	ParentID        int64    `json:"parentId"`
	Title           string   `json:"title"`
	Status          string   `json:"status"`
	Priority        string   `json:"priority,omitempty"`
	Markers         []string `json:"markers,omitempty"`
	Tags            []string `json:"tags,omitempty"`
	DueAt           string   `json:"dueAt,omitempty"`
	RecurrenceRule  string   `json:"recurrenceRule,omitempty"`
	AcceptanceTotal int      `json:"acceptanceTotal,omitempty"`
	AcceptanceDone  int      `json:"acceptanceDone,omitempty"`
	FocusSeconds    int64    `json:"focusSeconds,omitempty"`
	Version         int      `json:"version"`
}

type AgentChange struct {
	Tasks    []AgentTaskRef `json:"tasks"`
	Replayed bool           `json:"replayed,omitempty"`
}

func (s *Store) AgentProject(ctx context.Context, id int64) (Project, error) {
	var project Project
	var archivedInt int
	err := s.reader().QueryRowContext(ctx, "SELECT id, name, color, archived, version FROM projects WHERE id = ?", id).
		Scan(&project.ID, &project.Name, &project.Color, &archivedInt, &project.Version)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	project.Archived = archivedInt != 0
	return project, err
}

func (s *Store) AgentTasks(ctx context.Context, projectID int64, query TaskQuery) (AgentTaskPage, error) {
	if projectID < 1 || (query.ProjectID != 0 && query.ProjectID != projectID) {
		return AgentTaskPage{}, ErrNotFound
	}
	query.ProjectID = projectID
	page, err := s.listTasks(ctx, query, true)
	return AgentTaskPage{Tasks: page.Tasks, NextAfter: page.NextAfter}, err
}

func (s *Store) AgentTask(ctx context.Context, projectID, id int64) (Task, error) {
	if projectID < 1 {
		return Task{}, ErrNotFound
	}
	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return Task{}, err
	}
	defer tx.Rollback()
	task, err := readTaskDetails(ctx, tx, id, projectID)
	if err != nil {
		return Task{}, err
	}
	tasks := []Task{task}
	if err := readPageDependencies(ctx, tx, tasks, projectID); err != nil {
		return Task{}, err
	}
	return tasks[0], tx.Commit()
}

func (s *Store) CreateAgentPlan(ctx context.Context, projectID int64, input AgentPlanInput) (Change, error) {
	if projectID < 1 || (input.ProjectID != 0 && input.ProjectID != projectID) {
		return Change{}, ErrNotFound
	}
	return s.createPlan(ctx, PlanInput{ProjectID: projectID, ParentID: input.ParentID,
		RequestID: input.RequestID, Items: input.Items}, projectID)
}

// The update and receipt must both be scoped. A task can move to a different
// project between two submissions with the same request ID.
func (s *Store) PatchAgentTask(ctx context.Context, projectID, id int64, patch TaskPatch) (Change, error) {
	if projectID < 1 {
		return Change{}, ErrNotFound
	}
	return s.patchTask(ctx, id, patch, projectID)
}

// PatchAgentTaskInProjects resolves the task's project and checks scope inside
// the write transaction, avoiding a redundant pre-read transaction and TOCTOU race.
func (s *Store) PatchAgentTaskInProjects(ctx context.Context, allowed []int64, id int64, patch TaskPatch) (Change, error) {
	if len(allowed) == 0 || id < 1 {
		return Change{}, ErrNotFound
	}
	return s.patchTaskWithScope(ctx, id, patch, 0, allowed)
}

func requireProjectTasks(ctx context.Context, tx *sql.Tx, projectID int64, ids ...int64) error {
	if len(ids) == 0 {
		return nil
	}
	args := make([]any, 1, len(ids)+1)
	args[0] = projectID
	for _, id := range ids {
		args = append(args, id)
	}
	params := strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")
	var count int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM tasks WHERE project_id = ? AND id IN ("+params+")", args...).Scan(&count); err != nil {
		return err
	}
	if count != len(ids) {
		return ErrNotFound
	}
	return nil
}
