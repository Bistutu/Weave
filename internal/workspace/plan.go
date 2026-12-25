package workspace

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
)

// PlanInput creates a complete tree in one workspace revision. Keys are local
// to the submitted plan and can refer to items in any order.
type PlanInput struct {
	ProjectID   int64      `json:"projectId,omitempty" jsonschema:"Existing project ID"`
	ProjectName string     `json:"projectName,omitempty" jsonschema:"Name of a new project, instead of projectId"`
	ParentID    int64      `json:"parentId,omitempty" jsonschema:"Existing parent task ID in projectId. Omit for the project root"`
	Inbox       bool       `json:"inbox,omitempty" jsonschema:"Save at the root of the collection project. Omit projectId, projectName and parentId when using this option"`
	RequestID   string     `json:"requestId" jsonschema:"A UUID for this submission. Reuse it with exactly the same input if the reply is lost"`
	Items       []PlanItem `json:"items" jsonschema:"Between 1 and 200 tasks, in the desired sibling order"`
}

type PlanItem struct {
	Key            string     `json:"key" jsonschema:"Unique short key inside this plan"`
	Title          string     `json:"title" jsonschema:"Single-line task title, up to 140 characters"`
	Parent         string     `json:"parent,omitempty" jsonschema:"Key of another item in this plan. Omit for a top-level item"`
	Status         string     `json:"status,omitempty" jsonschema:"todo (default), doing, waiting, review or done"`
	Priority       string     `json:"priority,omitempty" jsonschema:"urgent, high, medium, low or empty"`
	Markers        []string   `json:"markers,omitempty" jsonschema:"Optional emoji markers (up to 8)"`
	Owner          string     `json:"owner,omitempty" jsonschema:"Person or agent responsible for the task"`
	Notes          string     `json:"notes,omitempty" jsonschema:"Notes or concrete acceptance criteria"`
	Link           string     `json:"link,omitempty" jsonschema:"HTTP or HTTPS source link"`
	Links          []TaskLink `json:"links,omitempty" jsonschema:"Optional list of HTTP/HTTPS links with labels (up to 16)"`
	Tags           []string   `json:"tags,omitempty" jsonschema:"Optional tags (up to 16)"`
	DueAt          string     `json:"dueAt,omitempty" jsonschema:"Optional due date/time (RFC3339 or YYYY-MM-DD)"`
	DeferUntil     string     `json:"deferUntil,omitempty" jsonschema:"Optional defer-until date/time (RFC3339 or YYYY-MM-DD)"`
	RecurrenceRule     string                `json:"recurrenceRule,omitempty" jsonschema:"Optional recurrence: daily, weekdays, weekly or monthly"`
	AcceptanceCriteria []AcceptanceCriterion `json:"acceptanceCriteria,omitempty" jsonschema:"Optional acceptance criteria checklist (up to 32 items)"`
	DependsOn          []int64               `json:"dependsOn,omitempty" jsonschema:"IDs of existing prerequisite tasks"`
	DependsOnKeys      []string              `json:"dependsOnKeys,omitempty" jsonschema:"Keys of prerequisite tasks in this submission"`
}

var planKey = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$`)

func (item PlanItem) fields(projectID int64) TaskFields {
	return TaskFields{
		ProjectID: projectID, Status: item.Status, Priority: item.Priority, Markers: item.Markers,
		Owner: item.Owner, Notes: item.Notes, Link: item.Link, Links: item.Links, Tags: item.Tags,
		DueAt: item.DueAt, DeferUntil: item.DeferUntil, RecurrenceRule: item.RecurrenceRule,
		AcceptanceCriteria: item.AcceptanceCriteria, DependsOn: item.DependsOn,
	}
}

func normalizePlan(input *PlanInput) (map[string]int, map[string][]int, []int, error) {
	keys := make(map[string]int, len(input.Items))
	children := make(map[string][]int)
	input.Items = slices.Clone(input.Items)
	for index := range input.Items {
		item := &input.Items[index]
		_, duplicate := keys[item.Key]
		if !planKey.MatchString(item.Key) || duplicate {
			return nil, nil, nil, InvalidInput("任务键不能为空、重复或包含空格。")
		}
		keys[item.Key] = index
		children[item.Parent] = append(children[item.Parent], index)
		title, err := validateTitle(item.Title)
		if err != nil {
			return nil, nil, nil, err
		}
		if item.Status == "" {
			item.Status = "todo"
		}
		fields := item.fields(max(input.ProjectID, 1))
		if err := fields.validate(); err != nil {
			return nil, nil, nil, err
		}
		item.Title, item.Owner, item.Notes, item.Link = title, fields.Owner, fields.Notes, fields.Link
		item.Links, item.Tags = fields.Links, fields.Tags
		item.DueAt, item.DeferUntil, item.RecurrenceRule = fields.DueAt, fields.DeferUntil, fields.RecurrenceRule
		item.AcceptanceCriteria = fields.AcceptanceCriteria
		item.Markers = fields.Markers
		item.DependsOn = slices.Clone(item.DependsOn)
		item.DependsOnKeys = slices.Clone(item.DependsOnKeys)
		slices.Sort(item.DependsOn)
		slices.Sort(item.DependsOnKeys)
		if len(item.DependsOn)+len(item.DependsOnKeys) > 200 {
			return nil, nil, nil, InvalidInput("单项任务最多关联 200 项前置任务。")
		}
	}
	for _, item := range input.Items {
		if _, exists := keys[item.Parent]; item.Parent != "" && !exists {
			return nil, nil, nil, InvalidInput(fmt.Sprintf("任务 %q 的上级键不存在。", item.Key))
		}
		for index, dependency := range item.DependsOnKeys {
			if _, exists := keys[dependency]; !exists || dependency == item.Key ||
				(index > 0 && dependency == item.DependsOnKeys[index-1]) {
				return nil, nil, nil, InvalidInput(fmt.Sprintf("任务 %q 的前置键无效或重复。", item.Key))
			}
		}
	}
	order := append([]int{-1}, children[""]...)
	for index := 1; index < len(order); index++ {
		order = append(order, children[input.Items[order[index]].Key]...)
	}
	if len(order) != len(input.Items)+1 {
		return nil, nil, nil, InvalidInput("计划的上级任务形成了循环。")
	}
	return keys, children, order, nil
}

func (s *Store) CreatePlan(ctx context.Context, input PlanInput) (Change, error) {
	return s.createPlan(ctx, input, 0)
}

func (s *Store) createPlan(ctx context.Context, input PlanInput, scope int64) (Change, error) {
	if !taskOperationUUID.MatchString(input.RequestID) {
		return Change{}, InvalidInput("请为计划提供有效的提交编号。")
	}
	if len(input.Items) < 1 || len(input.Items) > maxCreationTasks {
		return Change{}, InvalidInput("每个计划可创建 1 到 200 项任务。")
	}
	project := ProjectInput{Name: input.ProjectName, Color: "blue"}
	if input.Inbox {
		if input.ProjectID != 0 || input.ProjectName != "" || input.ParentID != 0 {
			return Change{}, InvalidInput("收集箱计划须创建在项目根目录。")
		}
	} else if input.ProjectID == 0 && input.ParentID == 0 {
		if err := project.validate(); err != nil {
			return Change{}, err
		}
		input.ProjectName = project.Name
	} else if input.ProjectID < 1 || input.ProjectName != "" || input.ParentID < 0 {
		return Change{}, InvalidInput("请选择已有项目，或填写新项目名称。")
	}
	keys, children, order, err := normalizePlan(&input)
	if err != nil {
		return Change{}, err
	}
	body, err := json.Marshal(input)
	if err != nil {
		return Change{}, err
	}
	fingerprint := sha256.Sum256(body)
	return s.write(ctx, func(tx *sql.Tx) (Change, error) {
		existing, err := replayCreation(ctx, tx, input.RequestID, fingerprint[:])
		if err != nil || existing.Replayed {
			return existing, err
		}
		change := Change{Tasks: make([]Task, len(input.Items))}
		projectID := input.ProjectID
		if scope != 0 && input.ParentID != 0 {
			if err := requireProjectTasks(ctx, tx, scope, input.ParentID); err != nil {
				return Change{}, err
			}
		}
		if projectID == 0 {
			var target Project
			fresh := true
			if input.Inbox {
				target, fresh, err = inboxProject(ctx, tx)
			} else {
				target, err = insertProject(ctx, tx, project)
			}
			if err != nil {
				return Change{}, err
			}
			projectID = target.ID
			if fresh {
				change.Projects = []Project{target}
			}
		}
		// Numeric IDs must identify tasks that predate the plan.
		for _, item := range input.Items {
			if len(item.DependsOn) != 0 {
				if scope != 0 {
					if err := requireProjectTasks(ctx, tx, scope, item.DependsOn...); err != nil {
						return Change{}, err
					}
				}
				if err := validateReferences(ctx, tx, 0, item.fields(projectID)); err != nil {
					return Change{}, err
				}
			}
		}
		now := nowUTC()
		inserter := newBatchTaskInserter(tx, s.fts5)
		defer inserter.close()
		for _, index := range order {
			key, parentID := "", input.ParentID
			if index >= 0 {
				key, parentID = input.Items[index].Key, change.Tasks[index].ID
			}
			siblings := children[key]
			if len(siblings) == 0 {
				continue
			}
			first, gap, sortKeys, _, err := reservePlacement(ctx, tx, projectID, 0, Placement{ParentID: parentID}, int64(len(siblings)))
			if err != nil {
				return Change{}, err
			}
			for offset, sibling := range siblings {
				item := input.Items[sibling]
				fields := item.fields(projectID)
				completedAt := ""
				if fields.Status == "done" {
					completedAt = now
				}
				task, err := inserter.insert(ctx, item.Title, fields, parentID, first+int64(offset)*gap, sortKeys[offset], now, now, completedAt)
				if err != nil {
					return Change{}, err
				}
				change.Tasks[sibling] = task
			}
		}
		if err := inserter.flush(ctx); err != nil {
			return Change{}, err
		}
		if err := validatePlanKeyCycles(input.Items, keys); err != nil {
			return Change{}, err
		}
		var planEdges []typedDepEdge
		for index, item := range input.Items {
			if len(item.DependsOnKeys) == 0 {
				continue
			}
			task := &change.Tasks[index]
			added := make([]int64, 0, len(item.DependsOnKeys))
			for _, key := range item.DependsOnKeys {
				depID := change.Tasks[keys[key]].ID
				added = append(added, depID)
				planEdges = append(planEdges, typedDepEdge{taskID: task.ID, prerequisiteID: depID, kind: DepKindBlocks})
			}
			task.DependsOn = append(task.DependsOn, added...)
			slices.Sort(task.DependsOn)
		}
		if len(planEdges) > 0 {
			if err := batchInsertTypedEdgesTx(ctx, tx, planEdges); err != nil {
				return Change{}, err
			}
		}
		return change, saveCreationReceipt(ctx, tx, input.RequestID, fingerprint[:], change.Tasks)
	})
}

func validatePlanKeyCycles(items []PlanItem, keys map[string]int) error {
	// Plan items only depend on preexisting DB tasks (no outgoing edges into the plan)
	// or other plan items via DependsOnKeys, so plan-internal acyclicity is pure in-memory O(V+E).
	indeg := make([]int, len(items))
	adj := make([][]int, len(items))
	for i, item := range items {
		for _, depKey := range item.DependsOnKeys {
			j := keys[depKey]
			adj[j] = append(adj[j], i)
			indeg[i]++
		}
	}
	queue := make([]int, 0, len(items))
	for i, d := range indeg {
		if d == 0 {
			queue = append(queue, i)
		}
	}
	visited := 0
	for len(queue) > 0 {
		u := queue[0]
		queue = queue[1:]
		visited++
		for _, v := range adj[u] {
			indeg[v]--
			if indeg[v] == 0 {
				queue = append(queue, v)
			}
		}
	}
	if visited != len(items) {
		return InvalidInput("这项依赖会形成循环，请选择其他前置任务。")
	}
	return nil
}
