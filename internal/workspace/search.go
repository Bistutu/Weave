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
// so large workspaces (5,000+ tasks) avoid crossing CGO for non-matching rows.
// When useFTS5 is true, >= 3-rune terms route to the FTS5 trigram index while
// < 3-rune terms (e.g. short CJK "同步", "发布") stay on normalized instr()/LIKE.
func appendSearchSQLFilter(clauses *[]string, args *[]any, terms []searchTerm, useFTS5 bool) {
	const fullWidthGlob = "*[\uFF01-\uFF5E\u0130\u212A]*"
	const allFieldsConcat = "(title || char(10) || notes || char(10) || owner || char(10) || markers || char(10) || tags || char(10) || link || char(10) || links)"
	const allFieldsGlob = "(title || notes || owner || markers || tags || link || links)"

	// First pass: FTS5 trigram clauses for eligible >= 3-rune terms when FTS5 is available.
	if useFTS5 {
		for _, term := range terms {
			if !canRouteToFTS5(term) {
				continue
			}
			literal := fts5PhraseLiteral(term.text)
			if isCaseInvariantNonASCII(term.text) {
				*clauses = append(*clauses, "id IN (SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH ?)")
				*args = append(*args, literal)
			} else {
				*clauses = append(*clauses, "(id IN (SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH ?) OR "+allFieldsGlob+" GLOB ?)")
				*args = append(*args, literal, fullWidthGlob)
			}
		}
	}

	// Second pass: short (< 3 rune) or fallback case-invariant non-ASCII terms via fast instr().
	for _, term := range terms {
		if useFTS5 && canRouteToFTS5(term) {
			continue
		}
		if term.idPrefix == "" && isCaseInvariantNonASCII(term.text) {
			*clauses = append(*clauses, `(instr(title, ?) > 0 OR (notes != '' AND instr(notes, ?) > 0) OR (owner != '' AND instr(owner, ?) > 0) OR (markers != '' AND instr(markers, ?) > 0) OR (tags != '[]' AND instr(tags, ?) > 0) OR (link != '' AND instr(link, ?) > 0) OR (links != '[]' AND instr(links, ?) > 0))`)
			*args = append(*args, term.text, term.text, term.text, term.text, term.text, term.text, term.text)
		}
	}

	// Third pass: #id terms and short/fallback pure ASCII terms via lower() + full-width guard.
	for _, term := range terms {
		if useFTS5 && canRouteToFTS5(term) {
			continue
		}
		switch {
		case term.idPrefix != "":
			*clauses = append(*clauses, "(CAST(id AS TEXT) LIKE ? OR instr(lower("+allFieldsConcat+"), ?) > 0 OR "+allFieldsGlob+" GLOB ?)")
			*args = append(*args, term.idPrefix+"%", term.text, fullWidthGlob)
		case isPureASCII(term.text):
			*clauses = append(*clauses, "(instr(lower("+allFieldsConcat+"), ?) > 0 OR "+allFieldsGlob+" GLOB ?)")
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
		clauses = append(clauses, "project_id = ?")
		args = append(args, projectID)
	}
	appendSearchSQLFilter(&clauses, &args, terms, s.fts5)
	q := "SELECT id, project_id, title, notes, owner, markers, tags, link, links FROM tasks"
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
