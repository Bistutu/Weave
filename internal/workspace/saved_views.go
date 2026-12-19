package workspace

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"unicode/utf8"
)

const savedViewsSchema = `
CREATE TABLE IF NOT EXISTS saved_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  query TEXT NOT NULL,
  project_id INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS saved_views_by_position ON saved_views(position, id);
`

func validateSavedViewName(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	if name == "" || strings.ContainsAny(name, "\r\n") || utf8.RuneCountInString(name) > 60 {
		return "", InvalidInput("视图名称须为单行、1 到 60 个字符。")
	}
	return name, nil
}

func validateSavedViewQuery(raw string) (string, error) {
	query := strings.TrimSpace(raw)
	if query == "" || utf8.RuneCountInString(query) > 500 {
		return "", InvalidInput("筛选条件须为 1 到 500 个字符。")
	}
	if _, err := parseFilterExpr(query); err != nil {
		return "", err
	}
	return query, nil
}

func readSavedViews(ctx context.Context, tx *sql.Tx) ([]SavedView, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id, name, query, project_id, position, created_at, updated_at
		FROM saved_views ORDER BY position, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	views := []SavedView{}
	for rows.Next() {
		var v SavedView
		if err := rows.Scan(&v.ID, &v.Name, &v.Query, &v.ProjectID, &v.Position, &v.CreatedAt, &v.UpdatedAt); err != nil {
			return nil, err
		}
		views = append(views, v)
	}
	return views, rows.Err()
}

func (s *Store) ListSavedViews(ctx context.Context) ([]SavedView, error) {
	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	views, err := readSavedViews(ctx, tx)
	if err != nil {
		return nil, err
	}
	return views, tx.Commit()
}

func (s *Store) CreateSavedView(ctx context.Context, input SavedViewInput) (SavedView, int64, error) {
	name, err := validateSavedViewName(input.Name)
	if err != nil {
		return SavedView{}, 0, err
	}
	query, err := validateSavedViewQuery(input.Query)
	if err != nil {
		return SavedView{}, 0, err
	}
	if input.ProjectID < 0 {
		return SavedView{}, 0, InvalidInput("项目编号无效。")
	}
	var view SavedView
	change, err := s.write(ctx, func(tx *sql.Tx) (Change, error) {
		if input.ProjectID > 0 {
			var exists bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?)", input.ProjectID).Scan(&exists); err != nil {
				return Change{}, err
			}
			if !exists {
				return Change{}, InvalidInput("项目已不存在，请选择其他项目。")
			}
		}
		var pos int64
		if input.Position != nil {
			pos = *input.Position
		} else {
			if err := tx.QueryRowContext(ctx, "SELECT COALESCE(MAX(position), 0) + 1 FROM saved_views").Scan(&pos); err != nil {
				return Change{}, err
			}
		}
		now := nowUTC()
		err := tx.QueryRowContext(ctx, `INSERT INTO saved_views(name, query, project_id, position, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
			name, query, input.ProjectID, pos, now, now).Scan(&view.ID)
		if err != nil {
			return Change{}, err
		}
		view.Name = name
		view.Query = query
		view.ProjectID = input.ProjectID
		view.Position = pos
		view.CreatedAt = now
		view.UpdatedAt = now
		return Change{Reload: true}, nil
	})
	if err != nil {
		return SavedView{}, 0, err
	}
	return view, change.Revision, nil
}

func (s *Store) UpdateSavedView(ctx context.Context, id int64, patch SavedViewPatch) (SavedView, int64, error) {
	if patch.Name == nil && patch.Query == nil && patch.ProjectID == nil && patch.Position == nil {
		return SavedView{}, 0, InvalidInput("请提供要修改的视图字段。")
	}
	var view SavedView
	change, err := s.write(ctx, func(tx *sql.Tx) (Change, error) {
		err := tx.QueryRowContext(ctx, `SELECT id, name, query, project_id, position, created_at, updated_at
			FROM saved_views WHERE id = ?`, id).
			Scan(&view.ID, &view.Name, &view.Query, &view.ProjectID, &view.Position, &view.CreatedAt, &view.UpdatedAt)
		if errors.Is(err, sql.ErrNoRows) {
			return Change{}, ErrNotFound
		}
		if err != nil {
			return Change{}, err
		}
		if patch.Name != nil {
			name, err := validateSavedViewName(*patch.Name)
			if err != nil {
				return Change{}, err
			}
			view.Name = name
		}
		if patch.Query != nil {
			query, err := validateSavedViewQuery(*patch.Query)
			if err != nil {
				return Change{}, err
			}
			view.Query = query
		}
		if patch.ProjectID != nil {
			if *patch.ProjectID < 0 {
				return Change{}, InvalidInput("项目编号无效。")
			}
			if *patch.ProjectID > 0 {
				var exists bool
				if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?)", *patch.ProjectID).Scan(&exists); err != nil {
					return Change{}, err
				}
				if !exists {
					return Change{}, InvalidInput("项目已不存在，请选择其他项目。")
				}
			}
			view.ProjectID = *patch.ProjectID
		}
		if patch.Position != nil {
			view.Position = *patch.Position
		}
		view.UpdatedAt = nowUTC()
		_, err = tx.ExecContext(ctx, `UPDATE saved_views SET name = ?, query = ?, project_id = ?, position = ?, updated_at = ?
			WHERE id = ?`, view.Name, view.Query, view.ProjectID, view.Position, view.UpdatedAt, view.ID)
		if err != nil {
			return Change{}, err
		}
		return Change{Reload: true}, nil
	})
	if err != nil {
		return SavedView{}, 0, err
	}
	return view, change.Revision, nil
}

func (s *Store) DeleteSavedView(ctx context.Context, id int64) (int64, error) {
	change, err := s.write(ctx, func(tx *sql.Tx) (Change, error) {
		res, err := tx.ExecContext(ctx, "DELETE FROM saved_views WHERE id = ?", id)
		if err != nil {
			return Change{}, err
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return Change{}, err
		}
		if affected == 0 {
			return Change{}, ErrNotFound
		}
		return Change{Reload: true}, nil
	})
	if err != nil {
		return 0, err
	}
	return change.Revision, nil
}
