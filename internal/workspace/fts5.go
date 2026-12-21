package workspace

import (
	"context"
	"database/sql"
	"strings"
	"unicode/utf8"
)

// normalizedFTS5TableSchema uses internal-content FTS5 populated in Go with
// normalizeSearchText-folded text (portable down to SQLite 3.40.1 without
// contentless_delete=1). Removing content='tasks' and triggers eliminates both
// the OR ... GLOB full-table scan and FTS5 churn on non-text mutations.
const normalizedFTS5TableSchema = `
CREATE VIRTUAL TABLE IF NOT EXISTS tasks_fts USING fts5(
  title, notes, owner, markers, tags, link, links,
  tokenize='trigram'
);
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
	var tableSQL string
	err := tx.QueryRowContext(ctx, "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tasks_fts'").Scan(&tableSQL)
	if err != nil && err != sql.ErrNoRows {
		return err
	}
	if err == nil && !strings.Contains(tableSQL, "content=") {
		return nil
	}
	return rebuildSearchAndRefsTx(ctx, tx, true)
}

// canRouteToFTS5 returns true when a normalized search term has at least 3 runes
// (the SQLite FTS5 trigram minimum). Because tasks_fts stores Go-normalized
// text (full-width ASCII folded + Unicode lowercased), every >= 3-rune term can
// route to FTS5 with zero false negatives.
func canRouteToFTS5(term searchTerm) bool {
	if term.idPrefix != "" {
		return false
	}
	return utf8.RuneCountInString(term.text) >= 3
}

func fts5PhraseLiteral(term string) string {
	return `"` + strings.ReplaceAll(term, `"`, `""`) + `"`
}
