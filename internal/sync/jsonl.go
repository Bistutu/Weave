package sync

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"parallel/internal/workspace"
)

const (
	ProjectsJSONLFile     = "projects.jsonl"
	TasksJSONLFile        = "tasks.jsonl"
	DependenciesJSONLFile = "dependencies.jsonl"
)

// JSONLExportResult holds deterministic, Git-friendly sorted JSONL projections.
type JSONLExportResult struct {
	Directory         string `json:"directory,omitempty"`
	Projects          int    `json:"projects"`
	Tasks             int    `json:"tasks"`
	Dependencies      int    `json:"dependencies"`
	ProjectsJSONL     string `json:"projectsJsonl"`
	TasksJSONL        string `json:"tasksJsonl"`
	DependenciesJSONL string `json:"dependenciesJsonl"`
}

// JSONLImportInput supports importing either from a local directory or inline JSONL strings.
type JSONLImportInput struct {
	Directory         string `json:"directory,omitempty"`
	ProjectsJSONL     string `json:"projectsJsonl,omitempty"`
	TasksJSONL        string `json:"tasksJsonl,omitempty"`
	DependenciesJSONL string `json:"dependenciesJsonl,omitempty"`
}

// ExportJSONL exports the workspace into deterministic, sorted, line-per-record
// JSONL strings (and optionally writes projects.jsonl, tasks.jsonl, dependencies.jsonl
// to targetDir when non-empty).
func ExportJSONL(ctx context.Context, store *workspace.Store, targetDir string) (JSONLExportResult, error) {
	snap, err := store.Snapshot(ctx, true)
	if err != nil {
		return JSONLExportResult{}, err
	}

	projects := make([]workspace.JSONLProjectRecord, 0, len(snap.Projects))
	for _, p := range snap.Projects {
		projects = append(projects, workspace.JSONLProjectRecord{
			ID:       p.ID,
			Name:     p.Name,
			Color:    p.Color,
			Archived: p.Archived,
			Position: p.Position,
		})
	}
	slices.SortFunc(projects, func(a, b workspace.JSONLProjectRecord) int {
		if a.ID != b.ID {
			if a.ID < b.ID {
				return -1
			}
			return 1
		}
		return 0
	})

	tasks := make([]workspace.JSONLTaskRecord, 0, len(snap.Tasks))
	deps := make([]workspace.JSONLDependencyRecord, 0)
	for _, t := range snap.Tasks {
		tasks = append(tasks, workspace.JSONLTaskRecord{
			ID:             t.ID,
			ProjectID:      t.ProjectID,
			ParentID:       t.ParentID,
			SortKey:        t.SortKey,
			Position:       t.Position,
			Title:          t.Title,
			Status:         t.Status,
			Priority:       t.Priority,
			Markers:        t.Markers,
			Owner:          t.Owner,
			Notes:          t.Notes,
			Link:           t.Link,
			Links:              t.Links,
			Tags:               t.Tags,
			AcceptanceCriteria: t.AcceptanceCriteria,
			FocusSeconds:       t.FocusSeconds,
			CreatedAt:          t.CreatedAt,
			UpdatedAt:      t.UpdatedAt,
			CompletedAt:    t.CompletedAt,
			DueAt:          t.DueAt,
			DeferUntil:     t.DeferUntil,
			RecurrenceRule: t.RecurrenceRule,
		})
		if len(t.DependencyEdges) > 0 {
			for _, edge := range t.DependencyEdges {
				kind := edge.Kind
				if kind == "" {
					kind = workspace.DepKindBlocks
				}
				deps = append(deps, workspace.JSONLDependencyRecord{
					TaskID:         t.ID,
					PrerequisiteID: edge.PrerequisiteID,
					Kind:           kind,
				})
			}
		} else {
			for _, prereq := range t.DependsOn {
				deps = append(deps, workspace.JSONLDependencyRecord{
					TaskID:         t.ID,
					PrerequisiteID: prereq,
					Kind:           workspace.DepKindBlocks,
				})
			}
		}
	}
	slices.SortFunc(tasks, func(a, b workspace.JSONLTaskRecord) int {
		if a.ID != b.ID {
			if a.ID < b.ID {
				return -1
			}
			return 1
		}
		return 0
	})
	slices.SortFunc(deps, func(a, b workspace.JSONLDependencyRecord) int {
		if a.TaskID != b.TaskID {
			if a.TaskID < b.TaskID {
				return -1
			}
			return 1
		}
		if a.PrerequisiteID != b.PrerequisiteID {
			if a.PrerequisiteID < b.PrerequisiteID {
				return -1
			}
			return 1
		}
		return strings.Compare(a.Kind, b.Kind)
	})

	projStr, err := marshalJSONL(projects)
	if err != nil {
		return JSONLExportResult{}, err
	}
	taskStr, err := marshalJSONL(tasks)
	if err != nil {
		return JSONLExportResult{}, err
	}
	depStr, err := marshalJSONL(deps)
	if err != nil {
		return JSONLExportResult{}, err
	}

	out := JSONLExportResult{
		Directory:         strings.TrimSpace(targetDir),
		Projects:          len(projects),
		Tasks:             len(tasks),
		Dependencies:      len(deps),
		ProjectsJSONL:     projStr,
		TasksJSONL:        taskStr,
		DependenciesJSONL: depStr,
	}
	if out.Directory != "" {
		adapter, err := NewLocalDirAdapter(out.Directory)
		if err != nil {
			return JSONLExportResult{}, workspace.InvalidInput("请提供有效的 JSONL 导出目录。")
		}
		if err := adapter.EnsureDir(ctx, "."); err != nil {
			return JSONLExportResult{}, err
		}
		if err := adapter.WriteFile(ctx, ProjectsJSONLFile, []byte(projStr)); err != nil {
			return JSONLExportResult{}, err
		}
		if err := adapter.WriteFile(ctx, TasksJSONLFile, []byte(taskStr)); err != nil {
			return JSONLExportResult{}, err
		}
		if err := adapter.WriteFile(ctx, DependenciesJSONLFile, []byte(depStr)); err != nil {
			return JSONLExportResult{}, err
		}
	}
	return out, nil
}

// ImportJSONL imports deterministic JSONL projection files from either a directory
// or inline JSONL strings into store.
func ImportJSONL(ctx context.Context, store *workspace.Store, input JSONLImportInput) (workspace.JSONLImportResult, error) {
	projRaw := input.ProjectsJSONL
	taskRaw := input.TasksJSONL
	depRaw := input.DependenciesJSONL

	if dir := strings.TrimSpace(input.Directory); dir != "" {
		adapter, err := NewLocalDirAdapter(dir)
		if err != nil {
			return workspace.JSONLImportResult{}, workspace.InvalidInput("请提供有效的 JSONL 导入目录。")
		}
		pBytes, err := adapter.ReadFile(ctx, ProjectsJSONLFile)
		if err != nil && !errors.Is(err, ErrNotFound) {
			return workspace.JSONLImportResult{}, err
		}
		tBytes, err := adapter.ReadFile(ctx, TasksJSONLFile)
		if err != nil && !errors.Is(err, ErrNotFound) {
			return workspace.JSONLImportResult{}, err
		}
		dBytes, err := adapter.ReadFile(ctx, DependenciesJSONLFile)
		if err != nil && !errors.Is(err, ErrNotFound) {
			return workspace.JSONLImportResult{}, err
		}
		projRaw = string(pBytes)
		taskRaw = string(tBytes)
		depRaw = string(dBytes)
	}

	projects, err := unmarshalJSONL[workspace.JSONLProjectRecord](projRaw)
	if err != nil {
		return workspace.JSONLImportResult{}, workspace.InvalidInput("projects.jsonl 格式无效。")
	}
	tasks, err := unmarshalJSONL[workspace.JSONLTaskRecord](taskRaw)
	if err != nil {
		return workspace.JSONLImportResult{}, workspace.InvalidInput("tasks.jsonl 格式无效。")
	}
	deps, err := unmarshalJSONL[workspace.JSONLDependencyRecord](depRaw)
	if err != nil {
		return workspace.JSONLImportResult{}, workspace.InvalidInput("dependencies.jsonl 格式无效。")
	}
	return store.ImportJSONLRecords(ctx, projects, tasks, deps)
}

func marshalJSONL[T any](items []T) (string, error) {
	var buf bytes.Buffer
	for _, item := range items {
		line, err := json.Marshal(item)
		if err != nil {
			return "", err
		}
		buf.Write(line)
		buf.WriteByte('\n')
	}
	return buf.String(), nil
}

func unmarshalJSONL[T any](raw string) ([]T, error) {
	out := make([]T, 0)
	scanner := bufio.NewScanner(strings.NewReader(raw))
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var item T
		if err := json.Unmarshal([]byte(line), &item); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, scanner.Err()
}
