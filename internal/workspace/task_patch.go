package workspace

import (
	"context"
	"database/sql"
	"slices"
)

type TaskPatch struct {
	Version   int       `json:"version" jsonschema:"Version from the latest read of this task"`
	RequestID string    `json:"requestId" jsonschema:"UUID for this update. Reuse it with the same input if the reply is lost"`
	Title     *string   `json:"title,omitempty" jsonschema:"Replacement title"`
	Status    *string   `json:"status,omitempty" jsonschema:"todo, doing, waiting, review or done"`
	Priority  *string   `json:"priority,omitempty" jsonschema:"urgent, high, medium, low or empty string to clear"`
	Markers   *[]string `json:"markers,omitempty" jsonschema:"Replacement emoji markers (up to 8). Use an empty list to clear"`
	Owner     *string   `json:"owner,omitempty" jsonschema:"Replacement owner. Use an empty string to clear"`
	Notes     *string   `json:"notes,omitempty" jsonschema:"Replacement notes. Use an empty string to clear"`
	Link      *string   `json:"link,omitempty" jsonschema:"Replacement source link. Use an empty string to clear"`
	DependsOn *[]int64  `json:"dependsOn,omitempty" jsonschema:"Replacement prerequisite task IDs. Use an empty list to clear"`
	ParentID  *int64    `json:"parentId,omitempty" jsonschema:"Move below this task in the same project. Use 0 for the project root"`
}

// PatchTask merges just the supplied fields against the chosen version. The
// merge and write share a transaction so a concurrent edit cannot be lost.
func (s *Store) PatchTask(ctx context.Context, id int64, patch TaskPatch) (Change, error) {
	return s.patchTask(ctx, id, patch, 0)
}

func (s *Store) patchTask(ctx context.Context, id int64, patch TaskPatch, scope int64) (Change, error) {
	if patch.Version < 1 || !taskOperationUUID.MatchString(patch.RequestID) {
		return Change{}, InvalidInput("请提供任务版本和有效的操作编号。")
	}
	if patch.Title == nil && patch.Status == nil && patch.Priority == nil && patch.Markers == nil &&
		patch.Owner == nil && patch.Notes == nil && patch.Link == nil && patch.DependsOn == nil && patch.ParentID == nil {
		return Change{}, InvalidInput("请选择要修改的任务字段。")
	}
	return s.writeTaskChangeInProject(ctx, patch.RequestID, "patch", id, scope, patch, func(tx *sql.Tx) (Change, error) {
		task, err := readTask(ctx, tx, id)
		if err != nil {
			return Change{}, err
		}
		if task.Version != patch.Version {
			return Change{}, ErrConflict
		}
		edit := TaskEdit{Title: task.Title, TaskFields: TaskFields{ProjectID: task.ProjectID, Status: task.Status,
			Priority: task.Priority, Markers: task.Markers, Owner: task.Owner, Notes: task.Notes, Link: task.Link, DependsOn: task.DependsOn}}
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
		if patch.Link != nil {
			edit.Link = *patch.Link
		}
		if patch.DependsOn != nil {
			edit.DependsOn = *patch.DependsOn
			if scope != 0 {
				if len(edit.DependsOn) > 200 {
					return Change{}, InvalidInput("单项任务最多关联 200 项前置任务。")
				}
				if err := requireProjectTasks(ctx, tx, scope, edit.DependsOn...); err != nil {
					return Change{}, err
				}
				visible := []Task{{ID: id}}
				if err := readPageDependencies(ctx, tx, visible, scope); err != nil {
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
			if scope != 0 && *patch.ParentID != 0 {
				if err := requireProjectTasks(ctx, tx, scope, *patch.ParentID); err != nil {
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
		from := topicLocation{projectID: task.ProjectID, parentID: task.ParentID, position: task.Position}
		return editTask(ctx, tx, id, from, title, edit)
	})
}
