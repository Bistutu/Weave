package workspace

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
)

type ProjectList struct {
	Revision int64     `json:"revision"`
	Projects []Project `json:"projects"`
}

type TaskQuery struct {
	ProjectID int64
	AfterID   int64
	Limit     int
	Text      string
	Status    string
	Priority  string
	Tag       string
}

type TaskPage struct {
	Revision  int64  `json:"revision"`
	Tasks     []Task `json:"tasks"`
	NextAfter int64  `json:"nextAfterId,omitempty"`
}

func readProjects(ctx context.Context, tx *sql.Tx, legacyOrder bool) ([]Project, error) {
	return readProjectsWithLegacy(ctx, tx, legacyOrder, false)
}

func readProjectsWithLegacy(ctx context.Context, tx *sql.Tx, legacyOrder, legacyV10 bool) ([]Project, error) {
	query := "SELECT id, name, color, archived, version, position FROM projects ORDER BY position, id"
	switch {
	case legacyOrder:
		query = "SELECT id, name, color, 0, version, id FROM projects ORDER BY id"
	case legacyV10:
		query = "SELECT id, name, color, 0, version, position FROM projects ORDER BY position, id"
	}
	rows, err := tx.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	projects := []Project{}
	for rows.Next() {
		var project Project
		var archivedInt int
		if err := rows.Scan(&project.ID, &project.Name, &project.Color, &archivedInt, &project.Version, &project.Position); err != nil {
			return nil, err
		}
		project.Archived = archivedInt != 0
		projects = append(projects, project)
	}
	return projects, rows.Err()
}

func (s *Store) ListProjects(ctx context.Context) (ProjectList, error) {
	var list ProjectList
	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return list, err
	}
	defer tx.Rollback()
	if err := tx.QueryRowContext(ctx, "SELECT revision FROM workspace_meta").Scan(&list.Revision); err != nil {
		return list, err
	}
	list.Projects, err = readProjects(ctx, tx, false)
	if err != nil {
		return list, err
	}
	return list, tx.Commit()
}

// ListTasks reads a stable ID page and hydrates the dependencies for that page
// in the same transaction. Layout changes have no effect on the cursor.
func (s *Store) ListTasks(ctx context.Context, query TaskQuery) (TaskPage, error) {
	return s.listTasks(ctx, query, false)
}

func (s *Store) listTasks(ctx context.Context, query TaskQuery, projectOnly bool) (TaskPage, error) {
	var page TaskPage
	if query.ProjectID < 0 || query.AfterID < 0 || query.Limit < 1 || query.Limit > 200 {
		return page, InvalidInput("项目、翻页位置或数量无效，每页可读取 1 到 200 项。")
	}
	if query.Status != "" {
		if err := validateStatus(query.Status); err != nil {
			return page, err
		}
	}
	if query.Priority != "" {
		if err := validatePriority(query.Priority); err != nil {
			return page, err
		}
	}
	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return page, err
	}
	defer tx.Rollback()
	if !projectOnly {
		if err := tx.QueryRowContext(ctx, "SELECT revision FROM workspace_meta").Scan(&page.Revision); err != nil {
			return page, err
		}
	}
	if query.ProjectID != 0 {
		var found bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?)", query.ProjectID).Scan(&found); err != nil {
			return page, err
		}
		if !found {
			return page, ErrNotFound
		}
	}
	page.Tasks, page.NextAfter, err = readTaskPage(ctx, tx, query, s.fts5)
	if err != nil {
		return page, err
	}
	var scope int64
	if projectOnly {
		scope = query.ProjectID
	}
	if err := readPageDependencies(ctx, tx, page.Tasks, scope); err != nil {
		return page, err
	}
	byID := make(map[int64]int, len(page.Tasks))
	for i, t := range page.Tasks {
		byID[t.ID] = i
	}
	if err := fillSnapshotActiveRuns(ctx, tx, page.Tasks, byID, nowUTC()); err != nil {
		return page, err
	}
	return page, tx.Commit()
}

func readTaskPage(ctx context.Context, tx *sql.Tx, query TaskQuery, useFTS5 bool) ([]Task, int64, error) {
	terms, _, err := parseSearchTerms(query.Text)
	if err != nil {
		return nil, 0, err
	}
	filterTag := strings.TrimSpace(query.Tag)
	normFilterTag := normalizeSearchText(filterTag)
	needsFullRow := len(terms) > 0
	columns := taskSummaryColumns
	if needsFullRow {
		columns = taskColumns + ", notes, link, links"
	}
	clauses := []string{"id > ?"}
	args := []any{query.AfterID}
	if query.ProjectID != 0 {
		clauses = append(clauses, "project_id = ?")
		args = append(args, query.ProjectID)
	}
	if query.Status != "" {
		clauses = append(clauses, "status = ?")
		args = append(args, query.Status)
	}
	if query.Priority != "" {
		clauses = append(clauses, "priority = ?")
		args = append(args, query.Priority)
	}
	if len(terms) > 0 {
		appendSearchSQLFilter(&clauses, &args, terms, useFTS5)
	}
	q := "SELECT " + columns + " FROM tasks WHERE " + strings.Join(clauses, " AND ") + " ORDER BY id"
	if len(terms) == 0 && filterTag == "" {
		q += " LIMIT ?"
		args = append(args, query.Limit+1)
	}
	rows, err := tx.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	tasks := make([]Task, 0, query.Limit)
	for rows.Next() {
		var task Task
		if needsFullRow {
			var rawMarkers, rawTags, rawCriteria, fullNotes, fullLink, rawLinks string
			task.DependsOn = emptyDependencies
			if err := rows.Scan(&task.ID, &task.ProjectID, &task.Title, &task.Status, &task.Priority,
				&rawMarkers, &task.Owner, &task.Version, &task.ParentID, &task.Position, &task.SortKey,
				&task.CreatedAt, &task.UpdatedAt, &task.CompletedAt, &task.DueAt, &task.DeferUntil,
				&task.RecurrenceRule, &rawTags, &rawCriteria, &task.FocusSeconds, &fullNotes, &fullLink, &rawLinks); err != nil {
				return nil, 0, err
			}
			matched, _, _ := matchTaskFields(task.ID, task.Title, fullNotes, task.Owner, rawMarkers, rawTags, fullLink, rawLinks, terms)
			if !matched {
				continue
			}
			task.Markers = decodeMarkers(rawMarkers)
			task.Tags = decodeTags(rawTags)
			criteria := decodeAcceptanceCriteria(rawCriteria)
			task.AcceptanceTotal, task.AcceptanceDone = countAcceptanceCriteria(criteria)
			task.NoteSnippet = noteSnippet(fullNotes)
			task.HasLink = fullLink != "" || (rawLinks != "" && rawLinks != "[]")
		} else if err := scanTask(rows, &task, false); err != nil {
			return nil, 0, err
		}
		if filterTag != "" {
			hasTag := false
			for _, tag := range task.Tags {
				if normalizeSearchText(tag) == normFilterTag {
					hasTag = true
					break
				}
			}
			if !hasTag {
				continue
			}
		}
		if len(tasks) == query.Limit {
			return tasks, tasks[len(tasks)-1].ID, nil
		}
		tasks = append(tasks, task)
	}
	return tasks, 0, rows.Err()
}

func readPageDependencies(ctx context.Context, tx *sql.Tx, tasks []Task, projectID int64) error {
	if len(tasks) == 0 {
		return nil
	}
	params := make([]any, len(tasks))
	positions := make(map[int64]int, len(tasks))
	for index, task := range tasks {
		params[index] = task.ID
		positions[task.ID] = index
	}
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(params)), ",")
	q := "SELECT task_id, prerequisite_id, kind FROM dependencies WHERE task_id IN (" + placeholders + ")"
	if projectID != 0 {
		q += " AND prerequisite_id IN (SELECT id FROM tasks WHERE project_id = ?)"
		params = append(params, projectID)
	}
	q += " ORDER BY task_id, prerequisite_id"
	rows, err := tx.QueryContext(ctx, q, params...)
	if err != nil {
		return err
	}
	defer rows.Close()
	collector := newTaskEdgeCollector()
	for rows.Next() {
		var id, dependency int64
		var kind string
		if err := rows.Scan(&id, &dependency, &kind); err != nil {
			return err
		}
		index, found := positions[id]
		if !found {
			return fmt.Errorf("unexpected task dependency for %d", id)
		}
		collector.add(index, &tasks[index], dependency, kind)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	collector.finalize(tasks)
	return nil
}
