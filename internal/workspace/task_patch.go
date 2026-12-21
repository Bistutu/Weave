package workspace

import (
	"context"
	"database/sql"
	"slices"
)

type TaskPatch struct {
	Version           int         `json:"version" jsonschema:"Version from the latest read of this task"`
	RequestID         string      `json:"requestId" jsonschema:"UUID for this update. Reuse it with the same input if the reply is lost"`
	Title             *string     `json:"title,omitempty" jsonschema:"Replacement title"`
	Status            *string     `json:"status,omitempty" jsonschema:"todo, doing, waiting, review or done"`
	Priority          *string     `json:"priority,omitempty" jsonschema:"urgent, high, medium, low or empty string to clear"`
	Markers           *[]string   `json:"markers,omitempty" jsonschema:"Replacement emoji markers (up to 8). Use an empty list to clear"`
	Owner             *string     `json:"owner,omitempty" jsonschema:"Replacement owner. Use an empty string to clear"`
	Notes             *string     `json:"notes,omitempty" jsonschema:"Replacement notes. Use an empty string to clear"`
	Link              *string     `json:"link,omitempty" jsonschema:"Replacement source link. Use an empty string to clear"`
	Links             *[]TaskLink `json:"links,omitempty" jsonschema:"Replacement links array (up to 16). Use an empty list to clear"`
	Tags              *[]string   `json:"tags,omitempty" jsonschema:"Replacement tags (up to 16). Use an empty list to clear"`
	DueAt             *string     `json:"dueAt,omitempty" jsonschema:"Due date/time (RFC3339 or YYYY-MM-DD). Use an empty string to clear"`
	DeferUntil        *string     `json:"deferUntil,omitempty" jsonschema:"Defer-until date/time (RFC3339 or YYYY-MM-DD). Use an empty string to clear"`
	RecurrenceRule     *string                `json:"recurrenceRule,omitempty" jsonschema:"Recurrence rule: daily, weekdays, weekly, monthly, or empty string to clear"`
	AdvanceRecurrence  *bool                  `json:"advanceRecurrence,omitempty" jsonschema:"When completing a recurring task, spawn the next occurrence (defaults to true)"`
	AcceptanceCriteria *[]AcceptanceCriterion `json:"acceptanceCriteria,omitempty" jsonschema:"Replacement acceptance criteria checklist (up to 32 items). Use an empty list to clear"`
	FocusSeconds       *int64                 `json:"focusSeconds,omitempty" jsonschema:"Replacement total focus seconds (>= 0)"`
	DependsOn          *[]int64               `json:"dependsOn,omitempty" jsonschema:"Replacement prerequisite task IDs. Use an empty list to clear"`
	ParentID           *int64                 `json:"parentId,omitempty" jsonschema:"Move below this task in the same project. Use 0 for the project root"`
}

// PatchTask merges just the supplied fields against the chosen version. The
// merge and write share a transaction so a concurrent edit cannot be lost.
func (s *Store) PatchTask(ctx context.Context, id int64, patch TaskPatch) (Change, error) {
	return s.patchTask(ctx, id, patch, 0)
}

func (s *Store) patchTask(ctx context.Context, id int64, patch TaskPatch, scope int64) (Change, error) {
	return s.patchTaskWithScope(ctx, id, patch, scope, nil)
}

func (s *Store) patchTaskWithScope(ctx context.Context, id int64, patch TaskPatch, scope int64, allowed []int64) (Change, error) {
	if patch.Version < 1 || !taskOperationUUID.MatchString(patch.RequestID) {
		return Change{}, InvalidInput("请提供任务版本和有效的操作编号。")
	}
	if patch.Title == nil && patch.Status == nil && patch.Priority == nil && patch.Markers == nil &&
		patch.Owner == nil && patch.Notes == nil && patch.Link == nil && patch.Links == nil &&
		patch.Tags == nil && patch.DueAt == nil && patch.DeferUntil == nil &&
		patch.RecurrenceRule == nil && patch.AcceptanceCriteria == nil && patch.FocusSeconds == nil &&
		patch.DependsOn == nil && patch.ParentID == nil {
		return Change{}, InvalidInput("请选择要修改的任务字段。")
	}
	return s.writeTaskChangeInProjects(ctx, patch.RequestID, "patch", id, scope, allowed, patch, func(tx *sql.Tx) (Change, error) {
		task, err := readTask(ctx, tx, id)
		if err != nil {
			return Change{}, err
		}
		if len(allowed) > 0 && !projectInScope(allowed, task.ProjectID) {
			return Change{}, ErrNotFound
		}
		if task.Version != patch.Version {
			return Change{}, ErrConflict
		}
		if err := rememberTaskVersionTask(ctx, tx, task, "patch"); err != nil {
			return Change{}, err
		}
		editScope := scope
		if len(allowed) > 0 {
			editScope = task.ProjectID
		}
		edit := TaskEdit{
			Title:             task.Title,
			AdvanceRecurrence: patch.AdvanceRecurrence,
			TaskFields: TaskFields{
				ProjectID: task.ProjectID, Status: task.Status, Priority: task.Priority,
				Markers: task.Markers, Owner: task.Owner, Notes: task.Notes, Link: task.Link,
				Links: task.Links, Tags: task.Tags, DueAt: task.DueAt, DeferUntil: task.DeferUntil,
				RecurrenceRule: task.RecurrenceRule, AcceptanceCriteria: task.AcceptanceCriteria,
				DependsOn: task.DependsOn,
			},
		}
		if patch.Title != nil {
			edit.Title = *patch.Title
		}
		if patch.Status != nil {
			edit.Status = *patch.Status
		}
		if patch.Priority != nil {
			edit.Priority = *patch.Priority
		}
		if patch.Markers != nil {
			edit.Markers = *patch.Markers
		}
		if patch.Owner != nil {
			edit.Owner = *patch.Owner
		}
		if patch.Notes != nil {
			edit.Notes = *patch.Notes
		}
		if patch.Links != nil {
			edit.Links = *patch.Links
			if patch.Link == nil {
				if len(edit.Links) > 0 {
					edit.Link = edit.Links[0].URL
				} else {
					edit.Link = ""
				}
			}
		}
		if patch.Link != nil {
			edit.Link = *patch.Link
			if patch.Links == nil && *patch.Link == "" && len(edit.Links) == 1 && edit.Links[0].URL == task.Link {
				edit.Links = nil
			}
		}
		if patch.Tags != nil {
			edit.Tags = *patch.Tags
		}
		if patch.DueAt != nil {
			edit.DueAt = *patch.DueAt
		}
		if patch.DeferUntil != nil {
			edit.DeferUntil = *patch.DeferUntil
		}
		if patch.RecurrenceRule != nil {
			edit.RecurrenceRule = *patch.RecurrenceRule
		}
		if patch.AcceptanceCriteria != nil {
			edit.AcceptanceCriteria = *patch.AcceptanceCriteria
		}
		if patch.FocusSeconds != nil {
			edit.FocusSeconds = patch.FocusSeconds
		}
		if patch.DependsOn != nil {
			edit.DependsOn = *patch.DependsOn
			if editScope != 0 {
				if len(edit.DependsOn) > 200 {
					return Change{}, InvalidInput("单项任务最多关联 200 项前置任务。")
				}
				if err := requireProjectTasks(ctx, tx, editScope, edit.DependsOn...); err != nil {
					return Change{}, err
				}
				visible := []Task{{ID: id}}
				if err := readPageDependencies(ctx, tx, visible, editScope); err != nil {
					return Change{}, err
				}
				edit.DependsOn = slices.Clone(edit.DependsOn)
				for _, dependency := range task.DependsOn {
					if !slices.Contains(visible[0].DependsOn, dependency) {
						edit.DependsOn = append(edit.DependsOn, dependency)
					}
				}
			}
		}
		if patch.ParentID != nil && *patch.ParentID != task.ParentID {
			if *patch.ParentID < 0 {
				return Change{}, InvalidInput("上级任务编号无效。")
			}
			if editScope != 0 && *patch.ParentID != 0 {
				if err := requireProjectTasks(ctx, tx, editScope, *patch.ParentID); err != nil {
					return Change{}, err
				}
			}
			edit.Placement = &Placement{ParentID: *patch.ParentID}
		}
		title, err := validateTitle(edit.Title)
		if err != nil {
			return Change{}, err
		}
		if err := edit.TaskFields.validate(); err != nil {
			return Change{}, err
		}
		from := topicLocation{projectID: task.ProjectID, parentID: task.ParentID, position: task.Position, sortKey: task.SortKey}
		return editTask(ctx, tx, s.fts5, id, from, &task, title, edit, patch.DependsOn == nil)
	})
}
