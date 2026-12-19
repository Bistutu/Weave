package workspace

import (
	"context"
	"database/sql"
	"strings"
	"unicode/utf8"
)

const fts5TableSchema = `
CREATE VIRTUAL TABLE IF NOT EXISTS tasks_fts USING fts5(
  title, notes, owner, markers, tags, link, links,
  content='tasks', content_rowid='id',
  tokenize='trigram'
);
CREATE TRIGGER IF NOT EXISTS tasks_fts_ai AFTER INSERT ON tasks BEGIN
  INSERT INTO tasks_fts(rowid, title, notes, owner, markers, tags, link, links)
  VALUES (new.id, new.title, new.notes, new.owner, new.markers, new.tags, new.link, new.links);
END;
CREATE TRIGGER IF NOT EXISTS tasks_fts_ad AFTER DELETE ON tasks BEGIN
  INSERT INTO tasks_fts(tasks_fts, rowid, title, notes, owner, markers, tags, link, links)
  VALUES ('delete', old.id, old.title, old.notes, old.owner, old.markers, old.tags, old.link, old.links);
END;
CREATE TRIGGER IF NOT EXISTS tasks_fts_au AFTER UPDATE OF title, notes, owner, markers, tags, link, links ON tasks BEGIN
  INSERT INTO tasks_fts(tasks_fts, rowid, title, notes, owner, markers, tags, link, links)
  VALUES ('delete', old.id, old.title, old.notes, old.owner, old.markers, old.tags, old.link, old.links);
  INSERT INTO tasks_fts(rowid, title, notes, owner, markers, tags, link, links)
  VALUES (new.id, new.title, new.notes, new.owner, new.markers, new.tags, new.link, new.links);
END;
`

func detectFTS5(ctx context.Context, db *sql.DB) bool {
	var enabled int
	if err := db.QueryRowContext(ctx, "SELECT sqlite_compileoption_used('ENABLE_FTS5')").Scan(&enabled); err != nil {
		return false
	}
	return enabled == 1
}

// FTS5Enabled reports whether this Store opened with SQLite FTS5 trigram indexing active.
func (s *Store) FTS5Enabled() bool {
	return s.fts5
}

func ensureFTS5Schema(ctx context.Context, tx *sql.Tx) error {
	var existed bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tasks_fts')").Scan(&existed); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, fts5TableSchema); err != nil {
		return err
	}
	if !existed {
		var hasTasks bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM tasks LIMIT 1)").Scan(&hasTasks); err != nil {
			return err
		}
		if hasTasks {
			if _, err := tx.ExecContext(ctx, "INSERT INTO tasks_fts(tasks_fts) VALUES('rebuild')"); err != nil {
				return err
			}
		}
	}
	return nil
}

// canRouteToFTS5 returns true when a normalized search term has at least 3 runes
// (the SQLite FTS5 trigram minimum) and has no Unicode case-folding edge cases
// that trigram's ASCII-only case folding would miss.
// Short terms (< 3 runes, e.g. "同步", "发布") always stay on the normalized LIKE/instr path.
func canRouteToFTS5(term searchTerm) bool {
	if term.idPrefix != "" {
		return false
	}
	if utf8.RuneCountInString(term.text) < 3 {
		return false
	}
	return isCaseInvariantNonASCII(term.text) || isPureASCII(term.text)
}

func fts5PhraseLiteral(term string) string {
	return `"` + strings.ReplaceAll(term, `"`, `""`) + `"`
}
