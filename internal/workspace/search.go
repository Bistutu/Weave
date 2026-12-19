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
// so large workspaces (5,000+ tasks) avoid crossing CGO for non-matching rows.
func appendSearchSQLFilter(clauses *[]string, args *[]any, terms []searchTerm) {
	const fullWidthGlob = "*[\uFF01-\uFF5E\u0130\u212A]*"
	// Emit case-invariant non-ASCII terms (e.g. CJK) first because instr() needs no lower() or GLOB.
	for _, term := range terms {
		if term.idPrefix == "" && isCaseInvariantNonASCII(term.text) {
			*clauses = append(*clauses, `(instr(title, ?) > 0 OR (notes != '' AND instr(notes, ?) > 0) OR (owner != '' AND instr(owner, ?) > 0) OR (markers != '' AND instr(markers, ?) > 0) OR (link != '' AND instr(link, ?) > 0))`)
			*args = append(*args, term.text, term.text, term.text, term.text, term.text)
		}
	}
	for _, term := range terms {
		switch {
		case term.idPrefix != "":
			*clauses = append(*clauses, `(CAST(id AS TEXT) LIKE ? OR instr(lower(title || char(10) || notes || char(10) || owner || char(10) || markers || char(10) || link), ?) > 0 OR (title || notes || owner || markers || link) GLOB ?)`)
			*args = append(*args, term.idPrefix+"%", term.text, fullWidthGlob)
		case isPureASCII(term.text):
			*clauses = append(*clauses, `(instr(lower(title || char(10) || notes || char(10) || owner || char(10) || markers || char(10) || link), ?) > 0 OR (title || notes || owner || markers || link) GLOB ?)`)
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

func matchTaskFields(id int64, title, notes, owner, rawMarkers, link string, terms []searchTerm) (bool, []string, string) {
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
		lowerLink     string
		linkReady     bool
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
		if link != "" {
			if !linkReady {
				lowerLink = normalizeSearchText(link)
				linkReady = true
			}
			if strings.Contains(lowerLink, term.text) {
				termHit |= matchFieldLink
			}
		}
		if termHit == 0 {
			return false, nil, ""
		}
		hitMask |= termHit
	}
	matchedIn := make([]string, 0, 6)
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

// Search matches tasks across title, notes, owner, markers, link and #id using
// case-insensitive normalized substring matching with multi-term AND semantics.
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
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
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
		clauses = append(clauses, "project_id = ?")
		args = append(args, projectID)
	}
	appendSearchSQLFilter(&clauses, &args, terms)
	q := "SELECT id, project_id, title, notes, owner, markers, link FROM tasks"
	if len(clauses) > 0 {
		q += " WHERE " + strings.Join(clauses, " AND ")
	}
	q += " ORDER BY id"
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
			link       string
		)
		if err := rows.Scan(&id, &projID, &title, &notes, &owner, &rawMarkers, &link); err != nil {
			return SearchResult{}, err
		}
		ok, matchedIn, noteTerm := matchTaskFields(id, title, notes, owner, rawMarkers, link, terms)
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
