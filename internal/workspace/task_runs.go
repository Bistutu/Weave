package workspace

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	defaultLeaseTTLSeconds = 900
	minLeaseTTLSeconds     = 1
	maxLeaseTTLSeconds     = 86400
	maxRunTextRunes        = 4000
	maxRunShortRunes       = 160
	defaultAgentRunLimit   = 50
	maxAgentRunLimit       = 200
)

const (
	RunRunning  = "running"
	RunReview   = "review"
	RunApproved = "approved"
	RunRejected = "rejected"
	RunFailed   = "failed"
)

var (
	// ErrLeaseOwnershipMismatch is returned when a caller omits or passes a different
	// sessionId for a run lease locked to a specific session.
	ErrLeaseOwnershipMismatch = errors.New("当前会话与该运行租约的持有会话不匹配。")
	// ErrInvalidRunState is returned when a lease operation targets a run that is not running.
	ErrInvalidRunState = errors.New("该运行记录当前状态不支持此操作。")
)

const (
	depKindCodeBlocks         = 0
	depKindCodeWaitsFor       = 1
	depKindCodeDiscoveredFrom = 2
)

var depKindByCode = [...]string{
	depKindCodeBlocks:         DepKindBlocks,
	depKindCodeWaitsFor:       DepKindWaitsFor,
	depKindCodeDiscoveredFrom: DepKindDiscoveredFrom,
}

type taskEdgeCollector struct {
	all map[int][]DependencyEdge
}

func (c *taskEdgeCollector) add(index int, task *Task, prerequisiteID int64, kind string) {
	switch kind {
	case "", DepKindBlocks:
		c.addCode(index, task, prerequisiteID, depKindCodeBlocks)
	case DepKindWaitsFor:
		c.addCode(index, task, prerequisiteID, depKindCodeWaitsFor)
	case DepKindDiscoveredFrom:
		c.addCode(index, task, prerequisiteID, depKindCodeDiscoveredFrom)
	default:
		if isBlockingDependencyKind(kind) {
			task.DependsOn = append(task.DependsOn, prerequisiteID)
		}
		c.ensureAll(index, task, prerequisiteID, kind)
	}
}

func (c *taskEdgeCollector) addCode(index int, task *Task, prerequisiteID int64, kindCode int) {
	if kindCode == depKindCodeBlocks {
		task.DependsOn = append(task.DependsOn, prerequisiteID)
		if c.all != nil {
			if edges, tracked := c.all[index]; tracked {
				c.all[index] = append(edges, DependencyEdge{PrerequisiteID: prerequisiteID, Kind: DepKindBlocks})
			}
		}
		return
	}
	kind := DepKindBlocks
	if kindCode >= 0 && kindCode < len(depKindByCode) {
		kind = depKindByCode[kindCode]
	}
	c.ensureAll(index, task, prerequisiteID, kind)
	if kindCode == depKindCodeWaitsFor {
		task.DependsOn = append(task.DependsOn, prerequisiteID)
	}
}

func (c *taskEdgeCollector) ensureAll(index int, task *Task, prerequisiteID int64, kind string) {
	if c.all == nil {
		c.all = make(map[int][]DependencyEdge)
	}
	edges, tracked := c.all[index]
	if !tracked {
		edges = make([]DependencyEdge, len(task.DependsOn), len(task.DependsOn)+1)
		for i, depID := range task.DependsOn {
			edges[i] = DependencyEdge{PrerequisiteID: depID, Kind: DepKindBlocks}
		}
	}
	c.all[index] = append(edges, DependencyEdge{PrerequisiteID: prerequisiteID, Kind: kind})
}

func (c *taskEdgeCollector) finalize(tasks []Task) {
	for index, edges := range c.all {
		tasks[index].DependencyEdges = edges
	}
}

func fillSnapshotActiveRuns(ctx context.Context, tx *sql.Tx, tasks []Task, byID map[int64]int, now string) error {
	return fillSnapshotActiveRunsForProject(ctx, tx, 0, tasks, byID, now)
}

func fillSnapshotActiveRunsForProject(ctx context.Context, tx *sql.Tx, projectID int64, tasks []Task, byID map[int64]int, now string) error {
	if len(tasks) == 0 {
		return nil
	}
	var rows *sql.Rows
	var err error
	if projectID != 0 {
		rows, err = tx.QueryContext(ctx, `SELECT r.id, r.task_id, r.agent_name, r.status, r.branch, r.lease_expires_at
			FROM task_runs AS r
			JOIN tasks AS t ON t.id = r.task_id
			WHERE t.project_id = ?
			  AND r.status IN ('review', 'running')
			  AND (r.status = 'review' OR (r.status = 'running' AND (r.lease_expires_at = '' OR r.lease_expires_at > ?)))
			ORDER BY r.id DESC`, projectID, now)
	} else {
		rows, err = tx.QueryContext(ctx, `SELECT id, task_id, agent_name, status, branch, lease_expires_at
			FROM task_runs
			WHERE status IN ('review', 'running')
			  AND (status = 'review' OR (status = 'running' AND (lease_expires_at = '' OR lease_expires_at > ?)))
			ORDER BY id DESC`, now)
	}
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var run ActiveRunSummary
		var taskID int64
		if err := rows.Scan(&run.ID, &taskID, &run.AgentName, &run.Status, &run.Branch, &run.LeaseExpiresAt); err != nil {
			return err
		}
		idx, ok := byID[taskID]
		if !ok || tasks[idx].ActiveRun != nil {
			continue
		}
		summary := run
		tasks[idx].ActiveRun = &summary
	}
	return rows.Err()
}

func readProjectDependencies(ctx context.Context, tx *sql.Tx, projectID int64, tasks []Task, byID map[int64]int) error {
	if len(tasks) == 0 {
		return nil
	}
	rows, err := tx.QueryContext(ctx, `SELECT d.task_id, d.prerequisite_id,
		CASE d.kind WHEN 'blocks' THEN 0 WHEN 'waits_for' THEN 1 WHEN 'discovered_from' THEN 2 ELSE 0 END
		FROM dependencies AS d
		JOIN tasks AS t ON t.id = d.task_id
		WHERE t.project_id = ?
		ORDER BY d.task_id, d.prerequisite_id`, projectID)
	if err != nil {
		return err
	}
	defer rows.Close()
	var collector taskEdgeCollector
	var lastTo int64
	lastIdx := -1
	for rows.Next() {
		var to, from int64
		var kindCode int
		if err := rows.Scan(&to, &from, &kindCode); err != nil {
			return err
		}
		var index int
		if to == lastTo && lastIdx >= 0 {
			index = lastIdx
		} else {
			var ok bool
			index, ok = byID[to]
			if !ok {
				continue
			}
			lastTo = to
			lastIdx = index
		}
		collector.addCode(index, &tasks[index], from, kindCode)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	collector.finalize(tasks)
	return nil
}

func readDependenciesForTasks(ctx context.Context, tx *sql.Tx, tasks []Task, byID map[int64]int, allowedProjects []int64) error {
	if len(tasks) == 0 {
		return nil
	}
	var projFilter string
	var projArgs []any
	if len(allowedProjects) > 0 {
		projFilter, projArgs = sqlProjectFilter("pre.project_id", allowedProjects)
	}
	var collector taskEdgeCollector
	for start := 0; start < len(tasks); start += depQueryChunkSize {
		end := min(start+depQueryChunkSize, len(tasks))
		chunk := tasks[start:end]
		args := make([]any, 0, len(chunk)+len(projArgs))
		for _, t := range chunk {
			args = append(args, t.ID)
		}
		placeholders := strings.TrimSuffix(strings.Repeat("?,", len(chunk)), ",")
		var q string
		if len(allowedProjects) > 0 {
			args = append(args, projArgs...)
			q = `SELECT d.task_id, d.prerequisite_id,
				CASE d.kind WHEN 'blocks' THEN 0 WHEN 'waits_for' THEN 1 WHEN 'discovered_from' THEN 2 ELSE 0 END
				FROM dependencies AS d
				JOIN tasks AS pre ON pre.id = d.prerequisite_id
				WHERE d.task_id IN (` + placeholders + `) AND ` + projFilter + `
				ORDER BY d.task_id, d.prerequisite_id`
		} else {
			q = `SELECT task_id, prerequisite_id,
				CASE kind WHEN 'blocks' THEN 0 WHEN 'waits_for' THEN 1 WHEN 'discovered_from' THEN 2 ELSE 0 END
				FROM dependencies
				WHERE task_id IN (` + placeholders + `)
				ORDER BY task_id, prerequisite_id`
		}
		rows, err := tx.QueryContext(ctx, q, args...)
		if err != nil {
			return err
		}
		for rows.Next() {
			var to, from int64
			var kindCode int
			if err := rows.Scan(&to, &from, &kindCode); err != nil {
				rows.Close()
				return err
			}
			if idx, ok := byID[to]; ok {
				collector.addCode(idx, &tasks[idx], from, kindCode)
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()
	}
	collector.finalize(tasks)
	return nil
}

func readTaskActiveRun(ctx context.Context, tx *sql.Tx, taskID int64, now string) (*ActiveRunSummary, error) {
	var run ActiveRunSummary
	err := tx.QueryRowContext(ctx, `SELECT id, agent_name, status, branch, lease_expires_at
		FROM task_runs
		WHERE task_id = ? AND (status = 'review' OR (status = 'running' AND (lease_expires_at = '' OR lease_expires_at > ?)))
		ORDER BY id DESC LIMIT 1`, taskID, now).
		Scan(&run.ID, &run.AgentName, &run.Status, &run.Branch, &run.LeaseExpiresAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &run, nil
}

func scanTaskRun(row scanner) (TaskRun, error) {
	var run TaskRun
	var rawArtifacts string
	if err := row.Scan(&run.ID, &run.TaskID, &run.AgentName, &run.SessionID, &run.Status,
		&run.Branch, &run.CommitSHA, &run.DiffSummary, &run.TestSummary, &rawArtifacts,
		&run.ReviewNote, &run.LeaseExpiresAt, &run.HeartbeatAt, &run.StartedAt, &run.FinishedAt); err != nil {
		return TaskRun{}, err
	}
	run.ArtifactLinks = decodeTaskLinks(rawArtifacts)
	return run, nil
}

func readTaskRunByID(ctx context.Context, tx *sql.Tx, runID int64) (TaskRun, error) {
	row := tx.QueryRowContext(ctx, `SELECT id, task_id, agent_name, session_id, status,
		branch, commit_sha, diff_summary, test_summary, artifact_links,
		review_note, lease_expires_at, heartbeat_at, started_at, finished_at
		FROM task_runs WHERE id = ?`, runID)
	run, err := scanTaskRun(row)
	if errors.Is(err, sql.ErrNoRows) {
		return TaskRun{}, ErrNotFound
	}
	return run, err
}

func readBackupTaskRuns(ctx context.Context, source *sql.DB, tasks []Task) ([]TaskRun, error) {
	var hasTable bool
	if err := source.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'task_runs')`).Scan(&hasTable); err != nil {
		return nil, badBackup(ctx)
	}
	if !hasTable {
		return nil, nil
	}
	validTask := make(map[int64]bool, len(tasks))
	for _, t := range tasks {
		validTask[t.ID] = true
	}
	rows, err := source.QueryContext(ctx, `SELECT id, task_id, agent_name, session_id, status,
		branch, commit_sha, diff_summary, test_summary, artifact_links,
		review_note, lease_expires_at, heartbeat_at, started_at, finished_at
		FROM task_runs ORDER BY id`)
	if err != nil {
		return nil, badBackup(ctx)
	}
	defer rows.Close()
	var runs []TaskRun
	for rows.Next() {
		run, err := scanTaskRun(rows)
		if err != nil {
			return nil, badBackup(ctx)
		}
		if !validTask[run.TaskID] || validateRunStatus(run.Status) != nil {
			return nil, InvalidInput("备份内的运行记录不完整，无法导入。")
		}
		runs = append(runs, run)
	}
	if err := rows.Err(); err != nil {
		return nil, badBackup(ctx)
	}
	return runs, nil
}

func insertBackupTaskRuns(ctx context.Context, tx *sql.Tx, runs []TaskRun, idMap map[int64]int64) error {
	if len(runs) == 0 {
		return nil
	}
	stmt, err := tx.PrepareContext(ctx, `INSERT INTO task_runs (
		task_id, agent_name, session_id, status, branch, commit_sha, diff_summary, test_summary,
		artifact_links, review_note, lease_expires_at, heartbeat_at, started_at, finished_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	for _, run := range runs {
		newTaskID := idMap[run.TaskID]
		if newTaskID == 0 {
			continue
		}
		if _, err := stmt.ExecContext(ctx,
			newTaskID, run.AgentName, run.SessionID, run.Status, run.Branch, run.CommitSHA,
			run.DiffSummary, run.TestSummary, encodeTaskLinks(run.ArtifactLinks), run.ReviewNote,
			run.LeaseExpiresAt, run.HeartbeatAt, run.StartedAt, run.FinishedAt); err != nil {
			return err
		}
	}
	return nil
}

// ProjectSnapshot returns a consistent snapshot scoped to a single project.
func (s *Store) ProjectSnapshot(ctx context.Context, projectID int64, detail bool, knownRevisions ...int64) (ProjectSnapshot, bool, error) {
	data := ProjectSnapshot{Format: 2, Projects: []Project{}, Tasks: []Task{}}
	if projectID < 1 {
		return data, false, ErrNotFound
	}
	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return data, false, err
	}
	defer tx.Rollback()
	if err := tx.QueryRowContext(ctx, "SELECT revision FROM workspace_meta").Scan(&data.Revision); err != nil {
		return data, false, err
	}
	for _, known := range knownRevisions {
		if data.Revision == known {
			return data, false, tx.Commit()
		}
	}
	var project Project
	var archivedInt int
	err = tx.QueryRowContext(ctx, "SELECT id, name, color, archived, version, position FROM projects WHERE id = ?", projectID).
		Scan(&project.ID, &project.Name, &project.Color, &archivedInt, &project.Version, &project.Position)
	if errors.Is(err, sql.ErrNoRows) {
		return data, false, ErrNotFound
	}
	if err != nil {
		return data, false, err
	}
	project.Archived = archivedInt != 0
	data.Project = project
	data.Projects = []Project{project}

	var taskCount int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM tasks WHERE project_id = ?", projectID).Scan(&taskCount); err != nil {
		return data, false, err
	}
	data.Tasks = make([]Task, 0, taskCount)
	byID := make(map[int64]int, taskCount)

	if taskCount > 0 {
		columns := taskSummaryColumns
		from := "tasks AS t"
		if detail {
			columns = taskDetailColumns
			from = taskDetailJoin
		}
		rows, err := tx.QueryContext(ctx, "SELECT "+columns+" FROM "+from+" WHERE t.project_id = ? ORDER BY t.id", projectID)
		if err != nil {
			return data, false, err
		}
		for rows.Next() {
			var t Task
			if err := scanTaskV14(rows, &t, detail); err != nil {
				rows.Close()
				return data, false, err
			}
			byID[t.ID] = len(data.Tasks)
			data.Tasks = append(data.Tasks, t)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return data, false, err
		}
		rows.Close()
		if err := readProjectDependencies(ctx, tx, projectID, data.Tasks, byID); err != nil {
			return data, false, err
		}
		if err := fillSnapshotActiveRunsForProject(ctx, tx, projectID, data.Tasks, byID, nowUTC()); err != nil {
			return data, false, err
		}
	}
	views, err := readSavedViews(ctx, tx)
	if err != nil {
		return data, false, err
	}
	for _, v := range views {
		if v.ProjectID == 0 || v.ProjectID == projectID {
			data.SavedViews = append(data.SavedViews, v)
		}
	}
	return data, true, tx.Commit()
}

// TaskRuns returns the execution run history for a single task, newest first.
func (s *Store) TaskRuns(ctx context.Context, taskID int64) ([]TaskRun, error) {
	if taskID < 1 {
		return nil, ErrNotFound
	}
	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var exists bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM tasks WHERE id = ?)", taskID).Scan(&exists); err != nil {
		return nil, err
	}
	if !exists {
		return nil, ErrNotFound
	}
	rows, err := tx.QueryContext(ctx, `SELECT id, task_id, agent_name, session_id, status,
		branch, commit_sha, diff_summary, test_summary, artifact_links,
		review_note, lease_expires_at, heartbeat_at, started_at, finished_at
		FROM task_runs WHERE task_id = ? ORDER BY id DESC LIMIT 100`, taskID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	now := nowUTC()
	runs := []TaskRun{}
	for rows.Next() {
		run, err := scanTaskRun(rows)
		if err != nil {
			return nil, err
		}
		if run.Status == "running" && run.LeaseExpiresAt != "" && run.LeaseExpiresAt <= now {
			run.Status = "failed"
			if run.ReviewNote == "" {
				run.ReviewNote = "lease expired"
			}
		}
		runs = append(runs, run)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return runs, tx.Commit()
}

// --- Multi-project Agent helpers & MCP v2 operations ---

func projectInScope(allowed []int64, projectID int64) bool {
	if len(allowed) == 0 {
		return false
	}
	return slices.Contains(allowed, projectID)
}

func requireAllowedProjects(ctx context.Context, tx *sql.Tx, allowed []int64, taskIDs ...int64) error {
	if len(taskIDs) == 0 {
		return nil
	}
	if len(allowed) == 0 {
		return ErrNotFound
	}
	taskPlaceholders := strings.TrimSuffix(strings.Repeat("?,", len(taskIDs)), ",")
	projPlaceholders := strings.TrimSuffix(strings.Repeat("?,", len(allowed)), ",")
	args := make([]any, 0, len(taskIDs)+len(allowed))
	for _, id := range taskIDs {
		args = append(args, id)
	}
	for _, pid := range allowed {
		args = append(args, pid)
	}
	var count int
	q := "SELECT count(*) FROM tasks WHERE id IN (" + taskPlaceholders + ") AND project_id IN (" + projPlaceholders + ")"
	if err := tx.QueryRowContext(ctx, q, args...).Scan(&count); err != nil {
		return err
	}
	// Deduplicate taskIDs for expected count.
	unique := make(map[int64]bool, len(taskIDs))
	for _, id := range taskIDs {
		unique[id] = true
	}
	if count != len(unique) {
		return ErrNotFound
	}
	return nil
}

func (s *Store) AgentProjects(ctx context.Context, allowed []int64) (AgentProjectList, error) {
	if len(allowed) == 0 {
		return AgentProjectList{Projects: []Project{}}, nil
	}
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(allowed)), ",")
	args := make([]any, len(allowed))
	for i, id := range allowed {
		args[i] = id
	}
	rows, err := s.reader().QueryContext(ctx,
		"SELECT id, name, color, archived, version, position FROM projects WHERE id IN ("+placeholders+") ORDER BY position, id",
		args...)
	if err != nil {
		return AgentProjectList{}, err
	}
	defer rows.Close()
	projects := []Project{}
	for rows.Next() {
		var p Project
		var archivedInt int
		if err := rows.Scan(&p.ID, &p.Name, &p.Color, &archivedInt, &p.Version, &p.Position); err != nil {
			return AgentProjectList{}, err
		}
		p.Archived = archivedInt != 0
		projects = append(projects, p)
	}
	if err := rows.Err(); err != nil {
		return AgentProjectList{}, err
	}
	if len(projects) == 0 {
		return AgentProjectList{}, ErrNotFound
	}
	return AgentProjectList{Projects: projects}, nil
}

func (s *Store) FilterExistingProjects(ctx context.Context, ids []int64) ([]int64, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	rows, err := s.reader().QueryContext(ctx,
		"SELECT id FROM projects WHERE id IN ("+placeholders+") ORDER BY position, id", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	existing := []int64{}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		existing = append(existing, id)
	}
	return existing, rows.Err()
}

type AgentSearchQuery struct {
	ProjectID int64  `json:"projectId,omitempty"`
	Query     string `json:"query,omitempty"`
	Status    string `json:"status,omitempty"`
	Priority  string `json:"priority,omitempty"`
	Tag       string `json:"tag,omitempty"`
	Blocked   *bool  `json:"blocked,omitempty"`
	Ready     *bool  `json:"ready,omitempty"`
	Leaf      *bool  `json:"leaf,omitempty"`
	AfterID   int64  `json:"afterId,omitempty"`
	Limit     int    `json:"limit,omitempty"`
}

func (s *Store) AgentSearchTasks(ctx context.Context, allowed []int64, q AgentSearchQuery) (AgentTaskPage, error) {
	if len(allowed) == 0 {
		return AgentTaskPage{}, ErrNotFound
	}
	if q.ProjectID != 0 && !projectInScope(allowed, q.ProjectID) {
		return AgentTaskPage{}, ErrNotFound
	}
	if q.AfterID < 0 || q.Limit < 1 || q.Limit > 200 {
		return AgentTaskPage{}, InvalidInput("项目、翻页位置或数量无效，每页可读取 1 到 200 项。")
	}
	if q.Status != "" {
		if err := validateStatus(q.Status); err != nil {
			return AgentTaskPage{}, err
		}
	}
	if q.Priority != "" {
		if err := validatePriority(q.Priority); err != nil {
			return AgentTaskPage{}, err
		}
	}
	terms, _, err := parseSearchTerms(q.Query)
	if err != nil {
		return AgentTaskPage{}, err
	}

	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return AgentTaskPage{}, err
	}
	defer tx.Rollback()

	if q.ProjectID != 0 {
		var found bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?)", q.ProjectID).Scan(&found); err != nil {
			return AgentTaskPage{}, err
		}
		if !found {
			return AgentTaskPage{}, ErrNotFound
		}
	}

	now := time.Now().UTC()
	nowSec := now.Format(time.RFC3339)
	nowUpperMargin := sqlMarginUpper(now)
	nowLowerMargin := sqlMarginLower(now)
	normTag := normalizeSearchText(strings.TrimSpace(q.Tag))
	needsBody := len(terms) > 0

	var clauses []string
	var args []any
	if q.ProjectID != 0 {
		clauses = append(clauses, "t.project_id = ?")
		args = append(args, q.ProjectID)
	} else {
		pf, pa := sqlProjectFilter("t.project_id", allowed)
		clauses = append(clauses, pf)
		args = append(args, pa...)
	}
	if q.AfterID > 0 {
		clauses = append(clauses, "t.id > ?")
		args = append(args, q.AfterID)
	}
	if q.Status != "" {
		clauses = append(clauses, "t.status = ?")
		args = append(args, q.Status)
	}
	if q.Priority != "" {
		clauses = append(clauses, "t.priority = ?")
		args = append(args, q.Priority)
	}
	if normTag != "" {
		appendTagSQLPrefilter(&clauses, &args, normTag)
	}
	if q.Leaf != nil {
		if *q.Leaf {
			clauses = append(clauses, "NOT "+sqlTaskHasChildExpr)
		} else {
			clauses = append(clauses, sqlTaskHasChildExpr)
		}
	}
	if q.Blocked != nil {
		if *q.Blocked {
			clauses = append(clauses, sqlTaskBlockedExpr)
		} else {
			clauses = append(clauses, "NOT "+sqlTaskBlockedExpr)
		}
	}
	if q.Ready != nil {
		if *q.Ready {
			clauses = append(clauses, "t.status != 'done'")
			clauses = append(clauses, "(t.defer_until = '' OR t.defer_until <= ?)")
			args = append(args, nowUpperMargin)
			if q.Blocked == nil {
				clauses = append(clauses, "NOT "+sqlTaskBlockedExpr)
			}
		} else {
			clauses = append(clauses, "(t.status = 'done' OR (t.defer_until != '' AND t.defer_until > ?) OR "+sqlTaskBlockedExpr+")")
			args = append(args, nowLowerMargin)
		}
	}
	if len(terms) > 0 {
		maxID := int64(0)
		for _, term := range terms {
			if term.idPrefix != "" {
				_ = tx.QueryRowContext(ctx, "SELECT COALESCE(MAX(id), 0) FROM tasks").Scan(&maxID)
				break
			}
		}
		appendSearchSQLFilter(&clauses, &args, terms, s.fts5, maxID)
	}

	cols := taskSummaryColumns
	from := "tasks AS t"
	if needsBody {
		cols = taskDetailColumns
		from = taskDetailJoin
	}
	sqlQ := "SELECT " + cols + " FROM " + from + " WHERE " + strings.Join(clauses, " AND ") + " ORDER BY t.id"
	needGoFilter := len(terms) > 0 || normTag != "" || q.Ready != nil
	if !needGoFilter {
		sqlQ += " LIMIT ?"
		args = append(args, q.Limit+1)
	}

	rows, err := tx.QueryContext(ctx, sqlQ, args...)
	if err != nil {
		return AgentTaskPage{}, err
	}

	results := make([]Task, 0, q.Limit)
	hasMore := false
	for rows.Next() {
		var t Task
		if needsBody {
			raw, err := scanTaskV14Raw(rows, &t, true)
			if err != nil {
				rows.Close()
				return AgentTaskPage{}, err
			}
			rawTags := raw.tags
			if rawTags == "" {
				rawTags = "[]"
			}
			rawLinks := raw.links
			if rawLinks == "" {
				rawLinks = "[]"
			}
			matched, _, _ := matchTaskFields(t.ID, t.Title, raw.notes, t.Owner, raw.markers, rawTags, raw.link, rawLinks, terms)
			if !matched {
				continue
			}
			if raw.markers != "" {
				t.Markers = decodeMarkers(raw.markers)
			}
			if raw.tags != "" {
				t.Tags = decodeTags(raw.tags)
			}
		} else if err := scanTaskV14(rows, &t, false); err != nil {
			rows.Close()
			return AgentTaskPage{}, err
		}

		if normTag != "" {
			hasTag := false
			for _, tag := range t.Tags {
				if normalizeSearchText(tag) == normTag {
					hasTag = true
					break
				}
			}
			if !hasTag {
				continue
			}
		}
		if q.Ready != nil {
			if *q.Ready {
				if tsAfter(t.DeferUntil, now, nowSec) {
					continue
				}
			} else if t.Status != "done" && t.DeferUntil != "" && !tsAfter(t.DeferUntil, now, nowSec) {
				// defer_until within the ±15h SQL safety margin was not actually deferred; verify blocked.
				var blk bool
				if err := tx.QueryRowContext(ctx, `SELECT EXISTS(
					SELECT 1 FROM dependencies AS d JOIN tasks AS pre ON pre.id = d.prerequisite_id
					WHERE d.task_id = ? AND d.kind IN ('blocks','waits_for','') AND pre.status != 'done'
				)`, t.ID).Scan(&blk); err != nil {
					rows.Close()
					return AgentTaskPage{}, err
				}
				if !blk {
					continue
				}
			}
		}
		if len(results) == q.Limit {
			hasMore = true
			break
		}
		results = append(results, t)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return AgentTaskPage{}, err
	}
	rows.Close()

	if len(results) > 0 {
		byID := make(map[int64]int, len(results))
		for i := range results {
			byID[results[i].ID] = i
		}
		if err := readDependenciesForTasks(ctx, tx, results, byID, allowed); err != nil {
			return AgentTaskPage{}, err
		}
		if err := fillSnapshotActiveRuns(ctx, tx, results, byID, nowSec); err != nil {
			return AgentTaskPage{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return AgentTaskPage{}, err
	}
	page := AgentTaskPage{Tasks: results}
	if hasMore && len(results) > 0 {
		page.NextAfter = results[len(results)-1].ID
	}
	return page, nil
}

type ReadyLeaf struct {
	Task        Task   `json:"task"`
	ParentDoing bool   `json:"parentDoing,omitempty"`
	ProjectName string `json:"projectName,omitempty"`
}

type ReadyLeavesResult struct {
	Leaves []ReadyLeaf `json:"leaves"`
	Total  int         `json:"total"`
}

// ReadyLeaves returns unblocked, non-deferred, unleased executable leaf tasks,
// prioritizing leaves whose parent is currently in 'doing'.
func (s *Store) ReadyLeaves(ctx context.Context, allowed []int64, projectID int64, limit int, now time.Time) (ReadyLeavesResult, error) {
	if len(allowed) == 0 {
		return ReadyLeavesResult{}, ErrNotFound
	}
	if projectID != 0 && !projectInScope(allowed, projectID) {
		return ReadyLeavesResult{}, ErrNotFound
	}
	if limit == 0 {
		limit = 20
	}
	if limit < 1 || limit > 100 {
		return ReadyLeavesResult{}, InvalidInput("就绪任务查询数量须在 1 到 100 之间。")
	}
	if now.IsZero() {
		now = time.Now().UTC()
	} else {
		now = now.UTC()
	}
	nowSec := now.Format(time.RFC3339)
	nowUpperMargin := sqlMarginUpper(now)

	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return ReadyLeavesResult{}, err
	}
	defer tx.Rollback()

	allowedFilter, allowedArgs := sqlProjectFilter("id", allowed)
	pRows, err := tx.QueryContext(ctx, "SELECT id, name, archived FROM projects WHERE "+allowedFilter+" ORDER BY position, id", allowedArgs...)
	if err != nil {
		return ReadyLeavesResult{}, err
	}
	projectNames := make(map[int64]string, len(allowed))
	scopedProjects := make([]int64, 0, len(allowed))
	foundAny := false
	foundTarget := projectID == 0
	for pRows.Next() {
		var pid int64
		var name string
		var archivedInt int
		if err := pRows.Scan(&pid, &name, &archivedInt); err != nil {
			pRows.Close()
			return ReadyLeavesResult{}, err
		}
		foundAny = true
		if pid == projectID {
			foundTarget = true
		}
		if archivedInt == 0 || pid == projectID {
			projectNames[pid] = name
			if projectID == 0 || pid == projectID {
				scopedProjects = append(scopedProjects, pid)
			}
		}
	}
	if err := pRows.Err(); err != nil {
		pRows.Close()
		return ReadyLeavesResult{}, err
	}
	pRows.Close()
	if !foundAny || !foundTarget {
		return ReadyLeavesResult{}, ErrNotFound
	}
	if len(scopedProjects) == 0 {
		return ReadyLeavesResult{Leaves: []ReadyLeaf{}, Total: 0}, tx.Commit()
	}

	// Dependencies are visible across non-archived allowed projects (plus explicit projectID).
	visibleDepProjects := make([]int64, 0, len(projectNames))
	for pid := range projectNames {
		visibleDepProjects = append(visibleDepProjects, pid)
	}

	projFilter, projArgs := sqlProjectFilter("t.project_id", scopedProjects)
	args := make([]any, 0, len(projArgs)+3)
	args = append(args, nowSec)
	args = append(args, projArgs...)
	args = append(args, nowUpperMargin, nowSec)

	// Rank and count all ready leaves scanning only (id, parentDoing, boundary/non-canonical defer_until),
	// then hydrate full Task structs ONLY for the top `limit` winners.
	rankQ := `SELECT t.id, COALESCE(parent.status = 'doing', 0),
		CASE WHEN t.defer_until != '' AND (t.defer_until > ? OR length(t.defer_until) != 20) THEN t.defer_until ELSE '' END
		FROM tasks AS t
		LEFT JOIN tasks AS parent ON parent.id = t.parent_id
		WHERE ` + projFilter + `
		  AND t.status IN ('todo', 'doing')
		  AND (t.defer_until = '' OR t.defer_until <= ?)
		  AND NOT ` + sqlTaskHasChildExpr + `
		  AND NOT ` + sqlTaskBlockedExpr + `
		  AND COALESCE((
		    SELECT r.status FROM task_runs AS r
		    WHERE r.task_id = t.id
		      AND r.status IN ('review', 'running')
		      AND (r.status = 'review' OR (r.status = 'running' AND (r.lease_expires_at = '' OR r.lease_expires_at > ?)))
		    ORDER BY r.id DESC LIMIT 1
		  ), '') != 'running'
		ORDER BY
		  COALESCE(parent.status = 'doing', 0) DESC,
		  (t.status = 'doing') DESC,
		  CASE t.priority WHEN 'urgent' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 WHEN 'low' THEN 1 ELSE 0 END DESC,
		  (t.due_at = '') ASC,
		  t.due_at ASC,
		  t.id ASC`

	rows, err := tx.QueryContext(ctx, rankQ, args...)
	if err != nil {
		return ReadyLeavesResult{}, err
	}
	type rankedID struct {
		id          int64
		parentDoing bool
	}
	winners := make([]rankedID, 0, limit)
	total := 0
	for rows.Next() {
		var id int64
		var parentDoingInt int
		var deferCheck string
		if err := rows.Scan(&id, &parentDoingInt, &deferCheck); err != nil {
			rows.Close()
			return ReadyLeavesResult{}, err
		}
		if deferCheck != "" && tsAfter(deferCheck, now, nowSec) {
			continue
		}
		total++
		if len(winners) < limit {
			winners = append(winners, rankedID{id: id, parentDoing: parentDoingInt != 0})
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return ReadyLeavesResult{}, err
	}
	rows.Close()

	if len(winners) == 0 {
		return ReadyLeavesResult{Leaves: []ReadyLeaf{}, Total: 0}, tx.Commit()
	}

	idArgs := make([]any, len(winners))
	for i, w := range winners {
		idArgs[i] = w.id
	}
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(winners)), ",")
	taskRows, err := tx.QueryContext(ctx, "SELECT "+taskSummaryColumns+" FROM tasks AS t WHERE t.id IN ("+placeholders+") ORDER BY t.id", idArgs...)
	if err != nil {
		return ReadyLeavesResult{}, err
	}
	tasks := make([]Task, 0, len(winners))
	byID := make(map[int64]int, len(winners))
	for taskRows.Next() {
		var t Task
		if err := scanTaskV14(taskRows, &t, false); err != nil {
			taskRows.Close()
			return ReadyLeavesResult{}, err
		}
		byID[t.ID] = len(tasks)
		tasks = append(tasks, t)
	}
	if err := taskRows.Err(); err != nil {
		taskRows.Close()
		return ReadyLeavesResult{}, err
	}
	taskRows.Close()

	if err := readDependenciesForTasks(ctx, tx, tasks, byID, visibleDepProjects); err != nil {
		return ReadyLeavesResult{}, err
	}
	if err := fillSnapshotActiveRuns(ctx, tx, tasks, byID, nowSec); err != nil {
		return ReadyLeavesResult{}, err
	}
	if err := tx.Commit(); err != nil {
		return ReadyLeavesResult{}, err
	}

	leaves := make([]ReadyLeaf, 0, len(winners))
	for _, w := range winners {
		if idx, ok := byID[w.id]; ok {
			t := tasks[idx]
			leaves = append(leaves, ReadyLeaf{
				Task:        t,
				ParentDoing: w.parentDoing,
				ProjectName: projectNames[t.ProjectID],
			})
		}
	}
	return ReadyLeavesResult{Leaves: leaves, Total: total}, nil
}

// AgentTaskInProjects reads a single task if it belongs to one of allowedProjects,
// including recent runs and images metadata.
type AgentTaskDetail struct {
	Task
	Runs []TaskRun `json:"runs,omitempty"`
}

func (s *Store) AgentTaskInProjects(ctx context.Context, allowed []int64, id int64) (AgentTaskDetail, error) {
	if len(allowed) == 0 || id < 1 {
		return AgentTaskDetail{}, ErrNotFound
	}
	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return AgentTaskDetail{}, err
	}
	defer tx.Rollback()
	task, err := readTaskDetails(ctx, tx, id, 0)
	if err != nil {
		return AgentTaskDetail{}, err
	}
	if !projectInScope(allowed, task.ProjectID) {
		return AgentTaskDetail{}, ErrNotFound
	}
	task.Images, err = readTaskImages(ctx, tx, id)
	if err != nil {
		return AgentTaskDetail{}, err
	}
	// Read edges visible within allowed projects.
	projPlaceholders := strings.TrimSuffix(strings.Repeat("?,", len(allowed)), ",")
	args := make([]any, 0, len(allowed)+1)
	args = append(args, id)
	for _, pid := range allowed {
		args = append(args, pid)
	}
	rows, err := tx.QueryContext(ctx,
		"SELECT prerequisite_id, kind FROM dependencies WHERE task_id = ? AND prerequisite_id IN (SELECT id FROM tasks WHERE project_id IN ("+projPlaceholders+")) ORDER BY prerequisite_id",
		args...)
	if err != nil {
		return AgentTaskDetail{}, err
	}
	defer rows.Close()
	var allEdges []DependencyEdge
	hasNonBlock := false
	for rows.Next() {
		var dep int64
		var kind string
		if err := rows.Scan(&dep, &kind); err != nil {
			return AgentTaskDetail{}, err
		}
		if isBlockingDependencyKind(kind) {
			task.DependsOn = append(task.DependsOn, dep)
		}
		if kind != "" && kind != DepKindBlocks {
			hasNonBlock = true
		}
		if kind == "" {
			kind = DepKindBlocks
		}
		allEdges = append(allEdges, DependencyEdge{PrerequisiteID: dep, Kind: kind})
	}
	if err := rows.Err(); err != nil {
		return AgentTaskDetail{}, err
	}
	if hasNonBlock {
		task.DependencyEdges = allEdges
	}
	now := nowUTC()
	task.ActiveRun, err = readTaskActiveRun(ctx, tx, id, now)
	if err != nil {
		return AgentTaskDetail{}, err
	}
	runRows, err := tx.QueryContext(ctx, `SELECT id, task_id, agent_name, session_id, status,
		branch, commit_sha, diff_summary, test_summary, artifact_links,
		review_note, lease_expires_at, heartbeat_at, started_at, finished_at
		FROM task_runs WHERE task_id = ? ORDER BY id DESC LIMIT 10`, id)
	if err != nil {
		return AgentTaskDetail{}, err
	}
	defer runRows.Close()
	var runs []TaskRun
	for runRows.Next() {
		r, err := scanTaskRun(runRows)
		if err != nil {
			return AgentTaskDetail{}, err
		}
		if r.Status == RunRunning && r.LeaseExpiresAt != "" && r.LeaseExpiresAt <= now {
			r.Status = RunFailed
			if r.ReviewNote == "" {
				r.ReviewNote = "lease expired"
			}
		}
		runs = append(runs, r)
	}
	if err := runRows.Err(); err != nil {
		return AgentTaskDetail{}, err
	}
	return AgentTaskDetail{Task: task, Runs: runs}, tx.Commit()
}

type ClaimTaskInput struct {
	TaskID     int64  `json:"taskId" jsonschema:"Task ID to claim"`
	Version    int    `json:"version" jsonschema:"Expected current task version for atomic CAS"`
	AgentName  string `json:"agentName" jsonschema:"Identifier of the claiming agent, e.g. claude-code or codex"`
	SessionID  string `json:"sessionId,omitempty" jsonschema:"Optional agent session identifier"`
	Branch     string `json:"branch,omitempty" jsonschema:"Optional git branch name"`
	TTLSeconds int    `json:"ttlSeconds,omitempty" jsonschema:"Lease duration in seconds (default 900, max 86400)"`
	RequestID  string `json:"requestId,omitempty" jsonschema:"Optional UUID for idempotent retry"`
}

type ClaimTaskResult struct {
	Change
	Task Task    `json:"task"`
	Run  TaskRun `json:"run"`
}

func validateShortText(label, raw string, maxLen int) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if utf8.RuneCountInString(trimmed) > maxLen {
		return "", InvalidInput(fmt.Sprintf("%s 最多 %d 个字符。", label, maxLen))
	}
	return trimmed, nil
}

func (s *Store) ClaimTask(ctx context.Context, allowed []int64, input ClaimTaskInput) (ClaimTaskResult, error) {
	return s.ClaimTaskAt(ctx, allowed, input, time.Now().UTC())
}

func (s *Store) ClaimTaskAt(ctx context.Context, allowed []int64, input ClaimTaskInput, now time.Time) (ClaimTaskResult, error) {
	if input.TaskID < 1 {
		return ClaimTaskResult{}, ErrNotFound
	}
	if input.Version < 1 {
		return ClaimTaskResult{}, InvalidInput("请提供当前任务版本。")
	}
	agentName, err := validateShortText("agentName", input.AgentName, maxRunShortRunes)
	if err != nil {
		return ClaimTaskResult{}, err
	}
	if agentName == "" {
		agentName = "agent"
	}
	sessionID, err := validateShortText("sessionId", input.SessionID, maxRunShortRunes)
	if err != nil {
		return ClaimTaskResult{}, err
	}
	branch, err := validateShortText("branch", input.Branch, maxRunShortRunes)
	if err != nil {
		return ClaimTaskResult{}, err
	}
	ttl := input.TTLSeconds
	if ttl == 0 {
		ttl = defaultLeaseTTLSeconds
	}
	if ttl < minLeaseTTLSeconds || ttl > maxLeaseTTLSeconds {
		return ClaimTaskResult{}, InvalidInput("租约时长须在 1 到 86400 秒之间。")
	}
	now = now.UTC()
	nowStr := now.Format(time.RFC3339)
	expiresStr := now.Add(time.Duration(ttl) * time.Second).Format(time.RFC3339)

	var outRun TaskRun
	var outTask Task
	change, meta, err := s.writeTaskChangeWithMeta(ctx, allowed, input.RequestID, "claim", input.TaskID, 0, input, func(tx *sql.Tx) (Change, *taskWriteMeta, error) {
		var actualVersion int
		var status string
		err := tx.QueryRowContext(ctx, "SELECT version, status FROM tasks WHERE id = ?", input.TaskID).Scan(&actualVersion, &status)
		if errors.Is(err, sql.ErrNoRows) {
			return Change{}, nil, ErrNotFound
		}
		if err != nil {
			return Change{}, nil, err
		}
		// Auto-release expired leases on this task before checking contention.
		if _, err := tx.ExecContext(ctx, `UPDATE task_runs
			SET status = 'failed', finished_at = ?, review_note = CASE WHEN review_note = '' THEN 'lease expired' ELSE review_note END
			WHERE task_id = ? AND status = 'running' AND lease_expires_at != '' AND lease_expires_at <= ?`,
			nowStr, input.TaskID, nowStr); err != nil {
			return Change{}, nil, err
		}
		var activeLease bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(
			SELECT 1 FROM task_runs WHERE task_id = ? AND status = 'running' AND (lease_expires_at = '' OR lease_expires_at > ?)
		)`, input.TaskID, nowStr).Scan(&activeLease); err != nil {
			return Change{}, nil, err
		}
		if activeLease {
			return Change{}, nil, ErrLeaseConflict
		}
		if actualVersion != input.Version {
			return Change{}, nil, ErrConflict
		}
		if status == "done" {
			return Change{}, nil, InvalidInput("已完成的任务无法认领。")
		}
		if _, err := tx.ExecContext(ctx, "UPDATE tasks SET status = 'doing', updated_at = ?, version = version + 1 WHERE id = ?",
			nowStr, input.TaskID); err != nil {
			return Change{}, nil, err
		}
		var runID int64
		err = tx.QueryRowContext(ctx, `INSERT INTO task_runs (
			task_id, agent_name, session_id, status, branch, lease_expires_at, heartbeat_at, started_at
		) VALUES (?, ?, ?, 'running', ?, ?, ?, ?) RETURNING id`,
			input.TaskID, agentName, sessionID, branch, expiresStr, nowStr, nowStr).Scan(&runID)
		if err != nil {
			return Change{}, nil, err
		}
		outRun, err = readTaskRunByID(ctx, tx, runID)
		if err != nil {
			return Change{}, nil, err
		}
		outTask, err = readTask(ctx, tx, input.TaskID)
		if err != nil {
			return Change{}, nil, err
		}
		// Ensure ActiveRun reflects the lease at `now` (in case `now` is deterministic in tests).
		outTask.ActiveRun = &ActiveRunSummary{
			ID:             outRun.ID,
			AgentName:      outRun.AgentName,
			Status:         outRun.Status,
			Branch:         outRun.Branch,
			LeaseExpiresAt: outRun.LeaseExpiresAt,
		}
		runCopy := outRun
		return Change{Tasks: []Task{outTask}}, &taskWriteMeta{Run: &runCopy}, nil
	})
	if err != nil {
		return ClaimTaskResult{}, err
	}
	// If replayed from requestId receipt, hydrate exact task/run recorded for that requestId.
	if outTask.ID == 0 && len(change.Tasks) > 0 {
		outTask = change.Tasks[0]
	}
	if outRun.ID == 0 && meta != nil && meta.Run != nil {
		outRun = *meta.Run
	}
	return ClaimTaskResult{Change: change, Task: outTask, Run: outRun}, nil
}

type HeartbeatTaskInput struct {
	TaskID      int64  `json:"taskId" jsonschema:"Task ID being worked on"`
	RunID       int64  `json:"runId" jsonschema:"Active run ID returned by weave_claim_task"`
	SessionID   string `json:"sessionId,omitempty" jsonschema:"Session ID matching the claimed run (required when the lease is session-locked)"`
	TTLSeconds  int    `json:"ttlSeconds,omitempty" jsonschema:"Extended lease duration in seconds (default 900, max 86400)"`
	Branch      string `json:"branch,omitempty" jsonschema:"Optional updated git branch"`
	CommitSHA   string `json:"commitSha,omitempty" jsonschema:"Optional latest commit SHA"`
	DiffSummary string `json:"diffSummary,omitempty" jsonschema:"Optional interim diff summary"`
	TestSummary string `json:"testSummary,omitempty" jsonschema:"Optional interim test summary"`
}

type HeartbeatTaskResult struct {
	Run TaskRun `json:"run"`
}

func (s *Store) HeartbeatTask(ctx context.Context, allowed []int64, input HeartbeatTaskInput) (HeartbeatTaskResult, error) {
	return s.HeartbeatTaskAt(ctx, allowed, input, time.Now().UTC())
}

func (s *Store) HeartbeatTaskAt(ctx context.Context, allowed []int64, input HeartbeatTaskInput, now time.Time) (HeartbeatTaskResult, error) {
	if input.TaskID < 1 || input.RunID < 1 {
		return HeartbeatTaskResult{}, ErrNotFound
	}
	ttl := input.TTLSeconds
	if ttl == 0 {
		ttl = defaultLeaseTTLSeconds
	}
	if ttl < minLeaseTTLSeconds || ttl > maxLeaseTTLSeconds {
		return HeartbeatTaskResult{}, InvalidInput("租约时长须在 1 到 86400 秒之间。")
	}
	sessionID, err := validateShortText("sessionId", input.SessionID, maxRunShortRunes)
	if err != nil {
		return HeartbeatTaskResult{}, err
	}
	branch, err := validateShortText("branch", input.Branch, maxRunShortRunes)
	if err != nil {
		return HeartbeatTaskResult{}, err
	}
	commitSHA, err := validateShortText("commitSha", input.CommitSHA, maxRunShortRunes)
	if err != nil {
		return HeartbeatTaskResult{}, err
	}
	diffSummary, err := validateShortText("diffSummary", input.DiffSummary, maxRunTextRunes)
	if err != nil {
		return HeartbeatTaskResult{}, err
	}
	testSummary, err := validateShortText("testSummary", input.TestSummary, maxRunTextRunes)
	if err != nil {
		return HeartbeatTaskResult{}, err
	}
	now = now.UTC()
	nowStr := now.Format(time.RFC3339)
	expiresStr := now.Add(time.Duration(ttl) * time.Second).Format(time.RFC3339)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return HeartbeatTaskResult{}, err
	}
	defer tx.Rollback()
	if len(allowed) > 0 {
		if err := requireAllowedProjects(ctx, tx, allowed, input.TaskID); err != nil {
			return HeartbeatTaskResult{}, err
		}
	}
	run, err := readTaskRunByID(ctx, tx, input.RunID)
	if err != nil {
		return HeartbeatTaskResult{}, err
	}
	if run.TaskID != input.TaskID {
		return HeartbeatTaskResult{}, ErrNotFound
	}
	if run.Status != RunRunning {
		return HeartbeatTaskResult{}, ErrInvalidRunState
	}
	if run.SessionID != "" && sessionID != run.SessionID {
		return HeartbeatTaskResult{}, ErrLeaseOwnershipMismatch
	}
	if run.LeaseExpiresAt != "" && run.LeaseExpiresAt <= nowStr {
		_, _ = tx.ExecContext(ctx, `UPDATE task_runs SET status = 'failed', finished_at = ?,
			review_note = CASE WHEN review_note = '' THEN 'lease expired' ELSE review_note END WHERE id = ?`, nowStr, run.ID)
		_ = tx.Commit()
		return HeartbeatTaskResult{}, ErrLeaseConflict
	}
	if branch == "" {
		branch = run.Branch
	}
	if commitSHA == "" {
		commitSHA = run.CommitSHA
	}
	if diffSummary == "" {
		diffSummary = run.DiffSummary
	}
	if testSummary == "" {
		testSummary = run.TestSummary
	}
	if _, err := tx.ExecContext(ctx, `UPDATE task_runs
		SET lease_expires_at = ?, heartbeat_at = ?, branch = ?, commit_sha = ?, diff_summary = ?, test_summary = ?
		WHERE id = ?`,
		expiresStr, nowStr, branch, commitSHA, diffSummary, testSummary, run.ID); err != nil {
		return HeartbeatTaskResult{}, err
	}
	updated, err := readTaskRunByID(ctx, tx, run.ID)
	if err != nil {
		return HeartbeatTaskResult{}, err
	}
	return HeartbeatTaskResult{Run: updated}, tx.Commit()
}

type SubmitReviewInput struct {
	TaskID             int64                  `json:"taskId" jsonschema:"Task ID to submit for human review"`
	RunID              int64                  `json:"runId,omitempty" jsonschema:"Optional active run ID from weave_claim_task"`
	Version            int                    `json:"version" jsonschema:"Current task version for CAS"`
	AgentName          string                 `json:"agentName,omitempty" jsonschema:"Agent name (used when creating a run directly)"`
	SessionID          string                 `json:"sessionId,omitempty" jsonschema:"Session ID matching the claimed run (required when the lease is session-locked)"`
	Branch             string                 `json:"branch,omitempty" jsonschema:"Git branch name"`
	CommitSHA          string                 `json:"commitSha,omitempty" jsonschema:"Git commit SHA"`
	DiffSummary        string                 `json:"diffSummary,omitempty" jsonschema:"Summary of changes / diff"`
	TestSummary        string                 `json:"testSummary,omitempty" jsonschema:"Summary of verification / test results"`
	ArtifactLinks      []TaskLink             `json:"artifactLinks,omitempty" jsonschema:"Optional HTTP/HTTPS artifact links (PR, preview, logs)"`
	Notes              *string                `json:"notes,omitempty" jsonschema:"Optional updated task notes"`
	AcceptanceCriteria *[]AcceptanceCriterion `json:"acceptanceCriteria,omitempty" jsonschema:"Optional updated acceptance criteria checklist (up to 32 items)"`
	RequestID          string                 `json:"requestId,omitempty" jsonschema:"Optional UUID for idempotent retry"`
}

type SubmitReviewResult struct {
	Change
	Task Task    `json:"task"`
	Run  TaskRun `json:"run"`
}

func (s *Store) SubmitTaskForReview(ctx context.Context, allowed []int64, input SubmitReviewInput) (SubmitReviewResult, error) {
	if input.TaskID < 1 {
		return SubmitReviewResult{}, ErrNotFound
	}
	if input.Version < 1 {
		return SubmitReviewResult{}, InvalidInput("请提供当前任务版本。")
	}
	agentName, err := validateShortText("agentName", input.AgentName, maxRunShortRunes)
	if err != nil {
		return SubmitReviewResult{}, err
	}
	sessionID, err := validateShortText("sessionId", input.SessionID, maxRunShortRunes)
	if err != nil {
		return SubmitReviewResult{}, err
	}
	branch, err := validateShortText("branch", input.Branch, maxRunShortRunes)
	if err != nil {
		return SubmitReviewResult{}, err
	}
	commitSHA, err := validateShortText("commitSha", input.CommitSHA, maxRunShortRunes)
	if err != nil {
		return SubmitReviewResult{}, err
	}
	diffSummary, err := validateShortText("diffSummary", input.DiffSummary, maxRunTextRunes)
	if err != nil {
		return SubmitReviewResult{}, err
	}
	testSummary, err := validateShortText("testSummary", input.TestSummary, maxRunTextRunes)
	if err != nil {
		return SubmitReviewResult{}, err
	}
	_, cleanArtifacts, err := validateTaskLinks("", input.ArtifactLinks)
	if err != nil {
		return SubmitReviewResult{}, err
	}
	if input.Notes != nil && utf8.RuneCountInString(strings.TrimSpace(*input.Notes)) > 4000 {
		return SubmitReviewResult{}, InvalidInput("备注最多 4,000 个字符。")
	}
	var cleanCriteria []AcceptanceCriterion
	if input.AcceptanceCriteria != nil {
		cleanCriteria, err = validateAcceptanceCriteria(*input.AcceptanceCriteria)
		if err != nil {
			return SubmitReviewResult{}, err
		}
	}

	nowStr := nowUTC()
	var outTask Task
	var outRun TaskRun
	change, meta, err := s.writeTaskChangeWithMeta(ctx, allowed, input.RequestID, "submit-review", input.TaskID, 0, input, func(tx *sql.Tx) (Change, *taskWriteMeta, error) {
		var actualVersion int
		if err := tx.QueryRowContext(ctx, "SELECT version FROM tasks WHERE id = ?", input.TaskID).Scan(&actualVersion); errors.Is(err, sql.ErrNoRows) {
			return Change{}, nil, ErrNotFound
		} else if err != nil {
			return Change{}, nil, err
		}

		// Locate target run or latest active running run on this task.
		var targetRunID int64
		if input.RunID > 0 {
			existing, err := readTaskRunByID(ctx, tx, input.RunID)
			if err != nil {
				return Change{}, nil, err
			}
			if existing.TaskID != input.TaskID {
				return Change{}, nil, ErrNotFound
			}
			if existing.Status != RunRunning {
				return Change{}, nil, ErrInvalidRunState
			}
			if existing.SessionID != "" && sessionID != existing.SessionID {
				return Change{}, nil, ErrLeaseOwnershipMismatch
			}
			targetRunID = existing.ID
			if branch == "" {
				branch = existing.Branch
			}
			if commitSHA == "" {
				commitSHA = existing.CommitSHA
			}
			if diffSummary == "" {
				diffSummary = existing.DiffSummary
			}
			if testSummary == "" {
				testSummary = existing.TestSummary
			}
			if len(cleanArtifacts) == 0 {
				cleanArtifacts = existing.ArtifactLinks
			}
		} else {
			// Auto-expire stale leases before checking ownership contention.
			if _, err := tx.ExecContext(ctx, `UPDATE task_runs
				SET status = 'failed', finished_at = ?, review_note = CASE WHEN review_note = '' THEN 'lease expired' ELSE review_note END
				WHERE task_id = ? AND status = 'running' AND lease_expires_at != '' AND lease_expires_at <= ?`,
				nowStr, input.TaskID, nowStr); err != nil {
				return Change{}, nil, err
			}
			var foundID int64
			err := tx.QueryRowContext(ctx, `SELECT id FROM task_runs
				WHERE task_id = ? AND status = 'running' AND (lease_expires_at = '' OR lease_expires_at > ?)
				ORDER BY id DESC LIMIT 1`, input.TaskID, nowStr).Scan(&foundID)
			if err == nil {
				existing, rerr := readTaskRunByID(ctx, tx, foundID)
				if rerr != nil {
					return Change{}, nil, rerr
				}
				if existing.SessionID != "" && sessionID != existing.SessionID {
					return Change{}, nil, ErrLeaseConflict
				}
				targetRunID = existing.ID
				if branch == "" {
					branch = existing.Branch
				}
				if commitSHA == "" {
					commitSHA = existing.CommitSHA
				}
				if diffSummary == "" {
					diffSummary = existing.DiffSummary
				}
				if testSummary == "" {
					testSummary = existing.TestSummary
				}
				if len(cleanArtifacts) == 0 {
					cleanArtifacts = existing.ArtifactLinks
				}
			} else if !errors.Is(err, sql.ErrNoRows) {
				return Change{}, nil, err
			}
		}

		// Never silently force-fail another session's active running lease.
		var conflictingLease bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(
			SELECT 1 FROM task_runs
			WHERE task_id = ? AND status = 'running' AND id <> ?
			  AND session_id != '' AND session_id <> ?
			  AND (lease_expires_at = '' OR lease_expires_at > ?)
		)`, input.TaskID, targetRunID, sessionID, nowStr).Scan(&conflictingLease); err != nil {
			return Change{}, nil, err
		}
		if conflictingLease {
			return Change{}, nil, ErrLeaseConflict
		}

		if actualVersion != input.Version {
			return Change{}, nil, ErrConflict
		}
		setClauses := []string{"status = 'review'", "completed_at = ''", "updated_at = ?", "version = version + 1"}
		updateArgs := []any{nowStr}
		if input.Notes != nil || input.AcceptanceCriteria != nil {
			curTask, err := readTaskDetails(ctx, tx, input.TaskID, 0)
			if err != nil {
				return Change{}, nil, err
			}
			newNotes := curTask.Notes
			if input.Notes != nil {
				newNotes = strings.TrimSpace(*input.Notes)
			}
			rawCriteria := encodeAcceptanceCriteria(curTask.AcceptanceCriteria)
			if input.AcceptanceCriteria != nil {
				rawCriteria = encodeAcceptanceCriteria(cleanCriteria)
			}
			rawLinks := encodeTaskLinks(curTask.Links)
			snippet, hasLinkInt, accTotal, accDone := recomputeTaskDenorm(newNotes, curTask.Link, rawLinks, rawCriteria)
			if err := upsertTaskBodyTx(ctx, tx, input.TaskID, newNotes, curTask.Link, rawLinks, rawCriteria); err != nil {
				return Change{}, nil, err
			}
			setClauses = append(setClauses, "note_snippet = ?", "has_link = ?", "acceptance_total = ?", "acceptance_done = ?")
			updateArgs = append(updateArgs, snippet, hasLinkInt, accTotal, accDone)
			if input.Notes != nil && newNotes != curTask.Notes {
				rawMarkers := encodeMarkers(curTask.Markers)
				rawTags := encodeTags(curTask.Tags)
				oldText := taskSearchText{
					title: curTask.Title, notes: curTask.Notes, owner: curTask.Owner,
					rawMarkers: rawMarkers, rawTags: rawTags, link: curTask.Link, rawLinks: rawLinks,
				}
				newText := oldText
				newText.notes = newNotes
				if err := syncTaskSearchAndRefsTx(ctx, tx, s.fts5, input.TaskID, &oldText, newText); err != nil {
					return Change{}, nil, err
				}
			}
		}
		updateArgs = append(updateArgs, input.TaskID)
		if _, err := tx.ExecContext(ctx, "UPDATE tasks SET "+strings.Join(setClauses, ", ")+" WHERE id = ?", updateArgs...); err != nil {
			return Change{}, nil, err
		}

		if targetRunID > 0 {
			if _, err := tx.ExecContext(ctx, `UPDATE task_runs
				SET status = 'review', branch = ?, commit_sha = ?, diff_summary = ?, test_summary = ?,
				    artifact_links = ?, lease_expires_at = '', heartbeat_at = ?, finished_at = ?
				WHERE id = ?`,
				branch, commitSHA, diffSummary, testSummary, encodeTaskLinks(cleanArtifacts),
				nowStr, nowStr, targetRunID); err != nil {
				return Change{}, nil, err
			}
		} else {
			if agentName == "" {
				agentName = "agent"
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO task_runs (
				task_id, agent_name, session_id, status, branch, commit_sha, diff_summary, test_summary,
				artifact_links, lease_expires_at, heartbeat_at, started_at, finished_at
			) VALUES (?, ?, ?, 'review', ?, ?, ?, ?, ?, '', ?, ?, ?) RETURNING id`,
				input.TaskID, agentName, sessionID, branch, commitSHA, diffSummary, testSummary,
				encodeTaskLinks(cleanArtifacts), nowStr, nowStr, nowStr).Scan(&targetRunID); err != nil {
				return Change{}, nil, err
			}
		}
		// Release any remaining non-conflicting lingering running leases on this task.
		if _, err := tx.ExecContext(ctx, `UPDATE task_runs SET status = 'failed', lease_expires_at = '', finished_at = ?
			WHERE task_id = ? AND status = 'running' AND id <> ?`, nowStr, input.TaskID, targetRunID); err != nil {
			return Change{}, nil, err
		}
		var err error
		outRun, err = readTaskRunByID(ctx, tx, targetRunID)
		if err != nil {
			return Change{}, nil, err
		}
		outTask, err = readTask(ctx, tx, input.TaskID)
		if err != nil {
			return Change{}, nil, err
		}
		runCopy := outRun
		return Change{Tasks: []Task{outTask}}, &taskWriteMeta{Run: &runCopy}, nil
	})
	if err != nil {
		return SubmitReviewResult{}, err
	}
	if outTask.ID == 0 && len(change.Tasks) > 0 {
		outTask = change.Tasks[0]
	}
	if outRun.ID == 0 && meta != nil && meta.Run != nil {
		outRun = *meta.Run
	}
	return SubmitReviewResult{Change: change, Task: outTask, Run: outRun}, nil
}

type ReviewDecisionInput struct {
	Action    string `json:"action"` // "approve" or "reject"
	Note      string `json:"note,omitempty"`
	Version   int    `json:"version"`
	RunID     int64  `json:"runId,omitempty"`
	RequestID string `json:"requestId,omitempty"`
}

type ReviewDecisionResult struct {
	Change
	Action           string   `json:"action"`
	Run              *TaskRun `json:"run,omitempty"`
	UnblockedTaskIDs []int64  `json:"unblockedTaskIds,omitempty"`
}

// ReviewTask performs a human-in-the-loop approval or rejection on a task.
// approve -> marks task 'done' (unblocking downstream blocked tasks) & run 'approved'.
// reject  -> moves task back to 'doing' with reviewNote & run 'rejected'.
func (s *Store) ReviewTask(ctx context.Context, taskID int64, input ReviewDecisionInput) (ReviewDecisionResult, error) {
	if taskID < 1 {
		return ReviewDecisionResult{}, ErrNotFound
	}
	action := strings.ToLower(strings.TrimSpace(input.Action))
	if action != "approve" && action != "reject" {
		return ReviewDecisionResult{}, InvalidInput("验收动作仅支持 approve 或 reject。")
	}
	if input.Version < 1 {
		return ReviewDecisionResult{}, InvalidInput("请提供当前任务版本。")
	}
	note, err := validateShortText("note", input.Note, maxRunTextRunes)
	if err != nil {
		return ReviewDecisionResult{}, err
	}

	op := "review-" + action
	nowStr := nowUTC()
	var updatedRun *TaskRun
	var unblocked []int64
	change, err := s.writeTaskChange(ctx, input.RequestID, op, taskID, input, func(tx *sql.Tx) (Change, error) {
		if err := checkVersion(tx.QueryRowContext(ctx, "SELECT version FROM tasks WHERE id = ?", taskID), input.Version); err != nil {
			return Change{}, err
		}
		var newTaskStatus, completedAt, newRunStatus string
		if action == "approve" {
			newTaskStatus = "done"
			completedAt = nowStr
			newRunStatus = "approved"
		} else {
			newTaskStatus = "doing"
			completedAt = ""
			newRunStatus = "rejected"
		}
		if _, err := tx.ExecContext(ctx, "UPDATE tasks SET status = ?, completed_at = ?, updated_at = ?, version = version + 1 WHERE id = ?",
			newTaskStatus, completedAt, nowStr, taskID); err != nil {
			return Change{}, err
		}

		// Update specified runId or the latest review/running run.
		var targetRunID int64
		if input.RunID > 0 {
			existing, err := readTaskRunByID(ctx, tx, input.RunID)
			if err != nil {
				return Change{}, err
			}
			if existing.TaskID != taskID {
				return Change{}, ErrNotFound
			}
			targetRunID = existing.ID
		} else {
			err := tx.QueryRowContext(ctx, `SELECT id FROM task_runs
				WHERE task_id = ? AND status IN ('review', 'running') ORDER BY id DESC LIMIT 1`, taskID).Scan(&targetRunID)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return Change{}, err
			}
		}
		if targetRunID > 0 {
			if _, err := tx.ExecContext(ctx, `UPDATE task_runs
				SET status = ?, review_note = ?, lease_expires_at = '', finished_at = ?
				WHERE id = ?`, newRunStatus, note, nowStr, targetRunID); err != nil {
				return Change{}, err
			}
			r, err := readTaskRunByID(ctx, tx, targetRunID)
			if err != nil {
				return Change{}, err
			}
			updatedRun = &r
		} else if note != "" {
			// Record human review decision even when no prior agent run row existed.
			var newID int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO task_runs (
				task_id, agent_name, status, review_note, started_at, finished_at
			) VALUES (?, 'human', ?, ?, ?, ?) RETURNING id`,
				taskID, newRunStatus, note, nowStr, nowStr).Scan(&newID); err != nil {
				return Change{}, err
			}
			r, err := readTaskRunByID(ctx, tx, newID)
			if err != nil {
				return Change{}, err
			}
			updatedRun = &r
		}

		if action == "approve" {
			rows, err := tx.QueryContext(ctx, `SELECT DISTINCT d.task_id
				FROM dependencies AS d
				JOIN tasks AS downstream ON downstream.id = d.task_id
				WHERE d.prerequisite_id = ? AND d.kind IN ('blocks', 'waits_for')
				  AND downstream.status != 'done'
				  AND NOT EXISTS (
				    SELECT 1 FROM dependencies AS other
				    JOIN tasks AS prereq ON prereq.id = other.prerequisite_id
				    WHERE other.task_id = d.task_id AND other.kind IN ('blocks', 'waits_for') AND prereq.status != 'done'
				  )
				ORDER BY d.task_id`, taskID)
			if err != nil {
				return Change{}, err
			}
			defer rows.Close()
			for rows.Next() {
				var uid int64
				if err := rows.Scan(&uid); err != nil {
					return Change{}, err
				}
				unblocked = append(unblocked, uid)
			}
			if err := rows.Err(); err != nil {
				return Change{}, err
			}
		}

		task, err := readTask(ctx, tx, taskID)
		if err != nil {
			return Change{}, err
		}
		return Change{Tasks: []Task{task}}, nil
	})
	if err != nil {
		return ReviewDecisionResult{}, err
	}
	return ReviewDecisionResult{
		Change:           change,
		Action:           action,
		Run:              updatedRun,
		UnblockedTaskIDs: unblocked,
	}, nil
}

type ReportDiscoveredInput struct {
	SourceTaskID int64    `json:"sourceTaskId" jsonschema:"ID of the task where this new work was discovered"`
	Title        string   `json:"title" jsonschema:"Single-line title of the newly discovered task"`
	ProjectID    int64    `json:"projectId,omitempty" jsonschema:"Optional target project ID (defaults to source task's project)"`
	ParentID     *int64   `json:"parentId,omitempty" jsonschema:"Optional parent task ID (defaults to source task's parent; use 0 for project root)"`
	Status       string   `json:"status,omitempty" jsonschema:"Initial status (defaults to todo)"`
	Priority     string   `json:"priority,omitempty" jsonschema:"Optional priority: urgent, high, medium, low"`
	Owner        string   `json:"owner,omitempty" jsonschema:"Optional owner"`
	Notes              string                `json:"notes,omitempty" jsonschema:"Optional notes / acceptance criteria"`
	AcceptanceCriteria []AcceptanceCriterion `json:"acceptanceCriteria,omitempty" jsonschema:"Optional acceptance criteria checklist (up to 32 items)"`
	Tags               []string              `json:"tags,omitempty" jsonschema:"Optional tags"`
	DueAt        string   `json:"dueAt,omitempty" jsonschema:"Optional due date"`
	BlocksSource bool     `json:"blocksSource,omitempty" jsonschema:"If true, adds a blocking edge so sourceTaskId is blocked until the new task is done"`
	RequestID    string   `json:"requestId,omitempty" jsonschema:"Optional UUID for idempotent retry"`
}

type ReportDiscoveredResult struct {
	Change
	Task         Task             `json:"task"`
	SourceTaskID int64            `json:"sourceTaskId"`
	BlocksSource bool             `json:"blocksSource"`
	Edges        []DependencyEdge `json:"edges"`
}

func (s *Store) ReportDiscoveredTask(ctx context.Context, allowed []int64, input ReportDiscoveredInput) (ReportDiscoveredResult, error) {
	if input.SourceTaskID < 1 {
		return ReportDiscoveredResult{}, ErrNotFound
	}
	title, err := validateTitle(input.Title)
	if err != nil {
		return ReportDiscoveredResult{}, err
	}
	status := input.Status
	if status == "" {
		status = "todo"
	}
	if input.RequestID != "" && !taskOperationUUID.MatchString(input.RequestID) {
		return ReportDiscoveredResult{}, InvalidInput("请提供有效的操作编号。")
	}

	var outTask Task
	var outEdges []DependencyEdge
	change, err := s.writeTaskChange(ctx, input.RequestID, "report-discovered", input.SourceTaskID, input, func(tx *sql.Tx) (Change, error) {
		source, err := readTask(ctx, tx, input.SourceTaskID)
		if err != nil {
			return Change{}, err
		}
		if len(allowed) > 0 && !projectInScope(allowed, source.ProjectID) {
			return Change{}, ErrNotFound
		}
		projectID := input.ProjectID
		if projectID == 0 {
			projectID = source.ProjectID
		} else if len(allowed) > 0 && !projectInScope(allowed, projectID) {
			return Change{}, ErrNotFound
		}
		parentID := source.ParentID
		if input.ParentID != nil {
			parentID = *input.ParentID
			if parentID < 0 {
				return Change{}, InvalidInput("上级任务编号无效。")
			}
			if parentID != 0 {
				var parentProject int64
				if err := tx.QueryRowContext(ctx, "SELECT project_id FROM tasks WHERE id = ?", parentID).Scan(&parentProject); errors.Is(err, sql.ErrNoRows) {
					return Change{}, ErrNotFound
				} else if err != nil {
					return Change{}, err
				}
				if parentProject != projectID {
					return Change{}, InvalidInput("上级任务必须属于同一个项目。")
				}
			}
		} else if projectID != source.ProjectID {
			parentID = 0
		}

		fields := TaskFields{
			ProjectID:          projectID,
			Status:             status,
			Priority:           input.Priority,
			Owner:              input.Owner,
			Notes:              input.Notes,
			AcceptanceCriteria: input.AcceptanceCriteria,
			Tags:               input.Tags,
			DueAt:              input.DueAt,
		}
		if err := fields.validate(); err != nil {
			return Change{}, err
		}
		pos, _, sortKeys, positions, err := reservePlacement(ctx, tx, projectID, 0, Placement{ParentID: parentID}, 1)
		if err != nil {
			return Change{}, err
		}
		created, err := insertTaskWithSortKey(ctx, tx, s.fts5, title, fields, parentID, pos, sortKeys[0])
		if err != nil {
			return Change{}, err
		}
		// Record informational lineage edge: created --discovered_from--> source.
		if err := insertTypedEdge(ctx, tx, created.ID, source.ID, DepKindDiscoveredFrom); err != nil {
			return Change{}, err
		}
		outEdges = []DependencyEdge{{PrerequisiteID: source.ID, Kind: DepKindDiscoveredFrom}}

		changedTasks := make([]Task, 0, 2)
		if input.BlocksSource {
			// Ensure source -> created does not form a blocking cycle.
			if err := insertTypedEdge(ctx, tx, source.ID, created.ID, DepKindBlocks); err != nil {
				return Change{}, err
			}
			nowStr := nowUTC()
			if _, err := tx.ExecContext(ctx, "UPDATE tasks SET updated_at = ?, version = version + 1 WHERE id = ?", nowStr, source.ID); err != nil {
				return Change{}, err
			}
			outEdges = append(outEdges, DependencyEdge{PrerequisiteID: created.ID, Kind: DepKindBlocks})
		}
		outTask, err = readTask(ctx, tx, created.ID)
		if err != nil {
			return Change{}, err
		}
		changedTasks = append(changedTasks, outTask)
		if input.BlocksSource {
			updatedSource, err := readTask(ctx, tx, source.ID)
			if err != nil {
				return Change{}, err
			}
			changedTasks = append(changedTasks, updatedSource)
		}
		ch := Change{Tasks: changedTasks}
		ch.includeTaskPositions(positions)
		return ch, nil
	})
	if err != nil {
		return ReportDiscoveredResult{}, err
	}
	if outTask.ID == 0 && len(change.Tasks) > 0 {
		outTask = change.Tasks[0]
		outEdges = outTask.DependencyEdges
	}
	return ReportDiscoveredResult{
		Change:       change,
		Task:         outTask,
		SourceTaskID: input.SourceTaskID,
		BlocksSource: input.BlocksSource,
		Edges:        outEdges,
	}, nil
}

type AgentStatusUpdateItem struct {
	ID                 int64                  `json:"id" jsonschema:"Task ID"`
	Version            int                    `json:"version" jsonschema:"Expected task version"`
	Status             string                 `json:"status" jsonschema:"New status: todo, doing, waiting, review or done"`
	AcceptanceCriteria *[]AcceptanceCriterion `json:"acceptanceCriteria,omitempty" jsonschema:"Optional replacement acceptance criteria checklist (up to 32 items)"`
}

type AgentReorderItem struct {
	ID       int64 `json:"id" jsonschema:"Task ID to move/reorder"`
	Version  int   `json:"version" jsonschema:"Expected task version"`
	ParentID int64 `json:"parentId" jsonschema:"Target parent task ID (0 for project root)"`
	BeforeID int64 `json:"beforeId,omitempty" jsonschema:"Optional sibling ID to place before"`
	AfterID  int64 `json:"afterId,omitempty" jsonschema:"Optional sibling ID to place after"`
}

type AgentTrashItem struct {
	ID      int64 `json:"id" jsonschema:"Leaf task ID to safely move to trash"`
	Version int   `json:"version" jsonschema:"Expected task version"`
}

type AgentBatchMutateInput struct {
	ProjectID     int64                   `json:"projectId,omitempty" jsonschema:"Target project ID (defaults to first approved project)"`
	RequestID     string                  `json:"requestId" jsonschema:"UUID for idempotent retry"`
	CreateSubtree *AgentPlanInput         `json:"createSubtree,omitempty" jsonschema:"Optional subtree of tasks to create"`
	StatusUpdates []AgentStatusUpdateItem `json:"statusUpdates,omitempty" jsonschema:"Optional batch status updates"`
	Reorders      []AgentReorderItem      `json:"reorders,omitempty" jsonschema:"Optional sibling reorder / reparent operations"`
	Trash         []AgentTrashItem        `json:"trash,omitempty" jsonschema:"Optional leaf tasks to safely move to trash"`
}

type AgentBatchMutateResult struct {
	Change
	CreatedTasks []AgentTaskRef `json:"createdTasks,omitempty"`
	UpdatedTasks []AgentTaskRef `json:"updatedTasks,omitempty"`
	TrashedIDs   []int64        `json:"trashedIds,omitempty"`
}

func taskToAgentRef(t Task) AgentTaskRef {
	return AgentTaskRef{
		ID: t.ID, ProjectID: t.ProjectID, ParentID: t.ParentID, Title: t.Title, Status: t.Status,
		Priority: t.Priority, Markers: t.Markers, Tags: t.Tags, DueAt: t.DueAt,
		RecurrenceRule: t.RecurrenceRule, AcceptanceTotal: t.AcceptanceTotal,
		AcceptanceDone: t.AcceptanceDone, FocusSeconds: t.FocusSeconds, Version: t.Version,
	}
}

// AgentBatchMutate atomically executes subtree creation, batch status updates,
// sibling reorders (beforeId/afterId), and safe trash moves in one transaction.
func (s *Store) AgentBatchMutate(ctx context.Context, allowed []int64, input AgentBatchMutateInput) (AgentBatchMutateResult, error) {
	if len(allowed) == 0 {
		return AgentBatchMutateResult{}, ErrNotFound
	}
	if !taskOperationUUID.MatchString(input.RequestID) {
		return AgentBatchMutateResult{}, InvalidInput("请提供有效的操作编号（UUID）。")
	}
	if input.CreateSubtree == nil && len(input.StatusUpdates) == 0 && len(input.Reorders) == 0 && len(input.Trash) == 0 {
		return AgentBatchMutateResult{}, InvalidInput("请至少提供一项批量操作。")
	}
	if len(input.StatusUpdates)+len(input.Reorders)+len(input.Trash) > 200 {
		return AgentBatchMutateResult{}, InvalidInput("单次批量修改最多包含 200 项任务操作。")
	}
	projectID := input.ProjectID
	if projectID == 0 {
		projectID = allowed[0]
	} else if !projectInScope(allowed, projectID) {
		return AgentBatchMutateResult{}, ErrNotFound
	}

	// Pre-validate status updates before entering transaction.
	for i := range input.StatusUpdates {
		u := &input.StatusUpdates[i]
		if u.ID < 1 || u.Version < 1 {
			return AgentBatchMutateResult{}, InvalidInput("状态更新须提供有效的任务编号与版本。")
		}
		if err := validateStatus(u.Status); err != nil {
			return AgentBatchMutateResult{}, err
		}
		if u.AcceptanceCriteria != nil {
			cleaned, err := validateAcceptanceCriteria(*u.AcceptanceCriteria)
			if err != nil {
				return AgentBatchMutateResult{}, err
			}
			u.AcceptanceCriteria = &cleaned
		}
	}
	for _, r := range input.Reorders {
		if r.ID < 1 || r.Version < 1 || r.ParentID < 0 {
			return AgentBatchMutateResult{}, InvalidInput("排序操作须提供有效的任务编号、版本与上级编号。")
		}
	}
	for _, tr := range input.Trash {
		if tr.ID < 1 || tr.Version < 1 {
			return AgentBatchMutateResult{}, InvalidInput("移入回收站须提供有效的任务编号与版本。")
		}
	}

	payload, err := json.Marshal(struct {
		Operation string
		Allowed   []int64
		Input     AgentBatchMutateInput
	}{"agent-batch-mutate", allowed, input})
	if err != nil {
		return AgentBatchMutateResult{}, err
	}
	fingerprint := sha256.Sum256(payload)

	var result AgentBatchMutateResult
	var replayMeta *taskWriteMeta
	change, err := s.changeTransaction(ctx, func(tx *sql.Tx) (Change, error) {
		stored, prevChange, storedMeta, err := readTaskWriteReceiptWithMeta(tx.QueryRowContext(ctx, taskWriteReceiptQuery, input.RequestID))
		if err != nil {
			return Change{}, err
		}
		if stored != nil {
			if !slices.Equal(stored, fingerprint[:]) {
				return Change{}, ErrTaskWriteConflict
			}
			prevChange.Replayed = true
			replayMeta = storedMeta
			return prevChange, nil
		}

		ch, err := s.revisionedChange(ctx, tx, func(tx *sql.Tx) (Change, error) {
			var combined Change
			createdRefs := []AgentTaskRef{}
			updatedRefs := []AgentTaskRef{}
			trashedIDs := []int64{}

			// 1. Subtree creation.
			if input.CreateSubtree != nil {
				sub := *input.CreateSubtree
				subProject := sub.ProjectID
				if subProject == 0 {
					subProject = projectID
				} else if !projectInScope(allowed, subProject) {
					return Change{}, ErrNotFound
				}
				if len(sub.Items) < 1 || len(sub.Items) > maxCreationTasks {
					return Change{}, InvalidInput("每个子树计划可创建 1 到 200 项任务。")
				}
				plan := PlanInput{
					ProjectID: subProject,
					ParentID:  sub.ParentID,
					RequestID: input.RequestID,
					Items:     sub.Items,
				}
				keys, children, order, err := normalizePlan(&plan)
				if err != nil {
					return Change{}, err
				}
				if plan.ParentID != 0 {
					if err := requireProjectTasks(ctx, tx, subProject, plan.ParentID); err != nil {
						return Change{}, err
					}
				}
				for _, item := range plan.Items {
					if len(item.DependsOn) != 0 {
						if err := requireAllowedProjects(ctx, tx, allowed, item.DependsOn...); err != nil {
							return Change{}, err
						}
						if err := validateReferences(ctx, tx, 0, item.fields(subProject)); err != nil {
							return Change{}, err
						}
					}
				}
				createdTasks := make([]Task, len(plan.Items))
				for _, index := range order {
					key, parentID := "", plan.ParentID
					if index >= 0 {
						key, parentID = plan.Items[index].Key, createdTasks[index].ID
					}
					siblings := children[key]
					if len(siblings) == 0 {
						continue
					}
					first, gap, sortKeys, positions, err := reservePlacement(ctx, tx, subProject, 0, Placement{ParentID: parentID}, int64(len(siblings)))
					if err != nil {
						return Change{}, err
					}
					combined.includeTaskPositions(positions)
					for offset, sibling := range siblings {
						item := plan.Items[sibling]
						task, err := insertTaskWithSortKey(ctx, tx, s.fts5, item.Title, item.fields(subProject), parentID, first+int64(offset)*gap, sortKeys[offset])
						if err != nil {
							return Change{}, err
						}
						createdTasks[sibling] = task
					}
				}
				if err := validatePlanKeyCycles(plan.Items, keys); err != nil {
					return Change{}, err
				}
				for index, item := range plan.Items {
					if len(item.DependsOnKeys) == 0 {
						continue
					}
					task := &createdTasks[index]
					added := make([]int64, 0, len(item.DependsOnKeys))
					for _, key := range item.DependsOnKeys {
						added = append(added, createdTasks[keys[key]].ID)
					}
					task.DependsOn = append(task.DependsOn, added...)
					slices.Sort(task.DependsOn)
					if err := insertEdges(ctx, tx, task.ID, added); err != nil {
						return Change{}, err
					}
				}
				for _, t := range createdTasks {
					combined.Tasks = append(combined.Tasks, t)
					createdRefs = append(createdRefs, taskToAgentRef(t))
				}
			}

			// 2. Batch status updates.
			nowStr := nowUTC()
			for _, u := range input.StatusUpdates {
				oldTask, err := readTask(ctx, tx, u.ID)
				if err != nil {
					return Change{}, err
				}
				if !projectInScope(allowed, oldTask.ProjectID) {
					return Change{}, ErrNotFound
				}
				if oldTask.Version != u.Version {
					return Change{}, ErrConflict
				}
				if err := rememberTaskVersionTask(ctx, tx, oldTask, "status"); err != nil {
					return Change{}, err
				}
				completedAt := nextCompletedTimestamp(oldTask.Status, u.Status, oldTask.CompletedAt, nowStr)
				task := oldTask
				task.Status = u.Status
				task.UpdatedAt = nowStr
				task.CompletedAt = completedAt
				task.Version = oldTask.Version + 1
				if u.AcceptanceCriteria != nil {
					rawCriteria := encodeAcceptanceCriteria(*u.AcceptanceCriteria)
					rawLinks := encodeTaskLinks(oldTask.Links)
					_, _, accTotal, accDone := recomputeTaskDenorm(oldTask.Notes, oldTask.Link, rawLinks, rawCriteria)
					if err := upsertTaskBodyTx(ctx, tx, u.ID, oldTask.Notes, oldTask.Link, rawLinks, rawCriteria); err != nil {
						return Change{}, err
					}
					if _, err := tx.ExecContext(ctx, "UPDATE tasks SET status = ?, acceptance_total = ?, acceptance_done = ?, updated_at = ?, completed_at = ?, version = version + 1 WHERE id = ?",
						u.Status, accTotal, accDone, nowStr, completedAt, u.ID); err != nil {
						return Change{}, err
					}
					task.AcceptanceCriteria = *u.AcceptanceCriteria
					task.AcceptanceTotal = accTotal
					task.AcceptanceDone = accDone
				} else {
					if _, err := tx.ExecContext(ctx, "UPDATE tasks SET status = ?, updated_at = ?, completed_at = ?, version = version + 1 WHERE id = ?",
						u.Status, nowStr, completedAt, u.ID); err != nil {
						return Change{}, err
					}
				}
				combined.Tasks = append(combined.Tasks, task)
				updatedRefs = append(updatedRefs, taskToAgentRef(task))
			}

			// 3. Sibling reorders / reparenting via beforeId / afterId.
			for _, r := range input.Reorders {
				oldTask, err := readTask(ctx, tx, r.ID)
				if err != nil {
					return Change{}, err
				}
				if !projectInScope(allowed, oldTask.ProjectID) {
					return Change{}, ErrNotFound
				}
				if oldTask.Version != r.Version {
					return Change{}, ErrConflict
				}
				from := topicLocation{projectID: oldTask.ProjectID, parentID: oldTask.ParentID, position: oldTask.Position, sortKey: oldTask.SortKey}
				if r.ParentID != 0 {
					if err := requireProjectTasks(ctx, tx, from.projectID, r.ParentID); err != nil {
						return Change{}, err
					}
				}
				if err := rememberTaskVersionTask(ctx, tx, oldTask, "placement"); err != nil {
					return Change{}, err
				}
				to := TopicPlacement{
					ProjectID: from.projectID,
					Placement: Placement{ParentID: r.ParentID, BeforeID: r.BeforeID, AfterID: r.AfterID},
				}
				position, sortKey, moveChange, err := prepareTopicMove(ctx, tx, r.ID, from, to)
				if err != nil {
					return Change{}, err
				}
				if _, err := tx.ExecContext(ctx, "UPDATE tasks SET parent_id = NULLIF(?, 0), position = ?, sort_key = ?, updated_at = ?, version = version + 1 WHERE id = ?",
					r.ParentID, position, sortKey, nowStr, r.ID); err != nil {
					return Change{}, err
				}
				combined.includeTaskPositions(moveChange.TaskPositions)
				task := oldTask
				task.ParentID = r.ParentID
				task.Position = position
				task.SortKey = sortKey
				task.UpdatedAt = nowStr
				task.Version = oldTask.Version + 1
				combined.Tasks = append(combined.Tasks, task)
				updatedRefs = append(updatedRefs, taskToAgentRef(task))
			}

			// 4. Safe move to trash (leaf tasks without external dependents).
			budget := int64(maxUndoImageBytes)
			for _, tr := range input.Trash {
				if err := requireAllowedProjects(ctx, tx, allowed, tr.ID); err != nil {
					return Change{}, err
				}
				if err := deleteArchivedTask(ctx, tx, s.fts5, TopicVersion{ID: tr.ID, Version: tr.Version}, "", &budget); err != nil {
					return Change{}, err
				}
				trashedIDs = append(trashedIDs, tr.ID)
			}
			if len(trashedIDs) == 1 {
				combined.RemovedTask = trashedIDs[0]
			} else if len(trashedIDs) > 1 {
				combined.RemovedTasks = trashedIDs
			}

			result.CreatedTasks = createdRefs
			result.UpdatedTasks = updatedRefs
			result.TrashedIDs = trashedIDs
			return combined, nil
		})
		if err != nil {
			return Change{}, err
		}
		return ch, saveTaskWriteReceiptWithMeta(ctx, tx, input.RequestID, fingerprint, ch, &taskWriteMeta{CreatedCount: len(result.CreatedTasks)})
	})
	if err != nil {
		return AgentBatchMutateResult{}, err
	}
	result.Change = change
	if change.Replayed && len(result.CreatedTasks) == 0 && len(result.UpdatedTasks) == 0 && len(result.TrashedIDs) == 0 {
		createdCount := 0
		if replayMeta != nil && replayMeta.CreatedCount >= 0 && replayMeta.CreatedCount <= len(change.Tasks) {
			createdCount = replayMeta.CreatedCount
		}
		for i, t := range change.Tasks {
			ref := taskToAgentRef(t)
			if i < createdCount {
				result.CreatedTasks = append(result.CreatedTasks, ref)
			} else {
				result.UpdatedTasks = append(result.UpdatedTasks, ref)
			}
		}
		if change.RemovedTask != 0 {
			result.TrashedIDs = []int64{change.RemovedTask}
		} else if len(change.RemovedTasks) > 0 {
			result.TrashedIDs = change.RemovedTasks
		}
	}
	return result, nil
}

// --- Media tier (requires allowImages grant) ---

type AgentTaskImage struct {
	ID         int64  `json:"id"`
	Name       string `json:"name"`
	MimeType   string `json:"mimeType"`
	DataBase64 string `json:"dataBase64,omitempty"`
	SizeBytes  int    `json:"sizeBytes"`
}

type AgentTaskImageList struct {
	TaskID int64            `json:"taskId"`
	Images []AgentTaskImage `json:"images"`
}

func (s *Store) AgentTaskImages(ctx context.Context, allowed []int64, taskID int64, preview, includeData bool) (AgentTaskImageList, error) {
	if len(allowed) == 0 || taskID < 1 {
		return AgentTaskImageList{}, ErrNotFound
	}
	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return AgentTaskImageList{}, err
	}
	defer tx.Rollback()
	if err := requireAllowedProjects(ctx, tx, allowed, taskID); err != nil {
		return AgentTaskImageList{}, err
	}
	col := "original"
	mimeCol := "mime"
	sizeExpr := "size_bytes"
	if preview {
		col = "thumbnail"
		mimeCol = "'image/png'"
		sizeExpr = "length(thumbnail)"
	}
	if !includeData {
		rows, err := tx.QueryContext(ctx, "SELECT id, name, "+mimeCol+", "+sizeExpr+" FROM task_images WHERE task_id = ? ORDER BY id", taskID)
		if err != nil {
			return AgentTaskImageList{}, err
		}
		defer rows.Close()
		images := []AgentTaskImage{}
		for rows.Next() {
			var item AgentTaskImage
			if err := rows.Scan(&item.ID, &item.Name, &item.MimeType, &item.SizeBytes); err != nil {
				return AgentTaskImageList{}, err
			}
			images = append(images, item)
		}
		if err := rows.Err(); err != nil {
			return AgentTaskImageList{}, err
		}
		return AgentTaskImageList{TaskID: taskID, Images: images}, tx.Commit()
	}
	rows, err := tx.QueryContext(ctx, "SELECT id, name, "+mimeCol+", "+col+" FROM task_images WHERE task_id = ? ORDER BY id", taskID)
	if err != nil {
		return AgentTaskImageList{}, err
	}
	defer rows.Close()
	images := []AgentTaskImage{}
	for rows.Next() {
		var item AgentTaskImage
		var raw []byte
		if err := rows.Scan(&item.ID, &item.Name, &item.MimeType, &raw); err != nil {
			return AgentTaskImageList{}, err
		}
		item.SizeBytes = len(raw)
		item.DataBase64 = base64.StdEncoding.EncodeToString(raw)
		images = append(images, item)
	}
	if err := rows.Err(); err != nil {
		return AgentTaskImageList{}, err
	}
	return AgentTaskImageList{TaskID: taskID, Images: images}, tx.Commit()
}

type AgentAttachImageResult struct {
	Change
	TaskID int64          `json:"taskId"`
	Image  AgentTaskImage `json:"image"`
}

func (s *Store) AgentAttachTaskImage(ctx context.Context, allowed []int64, taskID int64, name string, data []byte) (AgentAttachImageResult, error) {
	if len(allowed) == 0 || taskID < 1 {
		return AgentAttachImageResult{}, ErrNotFound
	}
	if len(data) == 0 || len(data) > MaxImageBytes {
		return AgentAttachImageResult{}, InvalidInput("请选择不超过 10 MB 的图片。")
	}
	mimeType, preview, err := makeThumbnail(data)
	if err != nil {
		return AgentAttachImageResult{}, err
	}
	cleanName := imageName(name)
	shaHex := computeSHA256Hex(data)
	sizeBytes := int64(len(data))
	var imageID int64
	change, err := s.write(ctx, func(tx *sql.Tx) (Change, error) {
		if err := requireAllowedProjects(ctx, tx, allowed, taskID); err != nil {
			return Change{}, err
		}
		if err := checkImageRoom(ctx, tx, taskID, 1); err != nil {
			return Change{}, err
		}
		if err := tx.QueryRowContext(ctx,
			"INSERT INTO task_images(task_id, name, mime, original, thumbnail, sha256, size_bytes) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id",
			taskID, cleanName, mimeType, data, preview, shaHex, sizeBytes).Scan(&imageID); err != nil {
			return Change{}, err
		}
		if err := updateTaskImageStatsTx(ctx, tx, taskID); err != nil {
			return Change{}, err
		}
		task, err := readTask(ctx, tx, taskID)
		if err != nil {
			return Change{}, err
		}
		return Change{Tasks: []Task{task}}, nil
	})
	if err != nil {
		return AgentAttachImageResult{}, err
	}
	return AgentAttachImageResult{
		Change: change,
		TaskID: taskID,
		Image: AgentTaskImage{
			ID:        imageID,
			Name:      cleanName,
			MimeType:  mimeType,
			SizeBytes: len(data),
		},
	}, nil
}

// --- Scoped Agent lease, run queue, backlink, and focus capabilities ---

type AgentReleaseLeaseInput struct {
	TaskID    int64  `json:"taskId" jsonschema:"Task ID whose active lease should be released"`
	RunID     int64  `json:"runId" jsonschema:"Active run ID returned by weave_claim_task"`
	SessionID string `json:"sessionId,omitempty" jsonschema:"Session ID matching the claimed run (required when the lease is session-locked)"`
	Reason    string `json:"reason,omitempty" jsonschema:"Optional reason for releasing the lease"`
	RequestID string `json:"requestId,omitempty" jsonschema:"Optional UUID for idempotent retry"`
}

type AgentReleaseLeaseResult struct {
	Change
	Task Task    `json:"task"`
	Run  TaskRun `json:"run"`
}

// AgentReleaseLease lets an Agent cleanly release its own running lease,
// marking the run failed with reviewNote "released by agent" (plus ": <reason>"
// when given) and restoring the task status to todo if it was doing.
func (s *Store) AgentReleaseLease(ctx context.Context, allowed []int64, input AgentReleaseLeaseInput) (AgentReleaseLeaseResult, error) {
	if len(allowed) == 0 || input.TaskID < 1 || input.RunID < 1 {
		return AgentReleaseLeaseResult{}, ErrNotFound
	}
	sessionID, err := validateShortText("sessionId", input.SessionID, maxRunShortRunes)
	if err != nil {
		return AgentReleaseLeaseResult{}, err
	}
	reason, err := validateShortText("reason", input.Reason, maxRunTextRunes)
	if err != nil {
		return AgentReleaseLeaseResult{}, err
	}
	note := "released by agent"
	if reason != "" {
		note = "released by agent: " + reason
		if utf8.RuneCountInString(note) > maxRunTextRunes {
			return AgentReleaseLeaseResult{}, InvalidInput(fmt.Sprintf("reason 最多 %d 个字符。", maxRunTextRunes-len("released by agent: ")))
		}
	}
	nowStr := nowUTC()

	var outTask Task
	var outRun TaskRun
	change, meta, err := s.writeTaskChangeWithMeta(ctx, allowed, input.RequestID, "release-lease", input.TaskID, 0, input, func(tx *sql.Tx) (Change, *taskWriteMeta, error) {
		run, err := readTaskRunByID(ctx, tx, input.RunID)
		if err != nil {
			return Change{}, nil, err
		}
		if run.TaskID != input.TaskID {
			return Change{}, nil, ErrNotFound
		}
		if run.Status != RunRunning {
			return Change{}, nil, ErrInvalidRunState
		}
		if run.SessionID != "" && sessionID != run.SessionID {
			return Change{}, nil, ErrLeaseOwnershipMismatch
		}
		if _, err := tx.ExecContext(ctx, `UPDATE task_runs
			SET status = 'failed', review_note = ?, lease_expires_at = '', finished_at = ?
			WHERE id = ?`, note, nowStr, run.ID); err != nil {
			return Change{}, nil, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE tasks
			SET status = CASE WHEN status = 'doing' THEN 'todo' ELSE status END,
			    updated_at = ?, version = version + 1
			WHERE id = ?`, nowStr, input.TaskID); err != nil {
			return Change{}, nil, err
		}
		outRun, err = readTaskRunByID(ctx, tx, run.ID)
		if err != nil {
			return Change{}, nil, err
		}
		outTask, err = readTask(ctx, tx, input.TaskID)
		if err != nil {
			return Change{}, nil, err
		}
		runCopy := outRun
		return Change{Tasks: []Task{outTask}}, &taskWriteMeta{Run: &runCopy}, nil
	})
	if err != nil {
		return AgentReleaseLeaseResult{}, err
	}
	if outTask.ID == 0 && len(change.Tasks) > 0 {
		outTask = change.Tasks[0]
	}
	if outRun.ID == 0 && meta != nil && meta.Run != nil {
		outRun = *meta.Run
	}
	return AgentReleaseLeaseResult{Change: change, Task: outTask, Run: outRun}, nil
}

type AgentRunItem struct {
	Run              TaskRun `json:"run"`
	TaskID           int64   `json:"taskId"`
	TaskTitle        string  `json:"taskTitle"`
	TaskStatus       string  `json:"taskStatus"`
	TaskVersion      int     `json:"taskVersion"`
	ProjectID        int64   `json:"projectId"`
	ProjectName      string  `json:"projectName"`
	ReviewNote       string  `json:"reviewNote,omitempty"`
	LeaseExpiresAt   string  `json:"leaseExpiresAt,omitempty"`
	RemainingSeconds int64   `json:"remainingSeconds,omitempty"`
	AcceptanceTotal  int     `json:"acceptanceTotal,omitempty"`
	AcceptanceDone   int     `json:"acceptanceDone,omitempty"`
}

type AgentListRunsResult struct {
	GeneratedAt string         `json:"generatedAt"`
	Runs        []AgentRunItem `json:"runs"`
	Total       int            `json:"total"`
}

// AgentListRuns returns task runs across granted projects filtered by status:
// "" returns unexpired running and review runs; otherwise any valid run status
// ("running", "review", "approved", "rejected", "failed") is accepted.
func (s *Store) AgentListRuns(ctx context.Context, allowed []int64, projectID int64, status string, limit int) (AgentListRunsResult, error) {
	if len(allowed) == 0 {
		return AgentListRunsResult{}, ErrNotFound
	}
	if projectID != 0 && !projectInScope(allowed, projectID) {
		return AgentListRunsResult{}, ErrNotFound
	}
	status = strings.TrimSpace(status)
	if status != "" {
		if err := validateRunStatus(status); err != nil {
			return AgentListRunsResult{}, err
		}
	}
	if limit == 0 {
		limit = defaultAgentRunLimit
	}
	if limit < 1 || limit > maxAgentRunLimit {
		return AgentListRunsResult{}, InvalidInput("运行记录查询数量须在 1 到 200 之间。")
	}

	now := time.Now().UTC()
	nowStr := now.Format(time.RFC3339)
	projPlaceholders := strings.TrimSuffix(strings.Repeat("?,", len(allowed)), ",")
	args := make([]any, 0, len(allowed)+3)
	var where []string
	where = append(where, "t.project_id IN ("+projPlaceholders+")")
	for _, pid := range allowed {
		args = append(args, pid)
	}
	if projectID != 0 {
		where = append(where, "t.project_id = ?")
		args = append(args, projectID)
	} else {
		where = append(where, "p.archived = 0")
	}
	switch status {
	case "":
		where = append(where, "(r.status = 'review' OR (r.status = 'running' AND (r.lease_expires_at = '' OR r.lease_expires_at > ?)))")
		args = append(args, nowStr)
	case RunRunning:
		where = append(where, "(r.status = 'running' AND (r.lease_expires_at = '' OR r.lease_expires_at > ?))")
		args = append(args, nowStr)
	case RunFailed:
		where = append(where, "(r.status = 'failed' OR (r.status = 'running' AND r.lease_expires_at != '' AND r.lease_expires_at <= ?))")
		args = append(args, nowStr)
	default:
		where = append(where, "r.status = ?")
		args = append(args, status)
	}

	query := `SELECT
		r.id, r.task_id, r.agent_name, r.session_id, r.status,
		r.branch, r.commit_sha, r.diff_summary, r.test_summary, r.artifact_links,
		r.review_note, r.lease_expires_at, r.heartbeat_at, r.started_at, r.finished_at,
		t.title, t.status, t.version, t.project_id, p.name, t.acceptance_total, t.acceptance_done
		FROM task_runs AS r
		JOIN tasks AS t ON t.id = r.task_id
		JOIN projects AS p ON p.id = t.project_id
		WHERE ` + strings.Join(where, " AND ") + `
		ORDER BY r.id DESC`

	rows, err := s.reader().QueryContext(ctx, query, args...)
	if err != nil {
		return AgentListRunsResult{}, err
	}
	defer rows.Close()

	items := []AgentRunItem{}
	for rows.Next() {
		var item AgentRunItem
		var rawArtifacts string
		if err := rows.Scan(
			&item.Run.ID, &item.Run.TaskID, &item.Run.AgentName, &item.Run.SessionID, &item.Run.Status,
			&item.Run.Branch, &item.Run.CommitSHA, &item.Run.DiffSummary, &item.Run.TestSummary, &rawArtifacts,
			&item.Run.ReviewNote, &item.Run.LeaseExpiresAt, &item.Run.HeartbeatAt, &item.Run.StartedAt, &item.Run.FinishedAt,
			&item.TaskTitle, &item.TaskStatus, &item.TaskVersion, &item.ProjectID, &item.ProjectName, &item.AcceptanceTotal, &item.AcceptanceDone,
		); err != nil {
			return AgentListRunsResult{}, err
		}
		item.Run.ArtifactLinks = decodeTaskLinks(rawArtifacts)
		if item.Run.Status == RunRunning && item.Run.LeaseExpiresAt != "" && item.Run.LeaseExpiresAt <= nowStr {
			item.Run.Status = RunFailed
			if item.Run.ReviewNote == "" {
				item.Run.ReviewNote = "lease expired"
			}
		}
		item.TaskID = item.Run.TaskID
		item.ReviewNote = item.Run.ReviewNote
		item.LeaseExpiresAt = item.Run.LeaseExpiresAt
		if item.Run.Status == RunRunning && item.Run.LeaseExpiresAt != "" {
			if expires, ok := parseOptionalRFC3339(item.Run.LeaseExpiresAt); ok {
				rem := int64(math.Ceil(expires.Sub(now).Seconds()))
				if rem < 0 {
					rem = 0
				}
				item.RemainingSeconds = rem
			}
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return AgentListRunsResult{}, err
	}

	sort.Slice(items, func(i, j int) bool {
		a, b := items[i], items[j]
		aRunning, bRunning := a.Run.Status == RunRunning, b.Run.Status == RunRunning
		if aRunning != bRunning {
			return aRunning
		}
		if aRunning {
			if a.Run.LeaseExpiresAt != b.Run.LeaseExpiresAt {
				if a.Run.LeaseExpiresAt == "" {
					return false
				}
				if b.Run.LeaseExpiresAt == "" {
					return true
				}
				return a.Run.LeaseExpiresAt < b.Run.LeaseExpiresAt
			}
			return a.Run.ID > b.Run.ID
		}
		if a.Run.FinishedAt != b.Run.FinishedAt {
			return a.Run.FinishedAt > b.Run.FinishedAt
		}
		return a.Run.ID > b.Run.ID
	})

	total := len(items)
	if len(items) > limit {
		items = items[:limit]
	}
	return AgentListRunsResult{
		GeneratedAt: nowStr,
		Runs:        items,
		Total:       total,
	}, nil
}

// AgentTaskBacklinks returns backlinks for a task in allowed projects,
// omitting backlinks from non-granted projects.
func (s *Store) AgentTaskBacklinks(ctx context.Context, allowed []int64, taskID int64) (TaskBacklinksResult, error) {
	if len(allowed) == 0 || taskID < 1 {
		return TaskBacklinksResult{}, ErrNotFound
	}
	var projectID int64
	if err := s.reader().QueryRowContext(ctx, "SELECT project_id FROM tasks WHERE id = ?", taskID).Scan(&projectID); errors.Is(err, sql.ErrNoRows) {
		return TaskBacklinksResult{}, ErrNotFound
	} else if err != nil {
		return TaskBacklinksResult{}, err
	}
	if !projectInScope(allowed, projectID) {
		return TaskBacklinksResult{}, ErrNotFound
	}
	res, err := s.TaskBacklinks(ctx, taskID)
	if err != nil {
		return TaskBacklinksResult{}, err
	}
	filtered := make([]TaskBacklink, 0, len(res.Backlinks))
	for _, b := range res.Backlinks {
		if projectInScope(allowed, b.ProjectID) {
			filtered = append(filtered, b)
		}
	}
	res.Backlinks = filtered
	return res, nil
}

type AgentLogFocusResult struct {
	Change
	Task         Task  `json:"task"`
	FocusSeconds int64 `json:"focusSeconds"`
}

// AgentLogFocus atomically increments focus_seconds by 1..28800 seconds on a
// task in allowed projects with optional requestId idempotency.
func (s *Store) AgentLogFocus(ctx context.Context, allowed []int64, taskID, seconds int64, requestID string) (AgentLogFocusResult, error) {
	if len(allowed) == 0 || taskID < 1 {
		return AgentLogFocusResult{}, ErrNotFound
	}
	if seconds < minFocusSeconds || seconds > maxFocusSeconds {
		return AgentLogFocusResult{}, InvalidInput("专注时长须在 1 到 28800 秒（8 小时）之间。")
	}
	nowStr := nowUTC()
	input := struct {
		TaskID  int64
		Seconds int64
	}{taskID, seconds}
	change, _, err := s.writeTaskChangeWithMeta(ctx, allowed, requestID, "log-focus", taskID, 0, input, func(tx *sql.Tx) (Change, *taskWriteMeta, error) {
		if _, err := tx.ExecContext(ctx, `UPDATE tasks
			SET focus_seconds = focus_seconds + ?, updated_at = ?, version = version + 1
			WHERE id = ?`, seconds, nowStr, taskID); err != nil {
			return Change{}, nil, err
		}
		updated, err := readTask(ctx, tx, taskID)
		if err != nil {
			return Change{}, nil, err
		}
		return Change{Tasks: []Task{updated}}, nil, nil
	})
	if err != nil {
		return AgentLogFocusResult{}, err
	}
	var outTask Task
	if len(change.Tasks) > 0 {
		outTask = change.Tasks[0]
	}
	return AgentLogFocusResult{
		Change:       change,
		Task:         outTask,
		FocusSeconds: outTask.FocusSeconds,
	}, nil
}
