package workspace

import (
	"context"
	"database/sql"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	maxSearchQueryRunes = 500
	noteExcerptMaxRunes = 96
	noteExcerptLead     = 24
)

type SearchMatch struct {
	ID          int64    `json:"id"`
	ProjectID   int64    `json:"projectId"`
	MatchedIn   []string `json:"matchedIn"`
	NoteExcerpt string   `json:"noteExcerpt"`
}

type SearchResult struct {
	Query   string        `json:"query"`
	Matches []SearchMatch `json:"matches"`
}

type searchTerm struct {
	text     string
	idPrefix string
}

const (
	matchFieldID uint8 = 1 << iota
	matchFieldTitle
	matchFieldNotes
	matchFieldOwner
	matchFieldMarkers
	matchFieldTags
	matchFieldLink
)

func normalizeSearchText(raw string) string {
	hasNonASCII := false
	for i := 0; i < len(raw); i++ {
		if raw[i] >= utf8.RuneSelf {
			hasNonASCII = true
			break
		}
	}
	if !hasNonASCII {
		return strings.ToLower(raw)
	}
	hasFullWidth := false
	for _, r := range raw {
		if r >= 0xFF01 && r <= 0xFF5E {
			hasFullWidth = true
			break
		}
	}
	if !hasFullWidth {
		return strings.ToLower(raw)
	}
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range raw {
		if r >= 0xFF01 && r <= 0xFF5E {
			r -= 0xFEE0
		}
		b.WriteRune(r)
	}
	return strings.ToLower(b.String())
}

func isPureASCII(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= utf8.RuneSelf {
			return false
		}
	}
	return true
}

func isCaseInvariantNonASCII(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < utf8.RuneSelf || unicode.ToUpper(r) != r || unicode.ToLower(r) != r {
			return false
		}
	}
	return true
}

// appendSearchSQLFilter pushes exact, zero-false-negative pre-filters into SQLite
// with zero OR ... GLOB full-table scans:
//   - >= 3-rune terms route directly to the normalized internal-content tasks_fts trigram index.
//   - Pure 2-rune CJK terms route to the task_cjk_bigrams WITHOUT ROWID inverted index.
//   - #id terms expand into <= 19 disjoint INTEGER PRIMARY KEY [lo, hi] intervals
//     UNIONed with normalized tasks_fts (or instr() only for 2-rune "#1".."#9").
//   - Other < 3-rune terms fall back to normalized instr() on task_bodies join.
func appendSearchSQLFilter(clauses *[]string, args *[]any, terms []searchTerm, useFTS5 bool, maxID int64) {
	const allFieldsConcat = "(t.title || char(10) || COALESCE(b.notes, '') || char(10) || t.owner || char(10) || t.markers || char(10) || t.tags || char(10) || COALESCE(b.link, '') || char(10) || COALESCE(b.links, '[]'))"
	const fullWidthGlob = "*[\uFF01-\uFF5E\u0130\u212A]*"

	// First pass: normalized FTS5 trigram clauses for all >= 3-rune non-#id terms.
	if useFTS5 {
		for _, term := range terms {
			if !canRouteToFTS5(term) {
				continue
			}
			literal := fts5PhraseLiteral(term.text)
			*clauses = append(*clauses, "t.id IN (SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH ?)")
			*args = append(*args, literal)
		}
	}

	// Second pass: 2-rune pure CJK terms via task_cjk_bigrams inverted index.
	for _, term := range terms {
		if useFTS5 && canRouteToFTS5(term) {
			continue
		}
		if term.idPrefix == "" && isPureCJKBigram(term.text) {
			*clauses = append(*clauses, "t.id IN (SELECT task_id FROM task_cjk_bigrams WHERE bigram = ?)")
			*args = append(*args, term.text)
		}
	}

	// Third pass: #id terms (PK interval UNION normalized FTS5) and fallback short terms.
	for _, term := range terms {
		if useFTS5 && canRouteToFTS5(term) {
			continue
		}
		if term.idPrefix == "" && isPureCJKBigram(term.text) {
			continue
		}
		switch {
		case term.idPrefix != "":
			ranges := idPrefixRanges(term.idPrefix, maxID)
			branches := make([]string, 0, len(ranges)+1)
			for _, r := range ranges {
				branches = append(branches, "SELECT id FROM tasks WHERE id BETWEEN ? AND ?")
				*args = append(*args, r[0], r[1])
			}
			if useFTS5 && utf8.RuneCountInString(term.text) >= 3 {
				branches = append(branches, "SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH ?")
				*args = append(*args, fts5PhraseLiteral(term.text))
				*clauses = append(*clauses, "t.id IN ("+strings.Join(branches, " UNION ")+")")
			} else {
				// 2-rune #1..#9 or non-FTS5 fallback: union PK intervals with text match.
				if len(ranges) > 0 {
					idBranch := "t.id IN (" + strings.Join(branches[:len(ranges)], " UNION ") + ")"
					*clauses = append(*clauses, "("+idBranch+" OR instr(lower("+allFieldsConcat+"), ?) > 0 OR "+allFieldsConcat+" GLOB ?)")
				} else {
					*clauses = append(*clauses, "(instr(lower("+allFieldsConcat+"), ?) > 0 OR "+allFieldsConcat+" GLOB ?)")
				}
				*args = append(*args, term.text, fullWidthGlob)
			}
		case isCaseInvariantNonASCII(term.text):
			*clauses = append(*clauses, `(instr(t.title, ?) > 0 OR (COALESCE(b.notes, '') != '' AND instr(b.notes, ?) > 0) OR (t.owner != '' AND instr(t.owner, ?) > 0) OR (t.markers != '' AND instr(t.markers, ?) > 0) OR (t.tags != '[]' AND instr(t.tags, ?) > 0) OR (COALESCE(b.link, '') != '' AND instr(b.link, ?) > 0) OR (COALESCE(b.links, '[]') != '[]' AND instr(b.links, ?) > 0))`)
			*args = append(*args, term.text, term.text, term.text, term.text, term.text, term.text, term.text)
		case isPureASCII(term.text):
			*clauses = append(*clauses, "(instr(lower("+allFieldsConcat+"), ?) > 0 OR "+allFieldsConcat+" GLOB ?)")
			*args = append(*args, term.text, fullWidthGlob)
		}
	}
}

func parseSearchTerms(raw string) ([]searchTerm, string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, "", nil
	}
	if utf8.RuneCountInString(trimmed) > maxSearchQueryRunes {
		return nil, "", InvalidInput("搜索内容过长，请控制在 500 个字符以内。")
	}
	fields := strings.Fields(trimmed)
	terms := make([]searchTerm, 0, len(fields))
	for _, field := range fields {
		norm := normalizeSearchText(field)
		if norm == "" {
			continue
		}
		term := searchTerm{text: norm}
		if rest, ok := strings.CutPrefix(norm, "#"); ok && rest != "" && isASCIIDigits(rest) {
			prefix := strings.TrimLeft(rest, "0")
			if prefix == "" {
				prefix = "0"
			}
			term.idPrefix = prefix
		}
		terms = append(terms, term)
	}
	return terms, trimmed, nil
}

func isASCIIDigits(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func matchTaskDirect(t Task, terms []searchTerm) bool {
	if len(terms) == 0 {
		return true
	}
	var (
		idStr       string
		lowerTitle  string
		lowerNotes  string
		lowerOwner  string
		lowerLink   string
		titleReady  bool
		notesReady  bool
		ownerReady  bool
		linkReady   bool
		markersNorm []string
		tagsNorm    []string
		linksNorm   []string
		idReady     bool
		mReady      bool
		tgReady     bool
		lkReady     bool
	)
	for _, term := range terms {
		matched := false
		if term.idPrefix != "" {
			if !idReady {
				idStr = strconv.FormatInt(t.ID, 10)
				idReady = true
			}
			matched = strings.HasPrefix(idStr, term.idPrefix)
		}
		if !matched && t.Title != "" {
			if !titleReady {
				lowerTitle = normalizeSearchText(t.Title)
				titleReady = true
			}
			matched = strings.Contains(lowerTitle, term.text)
		}
		if !matched && t.Notes != "" {
			if !notesReady {
				lowerNotes = normalizeSearchText(t.Notes)
				notesReady = true
			}
			matched = strings.Contains(lowerNotes, term.text)
		}
		if !matched && t.Owner != "" {
			if !ownerReady {
				lowerOwner = normalizeSearchText(t.Owner)
				ownerReady = true
			}
			matched = strings.Contains(lowerOwner, term.text)
		}
		if !matched && len(t.Markers) > 0 {
			if !mReady {
				markersNorm = make([]string, len(t.Markers))
				for i, m := range t.Markers {
					markersNorm[i] = normalizeSearchText(m)
				}
				mReady = true
			}
			for _, m := range markersNorm {
				if strings.Contains(m, term.text) {
					matched = true
					break
				}
			}
		}
		if !matched && len(t.Tags) > 0 {
			if !tgReady {
				tagsNorm = make([]string, len(t.Tags))
				for i, tg := range t.Tags {
					tagsNorm[i] = normalizeSearchText(tg)
				}
				tgReady = true
			}
			for _, tg := range tagsNorm {
				if strings.Contains(tg, term.text) {
					matched = true
					break
				}
			}
		}
		if !matched && t.Link != "" {
			if !linkReady {
				lowerLink = normalizeSearchText(t.Link)
				linkReady = true
			}
			matched = strings.Contains(lowerLink, term.text)
		}
		if !matched && len(t.Links) > 0 {
			if !lkReady {
				linksNorm = make([]string, 0, len(t.Links)*2)
				for _, entry := range t.Links {
					linksNorm = append(linksNorm, normalizeSearchText(entry.URL))
					if entry.Label != "" {
						linksNorm = append(linksNorm, normalizeSearchText(entry.Label))
					}
				}
				lkReady = true
			}
			for _, s := range linksNorm {
				if strings.Contains(s, term.text) {
					matched = true
					break
				}
			}
		}
		if !matched {
			return false
		}
	}
	return true
}

func matchTaskFields(id int64, title, notes, owner, rawMarkers, rawTags, link, rawLinks string, terms []searchTerm) (bool, []string, string) {
	if len(terms) == 0 {
		return true, nil, ""
	}
	var (
		idStr         string
		idReady       bool
		lowerTitle    string
		titleReady    bool
		lowerNotes    string
		notesReady    bool
		lowerOwner    string
		ownerReady    bool
		lowerMarkers  []string
		markersReady  bool
		lowerTags     []string
		tagsReady     bool
		lowerLink     string
		linkReady     bool
		lowerLinks    []string
		linksReady    bool
		hitMask       uint8
		firstNoteTerm string
	)
	for _, term := range terms {
		var termHit uint8
		if term.idPrefix != "" {
			if !idReady {
				idStr = strconv.FormatInt(id, 10)
				idReady = true
			}
			if strings.HasPrefix(idStr, term.idPrefix) {
				termHit |= matchFieldID
			}
		}
		if title != "" {
			if !titleReady {
				lowerTitle = normalizeSearchText(title)
				titleReady = true
			}
			if strings.Contains(lowerTitle, term.text) {
				termHit |= matchFieldTitle
			}
		}
		if notes != "" {
			if !notesReady {
				lowerNotes = normalizeSearchText(notes)
				notesReady = true
			}
			if strings.Contains(lowerNotes, term.text) {
				termHit |= matchFieldNotes
				if firstNoteTerm == "" {
					firstNoteTerm = term.text
				}
			}
		}
		if owner != "" {
			if !ownerReady {
				lowerOwner = normalizeSearchText(owner)
				ownerReady = true
			}
			if strings.Contains(lowerOwner, term.text) {
				termHit |= matchFieldOwner
			}
		}
		if rawMarkers != "" {
			if !markersReady {
				markers := decodeMarkers(rawMarkers)
				if len(markers) > 0 {
					lowerMarkers = make([]string, len(markers))
					for i, m := range markers {
						lowerMarkers[i] = normalizeSearchText(m)
					}
				}
				markersReady = true
			}
			for _, m := range lowerMarkers {
				if strings.Contains(m, term.text) {
					termHit |= matchFieldMarkers
					break
				}
			}
		}
		if rawTags != "" && rawTags != "[]" {
			if !tagsReady {
				tags := decodeTags(rawTags)
				if len(tags) > 0 {
					lowerTags = make([]string, len(tags))
					for i, tag := range tags {
						lowerTags[i] = normalizeSearchText(tag)
					}
				}
				tagsReady = true
			}
			for _, tag := range lowerTags {
				if strings.Contains(tag, term.text) {
					termHit |= matchFieldTags
					break
				}
			}
		}
		if link != "" {
			if !linkReady {
				lowerLink = normalizeSearchText(link)
				linkReady = true
			}
			if strings.Contains(lowerLink, term.text) {
				termHit |= matchFieldLink
			}
		}
		if rawLinks != "" && rawLinks != "[]" && termHit&matchFieldLink == 0 {
			if !linksReady {
				links := decodeTaskLinks(rawLinks)
				if len(links) > 0 {
					lowerLinks = make([]string, 0, len(links)*2)
					for _, l := range links {
						lowerLinks = append(lowerLinks, normalizeSearchText(l.URL))
						if l.Label != "" {
							lowerLinks = append(lowerLinks, normalizeSearchText(l.Label))
						}
					}
				}
				linksReady = true
			}
			for _, l := range lowerLinks {
				if strings.Contains(l, term.text) {
					termHit |= matchFieldLink
					break
				}
			}
		}
		if termHit == 0 {
			return false, nil, ""
		}
		hitMask |= termHit
	}
	matchedIn := make([]string, 0, 7)
	if hitMask&matchFieldID != 0 {
		matchedIn = append(matchedIn, "id")
	}
	if hitMask&matchFieldTitle != 0 {
		matchedIn = append(matchedIn, "title")
	}
	if hitMask&matchFieldNotes != 0 {
		matchedIn = append(matchedIn, "notes")
	}
	if hitMask&matchFieldOwner != 0 {
		matchedIn = append(matchedIn, "owner")
	}
	if hitMask&matchFieldMarkers != 0 {
		matchedIn = append(matchedIn, "markers")
	}
	if hitMask&matchFieldTags != 0 {
		matchedIn = append(matchedIn, "tags")
	}
	if hitMask&matchFieldLink != 0 {
		matchedIn = append(matchedIn, "link")
	}
	return true, matchedIn, firstNoteTerm
}

func extractNoteExcerpt(notes, term string) string {
	collapsed := strings.Join(strings.Fields(notes), " ")
	if collapsed == "" {
		return ""
	}
	runes := []rune(collapsed)
	if len(runes) <= noteExcerptMaxRunes {
		return collapsed
	}
	normCollapsed := normalizeSearchText(collapsed)
	idx := strings.Index(normCollapsed, term)
	if idx < 0 {
		return string(runes[:noteExcerptMaxRunes-1]) + "…"
	}
	matchStart := utf8.RuneCountInString(normCollapsed[:idx])
	if matchStart > len(runes) {
		matchStart = len(runes)
	}
	start := matchStart - noteExcerptLead
	if start < 0 {
		start = 0
	}
	end := start + noteExcerptMaxRunes
	if end > len(runes) {
		end = len(runes)
		start = max(0, end-noteExcerptMaxRunes)
	}
	var b strings.Builder
	if start > 0 {
		b.WriteString("…")
	}
	b.WriteString(string(runes[start:end]))
	if end < len(runes) {
		b.WriteString("…")
	}
	return b.String()
}

// Search matches tasks across title, notes, owner, markers, tags, links and #id using
// CJK hybrid routing (SQLite FTS5 trigram for >= 3-rune terms when compiled in,
// normalized LIKE/instr for < 3-rune terms and fallback) with multi-term AND semantics.
func (s *Store) Search(ctx context.Context, rawQuery string, projectID int64) (SearchResult, error) {
	if projectID < 0 {
		return SearchResult{}, InvalidInput("项目编号无效。")
	}
	terms, normalizedQuery, err := parseSearchTerms(rawQuery)
	if err != nil {
		return SearchResult{}, err
	}
	res := SearchResult{
		Query:   normalizedQuery,
		Matches: []SearchMatch{},
	}
	if len(terms) == 0 && projectID == 0 {
		return res, nil
	}
	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return SearchResult{}, err
	}
	defer tx.Rollback()
	if projectID != 0 {
		var found bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?)", projectID).Scan(&found); err != nil {
			return SearchResult{}, err
		}
		if !found {
			return SearchResult{}, ErrNotFound
		}
		if len(terms) == 0 {
			return res, tx.Commit()
		}
	}
	var clauses []string
	var args []any
	if projectID != 0 {
		clauses = append(clauses, "t.project_id = ?")
		args = append(args, projectID)
	}
	maxID := int64(0)
	for _, term := range terms {
		if term.idPrefix != "" {
			_ = tx.QueryRowContext(ctx, "SELECT COALESCE(MAX(id), 0) FROM tasks").Scan(&maxID)
			break
		}
	}
	appendSearchSQLFilter(&clauses, &args, terms, s.fts5, maxID)
	q := "SELECT t.id, t.project_id, t.title, COALESCE(b.notes, ''), t.owner, t.markers, t.tags, COALESCE(b.link, ''), COALESCE(b.links, '[]') FROM " + taskDetailJoin
	if len(clauses) > 0 {
		q += " WHERE " + strings.Join(clauses, " AND ")
	}
	q += " ORDER BY t.id"
	rows, err := tx.QueryContext(ctx, q, args...)
	if err != nil {
		return SearchResult{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var (
			id, projID int64
			title      string
			notes      string
			owner      string
			rawMarkers string
			rawTags    string
			link       string
			rawLinks   string
		)
		if err := rows.Scan(&id, &projID, &title, &notes, &owner, &rawMarkers, &rawTags, &link, &rawLinks); err != nil {
			return SearchResult{}, err
		}
		ok, matchedIn, noteTerm := matchTaskFields(id, title, notes, owner, rawMarkers, rawTags, link, rawLinks, terms)
		if !ok {
			continue
		}
		excerpt := ""
		if noteTerm != "" {
			excerpt = extractNoteExcerpt(notes, noteTerm)
		}
		res.Matches = append(res.Matches, SearchMatch{
			ID:          id,
			ProjectID:   projID,
			MatchedIn:   matchedIn,
			NoteExcerpt: excerpt,
		})
	}
	if err := rows.Err(); err != nil {
		return SearchResult{}, err
	}
	return res, tx.Commit()
}
