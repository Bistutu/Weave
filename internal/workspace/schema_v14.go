package workspace

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"math"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

const v14TablesAndIndexes = `
CREATE TABLE IF NOT EXISTS task_bodies (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  notes TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  links TEXT NOT NULL DEFAULT '[]',
  acceptance_criteria TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS task_backlinks (
  target_id INTEGER NOT NULL,
  source_id INTEGER NOT NULL,
  PRIMARY KEY (target_id, source_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS task_backlinks_by_source ON task_backlinks(source_id);
CREATE TABLE IF NOT EXISTS task_cjk_bigrams (
  bigram TEXT NOT NULL,
  task_id INTEGER NOT NULL,
  PRIMARY KEY (bigram, task_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS tasks_by_proj_status_completed ON tasks(project_id, status, completed_at);
CREATE INDEX IF NOT EXISTS tasks_overdue_due ON tasks(due_at, id) WHERE status != 'done' AND due_at != '';
CREATE INDEX IF NOT EXISTS task_runs_active ON task_runs(id DESC) WHERE status IN ('review', 'running');
CREATE INDEX IF NOT EXISTS task_deletions_by_deleted_at ON task_deletions(deleted_at DESC);
CREATE INDEX IF NOT EXISTS task_deletions_by_parent_deleted ON task_deletions(parent_id, deleted_at);
DROP INDEX IF EXISTS tasks_by_project;
`

const (
	taskSummaryPackedFlags = `((CASE t.status WHEN 'todo' THEN 0 WHEN 'doing' THEN 1 WHEN 'waiting' THEN 2 WHEN 'review' THEN 3 WHEN 'done' THEN 4 ELSE 0 END) | ((CASE t.priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 WHEN 'low' THEN 4 ELSE 0 END) << 3) | ((CASE t.recurrence_rule WHEN 'daily' THEN 1 WHEN 'weekdays' THEN 2 WHEN 'weekly' THEN 3 WHEN 'monthly' THEN 4 ELSE 0 END) << 6) | ((t.has_link != 0) << 9) | (t.acceptance_total << 10) | (t.acceptance_done << 26) | (t.image_count << 42))`
	taskSummaryColumns     = "t.id, t.project_id, t.title, " + taskSummaryPackedFlags + ", NULLIF(t.markers, ''), NULLIF(t.owner, ''), t.version, COALESCE(t.parent_id, 0), t.position, t.sort_key, t.created_at, NULLIF(t.updated_at, t.created_at), NULLIF(t.completed_at, ''), NULLIF(t.due_at, ''), NULLIF(t.defer_until, ''), NULLIF(t.tags, '[]'), t.focus_seconds, NULLIF(t.note_snippet, ''), t.cover_image_id"
	taskDetailColumns      = taskSummaryColumns + ", NULLIF(b.notes, ''), NULLIF(b.link, ''), NULLIF(b.links, '[]'), NULLIF(b.acceptance_criteria, '[]')"
	taskDetailJoin         = "tasks AS t LEFT JOIN task_bodies AS b ON b.task_id = t.id"
)

type taskSearchText struct {
	title      string
	notes      string
	owner      string
	rawMarkers string
	rawTags    string
	link       string
	rawLinks   string
}

func (a taskSearchText) sameAll(b taskSearchText) bool {
	return a.title == b.title &&
		a.notes == b.notes &&
		a.owner == b.owner &&
		a.rawMarkers == b.rawMarkers &&
		a.rawTags == b.rawTags &&
		a.link == b.link &&
		a.rawLinks == b.rawLinks
}

func (a taskSearchText) sameRefs(b taskSearchText) bool {
	return a.notes == b.notes && a.link == b.link && a.rawLinks == b.rawLinks
}

func computeSHA256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func recomputeTaskDenorm(notes, link, rawLinks, rawCriteria string) (snippet string, hasLink int, accTotal, accDone int) {
	snippet = noteSnippet(notes)
	if link != "" || (rawLinks != "" && rawLinks != "[]") {
		hasLink = 1
	}
	if rawCriteria != "" && rawCriteria != "[]" {
		criteria := decodeAcceptanceCriteria(rawCriteria)
		accTotal, accDone = countAcceptanceCriteria(criteria)
	}
	return
}

func migrateToV14(ctx context.Context, tx *sql.Tx, fts5 bool) error {
	taskCols := []struct {
		col, ddl string
	}{
		{"note_snippet", "ALTER TABLE tasks ADD COLUMN note_snippet TEXT NOT NULL DEFAULT ''"},
		{"has_link", "ALTER TABLE tasks ADD COLUMN has_link INTEGER NOT NULL DEFAULT 0"},
		{"acceptance_total", "ALTER TABLE tasks ADD COLUMN acceptance_total INTEGER NOT NULL DEFAULT 0"},
		{"acceptance_done", "ALTER TABLE tasks ADD COLUMN acceptance_done INTEGER NOT NULL DEFAULT 0"},
		{"image_count", "ALTER TABLE tasks ADD COLUMN image_count INTEGER NOT NULL DEFAULT 0"},
		{"cover_image_id", "ALTER TABLE tasks ADD COLUMN cover_image_id INTEGER NOT NULL DEFAULT 0"},
	}
	for _, c := range taskCols {
		if err := ensureColumn(ctx, tx, "tasks", c.col, c.ddl); err != nil {
			return err
		}
	}
	if err := ensureColumn(ctx, tx, "projects", "revision",
		"ALTER TABLE projects ADD COLUMN revision INTEGER NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	if err := ensureColumn(ctx, tx, "task_images", "sha256",
		"ALTER TABLE task_images ADD COLUMN sha256 TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	if err := ensureColumn(ctx, tx, "task_images", "size_bytes",
		"ALTER TABLE task_images ADD COLUMN size_bytes INTEGER NOT NULL DEFAULT 0"); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, v14TablesAndIndexes); err != nil {
		return err
	}

	// Initialize project revisions from workspace_meta if still zero.
	var wsRev int64
	if err := tx.QueryRowContext(ctx, "SELECT revision FROM workspace_meta").Scan(&wsRev); err != nil {
		return err
	}
	if wsRev > 0 {
		if _, err := tx.ExecContext(ctx, "UPDATE projects SET revision = ? WHERE revision = 0", wsRev); err != nil {
			return err
		}
	}

	// Backfill task_images sha256 & size_bytes for any existing images.
	imgRows, err := tx.QueryContext(ctx, "SELECT id, original FROM task_images WHERE sha256 = ''")
	if err != nil {
		return err
	}
	type imgBackfill struct {
		id   int64
		sha  string
		size int64
	}
	var imgFixes []imgBackfill
	for imgRows.Next() {
		var id int64
		var orig []byte
		if err := imgRows.Scan(&id, &orig); err != nil {
			imgRows.Close()
			return err
		}
		imgFixes = append(imgFixes, imgBackfill{id: id, sha: computeSHA256Hex(orig), size: int64(len(orig))})
	}
	if err := imgRows.Err(); err != nil {
		imgRows.Close()
		return err
	}
	imgRows.Close()
	if len(imgFixes) > 0 {
		stmt, err := tx.PrepareContext(ctx, "UPDATE task_images SET sha256 = ?, size_bytes = ? WHERE id = ?")
		if err != nil {
			return err
		}
		for _, f := range imgFixes {
			if _, err := stmt.ExecContext(ctx, f.sha, f.size, f.id); err != nil {
				stmt.Close()
				return err
			}
		}
		stmt.Close()
	}

	// Move any legacy inline task bodies into task_bodies and clear inline columns
	// on tasks so hot table rows stay compact and avoid 4 KB overflow pages.
	bodyRows, err := tx.QueryContext(ctx, `SELECT t.id, t.notes, t.link, t.links, t.acceptance_criteria,
		COALESCE(b.notes, ''), COALESCE(b.link, ''), COALESCE(b.links, '[]'), COALESCE(b.acceptance_criteria, '[]'),
		b.task_id IS NOT NULL
		FROM tasks AS t LEFT JOIN task_bodies AS b ON b.task_id = t.id
		WHERE b.task_id IS NULL OR t.notes != '' OR t.link != '' OR t.links != '[]' OR t.acceptance_criteria != '[]'`)
	if err != nil {
		return err
	}
	type bodyFix struct {
		id                             int64
		notes, link, links, criteria   string
		snippet                        string
		hasLink, accTotal, accDone     int
		clearLegacy                    bool
	}
	var bodyFixes []bodyFix
	for bodyRows.Next() {
		var f bodyFix
		var tNotes, tLink, tLinks, tCriteria string
		var bNotes, bLink, bLinks, bCriteria string
		var hasBody bool
		if err := bodyRows.Scan(&f.id, &tNotes, &tLink, &tLinks, &tCriteria,
			&bNotes, &bLink, &bLinks, &bCriteria, &hasBody); err != nil {
			bodyRows.Close()
			return err
		}
		f.notes, f.link, f.links, f.criteria = bNotes, bLink, bLinks, bCriteria
		if !hasBody || tNotes != "" {
			f.notes = tNotes
		}
		if !hasBody || tLink != "" {
			f.link = tLink
		}
		if !hasBody || (tLinks != "" && tLinks != "[]") {
			f.links = tLinks
		}
		if f.links == "" {
			f.links = "[]"
		}
		if !hasBody || (tCriteria != "" && tCriteria != "[]") {
			f.criteria = tCriteria
		}
		if f.criteria == "" {
			f.criteria = "[]"
		}
		f.snippet, f.hasLink, f.accTotal, f.accDone = recomputeTaskDenorm(f.notes, f.link, f.links, f.criteria)
		f.clearLegacy = tNotes != "" || tLink != "" || tLinks != "[]" || tCriteria != "[]"
		bodyFixes = append(bodyFixes, f)
	}
	if err := bodyRows.Err(); err != nil {
		bodyRows.Close()
		return err
	}
	bodyRows.Close()
	if len(bodyFixes) > 0 {
		insBody, err := tx.PrepareContext(ctx, `INSERT OR REPLACE INTO task_bodies(task_id, notes, link, links, acceptance_criteria) VALUES (?, ?, ?, ?, ?)`)
		if err != nil {
			return err
		}
		updTask, err := tx.PrepareContext(ctx, `UPDATE tasks SET note_snippet = ?, has_link = ?, acceptance_total = ?, acceptance_done = ?,
			notes = '', link = '', links = '[]', acceptance_criteria = '[]' WHERE id = ?`)
		if err != nil {
			insBody.Close()
			return err
		}
		for _, f := range bodyFixes {
			if _, err := insBody.ExecContext(ctx, f.id, f.notes, f.link, f.links, f.criteria); err != nil {
				insBody.Close()
				updTask.Close()
				return err
			}
			if _, err := updTask.ExecContext(ctx, f.snippet, f.hasLink, f.accTotal, f.accDone, f.id); err != nil {
				insBody.Close()
				updTask.Close()
				return err
			}
		}
		insBody.Close()
		updTask.Close()
	}

	// Backfill image_count and cover_image_id on tasks.
	if _, err := tx.ExecContext(ctx, `UPDATE tasks SET
		image_count = COALESCE((SELECT count(*) FROM task_images AS i WHERE i.task_id = tasks.id), 0),
		cover_image_id = COALESCE((SELECT min(i.id) FROM task_images AS i WHERE i.task_id = tasks.id), 0)`); err != nil {
		return err
	}

	// Rebuild internal-content normalized FTS5 (when enabled), CJK bigrams, and backlinks.
	if err := rebuildSearchAndRefsTx(ctx, tx, fts5); err != nil {
		return err
	}

	_, err = tx.ExecContext(ctx, "PRAGMA user_version = 14")
	return err
}

func rebuildSearchAndRefsTx(ctx context.Context, tx *sql.Tx, fts5 bool) error {
	if fts5 {
		if _, err := tx.ExecContext(ctx, `DROP TRIGGER IF EXISTS tasks_fts_ai;
			DROP TRIGGER IF EXISTS tasks_fts_ad;
			DROP TRIGGER IF EXISTS tasks_fts_au;
			DROP TABLE IF EXISTS tasks_fts;`); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, normalizedFTS5TableSchema); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM task_backlinks; DELETE FROM task_cjk_bigrams;"); err != nil {
		return err
	}
	rows, err := tx.QueryContext(ctx, `SELECT t.id, t.title, COALESCE(b.notes, ''), t.owner, t.markers, t.tags, COALESCE(b.link, ''), COALESCE(b.links, '[]')
		FROM tasks AS t LEFT JOIN task_bodies AS b ON b.task_id = t.id ORDER BY t.id`)
	if err != nil {
		return err
	}
	type seedRow struct {
		id  int64
		txt taskSearchText
	}
	var all []seedRow
	for rows.Next() {
		var r seedRow
		if err := rows.Scan(&r.id, &r.txt.title, &r.txt.notes, &r.txt.owner, &r.txt.rawMarkers, &r.txt.rawTags, &r.txt.link, &r.txt.rawLinks); err != nil {
			rows.Close()
			return err
		}
		all = append(all, r)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()
	if len(all) == 0 {
		return nil
	}

	var ftsStmt *sql.Stmt
	if fts5 {
		ftsStmt, err = tx.PrepareContext(ctx, `INSERT INTO tasks_fts(rowid, title, notes, owner, markers, tags, link, links) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
		if err != nil {
			return err
		}
		defer ftsStmt.Close()
	}
	bgStmt, err := tx.PrepareContext(ctx, "INSERT OR IGNORE INTO task_cjk_bigrams(bigram, task_id) VALUES (?, ?)")
	if err != nil {
		return err
	}
	defer bgStmt.Close()
	blStmt, err := tx.PrepareContext(ctx, "INSERT OR IGNORE INTO task_backlinks(target_id, source_id) VALUES (?, ?)")
	if err != nil {
		return err
	}
	defer blStmt.Close()

	for _, r := range all {
		if ftsStmt != nil {
			if _, err := ftsStmt.ExecContext(ctx, r.id,
				normalizeSearchText(r.txt.title),
				normalizeSearchText(r.txt.notes),
				normalizeSearchText(r.txt.owner),
				normalizeSearchText(r.txt.rawMarkers),
				normalizeSearchText(r.txt.rawTags),
				normalizeSearchText(r.txt.link),
				normalizeSearchText(r.txt.rawLinks)); err != nil {
				return err
			}
		}
		for bg := range extractCJKBigramSet(r.txt) {
			if _, err := bgStmt.ExecContext(ctx, bg, r.id); err != nil {
				return err
			}
		}
		for targetID := range extractBacklinkTargets(r.id, r.txt.notes, r.txt.link, r.txt.rawLinks) {
			if _, err := blStmt.ExecContext(ctx, targetID, r.id); err != nil {
				return err
			}
		}
	}
	return nil
}

func isCJKBigramRune(r rune) bool {
	if r < utf8.RuneSelf {
		return false
	}
	return unicode.Is(unicode.Han, r) ||
		unicode.Is(unicode.Hiragana, r) ||
		unicode.Is(unicode.Katakana, r) ||
		unicode.Is(unicode.Hangul, r)
}

func addCJKBigramRunes(out map[string]struct{}, s string) {
	if s == "" {
		return
	}
	var prev rune
	prevOK := false
	for _, r := range s {
		curOK := isCJKBigramRune(r)
		if prevOK && curOK {
			var buf [utf8.UTFMax * 2]byte
			n := utf8.EncodeRune(buf[:], prev)
			n += utf8.EncodeRune(buf[n:], r)
			out[string(buf[:n])] = struct{}{}
		}
		prev = r
		prevOK = curOK
	}
}

func isPureCJKBigram(s string) bool {
	r1, sz1 := utf8.DecodeRuneInString(s)
	if sz1 == 0 || sz1 == len(s) || !isCJKBigramRune(r1) {
		return false
	}
	r2, sz2 := utf8.DecodeRuneInString(s[sz1:])
	return sz1+sz2 == len(s) && isCJKBigramRune(r2)
}

func extractCJKBigramSet(txt taskSearchText) map[string]struct{} {
	out := make(map[string]struct{})
	addCJKBigramRunes(out, txt.title)
	addCJKBigramRunes(out, txt.notes)
	addCJKBigramRunes(out, txt.owner)
	addCJKBigramRunes(out, txt.rawMarkers)
	addCJKBigramRunes(out, txt.rawTags)
	addCJKBigramRunes(out, txt.link)
	addCJKBigramRunes(out, txt.rawLinks)
	return out
}

func addBacklinkRefsFromString(out map[int64]struct{}, selfID int64, text string) {
	if text == "" {
		return
	}
	// Match word-bounded `#<digits>`
	for i := 0; i < len(text); i++ {
		if text[i] == '#' {
			beforeOK := i == 0 || (!isASCIIWordByte(text[i-1]) && text[i-1] != '#')
			if !beforeOK {
				continue
			}
			j := i + 1
			for j < len(text) && text[j] >= '0' && text[j] <= '9' {
				j++
			}
			if j > i+1 && (j == len(text) || !isASCIIWordByte(text[j])) {
				if id, err := strconv.ParseInt(text[i+1:j], 10, 64); err == nil && id > 0 && id != selfID {
					out[id] = struct{}{}
				}
			}
			i = j - 1
		}
	}
	// Match word-bounded case-insensitive `weave://task/<digits>`
	const prefix = "weave://task/"
	if len(text) < len(prefix)+1 {
		return
	}
	var lower string
	if isPureASCII(text) {
		lower = strings.ToLower(text)
	} else {
		// Check quickly whether "task/" exists case-insensitively before lowercasing full note.
		if !strings.Contains(text, "://") {
			return
		}
		lower = strings.ToLower(text)
	}
	for off := 0; off < len(lower); {
		idx := strings.Index(lower[off:], prefix)
		if idx < 0 {
			break
		}
		pos := off + idx
		beforeOK := pos == 0 || !isASCIIWordByte(lower[pos-1])
		j := pos + len(prefix)
		if beforeOK {
			for j < len(lower) && lower[j] >= '0' && lower[j] <= '9' {
				j++
			}
			if j > pos+len(prefix) && (j == len(lower) || !isASCIIWordByte(lower[j])) {
				if id, err := strconv.ParseInt(lower[pos+len(prefix):j], 10, 64); err == nil && id > 0 && id != selfID {
					out[id] = struct{}{}
				}
			}
		}
		off = j
	}
}

func extractBacklinkTargets(selfID int64, notes, link, rawLinks string) map[int64]struct{} {
	out := make(map[int64]struct{})
	addBacklinkRefsFromString(out, selfID, notes)
	if link != "" {
		addBacklinkRefsFromString(out, selfID, link)
	}
	if rawLinks != "" && rawLinks != "[]" {
		for _, entry := range decodeTaskLinks(rawLinks) {
			addBacklinkRefsFromString(out, selfID, entry.Label)
			addBacklinkRefsFromString(out, selfID, entry.URL)
		}
	}
	return out
}

type bigramTaskPair struct {
	bigram string
	taskID int64
}

type backlinkPair struct {
	targetID int64
	sourceID int64
}

const sqlPairBatchSize = 200

func batchInsertBigramsTx(ctx context.Context, tx *sql.Tx, pairs []bigramTaskPair) error {
	for start := 0; start < len(pairs); start += sqlPairBatchSize {
		end := min(start+sqlPairBatchSize, len(pairs))
		chunk := pairs[start:end]
		var b strings.Builder
		b.Grow(64 + len(chunk)*7)
		b.WriteString("INSERT OR IGNORE INTO task_cjk_bigrams(bigram, task_id) VALUES ")
		args := make([]any, 0, len(chunk)*2)
		for i, p := range chunk {
			if i > 0 {
				b.WriteByte(',')
			}
			b.WriteString("(?,?)")
			args = append(args, p.bigram, p.taskID)
		}
		if _, err := tx.ExecContext(ctx, b.String(), args...); err != nil {
			return err
		}
	}
	return nil
}

func batchDeleteBigramsForTaskTx(ctx context.Context, tx *sql.Tx, taskID int64, bigrams []string) error {
	for start := 0; start < len(bigrams); start += sqlPairBatchSize {
		end := min(start+sqlPairBatchSize, len(bigrams))
		chunk := bigrams[start:end]
		var b strings.Builder
		b.Grow(64 + len(chunk)*2)
		b.WriteString("DELETE FROM task_cjk_bigrams WHERE task_id = ? AND bigram IN (")
		args := make([]any, 0, len(chunk)+1)
		args = append(args, taskID)
		for i, bg := range chunk {
			if i > 0 {
				b.WriteByte(',')
			}
			b.WriteByte('?')
			args = append(args, bg)
		}
		b.WriteByte(')')
		if _, err := tx.ExecContext(ctx, b.String(), args...); err != nil {
			return err
		}
	}
	return nil
}

func batchInsertBacklinksTx(ctx context.Context, tx *sql.Tx, pairs []backlinkPair) error {
	for start := 0; start < len(pairs); start += sqlPairBatchSize {
		end := min(start+sqlPairBatchSize, len(pairs))
		chunk := pairs[start:end]
		var b strings.Builder
		b.Grow(64 + len(chunk)*7)
		b.WriteString("INSERT OR IGNORE INTO task_backlinks(target_id, source_id) VALUES ")
		args := make([]any, 0, len(chunk)*2)
		for i, p := range chunk {
			if i > 0 {
				b.WriteByte(',')
			}
			b.WriteString("(?,?)")
			args = append(args, p.targetID, p.sourceID)
		}
		if _, err := tx.ExecContext(ctx, b.String(), args...); err != nil {
			return err
		}
	}
	return nil
}

func syncTaskSearchAndRefsTx(ctx context.Context, tx *sql.Tx, fts5 bool, taskID int64, oldText *taskSearchText, newText taskSearchText) error {
	if oldText != nil && oldText.sameAll(newText) {
		return nil
	}
	if fts5 {
		if oldText != nil {
			if _, err := tx.ExecContext(ctx, "DELETE FROM tasks_fts WHERE rowid = ?", taskID); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO tasks_fts(rowid, title, notes, owner, markers, tags, link, links) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			taskID,
			normalizeSearchText(newText.title),
			normalizeSearchText(newText.notes),
			normalizeSearchText(newText.owner),
			normalizeSearchText(newText.rawMarkers),
			normalizeSearchText(newText.rawTags),
			normalizeSearchText(newText.link),
			normalizeSearchText(newText.rawLinks)); err != nil {
			return err
		}
	}

	// Update CJK bigrams via RAM diff against previous text (batched multi-row SQL).
	var oldBigrams map[string]struct{}
	if oldText != nil {
		oldBigrams = extractCJKBigramSet(*oldText)
	}
	newBigrams := extractCJKBigramSet(newText)
	if len(oldBigrams) > 0 {
		var delBigrams []string
		for bg := range oldBigrams {
			if _, keep := newBigrams[bg]; !keep {
				delBigrams = append(delBigrams, bg)
			}
		}
		if err := batchDeleteBigramsForTaskTx(ctx, tx, taskID, delBigrams); err != nil {
			return err
		}
	}
	if len(newBigrams) > 0 {
		insBigrams := make([]bigramTaskPair, 0, len(newBigrams))
		for bg := range newBigrams {
			if _, had := oldBigrams[bg]; !had {
				insBigrams = append(insBigrams, bigramTaskPair{bigram: bg, taskID: taskID})
			}
		}
		if err := batchInsertBigramsTx(ctx, tx, insBigrams); err != nil {
			return err
		}
	}

	// Update backlinks only when notes/link/links changed.
	if oldText == nil || !oldText.sameRefs(newText) {
		if oldText != nil {
			if _, err := tx.ExecContext(ctx, "DELETE FROM task_backlinks WHERE source_id = ?", taskID); err != nil {
				return err
			}
		}
		targets := extractBacklinkTargets(taskID, newText.notes, newText.link, newText.rawLinks)
		if len(targets) > 0 {
			pairs := make([]backlinkPair, 0, len(targets))
			for targetID := range targets {
				pairs = append(pairs, backlinkPair{targetID: targetID, sourceID: taskID})
			}
			if err := batchInsertBacklinksTx(ctx, tx, pairs); err != nil {
				return err
			}
		}
	}
	return nil
}

func deleteTaskSearchAndRefsTx(ctx context.Context, tx *sql.Tx, fts5 bool, taskID int64, oldText taskSearchText) error {
	if fts5 {
		if _, err := tx.ExecContext(ctx, "DELETE FROM tasks_fts WHERE rowid = ?", taskID); err != nil {
			return err
		}
	}
	if oldBigrams := extractCJKBigramSet(oldText); len(oldBigrams) > 0 {
		del := make([]string, 0, len(oldBigrams))
		for bg := range oldBigrams {
			del = append(del, bg)
		}
		if err := batchDeleteBigramsForTaskTx(ctx, tx, taskID, del); err != nil {
			return err
		}
	}
	_, err := tx.ExecContext(ctx, "DELETE FROM task_backlinks WHERE source_id = ?", taskID)
	return err
}

func readTaskSearchTextTx(ctx context.Context, tx *sql.Tx, taskID int64) (taskSearchText, error) {
	var txt taskSearchText
	err := tx.QueryRowContext(ctx, `SELECT t.title, COALESCE(b.notes, ''), t.owner, t.markers, t.tags, COALESCE(b.link, ''), COALESCE(b.links, '[]')
		FROM tasks AS t LEFT JOIN task_bodies AS b ON b.task_id = t.id WHERE t.id = ?`, taskID).
		Scan(&txt.title, &txt.notes, &txt.owner, &txt.rawMarkers, &txt.rawTags, &txt.link, &txt.rawLinks)
	return txt, err
}

func upsertTaskBodyTx(ctx context.Context, tx *sql.Tx, taskID int64, notes, link, rawLinks, rawCriteria string) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO task_bodies(task_id, notes, link, links, acceptance_criteria)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(task_id) DO UPDATE SET notes = excluded.notes, link = excluded.link,
		links = excluded.links, acceptance_criteria = excluded.acceptance_criteria`,
		taskID, notes, link, rawLinks, rawCriteria)
	return err
}

func updateTaskImageStatsTx(ctx context.Context, tx *sql.Tx, taskID int64) error {
	_, err := tx.ExecContext(ctx, `UPDATE tasks SET
		image_count = (SELECT count(*) FROM task_images WHERE task_id = ?),
		cover_image_id = COALESCE((SELECT min(id) FROM task_images WHERE task_id = ?), 0)
		WHERE id = ?`, taskID, taskID, taskID)
	return err
}

func bumpProjectRevisionTx(ctx context.Context, tx *sql.Tx, projectID int64) error {
	if projectID <= 0 {
		return nil
	}
	_, err := tx.ExecContext(ctx, "UPDATE projects SET revision = (SELECT revision FROM workspace_meta) WHERE id = ?", projectID)
	return err
}

func bumpAllProjectRevisionsTx(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, "UPDATE projects SET revision = (SELECT revision FROM workspace_meta)")
	return err
}

// ProjectRevision returns the per-project revision token (bumped whenever that
// project or its tasks/images/runs change, or on global workspace changes).
func (s *Store) ProjectRevision(ctx context.Context, projectID int64) (int64, error) {
	if projectID < 1 {
		return 0, ErrNotFound
	}
	var rev int64
	err := s.reader().QueryRowContext(ctx, "SELECT revision FROM projects WHERE id = ?", projectID).Scan(&rev)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound
	}
	return rev, err
}

// nextPrefixBound returns the smallest byte string strictly greater than every
// string starting with prefix, or ok=false if prefix consists solely of 0xFF bytes.
func nextPrefixBound(prefix string) (string, bool) {
	b := []byte(prefix)
	for i := len(b) - 1; i >= 0; i-- {
		if b[i] < 0xFF {
			b[i]++
			return string(b[:i+1]), true
		}
	}
	return "", false
}

// idPrefixRanges expands a positive numeric prefix (e.g. "42") into <= 19
// disjoint closed [lo, hi] integer intervals up to maxID so SQLite uses the
// INTEGER PRIMARY KEY B-tree instead of CAST(id AS TEXT) LIKE.
func idPrefixRanges(prefix string, maxID int64) [][2]int64 {
	if maxID < 1 || prefix == "" || prefix == "0" {
		return nil
	}
	base, err := strconv.ParseInt(prefix, 10, 64)
	if err != nil || base <= 0 || base > maxID {
		return nil
	}
	ranges := make([][2]int64, 0, 10)
	lo, hi := base, base
	for lo <= maxID {
		end := hi
		if end > maxID {
			end = maxID
		}
		ranges = append(ranges, [2]int64{lo, end})
		if lo > maxID/10 {
			break
		}
		lo *= 10
		if hi > (math.MaxInt64-9)/10 {
			hi = math.MaxInt64
		} else {
			hi = hi*10 + 9
		}
	}
	return ranges
}
