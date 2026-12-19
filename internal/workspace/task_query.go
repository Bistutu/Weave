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
}

type TaskPage struct {
	Revision  int64  `json:"revision"`
	Tasks     []Task `json:"tasks"`
	NextAfter int64  `json:"nextAfterId,omitempty"`
}

func readProjects(ctx context.Context, tx *sql.Tx, legacyOrder bool) ([]Project, error) {
	query := "SELECT id, name, color, version, position FROM projects ORDER BY position, id"
	if legacyOrder {
		query = "SELECT id, name, color, version, id FROM projects ORDER BY id"
	}
	rows, err := tx.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	projects := []Project{}
	for rows.Next() {
		var project Project
		if err := rows.Scan(&project.ID, &project.Name, &project.Color, &project.Version, &project.Position); err != nil {
			return nil, err
		}
		projects = append(projects, project)
	}
	return projects, rows.Err()
}

func (s *Store) ListProjects(ctx context.Context) (ProjectList, error) {
	var list ProjectList
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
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
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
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
	page.Tasks, page.NextAfter, err = readTaskPage(ctx, tx, query)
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
	return page, tx.Commit()
}

func readTaskPage(ctx context.Context, tx *sql.Tx, query TaskQuery) ([]Task, int64, error) {
	terms, _, err := parseSearchTerms(query.Text)
	if err != nil {
		return nil, 0, err
	}
	columns := taskSummaryColumns
	if len(terms) > 0 {
		columns = taskColumns + ", notes, link"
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
		appendSearchSQLFilter(&clauses, &args, terms)
	}
	q := "SELECT " + columns + " FROM tasks WHERE " + strings.Join(clauses, " AND ") + " ORDER BY id"
	if len(terms) == 0 {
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
		if len(terms) > 0 {
			var rawMarkers, fullNotes, fullLink string
			task.DependsOn = emptyDependencies
			if err := rows.Scan(&task.ID, &task.ProjectID, &task.Title, &task.Status, &task.Priority,
				&rawMarkers, &task.Owner, &task.Version, &task.ParentID, &task.Position, &fullNotes, &fullLink); err != nil {
				return nil, 0, err
			}
			matched, _, _ := matchTaskFields(task.ID, task.Title, fullNotes, task.Owner, rawMarkers, fullLink, terms)
			if !matched {
				continue
			}
			task.Markers = decodeMarkers(rawMarkers)
			task.NoteSnippet = noteSnippet(fullNotes)
			task.HasLink = fullLink != ""
		} else if err := scanTask(rows, &task, false); err != nil {
			return nil, 0, err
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
	q := "SELECT task_id, prerequisite_id FROM dependencies WHERE task_id IN (" + placeholders + ")"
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
	for rows.Next() {
		var id, dependency int64
		if err := rows.Scan(&id, &dependency); err != nil {
			return err
		}
		index, found := positions[id]
		if !found {
			return fmt.Errorf("unexpected task dependency for %d", id)
		}
		tasks[index].DependsOn = append(tasks[index].DependsOn, dependency)
	}
	return rows.Err()
}
