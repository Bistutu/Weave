package workspace

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	maxInteropNodes      = 5000
	maxInteropInputBytes = 32 * 1024 * 1024
)

type InteropNode struct {
	Key      string
	Title    string
	Status   string
	Priority string
	Owner    string
	Notes    string
	Link     string
	Tags     []string
	Children []*InteropNode
}

type InteropEdge struct {
	FromKey string // prerequisite (for blocks/waits_for) or target (for discovered_from)
	ToKey   string // dependent task (for blocks/waits_for) or discovered task (for discovered_from)
	Kind    string // blocks | discovered_from | waits_for
}

type InteropDocument struct {
	ProjectName string
	Nodes       []*InteropNode
	Edges       []InteropEdge
}

type InteropImportOptions struct {
	ProjectID   int64
	ProjectName string
	ParentID    int64
}

type InteropImportResult struct {
	Revision  int64   `json:"revision"`
	Project   Project `json:"project"`
	TaskCount int     `json:"taskCount"`
	EdgeCount int     `json:"edgeCount"`
}

func sanitizeInteropTitle(raw string) string {
	cleaned := strings.ReplaceAll(raw, "\r\n", " ")
	cleaned = strings.ReplaceAll(cleaned, "\n", " ")
	cleaned = strings.ReplaceAll(cleaned, "\r", " ")
	cleaned = strings.TrimSpace(cleaned)
	if cleaned == "" {
		return "未命名主题"
	}
	runes := []rune(cleaned)
	if len(runes) > 140 {
		return string(runes[:139]) + "…"
	}
	return cleaned
}

func sanitizeInteropNotes(raw string) string {
	cleaned := strings.TrimSpace(strings.ReplaceAll(raw, "\r\n", "\n"))
	runes := []rune(cleaned)
	if len(runes) > 4000 {
		return string(runes[:4000])
	}
	return cleaned
}

func sanitizeInteropProjectName(raw string) string {
	cleaned := strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(raw, "\r", " "), "\n", " "))
	if cleaned == "" {
		return "导入项目"
	}
	runes := []rune(cleaned)
	if len(runes) > 60 {
		return string(runes[:60])
	}
	return cleaned
}

func countInteropNodes(nodes []*InteropNode) int {
	total := 0
	var walk func([]*InteropNode)
	walk = func(list []*InteropNode) {
		for _, n := range list {
			if n == nil {
				continue
			}
			total++
			walk(n.Children)
		}
	}
	walk(nodes)
	return total
}

// ExportProjectTree exports one project's ordered task forest and intra-project
// typed dependency edges in a single consistent read-only transaction.
func (s *Store) ExportProjectTree(ctx context.Context, projectID int64) (InteropDocument, error) {
	if projectID < 1 {
		return InteropDocument{}, InvalidInput("请提供有效的项目编号（projectId）。")
	}
	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return InteropDocument{}, err
	}
	defer tx.Rollback()

	var projectName string
	err = tx.QueryRowContext(ctx, "SELECT name FROM projects WHERE id = ?", projectID).Scan(&projectName)
	if errors.Is(err, sql.ErrNoRows) {
		return InteropDocument{}, ErrNotFound
	}
	if err != nil {
		return InteropDocument{}, err
	}

	rows, err := tx.QueryContext(ctx, "SELECT "+taskDetailColumns+" FROM "+taskDetailJoin+" WHERE t.project_id = ? ORDER BY t.sort_key, t.position, t.id", projectID)
	if err != nil {
		return InteropDocument{}, err
	}
	defer rows.Close()

	type taskEntry struct {
		task Task
		node *InteropNode
	}
	ordered := make([]taskEntry, 0)
	byID := make(map[int64]*InteropNode)
	for rows.Next() {
		var t Task
		if err := scanTaskV14(rows, &t, true); err != nil {
			return InteropDocument{}, err
		}
		node := &InteropNode{
			Key:      "t" + strconv.FormatInt(t.ID, 10),
			Title:    t.Title,
			Status:   t.Status,
			Priority: t.Priority,
			Owner:    t.Owner,
			Notes:    t.Notes,
			Link:     t.Link,
			Tags:     t.Tags,
		}
		byID[t.ID] = node
		ordered = append(ordered, taskEntry{task: t, node: node})
	}
	if err := rows.Err(); err != nil {
		return InteropDocument{}, err
	}

	var roots []*InteropNode
	for _, entry := range ordered {
		if entry.task.ParentID != 0 {
			if parent, ok := byID[entry.task.ParentID]; ok {
				parent.Children = append(parent.Children, entry.node)
				continue
			}
		}
		roots = append(roots, entry.node)
	}

	edgeRows, err := tx.QueryContext(ctx, `SELECT d.task_id, d.prerequisite_id, d.kind
		FROM dependencies AS d
		JOIN tasks AS t1 ON t1.id = d.task_id
		JOIN tasks AS t2 ON t2.id = d.prerequisite_id
		WHERE t1.project_id = ? AND t2.project_id = ?
		ORDER BY d.task_id, d.prerequisite_id`, projectID, projectID)
	if err != nil {
		return InteropDocument{}, err
	}
	defer edgeRows.Close()
	var edges []InteropEdge
	for edgeRows.Next() {
		var taskID, prereqID int64
		var kind string
		if err := edgeRows.Scan(&taskID, &prereqID, &kind); err != nil {
			return InteropDocument{}, err
		}
		if kind == "" {
			kind = DepKindBlocks
		}
		edges = append(edges, InteropEdge{
			FromKey: "t" + strconv.FormatInt(prereqID, 10),
			ToKey:   "t" + strconv.FormatInt(taskID, 10),
			Kind:    kind,
		})
	}
	if err := edgeRows.Err(); err != nil {
		return InteropDocument{}, err
	}
	if err := tx.Commit(); err != nil {
		return InteropDocument{}, err
	}
	return InteropDocument{
		ProjectName: projectName,
		Nodes:       roots,
		Edges:       edges,
	}, nil
}

// ImportInteropDocument persists a parsed open-format document into either an
// existing project or a newly created project in a single atomic transaction.
func (s *Store) ImportInteropDocument(ctx context.Context, doc InteropDocument, opts InteropImportOptions) (InteropImportResult, error) {
	totalNodes := countInteropNodes(doc.Nodes)
	if totalNodes == 0 {
		return InteropImportResult{}, InvalidInput("导入内容中没有可识别的任务节点。")
	}
	if totalNodes > maxInteropNodes {
		return InteropImportResult{}, InvalidInput(fmt.Sprintf("单次导入最多支持 %d 个节点。", maxInteropNodes))
	}
	if opts.ProjectID < 0 || opts.ParentID < 0 {
		return InteropImportResult{}, InvalidInput("项目或上级任务编号无效。")
	}
	if opts.ParentID > 0 && opts.ProjectID == 0 {
		return InteropImportResult{}, InvalidInput("指定 parentId 时必须同时指定 projectId。")
	}

	var result InteropImportResult
	change, err := s.write(ctx, func(tx *sql.Tx) (Change, error) {
		var project Project
		if opts.ProjectID > 0 {
			var archivedInt int
			err := tx.QueryRowContext(ctx, "SELECT id, name, color, archived, version, position FROM projects WHERE id = ?", opts.ProjectID).
				Scan(&project.ID, &project.Name, &project.Color, &archivedInt, &project.Version, &project.Position)
			if errors.Is(err, sql.ErrNoRows) {
				return Change{}, ErrNotFound
			}
			if err != nil {
				return Change{}, err
			}
			project.Archived = archivedInt != 0
			if opts.ParentID > 0 {
				if err := requireProjectTasks(ctx, tx, project.ID, opts.ParentID); err != nil {
					return Change{}, err
				}
			}
		} else {
			existingRows, err := tx.QueryContext(ctx, "SELECT name FROM projects")
			if err != nil {
				return Change{}, err
			}
			used := make(map[string]bool)
			for existingRows.Next() {
				var name string
				if err := existingRows.Scan(&name); err != nil {
					existingRows.Close()
					return Change{}, err
				}
				used[name] = true
			}
			if err := existingRows.Close(); err != nil {
				return Change{}, err
			}
			rawName := opts.ProjectName
			if strings.TrimSpace(rawName) == "" {
				rawName = doc.ProjectName
			}
			name := backupProjectName(sanitizeInteropProjectName(rawName), used)
			project, err = insertProject(ctx, tx, ProjectInput{Name: name, Color: "blue"})
			if err != nil {
				return Change{}, err
			}
		}

		keyToID := make(map[string]int64, totalNodes)
		insertedCount := 0

		var insertLevel func(parentID int64, nodes []*InteropNode) error
		insertLevel = func(parentID int64, nodes []*InteropNode) error {
			if len(nodes) == 0 {
				return nil
			}
			first, gap, sortKeys, _, err := reservePlacement(ctx, tx, project.ID, 0, Placement{ParentID: parentID}, int64(len(nodes)))
			if err != nil {
				return err
			}
			for i, node := range nodes {
				if node == nil {
					continue
				}
				status := node.Status
				if validateStatus(status) != nil {
					status = "todo"
				}
				priority := node.Priority
				if validatePriority(priority) != nil {
					priority = ""
				}
				owner := strings.TrimSpace(node.Owner)
				if utf8.RuneCountInString(owner) > 40 {
					owner = string([]rune(owner)[:40])
				}
				link, err := validateHTTPURL(node.Link)
				if err != nil {
					link = ""
				}
				tags, err := validateTags(node.Tags)
				if err != nil {
					tags = nil
				}
				fields := TaskFields{
					ProjectID: project.ID,
					Status:    status,
					Priority:  priority,
					Owner:     owner,
					Notes:     sanitizeInteropNotes(node.Notes),
					Link:      link,
					Tags:      tags,
				}
				task, err := insertTaskWithSortKey(ctx, tx, s.fts5, sanitizeInteropTitle(node.Title), fields, parentID, first+int64(i)*gap, sortKeys[i])
				if err != nil {
					return err
				}
				insertedCount++
				if node.Key != "" {
					keyToID[node.Key] = task.ID
				}
				if len(node.Children) > 0 {
					if err := insertLevel(task.ID, node.Children); err != nil {
						return err
					}
				}
			}
			return nil
		}

		if err := insertLevel(opts.ParentID, doc.Nodes); err != nil {
			return Change{}, err
		}

		// In-memory adjacency map for O(V+E) cycle checks (eliminates per-edge SQLite CTE).
		prereqAdj := make(map[int64][]int64, len(doc.Edges))
		visited := make(map[int64]int, len(doc.Edges))
		visitGen := 0
		hasBlockingPath := func(start, target int64) bool {
			visitGen++
			stack := []int64{start}
			for len(stack) > 0 {
				u := stack[len(stack)-1]
				stack = stack[:len(stack)-1]
				if u == target {
					return true
				}
				if visited[u] == visitGen {
					continue
				}
				visited[u] = visitGen
				stack = append(stack, prereqAdj[u]...)
			}
			return false
		}

		edgeCount := 0
		seenEdges := make(map[[2]int64]bool, len(doc.Edges))
		insEdge, err := tx.PrepareContext(ctx, "INSERT INTO dependencies(task_id, prerequisite_id, kind) VALUES (?, ?, ?) ON CONFLICT(task_id, prerequisite_id) DO UPDATE SET kind = excluded.kind")
		if err != nil {
			return Change{}, err
		}
		defer insEdge.Close()
		for _, edge := range doc.Edges {
			fromID := keyToID[edge.FromKey]
			toID := keyToID[edge.ToKey]
			if fromID == 0 || toID == 0 || fromID == toID {
				continue
			}
			kind := edge.Kind
			if validateDependencyKind(kind) != nil {
				kind = DepKindBlocks
			}
			pair := [2]int64{toID, fromID}
			if seenEdges[pair] {
				continue
			}
			if isBlockingDependencyKind(kind) {
				if hasBlockingPath(fromID, toID) {
					continue
				}
				prereqAdj[toID] = append(prereqAdj[toID], fromID)
			}
			if _, err := insEdge.ExecContext(ctx, toID, fromID, kind); err != nil {
				return Change{}, err
			}
			seenEdges[pair] = true
			edgeCount++
		}

		result.Project = project
		result.TaskCount = insertedCount
		result.EdgeCount = edgeCount
		return Change{Reload: true}, nil
	})
	if err != nil {
		return InteropImportResult{}, err
	}
	result.Revision = change.Revision
	return result, nil
}
