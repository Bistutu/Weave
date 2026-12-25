package workspace

import (
	"context"
	"database/sql"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const maxFilterExprRunes = 500

type FilterResult struct {
	Expr      string `json:"expr"`
	ProjectID int64  `json:"projectId,omitempty"`
	Tasks     []Task `json:"tasks"`
	Total     int    `json:"total"`
	Revision  int64  `json:"revision"`
}

type TodayCounts struct {
	Overdue     int `json:"overdue"`
	DueToday    int `json:"dueToday"`
	Doing       int `json:"doing"`
	Review      int `json:"review"`
	ReadyLeaves int `json:"readyLeaves"`
	TotalUnique int `json:"totalUnique"`
}

type TodayViewResult struct {
	GeneratedAt string      `json:"generatedAt"`
	ProjectID   int64       `json:"projectId,omitempty"`
	Revision    int64       `json:"revision"`
	Overdue     []Task      `json:"overdue"`
	DueToday    []Task      `json:"dueToday"`
	Doing       []Task      `json:"doing"`
	Review      []Task      `json:"review"`
	ReadyLeaves []Task      `json:"readyLeaves"`
	Counts      TodayCounts `json:"counts"`
}

type ReviewCounts struct {
	CompletedRecently int `json:"completedRecently"`
	Blocked           int `json:"blocked"`
	Waiting           int `json:"waiting"`
	Overdue           int `json:"overdue"`
	TotalTasks        int `json:"totalTasks"`
	DoneTasks         int `json:"doneTasks"`
	ActiveTasks       int `json:"activeTasks"`
}

type ReviewViewResult struct {
	GeneratedAt       string       `json:"generatedAt"`
	WindowDays        int          `json:"windowDays"`
	ProjectID         int64        `json:"projectId,omitempty"`
	Revision          int64        `json:"revision"`
	CompletedRecently []Task       `json:"completedRecently"`
	Blocked           []Task       `json:"blocked"`
	Waiting           []Task       `json:"waiting"`
	Overdue           []Task       `json:"overdue"`
	Counts            ReviewCounts `json:"counts"`
}

type filterTokenKind int

const (
	tokEOF filterTokenKind = iota
	tokLParen
	tokRParen
	tokAnd
	tokOr
	tokNot
	tokOp
	tokWord
	tokString
)

type filterToken struct {
	kind filterTokenKind
	val  string
}

func lexFilterExpr(input string) ([]filterToken, error) {
	if utf8.RuneCountInString(input) > maxFilterExprRunes {
		return nil, InvalidInput("筛选表达式过长，请控制在 500 个字符以内。")
	}
	var tokens []filterToken
	i := 0
	n := len(input)
	for i < n {
		r, size := utf8.DecodeRuneInString(input[i:])
		if unicode.IsSpace(r) {
			i += size
			continue
		}
		switch {
		case input[i] == '(':
			tokens = append(tokens, filterToken{kind: tokLParen, val: "("})
			i++
		case input[i] == ')':
			tokens = append(tokens, filterToken{kind: tokRParen, val: ")"})
			i++
		case strings.HasPrefix(input[i:], "&&"):
			tokens = append(tokens, filterToken{kind: tokAnd, val: "&&"})
			i += 2
		case strings.HasPrefix(input[i:], "||"):
			tokens = append(tokens, filterToken{kind: tokOr, val: "||"})
			i += 2
		case strings.HasPrefix(input[i:], "!="):
			tokens = append(tokens, filterToken{kind: tokOp, val: "!="})
			i += 2
		case strings.HasPrefix(input[i:], "=="):
			tokens = append(tokens, filterToken{kind: tokOp, val: "="})
			i += 2
		case strings.HasPrefix(input[i:], "<="):
			tokens = append(tokens, filterToken{kind: tokOp, val: "<="})
			i += 2
		case strings.HasPrefix(input[i:], ">="):
			tokens = append(tokens, filterToken{kind: tokOp, val: ">="})
			i += 2
		case input[i] == '!':
			tokens = append(tokens, filterToken{kind: tokNot, val: "!"})
			i++
		case input[i] == '=', input[i] == '<', input[i] == '>', input[i] == '~':
			tokens = append(tokens, filterToken{kind: tokOp, val: input[i : i+1]})
			i++
		case input[i] == '"' || input[i] == '\'':
			quote := input[i]
			i++
			var b strings.Builder
			closed := false
			for i < n {
				if input[i] == '\\' && i+1 < n {
					b.WriteByte(input[i+1])
					i += 2
					continue
				}
				if input[i] == quote {
					i++
					closed = true
					break
				}
				b.WriteByte(input[i])
				i++
			}
			if !closed {
				return nil, InvalidInput("筛选表达式中的引号未闭合。")
			}
			tokens = append(tokens, filterToken{kind: tokString, val: b.String()})
		default:
			start := i
			for i < n {
				cr, cs := utf8.DecodeRuneInString(input[i:])
				if unicode.IsSpace(cr) {
					break
				}
				c := input[i]
				if c == '(' || c == ')' || c == '!' || c == '=' || c == '<' || c == '>' || c == '~' || c == '"' || c == '\'' {
					break
				}
				if strings.HasPrefix(input[i:], "&&") || strings.HasPrefix(input[i:], "||") {
					break
				}
				i += cs
			}
			word := input[start:i]
			switch strings.ToUpper(word) {
			case "AND":
				tokens = append(tokens, filterToken{kind: tokAnd, val: "AND"})
			case "OR":
				tokens = append(tokens, filterToken{kind: tokOr, val: "OR"})
			case "NOT":
				tokens = append(tokens, filterToken{kind: tokNot, val: "NOT"})
			default:
				tokens = append(tokens, filterToken{kind: tokWord, val: word})
			}
		}
	}
	tokens = append(tokens, filterToken{kind: tokEOF})
	return tokens, nil
}

type filterNode interface {
	eval(ctx *filterEvalCtx, task *taskEvalInfo) bool
}

type filterAndNode struct{ left, right filterNode }
type filterOrNode struct{ left, right filterNode }
type filterNotNode struct{ child filterNode }

type filterPredNode struct {
	field string // empty means free-text match
	op    string // "=", "!=", "<", "<=", ">", ">=", "~"
	value string
}

type filterEvalCtx struct {
	now         time.Time
	startOfDay  time.Time
	endOfDay    time.Time
	explicitArc bool
}

type taskEvalInfo struct {
	task            Task
	projectArchived bool
	blocked         bool
	leaf            bool
	deferred        bool
	overdue         bool
	ready           bool
	hasDue          bool
	dueTime         time.Time
	hasDefer        bool
	deferTime       time.Time
	hasCreated      bool
	createdTime     time.Time
	hasUpdated      bool
	updatedTime     time.Time
	hasCompleted    bool
	completedTime   time.Time
}

func (n *filterAndNode) eval(ctx *filterEvalCtx, info *taskEvalInfo) bool {
	return n.left.eval(ctx, info) && n.right.eval(ctx, info)
}

func (n *filterOrNode) eval(ctx *filterEvalCtx, info *taskEvalInfo) bool {
	return n.left.eval(ctx, info) || n.right.eval(ctx, info)
}

func (n *filterNotNode) eval(ctx *filterEvalCtx, info *taskEvalInfo) bool {
	return !n.child.eval(ctx, info)
}

type filterParser struct {
	tokens      []filterToken
	pos         int
	explicitArc bool
}

type parsedFilter struct {
	root             filterNode
	explicitArchived bool
}

func parseFilterExpr(raw string) (parsedFilter, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return parsedFilter{}, nil
	}
	tokens, err := lexFilterExpr(trimmed)
	if err != nil {
		return parsedFilter{}, err
	}
	p := &filterParser{tokens: tokens}
	node, err := p.parseOr()
	if err != nil {
		return parsedFilter{}, err
	}
	if p.peek().kind != tokEOF {
		return parsedFilter{}, InvalidInput(fmt.Sprintf("筛选表达式存在意外标记：%q。", p.peek().val))
	}
	return parsedFilter{root: node, explicitArchived: p.explicitArc}, nil
}

func (p *filterParser) peek() filterToken {
	if p.pos >= len(p.tokens) {
		return filterToken{kind: tokEOF}
	}
	return p.tokens[p.pos]
}

func (p *filterParser) next() filterToken {
	tok := p.peek()
	if p.pos < len(p.tokens) {
		p.pos++
	}
	return tok
}

func (p *filterParser) parseOr() (filterNode, error) {
	left, err := p.parseAnd()
	if err != nil {
		return nil, err
	}
	for p.peek().kind == tokOr {
		p.next()
		right, err := p.parseAnd()
		if err != nil {
			return nil, err
		}
		left = &filterOrNode{left: left, right: right}
	}
	return left, nil
}

func (p *filterParser) parseAnd() (filterNode, error) {
	left, err := p.parseUnary()
	if err != nil {
		return nil, err
	}
	for {
		if p.peek().kind == tokAnd {
			p.next()
			right, err := p.parseUnary()
			if err != nil {
				return nil, err
			}
			left = &filterAndNode{left: left, right: right}
			continue
		}
		// Implicit AND for space-separated clauses like `tag:release priority:urgent`.
		nextKind := p.peek().kind
		if nextKind == tokWord || nextKind == tokString || nextKind == tokLParen || nextKind == tokNot {
			right, err := p.parseUnary()
			if err != nil {
				return nil, err
			}
			left = &filterAndNode{left: left, right: right}
			continue
		}
		break
	}
	return left, nil
}

func (p *filterParser) parseUnary() (filterNode, error) {
	if p.peek().kind == tokNot {
		p.next()
		child, err := p.parseUnary()
		if err != nil {
			return nil, err
		}
		return &filterNotNode{child: child}, nil
	}
	return p.parsePrimary()
}

func (p *filterParser) parsePrimary() (filterNode, error) {
	tok := p.peek()
	if tok.kind == tokLParen {
		p.next()
		inner, err := p.parseOr()
		if err != nil {
			return nil, err
		}
		if p.peek().kind != tokRParen {
			return nil, InvalidInput("筛选表达式缺少右括号 ')'.")
		}
		p.next()
		return inner, nil
	}
	if tok.kind == tokString {
		p.next()
		return &filterPredNode{field: "", op: "~", value: tok.val}, nil
	}
	if tok.kind != tokWord {
		return nil, InvalidInput("筛选表达式语法无效。")
	}
	p.next()
	word := tok.val

	// Operator form: `<field> <op> <value>`
	if p.peek().kind == tokOp {
		op := p.next().val
		valTok := p.peek()
		if valTok.kind != tokWord && valTok.kind != tokString {
			return nil, InvalidInput(fmt.Sprintf("操作符 %q 后缺少比较值。", op))
		}
		p.next()
		return p.buildPredicate(word, op, valTok.val)
	}

	// Colon shorthand form: `field:value` (or `field:"quoted value"` if word ends with `:`)
	if idx := strings.IndexByte(word, ':'); idx > 0 {
		candidateField := word[:idx]
		rest := word[idx+1:]
		if canonical, ok := canonicalFilterField(candidateField); ok {
			if rest == "" && (p.peek().kind == tokString || p.peek().kind == tokWord) {
				rest = p.next().val
			}
			if rest == "" {
				return nil, InvalidInput(fmt.Sprintf("筛选条件 %q 缺少值。", candidateField))
			}
			return p.buildPredicate(canonical, "=", rest)
		}
		low := strings.ToLower(candidateField)
		if isASCIIIdentifier(candidateField) && low != "http" && low != "https" {
			return nil, InvalidInput(fmt.Sprintf("不支持的筛选字段：%q。", candidateField))
		}
	}

	// Plain text search term
	return &filterPredNode{field: "", op: "~", value: word}, nil
}

func isASCIIIdentifier(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		isAlpha := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_'
		isDigit := c >= '0' && c <= '9'
		if !isAlpha && !(i > 0 && isDigit) {
			return false
		}
	}
	return true
}

func canonicalFilterField(raw string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "status":
		return "status", true
	case "priority":
		return "priority", true
	case "tag", "tags":
		return "tag", true
	case "marker", "markers":
		return "marker", true
	case "owner":
		return "owner", true
	case "title":
		return "title", true
	case "notes", "note":
		return "notes", true
	case "link", "links":
		return "link", true
	case "project", "projectid":
		return "project", true
	case "parent", "parentid":
		return "parent", true
	case "recurrence", "recurrencerule":
		return "recurrence", true
	case "due", "dueat":
		return "due", true
	case "defer", "deferuntil":
		return "defer", true
	case "created", "createdat":
		return "created", true
	case "updated", "updatedat":
		return "updated", true
	case "completed", "completedat":
		return "completed", true
	case "ready":
		return "ready", true
	case "blocked":
		return "blocked", true
	case "leaf":
		return "leaf", true
	case "deferred":
		return "deferred", true
	case "overdue":
		return "overdue", true
	case "archived":
		return "archived", true
	case "has":
		return "has", true
	default:
		return "", false
	}
}

func (p *filterParser) buildPredicate(rawField, op, value string) (filterNode, error) {
	field, ok := canonicalFilterField(rawField)
	if !ok {
		return nil, InvalidInput(fmt.Sprintf("不支持的筛选字段：%q。", rawField))
	}
	if field == "archived" {
		p.explicitArc = true
	}
	switch field {
	case "status":
		if op != "=" && op != "!=" {
			return nil, InvalidInput("status 仅支持 = 或 != 比较。")
		}
		if err := validateStatus(strings.ToLower(value)); err != nil {
			return nil, err
		}
		value = strings.ToLower(value)
	case "priority":
		low := strings.ToLower(value)
		if low == "none" || low == "empty" {
			low = ""
		}
		if err := validatePriority(low); err != nil {
			return nil, err
		}
		if op == "~" {
			return nil, InvalidInput("priority 不支持 ~ 比较。")
		}
		value = low
	case "recurrence":
		low := strings.ToLower(value)
		if low == "none" || low == "empty" {
			low = ""
		}
		if err := validateRecurrenceRule(low); err != nil {
			return nil, err
		}
		if op != "=" && op != "!=" {
			return nil, InvalidInput("recurrence 仅支持 = 或 != 比较。")
		}
		value = low
	case "ready", "blocked", "leaf", "deferred", "overdue", "archived":
		if op != "=" && op != "!=" {
			return nil, InvalidInput(fmt.Sprintf("%s 仅支持 = 或 != 比较。", field))
		}
		low := strings.ToLower(value)
		if low != "true" && low != "false" {
			return nil, InvalidInput(fmt.Sprintf("%s 的值必须为 true 或 false。", field))
		}
		value = low
	case "project", "parent":
		if op != "=" && op != "!=" {
			return nil, InvalidInput(fmt.Sprintf("%s 仅支持 = 或 != 比较。", field))
		}
		if _, err := strconv.ParseInt(value, 10, 64); err != nil {
			return nil, InvalidInput(fmt.Sprintf("%s 的值必须为数字编号。", field))
		}
	case "due", "defer", "created", "updated", "completed":
		if op == "~" {
			return nil, InvalidInput(fmt.Sprintf("%s 不支持 ~ 比较。", field))
		}
		low := strings.ToLower(value)
		if low != "none" && low != "empty" && low != "null" {
			if _, _, err := resolveFilterDateValue(value, time.Now().UTC(), op); err != nil {
				return nil, err
			}
		}
	case "has":
		if op != "=" && op != "!=" {
			return nil, InvalidInput("has 仅支持 = 或 != 比较。")
		}
		switch strings.ToLower(value) {
		case "due", "defer", "notes", "link", "links", "tags", "images", "recurrence", "owner":
			value = strings.ToLower(value)
		default:
			return nil, InvalidInput(fmt.Sprintf("has 不支持检查 %q。", value))
		}
	}
	return &filterPredNode{field: field, op: op, value: value}, nil
}

func priorityRank(priority string) int {
	switch priority {
	case "urgent":
		return 4
	case "high":
		return 3
	case "medium":
		return 2
	case "low":
		return 1
	default:
		return 0
	}
}

func resolveFilterDateValue(expr string, now time.Time, op string) (time.Time, bool, error) {
	trimmed := strings.TrimSpace(expr)
	low := strings.ToLower(trimmed)
	if low == "none" || low == "empty" || low == "null" {
		return time.Time{}, true, nil
	}
	now = now.UTC()
	startOfToday := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	endOfToday := time.Date(now.Year(), now.Month(), now.Day(), 23, 59, 59, 0, time.UTC)

	if low == "now" {
		return now, false, nil
	}
	if low == "today" {
		if op == "<=" || op == ">" {
			return endOfToday, false, nil
		}
		return startOfToday, false, nil
	}
	if low == "tomorrow" {
		if op == "<=" || op == ">" {
			return endOfToday.AddDate(0, 0, 1), false, nil
		}
		return startOfToday.AddDate(0, 0, 1), false, nil
	}
	if low == "yesterday" {
		if op == "<=" || op == ">" {
			return endOfToday.AddDate(0, 0, -1), false, nil
		}
		return startOfToday.AddDate(0, 0, -1), false, nil
	}
	for _, prefix := range []string{"now", "today"} {
		if strings.HasPrefix(low, prefix) && len(low) > len(prefix) {
			sign := low[len(prefix)]
			if sign == '+' || sign == '-' {
				rest := low[len(prefix)+1:]
				if len(rest) >= 2 {
					unit := rest[len(rest)-1]
					amount, err := strconv.Atoi(rest[:len(rest)-1])
					if err == nil && amount >= 0 {
						if sign == '-' {
							amount = -amount
						}
						base := now
						if prefix == "today" {
							base = startOfToday
							if op == "<=" || op == ">" {
								base = endOfToday
							}
						}
						switch unit {
						case 'm':
							return base.Add(time.Duration(amount) * time.Minute), false, nil
						case 'h':
							return base.Add(time.Duration(amount) * time.Hour), false, nil
						case 'd':
							return base.AddDate(0, 0, amount), false, nil
						case 'w':
							return base.AddDate(0, 0, amount*7), false, nil
						}
					}
				}
				return time.Time{}, false, InvalidInput(fmt.Sprintf("相对时间格式无效：%q（支持如 now+3d、now-7d、now+12h、now+2w）。", expr))
			}
		}
	}
	if len(trimmed) == 10 {
		if d, err := time.Parse("2006-01-02", trimmed); err == nil {
			if op == "<=" || op == ">" {
				return time.Date(d.Year(), d.Month(), d.Day(), 23, 59, 59, 0, time.UTC), false, nil
			}
			return time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, time.UTC), false, nil
		}
	}
	if t, err := time.Parse(time.RFC3339Nano, trimmed); err == nil {
		return t.UTC(), false, nil
	}
	return time.Time{}, false, InvalidInput(fmt.Sprintf("日期时间值无效：%q。", expr))
}

func parseASCIIDigits2(s string) (int, bool) {
	a, b := s[0]-'0', s[1]-'0'
	if a > 9 || b > 9 {
		return 0, false
	}
	return int(a)*10 + int(b), true
}

func parseASCIIDigits4(s string) (int, bool) {
	a, b, c, d := s[0]-'0', s[1]-'0', s[2]-'0', s[3]-'0'
	if a > 9 || b > 9 || c > 9 || d > 9 {
		return 0, false
	}
	return int(a)*1000 + int(b)*100 + int(c)*10 + int(d), true
}

func isCanonicalRFC3339UTC(s string) bool {
	if len(s) != 20 || s[19] != 'Z' || s[10] != 'T' || s[4] != '-' || s[7] != '-' || s[13] != ':' || s[16] != ':' {
		return false
	}
	for _, idx := range [...]int{0, 1, 2, 3, 5, 6, 8, 9, 11, 12, 14, 15, 17, 18} {
		if s[idx] < '0' || s[idx] > '9' {
			return false
		}
	}
	return true
}

func parseFastRFC3339UTC(raw string) (time.Time, bool) {
	if raw == "" {
		return time.Time{}, false
	}
	if isCanonicalRFC3339UTC(raw) {
		y, ok1 := parseASCIIDigits4(raw[0:4])
		m, ok2 := parseASCIIDigits2(raw[5:7])
		d, ok3 := parseASCIIDigits2(raw[8:10])
		h, ok4 := parseASCIIDigits2(raw[11:13])
		mi, ok5 := parseASCIIDigits2(raw[14:16])
		sec, ok6 := parseASCIIDigits2(raw[17:19])
		if ok1 && ok2 && ok3 && ok4 && ok5 && ok6 &&
			m >= 1 && m <= 12 && d >= 1 && d <= 31 && h <= 23 && mi <= 59 && sec <= 59 {
			return time.Date(y, time.Month(m), d, h, mi, sec, 0, time.UTC), true
		}
	}
	return parseOptionalRFC3339(raw)
}

func tsBefore(raw string, ref time.Time, refSec string, refHasNanos bool) bool {
	if raw == "" {
		return false
	}
	if isCanonicalRFC3339UTC(raw) {
		if refHasNanos {
			return raw <= refSec
		}
		return raw < refSec
	}
	t, ok := parseOptionalRFC3339(raw)
	return ok && t.Before(ref)
}

func tsAfter(raw string, ref time.Time, refSec string) bool {
	if raw == "" {
		return false
	}
	if isCanonicalRFC3339UTC(raw) {
		return raw > refSec
	}
	t, ok := parseOptionalRFC3339(raw)
	return ok && t.After(ref)
}

func tsAtOrAfter(raw string, ref time.Time, refSec string, refHasNanos bool) bool {
	if raw == "" {
		return false
	}
	if isCanonicalRFC3339UTC(raw) {
		if refHasNanos {
			return raw > refSec
		}
		return raw >= refSec
	}
	t, ok := parseOptionalRFC3339(raw)
	return ok && !t.Before(ref)
}

func tsAtOrBefore(raw string, ref time.Time, refSec string) bool {
	if raw == "" {
		return false
	}
	if isCanonicalRFC3339UTC(raw) {
		return raw <= refSec
	}
	t, ok := parseOptionalRFC3339(raw)
	return ok && !t.After(ref)
}

func tsEqual(raw string, ref time.Time, refSec string, refHasNanos bool) bool {
	if raw == "" {
		return false
	}
	if isCanonicalRFC3339UTC(raw) {
		return !refHasNanos && raw == refSec
	}
	t, ok := parseOptionalRFC3339(raw)
	return ok && t.Equal(ref)
}

func tsSameUTCDay(raw string, targetDay string) bool {
	if raw == "" {
		return false
	}
	if isCanonicalRFC3339UTC(raw) {
		return raw[:10] == targetDay
	}
	t, ok := parseOptionalRFC3339(raw)
	return ok && t.UTC().Format("2006-01-02") == targetDay
}

const sqlTimezoneMargin = 15 * time.Hour

func sqlMarginUpper(t time.Time) string {
	return t.UTC().Add(sqlTimezoneMargin).Format(time.RFC3339)
}

func sqlMarginLower(t time.Time) string {
	return t.UTC().Add(-sqlTimezoneMargin).Format(time.RFC3339)
}

const (
	sqlTaskBlockedExpr  = `EXISTS (SELECT 1 FROM dependencies AS d JOIN tasks AS pre ON pre.id = d.prerequisite_id WHERE d.task_id = t.id AND d.kind IN ('blocks', 'waits_for', '') AND pre.status != 'done')`
	sqlTaskHasChildExpr = `EXISTS (SELECT 1 FROM tasks AS ch WHERE ch.parent_id = t.id)`
)

func sqlProjectFilter(col string, projectIDs []int64) (string, []any) {
	if len(projectIDs) == 1 {
		return col + " = ?", []any{projectIDs[0]}
	}
	args := make([]any, len(projectIDs))
	for i, pid := range projectIDs {
		args[i] = pid
	}
	return col + " IN (" + strings.TrimSuffix(strings.Repeat("?,", len(projectIDs)), ",") + ")", args
}

func appendTagSQLPrefilter(clauses *[]string, args *[]any, normTag string) {
	// json.Marshal escapes &, <, >, ", and \ in t.tags, so fall back to t.tags != '[]' for those characters.
	if strings.ContainsAny(normTag, "&<>\"\\") {
		*clauses = append(*clauses, "t.tags != '[]'")
		return
	}
	const fullWidthGlob = "*[\uFF01-\uFF5E\u0130\u212A]*"
	switch {
	case isPureASCII(normTag):
		*clauses = append(*clauses, "(t.tags != '[]' AND (instr(lower(t.tags), ?) > 0 OR t.tags GLOB ?))")
		*args = append(*args, normTag, fullWidthGlob)
	case isCaseInvariantNonASCII(normTag):
		*clauses = append(*clauses, "(t.tags != '[]' AND instr(t.tags, ?) > 0)")
		*args = append(*args, normTag)
	default:
		*clauses = append(*clauses, "t.tags != '[]'")
	}
}

func compareTimeRaw(raw string, op string, rawValue string, now time.Time) bool {
	target, isNone, err := resolveFilterDateValue(rawValue, now, op)
	if err != nil {
		return false
	}
	hasActual := raw != ""
	if hasActual && !isCanonicalRFC3339UTC(raw) {
		_, hasActual = parseOptionalRFC3339(raw)
	}
	if isNone {
		if op == "=" {
			return !hasActual
		}
		if op == "!=" {
			return hasActual
		}
		return false
	}
	if !hasActual {
		return false
	}
	low := strings.ToLower(strings.TrimSpace(rawValue))
	if (op == "=" || op == "!=") && (low == "today" || low == "tomorrow" || low == "yesterday" || len(strings.TrimSpace(rawValue)) == 10) {
		sameDay := tsSameUTCDay(raw, target.UTC().Format("2006-01-02"))
		if op == "=" {
			return sameDay
		}
		return !sameDay
	}
	targetSec := target.UTC().Format(time.RFC3339)
	targetHasNanos := target.Nanosecond() != 0
	switch op {
	case "=":
		return tsEqual(raw, target, targetSec, targetHasNanos)
	case "!=":
		return !tsEqual(raw, target, targetSec, targetHasNanos)
	case "<":
		return tsBefore(raw, target, targetSec, targetHasNanos)
	case "<=":
		return tsAtOrBefore(raw, target, targetSec)
	case ">":
		return tsAfter(raw, target, targetSec)
	case ">=":
		return tsAtOrAfter(raw, target, targetSec, targetHasNanos)
	default:
		return false
	}
}

func compareStrings(actual, op, expected string) bool {
	a := normalizeSearchText(actual)
	b := normalizeSearchText(expected)
	switch op {
	case "=":
		return a == b
	case "!=":
		return a != b
	case "~":
		return strings.Contains(a, b)
	default:
		return false
	}
}

func (n *filterPredNode) eval(ctx *filterEvalCtx, info *taskEvalInfo) bool {
	t := &info.task
	switch n.field {
	case "":
		needle := normalizeSearchText(n.value)
		if strings.Contains(normalizeSearchText(t.Title), needle) ||
			strings.Contains(normalizeSearchText(t.Notes), needle) ||
			strings.Contains(normalizeSearchText(t.Owner), needle) ||
			strings.Contains(normalizeSearchText(t.Link), needle) {
			return true
		}
		for _, tag := range t.Tags {
			if strings.Contains(normalizeSearchText(tag), needle) {
				return true
			}
		}
		for _, marker := range t.Markers {
			if strings.Contains(normalizeSearchText(marker), needle) {
				return true
			}
		}
		for _, link := range t.Links {
			if strings.Contains(normalizeSearchText(link.URL), needle) ||
				strings.Contains(normalizeSearchText(link.Label), needle) {
				return true
			}
		}
		return false
	case "status":
		if n.op == "=" {
			return t.Status == n.value
		}
		return t.Status != n.value
	case "priority":
		a, b := priorityRank(t.Priority), priorityRank(n.value)
		switch n.op {
		case "=":
			return a == b
		case "!=":
			return a != b
		case "<":
			return a < b
		case "<=":
			return a <= b
		case ">":
			return a > b
		case ">=":
			return a >= b
		}
		return false
	case "tag":
		want := normalizeSearchText(n.value)
		has := false
		for _, tag := range t.Tags {
			norm := normalizeSearchText(tag)
			if (n.op == "~" && strings.Contains(norm, want)) || (n.op != "~" && norm == want) {
				has = true
				break
			}
		}
		if n.op == "!=" {
			return !has
		}
		return has
	case "marker":
		want := normalizeSearchText(n.value)
		has := false
		for _, m := range t.Markers {
			norm := normalizeSearchText(m)
			if (n.op == "~" && strings.Contains(norm, want)) || (n.op != "~" && norm == want) {
				has = true
				break
			}
		}
		if n.op == "!=" {
			return !has
		}
		return has
	case "owner":
		return compareStrings(t.Owner, n.op, n.value)
	case "title":
		return compareStrings(t.Title, n.op, n.value)
	case "notes":
		return compareStrings(t.Notes, n.op, n.value)
	case "link":
		if compareStrings(t.Link, n.op, n.value) {
			return true
		}
		for _, l := range t.Links {
			if compareStrings(l.URL, n.op, n.value) || compareStrings(l.Label, n.op, n.value) {
				return true
			}
		}
		return n.op == "!=" && t.Link == "" && len(t.Links) == 0
	case "project":
		id, _ := strconv.ParseInt(n.value, 10, 64)
		if n.op == "=" {
			return t.ProjectID == id
		}
		return t.ProjectID != id
	case "parent":
		id, _ := strconv.ParseInt(n.value, 10, 64)
		if n.op == "=" {
			return t.ParentID == id
		}
		return t.ParentID != id
	case "recurrence":
		if n.op == "=" {
			return t.RecurrenceRule == n.value
		}
		return t.RecurrenceRule != n.value
	case "due":
		return compareTimeRaw(t.DueAt, n.op, n.value, ctx.now)
	case "defer":
		return compareTimeRaw(t.DeferUntil, n.op, n.value, ctx.now)
	case "created":
		return compareTimeRaw(t.CreatedAt, n.op, n.value, ctx.now)
	case "updated":
		return compareTimeRaw(t.UpdatedAt, n.op, n.value, ctx.now)
	case "completed":
		return compareTimeRaw(t.CompletedAt, n.op, n.value, ctx.now)
	case "ready":
		return evalBoolField(info.ready, n.op, n.value)
	case "blocked":
		return evalBoolField(info.blocked, n.op, n.value)
	case "leaf":
		return evalBoolField(info.leaf, n.op, n.value)
	case "deferred":
		return evalBoolField(info.deferred, n.op, n.value)
	case "overdue":
		return evalBoolField(info.overdue, n.op, n.value)
	case "archived":
		return evalBoolField(info.projectArchived, n.op, n.value)
	case "has":
		present := false
		switch n.value {
		case "due":
			present = info.hasDue
		case "defer":
			present = info.hasDefer
		case "notes":
			present = t.Notes != ""
		case "link", "links":
			present = t.HasLink
		case "tags":
			present = len(t.Tags) > 0
		case "images":
			present = t.ImageCount > 0
		case "recurrence":
			present = t.RecurrenceRule != ""
		case "owner":
			present = t.Owner != ""
		}
		if n.op == "!=" {
			return !present
		}
		return present
	}
	return false
}

func evalBoolField(actual bool, op, raw string) bool {
	want := raw == "true"
	if op == "!=" {
		return actual != want
	}
	return actual == want
}

func parseOptionalRFC3339(raw string) (time.Time, bool) {
	if raw == "" {
		return time.Time{}, false
	}
	t, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		return time.Time{}, false
	}
	return t.UTC(), true
}

func filterNeedsBody(node filterNode) bool {
	switch n := node.(type) {
	case nil:
		return false
	case *filterAndNode:
		return filterNeedsBody(n.left) || filterNeedsBody(n.right)
	case *filterOrNode:
		return filterNeedsBody(n.left) || filterNeedsBody(n.right)
	case *filterNotNode:
		return filterNeedsBody(n.child)
	case *filterPredNode:
		switch n.field {
		case "", "notes", "link":
			return true
		case "has":
			return n.value == "notes"
		}
	}
	return false
}

func filterNeedsBlocked(node filterNode) bool {
	switch n := node.(type) {
	case nil:
		return false
	case *filterAndNode:
		return filterNeedsBlocked(n.left) || filterNeedsBlocked(n.right)
	case *filterOrNode:
		return filterNeedsBlocked(n.left) || filterNeedsBlocked(n.right)
	case *filterNotNode:
		return filterNeedsBlocked(n.child)
	case *filterPredNode:
		return n.field == "blocked" || n.field == "ready"
	}
	return false
}

func filterNeedsLeaf(node filterNode) bool {
	switch n := node.(type) {
	case nil:
		return false
	case *filterAndNode:
		return filterNeedsLeaf(n.left) || filterNeedsLeaf(n.right)
	case *filterOrNode:
		return filterNeedsLeaf(n.left) || filterNeedsLeaf(n.right)
	case *filterNotNode:
		return filterNeedsLeaf(n.child)
	case *filterPredNode:
		return n.field == "leaf"
	}
	return false
}

type filterSQLCompiler struct {
	now             time.Time
	nowUpperMargin  string
	nowLowerMargin  string
	useFTS5         bool
	activeProj      []int64
	archivedProj    []int64
}

func (c *filterSQLCompiler) compile(node filterNode) (string, []any, bool) {
	switch n := node.(type) {
	case nil:
		return "", nil, false
	case *filterAndNode:
		lc, la, lok := c.compile(n.left)
		rc, ra, rok := c.compile(n.right)
		switch {
		case lok && rok:
			return "(" + lc + " AND " + rc + ")", append(la, ra...), true
		case lok:
			return lc, la, true
		case rok:
			return rc, ra, true
		default:
			return "", nil, false
		}
	case *filterOrNode:
		lc, la, lok := c.compile(n.left)
		rc, ra, rok := c.compile(n.right)
		if lok && rok {
			return "(" + lc + " OR " + rc + ")", append(la, ra...), true
		}
		return "", nil, false
	case *filterNotNode:
		return "", nil, false
	case *filterPredNode:
		return c.compilePred(n)
	default:
		return "", nil, false
	}
}

func (c *filterSQLCompiler) compilePred(n *filterPredNode) (string, []any, bool) {
	switch n.field {
	case "":
		norm := normalizeSearchText(n.value)
		// Skip SQL prefilter if query contains chars that json.Marshal escapes in tags/links (&, <, >, ", \).
		if norm == "" || strings.ContainsAny(norm, "&<>\"\\") {
			return "", nil, false
		}
		// Free-text filter pred does not do #id matching in FilterTasks; route >= 3-rune or 2-rune CJK to indexes.
		term := searchTerm{text: norm}
		var clauses []string
		var args []any
		appendSearchSQLFilter(&clauses, &args, []searchTerm{term}, c.useFTS5, 0)
		if len(clauses) == 0 {
			return "", nil, false
		}
		return "(" + strings.Join(clauses, " AND ") + ")", args, true
	case "status":
		if n.op == "=" {
			return "t.status = ?", []any{n.value}, true
		}
		return "t.status != ?", []any{n.value}, true
	case "priority":
		allPrios := []string{"", "low", "medium", "high", "urgent"}
		target := priorityRank(n.value)
		var matched []any
		for _, p := range allPrios {
			r := priorityRank(p)
			ok := false
			switch n.op {
			case "=":
				ok = r == target
			case "!=":
				ok = r != target
			case "<":
				ok = r < target
			case "<=":
				ok = r <= target
			case ">":
				ok = r > target
			case ">=":
				ok = r >= target
			}
			if ok {
				matched = append(matched, p)
			}
		}
		if len(matched) == 0 {
			return "1 = 0", nil, true
		}
		if len(matched) == 1 {
			return "t.priority = ?", matched, true
		}
		return "t.priority IN (" + strings.TrimSuffix(strings.Repeat("?,", len(matched)), ",") + ")", matched, true
	case "project":
		id, err := strconv.ParseInt(n.value, 10, 64)
		if err != nil {
			return "", nil, false
		}
		if n.op == "=" {
			return "t.project_id = ?", []any{id}, true
		}
		return "t.project_id != ?", []any{id}, true
	case "parent":
		id, err := strconv.ParseInt(n.value, 10, 64)
		if err != nil {
			return "", nil, false
		}
		if n.op == "=" {
			if id == 0 {
				return "t.parent_id IS NULL", nil, true
			}
			return "t.parent_id = ?", []any{id}, true
		}
		return "COALESCE(t.parent_id, 0) != ?", []any{id}, true
	case "recurrence":
		if n.op == "=" {
			return "t.recurrence_rule = ?", []any{n.value}, true
		}
		return "t.recurrence_rule != ?", []any{n.value}, true
	case "tag":
		if n.op == "=" || n.op == "~" {
			var clauses []string
			var args []any
			appendTagSQLPrefilter(&clauses, &args, normalizeSearchText(n.value))
			return clauses[0], args, true
		}
		return "", nil, false
	case "marker":
		if n.op == "=" || n.op == "~" {
			return "t.markers != ''", nil, true
		}
		return "", nil, false
	case "overdue":
		want := (n.value == "true") != (n.op == "!=")
		if want {
			return "(t.status != 'done' AND t.due_at != '' AND t.due_at < ?)", []any{c.nowUpperMargin}, true
		}
		return "", nil, false
	case "deferred":
		want := (n.value == "true") != (n.op == "!=")
		if want {
			return "(t.defer_until != '' AND t.defer_until > ?)", []any{c.nowLowerMargin}, true
		}
		return "(t.defer_until = '' OR t.defer_until <= ?)", []any{c.nowUpperMargin}, true
	case "ready":
		want := (n.value == "true") != (n.op == "!=")
		if want {
			return "(t.status != 'done' AND (t.defer_until = '' OR t.defer_until <= ?) AND NOT " + sqlTaskBlockedExpr + ")", []any{c.nowUpperMargin}, true
		}
		return "", nil, false
	case "blocked":
		want := (n.value == "true") != (n.op == "!=")
		if want {
			return sqlTaskBlockedExpr, nil, true
		}
		return "NOT " + sqlTaskBlockedExpr, nil, true
	case "leaf":
		want := (n.value == "true") != (n.op == "!=")
		if want {
			return "NOT " + sqlTaskHasChildExpr, nil, true
		}
		return sqlTaskHasChildExpr, nil, true
	case "archived":
		want := (n.value == "true") != (n.op == "!=")
		target := c.activeProj
		if want {
			target = c.archivedProj
		}
		if len(target) == 0 {
			return "1 = 0", nil, true
		}
		pf, pa := sqlProjectFilter("t.project_id", target)
		return pf, pa, true
	case "has":
		want := n.op != "!="
		switch n.value {
		case "due":
			if want {
				return "t.due_at != ''", nil, true
			}
			return "t.due_at = ''", nil, true
		case "defer":
			if want {
				return "t.defer_until != ''", nil, true
			}
			return "t.defer_until = ''", nil, true
		case "notes":
			if want {
				return "COALESCE(b.notes, '') != ''", nil, true
			}
			return "COALESCE(b.notes, '') = ''", nil, true
		case "link", "links":
			if want {
				return "t.has_link != 0", nil, true
			}
			return "t.has_link = 0", nil, true
		case "tags":
			if want {
				return "t.tags != '[]'", nil, true
			}
			return "t.tags = '[]'", nil, true
		case "images":
			if want {
				return "t.image_count > 0", nil, true
			}
			return "t.image_count = 0", nil, true
		case "recurrence":
			if want {
				return "t.recurrence_rule != ''", nil, true
			}
			return "t.recurrence_rule = ''", nil, true
		case "owner":
			if want {
				return "t.owner != ''", nil, true
			}
			return "t.owner = ''", nil, true
		}
	case "due", "defer", "created", "updated", "completed":
		colMap := map[string]string{
			"due":       "t.due_at",
			"defer":     "t.defer_until",
			"created":   "t.created_at",
			"updated":   "t.updated_at",
			"completed": "t.completed_at",
		}
		col := colMap[n.field]
		target, isNone, err := resolveFilterDateValue(n.value, c.now, n.op)
		if err != nil {
			return "", nil, false
		}
		if isNone {
			if n.op == "=" {
				return col + " = ''", nil, true
			}
			if n.op == "!=" {
				return col + " != ''", nil, true
			}
			return "1 = 0", nil, true
		}
		low := strings.ToLower(strings.TrimSpace(n.value))
		isDateOnly := low == "today" || low == "tomorrow" || low == "yesterday" || len(strings.TrimSpace(n.value)) == 10
		if n.op == "=" && isDateOnly {
			dayStart := time.Date(target.Year(), target.Month(), target.Day(), 0, 0, 0, 0, time.UTC)
			return "(" + col + " >= ? AND " + col + " < ?)", []any{sqlMarginLower(dayStart), sqlMarginUpper(dayStart.AddDate(0, 0, 1))}, true
		}
		// Apply ±15h outer safety margins so non-UTC RFC3339 offsets (up to -12:00..+14:00)
		// are never dropped before exact Go timestamp evaluation.
		switch n.op {
		case "<", "<=":
			return "(" + col + " != '' AND " + col + " < ?)", []any{sqlMarginUpper(target)}, true
		case ">", ">=":
			return "(" + col + " != '' AND " + col + " >= ?)", []any{sqlMarginLower(target)}, true
		case "=":
			return "(" + col + " != '' AND " + col + " >= ? AND " + col + " < ?)", []any{sqlMarginLower(target), sqlMarginUpper(target)}, true
		}
	}
	return "", nil, false
}

// FilterTasks evaluates a Saved Filter DSL expression against workspace tasks at now.
func (s *Store) FilterTasks(ctx context.Context, expr string, projectID int64, now time.Time) (FilterResult, error) {
	if projectID < 0 {
		return FilterResult{}, InvalidInput("项目编号无效。")
	}
	parsed, err := parseFilterExpr(expr)
	if err != nil {
		return FilterResult{}, err
	}
	if now.IsZero() {
		now = time.Now().UTC()
	} else {
		now = now.UTC()
	}

	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return FilterResult{}, err
	}
	defer tx.Rollback()

	var revision int64
	if err := tx.QueryRowContext(ctx, "SELECT revision FROM workspace_meta").Scan(&revision); err != nil {
		return FilterResult{}, err
	}
	projects, err := readProjects(ctx, tx, false)
	if err != nil {
		return FilterResult{}, err
	}
	archivedByProject := make(map[int64]bool, len(projects))
	activeProj := make([]int64, 0, len(projects))
	archivedProj := make([]int64, 0)
	foundProject := projectID == 0
	for _, p := range projects {
		archivedByProject[p.ID] = p.Archived
		if p.Archived {
			archivedProj = append(archivedProj, p.ID)
		} else {
			activeProj = append(activeProj, p.ID)
		}
		if p.ID == projectID {
			foundProject = true
		}
	}
	if !foundProject {
		return FilterResult{}, ErrNotFound
	}
	if projectID == 0 && !parsed.explicitArchived && len(activeProj) == 0 {
		return FilterResult{
			Expr:      strings.TrimSpace(expr),
			ProjectID: projectID,
			Tasks:     []Task{},
			Total:     0,
			Revision:  revision,
		}, tx.Commit()
	}

	nowSec := now.Format(time.RFC3339)
	nowHasNanos := now.Nanosecond() != 0

	needBody := filterNeedsBody(parsed.root)
	needBlocked := filterNeedsBlocked(parsed.root)
	needLeaf := filterNeedsLeaf(parsed.root)

	var clauses []string
	var args []any
	if projectID != 0 {
		clauses = append(clauses, "t.project_id = ?")
		args = append(args, projectID)
	} else if !parsed.explicitArchived {
		pf, pa := sqlProjectFilter("t.project_id", activeProj)
		clauses = append(clauses, pf)
		args = append(args, pa...)
	}

	if parsed.root != nil {
		compiler := filterSQLCompiler{
			now:            now,
			nowUpperMargin: sqlMarginUpper(now),
			nowLowerMargin: sqlMarginLower(now),
			useFTS5:        s.fts5,
			activeProj:     activeProj,
			archivedProj:   archivedProj,
		}
		if sqlClause, sqlArgs, ok := compiler.compile(parsed.root); ok && sqlClause != "" {
			clauses = append(clauses, sqlClause)
			args = append(args, sqlArgs...)
		}
	}

	cols := taskSummaryColumns
	from := "tasks AS t"
	if needBody {
		cols = taskDetailColumns
		from = taskDetailJoin
	}
	extraCols := ""
	if needBlocked {
		extraCols += ", CASE WHEN " + sqlTaskBlockedExpr + " THEN 1 ELSE 0 END"
	} else {
		extraCols += ", 0"
	}
	if needLeaf {
		extraCols += ", CASE WHEN " + sqlTaskHasChildExpr + " THEN 1 ELSE 0 END"
	} else {
		extraCols += ", 0"
	}

	q := "SELECT " + cols + extraCols + " FROM " + from
	if len(clauses) > 0 {
		q += " WHERE " + strings.Join(clauses, " AND ")
	}
	q += " ORDER BY t.id"

	rows, err := tx.QueryContext(ctx, q, args...)
	if err != nil {
		return FilterResult{}, err
	}

	startOfDay := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	evalCtx := &filterEvalCtx{
		now:         now,
		startOfDay:  startOfDay,
		endOfDay:    startOfDay.AddDate(0, 0, 1),
		explicitArc: parsed.explicitArchived,
	}

	matched := []Task{}
	for rows.Next() {
		var t Task
		var isBlockedInt, hasChildInt int
		if err := scanTaskV14WithExtra2(rows, &t, needBody, &isBlockedInt, &hasChildInt); err != nil {
			rows.Close()
			return FilterResult{}, err
		}
		if projectID == 0 && !parsed.explicitArchived && archivedByProject[t.ProjectID] {
			continue
		}
		hasDue := t.DueAt != "" && (isCanonicalRFC3339UTC(t.DueAt) || func() bool { _, ok := parseOptionalRFC3339(t.DueAt); return ok }())
		hasDefer := t.DeferUntil != "" && (isCanonicalRFC3339UTC(t.DeferUntil) || func() bool { _, ok := parseOptionalRFC3339(t.DeferUntil); return ok }())
		blocked := isBlockedInt != 0
		deferred := hasDefer && tsAfter(t.DeferUntil, now, nowSec)
		overdue := t.Status != "done" && hasDue && tsBefore(t.DueAt, now, nowSec, nowHasNanos)
		ready := t.Status != "done" && !blocked && !deferred

		info := taskEvalInfo{
			task:            t,
			projectArchived: archivedByProject[t.ProjectID],
			blocked:         blocked,
			leaf:            hasChildInt == 0,
			deferred:        deferred,
			overdue:         overdue,
			ready:           ready,
			hasDue:          hasDue,
			hasDefer:        hasDefer,
		}
		if parsed.root == nil || parsed.root.eval(evalCtx, &info) {
			matched = append(matched, t)
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return FilterResult{}, err
	}
	rows.Close()

	if len(matched) > 0 {
		byID := make(map[int64]int, len(matched))
		for i := range matched {
			byID[matched[i].ID] = i
		}
		if err := readDependenciesForTasks(ctx, tx, matched, byID, nil); err != nil {
			return FilterResult{}, err
		}
		if err := fillSnapshotActiveRunsForProject(ctx, tx, projectID, matched, byID, nowSec); err != nil {
			return FilterResult{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return FilterResult{}, err
	}
	return FilterResult{
		Expr:      strings.TrimSpace(expr),
		ProjectID: projectID,
		Tasks:     matched,
		Total:     len(matched),
		Revision:  revision,
	}, nil
}

func scanTaskV14WithExtra2(row scanner, t *Task, detail bool, extra1, extra2 *int) error {
	t.DependsOn = emptyDependencies
	var flags int64
	var rawMarkers, owner, updatedAt, completedAt, dueAt, deferUntil, rawTags, snippet sql.NullString
	var notes, link, rawLinks, rawCriteria sql.NullString
	if detail {
		if err := row.Scan(&t.ID, &t.ProjectID, &t.Title, &flags, &rawMarkers, &owner,
			&t.Version, &t.ParentID, &t.Position, &t.SortKey, &t.CreatedAt, &updatedAt, &completedAt,
			&dueAt, &deferUntil, &rawTags, &t.FocusSeconds, &snippet, &t.CoverImageID,
			&notes, &link, &rawLinks, &rawCriteria, extra1, extra2); err != nil {
			return err
		}
	} else {
		if err := row.Scan(&t.ID, &t.ProjectID, &t.Title, &flags, &rawMarkers, &owner,
			&t.Version, &t.ParentID, &t.Position, &t.SortKey, &t.CreatedAt, &updatedAt, &completedAt,
			&dueAt, &deferUntil, &rawTags, &t.FocusSeconds, &snippet, &t.CoverImageID, extra1, extra2); err != nil {
			return err
		}
	}
	applyPackedTaskFlags(t, flags)
	if owner.Valid {
		t.Owner = owner.String
	}
	if updatedAt.Valid {
		t.UpdatedAt = updatedAt.String
	} else {
		t.UpdatedAt = t.CreatedAt
	}
	if completedAt.Valid {
		t.CompletedAt = completedAt.String
	}
	if dueAt.Valid {
		t.DueAt = dueAt.String
	}
	if deferUntil.Valid {
		t.DeferUntil = deferUntil.String
	}
	if snippet.Valid {
		t.NoteSnippet = snippet.String
	}
	if rawMarkers.Valid {
		t.Markers = decodeMarkers(rawMarkers.String)
	}
	if rawTags.Valid {
		t.Tags = decodeTags(rawTags.String)
	}
	if detail {
		if notes.Valid {
			t.Notes = notes.String
		}
		if link.Valid {
			t.Link = link.String
		}
		if rawLinks.Valid {
			t.Links = decodeTaskLinks(rawLinks.String)
		}
		if rawCriteria.Valid {
			t.AcceptanceCriteria = decodeAcceptanceCriteria(rawCriteria.String)
		}
	}
	return nil
}

// TodayView returns the Daily Smart View: overdue, due today, active doing,
// unblocked review, and ready high-priority leaves.
func (s *Store) TodayView(ctx context.Context, projectID int64, now time.Time) (TodayViewResult, error) {
	if projectID < 0 {
		return TodayViewResult{}, InvalidInput("项目编号无效。")
	}
	if now.IsZero() {
		now = time.Now().UTC()
	} else {
		now = now.UTC()
	}
	nowSec := now.Format(time.RFC3339)
	nowHasNanos := now.Nanosecond() != 0
	endOfToday := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC).AddDate(0, 0, 1)
	endOfTodaySec := endOfToday.Format(time.RFC3339)

	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return TodayViewResult{}, err
	}
	defer tx.Rollback()

	var revision int64
	if err := tx.QueryRowContext(ctx, "SELECT revision FROM workspace_meta").Scan(&revision); err != nil {
		return TodayViewResult{}, err
	}
	var projIDs []int64
	if projectID != 0 {
		var exists bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?)", projectID).Scan(&exists); err != nil {
			return TodayViewResult{}, err
		}
		if !exists {
			return TodayViewResult{}, ErrNotFound
		}
		projIDs = []int64{projectID}
	} else {
		pRows, err := tx.QueryContext(ctx, "SELECT id FROM projects WHERE archived = 0 ORDER BY id")
		if err != nil {
			return TodayViewResult{}, err
		}
		for pRows.Next() {
			var pid int64
			if err := pRows.Scan(&pid); err != nil {
				pRows.Close()
				return TodayViewResult{}, err
			}
			projIDs = append(projIDs, pid)
		}
		if err := pRows.Err(); err != nil {
			pRows.Close()
			return TodayViewResult{}, err
		}
		pRows.Close()
	}

	res := TodayViewResult{
		GeneratedAt: nowSec,
		ProjectID:   projectID,
		Revision:    revision,
		Overdue:     []Task{},
		DueToday:    []Task{},
		Doing:       []Task{},
		Review:      []Task{},
		ReadyLeaves: []Task{},
	}
	if len(projIDs) == 0 {
		return res, tx.Commit()
	}

	pf, pa := sqlProjectFilter("project_id", projIDs)
	pfNoIdx, _ := sqlProjectFilter("+project_id", projIDs)
	endOfTodayUpper := sqlMarginUpper(endOfToday)
	nowUpper := sqlMarginUpper(now)
	args := make([]any, 0, len(pa)*3+3)
	args = append(args, endOfTodayUpper)
	args = append(args, pa...)
	args = append(args, pa...)
	args = append(args, nowUpper)
	args = append(args, pa...)
	args = append(args, nowUpper)

	candQ := `WITH cand(id) AS (
		SELECT id FROM tasks WHERE status != 'done' AND due_at != '' AND due_at < ? AND ` + pfNoIdx + `
		UNION
		SELECT id FROM tasks WHERE ` + pf + ` AND status IN ('doing', 'review') AND (defer_until = '' OR defer_until <= ?)
		UNION
		SELECT id FROM tasks WHERE ` + pf + ` AND status = 'todo' AND priority IN ('urgent', 'high') AND (defer_until = '' OR defer_until <= ?)
	)
	SELECT ` + taskSummaryColumns + `,
		CASE WHEN ` + sqlTaskBlockedExpr + ` THEN 1 ELSE 0 END,
		CASE WHEN ` + sqlTaskHasChildExpr + ` THEN 1 ELSE 0 END
	FROM cand
	JOIN tasks AS t ON t.id = cand.id
	ORDER BY t.id`

	rows, err := tx.QueryContext(ctx, candQ, args...)
	if err != nil {
		return TodayViewResult{}, err
	}

	type todayCand struct {
		idx         int
		overdue     bool
		dueToday    bool
		doing       bool
		review      bool
		readyLeaves bool
	}
	matched := make([]Task, 0, 32)
	buckets := make([]todayCand, 0, 32)
	for rows.Next() {
		var t Task
		var isBlockedInt, hasChildInt int
		if err := scanTaskV14WithExtra2(rows, &t, false, &isBlockedInt, &hasChildInt); err != nil {
			rows.Close()
			return TodayViewResult{}, err
		}
		if t.Status == "done" {
			continue
		}
		blocked := isBlockedInt != 0
		leaf := hasChildInt == 0
		deferred := tsAfter(t.DeferUntil, now, nowSec)
		overdue := tsBefore(t.DueAt, now, nowSec, nowHasNanos)
		dueToday := !overdue && t.DueAt != "" && tsAtOrAfter(t.DueAt, now, nowSec, nowHasNanos) && tsBefore(t.DueAt, endOfToday, endOfTodaySec, false) && !deferred
		doing := t.Status == "doing" && !deferred
		review := t.Status == "review" && !blocked && !deferred
		readyLeaf := t.Status == "todo" && !blocked && !deferred && leaf && (t.Priority == "urgent" || t.Priority == "high")

		if !overdue && !dueToday && !doing && !review && !readyLeaf {
			continue
		}
		buckets = append(buckets, todayCand{
			idx:         len(matched),
			overdue:     overdue,
			dueToday:    dueToday,
			doing:       doing,
			review:      review,
			readyLeaves: readyLeaf,
		})
		matched = append(matched, t)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return TodayViewResult{}, err
	}
	rows.Close()

	if len(matched) > 0 {
		byID := make(map[int64]int, len(matched))
		for i := range matched {
			byID[matched[i].ID] = i
		}
		if err := readDependenciesForTasks(ctx, tx, matched, byID, nil); err != nil {
			return TodayViewResult{}, err
		}
		if err := fillSnapshotActiveRunsForProject(ctx, tx, projectID, matched, byID, nowSec); err != nil {
			return TodayViewResult{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return TodayViewResult{}, err
	}

	for _, b := range buckets {
		t := matched[b.idx]
		if b.overdue {
			res.Overdue = append(res.Overdue, t)
		} else if b.dueToday {
			res.DueToday = append(res.DueToday, t)
		}
		if b.doing {
			res.Doing = append(res.Doing, t)
		}
		if b.review {
			res.Review = append(res.Review, t)
		}
		if b.readyLeaves {
			res.ReadyLeaves = append(res.ReadyLeaves, t)
		}
	}

	sortByDueAsc := func(list []Task) {
		sort.Slice(list, func(i, j int) bool {
			if list[i].DueAt != list[j].DueAt {
				return list[i].DueAt < list[j].DueAt
			}
			return list[i].ID < list[j].ID
		})
	}
	sortByPriorityDesc := func(list []Task) {
		sort.Slice(list, func(i, j int) bool {
			pi, pj := priorityRank(list[i].Priority), priorityRank(list[j].Priority)
			if pi != pj {
				return pi > pj
			}
			if list[i].DueAt != list[j].DueAt {
				if list[i].DueAt == "" {
					return false
				}
				if list[j].DueAt == "" {
					return true
				}
				return list[i].DueAt < list[j].DueAt
			}
			return list[i].ID < list[j].ID
		})
	}
	sortByDueAsc(res.Overdue)
	sortByDueAsc(res.DueToday)
	sortByPriorityDesc(res.Doing)
	sortByPriorityDesc(res.Review)
	sortByPriorityDesc(res.ReadyLeaves)

	res.Counts = TodayCounts{
		Overdue:     len(res.Overdue),
		DueToday:    len(res.DueToday),
		Doing:       len(res.Doing),
		Review:      len(res.Review),
		ReadyLeaves: len(res.ReadyLeaves),
		TotalUnique: len(matched),
	}
	return res, nil
}

// ReviewView returns the Weekly Review Smart View: completed in last windowDays (default 7),
// blocked tasks, waiting tasks, overdue tasks, and summary counts.
func (s *Store) ReviewView(ctx context.Context, projectID int64, windowDays int, now time.Time) (ReviewViewResult, error) {
	if projectID < 0 {
		return ReviewViewResult{}, InvalidInput("项目编号无效。")
	}
	if windowDays == 0 {
		windowDays = 7
	}
	if windowDays < 1 || windowDays > 90 {
		return ReviewViewResult{}, InvalidInput("回顾时间范围须在 1 到 90 天之间。")
	}
	if now.IsZero() {
		now = time.Now().UTC()
	} else {
		now = now.UTC()
	}
	nowSec := now.Format(time.RFC3339)
	nowHasNanos := now.Nanosecond() != 0
	nowUpper := sqlMarginUpper(now)
	cutoff := now.AddDate(0, 0, -windowDays)
	cutoffSec := cutoff.Format(time.RFC3339)
	cutoffHasNanos := cutoff.Nanosecond() != 0
	cutoffLower := sqlMarginLower(cutoff)

	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return ReviewViewResult{}, err
	}
	defer tx.Rollback()

	var revision int64
	if err := tx.QueryRowContext(ctx, "SELECT revision FROM workspace_meta").Scan(&revision); err != nil {
		return ReviewViewResult{}, err
	}
	var projIDs []int64
	if projectID != 0 {
		var exists bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?)", projectID).Scan(&exists); err != nil {
			return ReviewViewResult{}, err
		}
		if !exists {
			return ReviewViewResult{}, ErrNotFound
		}
		projIDs = []int64{projectID}
	} else {
		pRows, err := tx.QueryContext(ctx, "SELECT id FROM projects WHERE archived = 0 ORDER BY id")
		if err != nil {
			return ReviewViewResult{}, err
		}
		for pRows.Next() {
			var pid int64
			if err := pRows.Scan(&pid); err != nil {
				pRows.Close()
				return ReviewViewResult{}, err
			}
			projIDs = append(projIDs, pid)
		}
		if err := pRows.Err(); err != nil {
			pRows.Close()
			return ReviewViewResult{}, err
		}
		pRows.Close()
	}

	res := ReviewViewResult{
		GeneratedAt:       nowSec,
		WindowDays:        windowDays,
		ProjectID:         projectID,
		Revision:          revision,
		CompletedRecently: []Task{},
		Blocked:           []Task{},
		Waiting:           []Task{},
		Overdue:           []Task{},
	}
	if len(projIDs) == 0 {
		return res, tx.Commit()
	}

	pf, pa := sqlProjectFilter("project_id", projIDs)
	pfNoIdx, _ := sqlProjectFilter("+project_id", projIDs)
	pfAlias, paAlias := sqlProjectFilter("t.project_id", projIDs)

	// 1. Covering-index aggregate via tasks_by_proj_status_completed for Total/Done/Active counts.
	cRows, err := tx.QueryContext(ctx, "SELECT status, count(*) FROM tasks WHERE "+pf+" GROUP BY status", pa...)
	if err != nil {
		return ReviewViewResult{}, err
	}
	for cRows.Next() {
		var status string
		var cnt int
		if err := cRows.Scan(&status, &cnt); err != nil {
			cRows.Close()
			return ReviewViewResult{}, err
		}
		res.Counts.TotalTasks += cnt
		if status == "done" {
			res.Counts.DoneTasks += cnt
		} else {
			res.Counts.ActiveTasks += cnt
		}
	}
	if err := cRows.Err(); err != nil {
		cRows.Close()
		return ReviewViewResult{}, err
	}
	cRows.Close()

	// 2. Indexed UNION fetching ONLY the candidate tasks for the 4 ReviewView buckets.
	args := make([]any, 0, len(pa)*4+2)
	args = append(args, pa...)
	args = append(args, cutoffLower)
	args = append(args, pa...)
	args = append(args, nowUpper)
	args = append(args, pa...)
	args = append(args, paAlias...)

	candQ := `WITH cand(id) AS (
		SELECT id FROM tasks WHERE ` + pf + ` AND status = 'done' AND completed_at != '' AND completed_at >= ?
		UNION
		SELECT id FROM tasks WHERE ` + pf + ` AND status = 'waiting'
		UNION
		SELECT id FROM tasks WHERE status != 'done' AND due_at != '' AND due_at < ? AND ` + pfNoIdx + `
		UNION
		SELECT DISTINCT t.id FROM tasks AS t
		JOIN dependencies AS d ON d.task_id = t.id
		JOIN tasks AS pre ON pre.id = d.prerequisite_id
		WHERE ` + pfAlias + ` AND t.status IN ('todo', 'doing', 'waiting', 'review')
		  AND d.kind IN ('blocks', 'waits_for', '') AND pre.status != 'done'
	)
	SELECT ` + taskSummaryColumns + `,
		CASE WHEN t.status != 'done' AND ` + sqlTaskBlockedExpr + ` THEN 1 ELSE 0 END,
		0
	FROM cand
	JOIN tasks AS t ON t.id = cand.id
	ORDER BY t.id`

	rows, err := tx.QueryContext(ctx, candQ, args...)
	if err != nil {
		return ReviewViewResult{}, err
	}

	type reviewCand struct {
		idx       int
		completed bool
		blocked   bool
		waiting   bool
		overdue   bool
	}
	matched := make([]Task, 0, 32)
	buckets := make([]reviewCand, 0, 32)
	for rows.Next() {
		var t Task
		var isBlockedInt, dummy int
		if err := scanTaskV14WithExtra2(rows, &t, false, &isBlockedInt, &dummy); err != nil {
			rows.Close()
			return ReviewViewResult{}, err
		}
		var b reviewCand
		if t.Status == "done" {
			b.completed = tsAtOrAfter(t.CompletedAt, cutoff, cutoffSec, cutoffHasNanos)
		} else {
			b.blocked = isBlockedInt != 0
			b.waiting = t.Status == "waiting"
			b.overdue = tsBefore(t.DueAt, now, nowSec, nowHasNanos)
		}
		if !b.completed && !b.blocked && !b.waiting && !b.overdue {
			continue
		}
		b.idx = len(matched)
		buckets = append(buckets, b)
		matched = append(matched, t)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return ReviewViewResult{}, err
	}
	rows.Close()

	if len(matched) > 0 {
		byID := make(map[int64]int, len(matched))
		for i := range matched {
			byID[matched[i].ID] = i
		}
		if err := readDependenciesForTasks(ctx, tx, matched, byID, nil); err != nil {
			return ReviewViewResult{}, err
		}
		if err := fillSnapshotActiveRunsForProject(ctx, tx, projectID, matched, byID, nowSec); err != nil {
			return ReviewViewResult{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return ReviewViewResult{}, err
	}

	for _, b := range buckets {
		t := matched[b.idx]
		if b.completed {
			res.CompletedRecently = append(res.CompletedRecently, t)
		}
		if b.blocked {
			res.Blocked = append(res.Blocked, t)
		}
		if b.waiting {
			res.Waiting = append(res.Waiting, t)
		}
		if b.overdue {
			res.Overdue = append(res.Overdue, t)
		}
	}

	sort.Slice(res.CompletedRecently, func(i, j int) bool {
		if res.CompletedRecently[i].CompletedAt != res.CompletedRecently[j].CompletedAt {
			return res.CompletedRecently[i].CompletedAt > res.CompletedRecently[j].CompletedAt
		}
		return res.CompletedRecently[i].ID > res.CompletedRecently[j].ID
	})
	sort.Slice(res.Blocked, func(i, j int) bool {
		pi, pj := priorityRank(res.Blocked[i].Priority), priorityRank(res.Blocked[j].Priority)
		if pi != pj {
			return pi > pj
		}
		return res.Blocked[i].ID < res.Blocked[j].ID
	})
	sort.Slice(res.Waiting, func(i, j int) bool {
		if res.Waiting[i].UpdatedAt != res.Waiting[j].UpdatedAt {
			return res.Waiting[i].UpdatedAt < res.Waiting[j].UpdatedAt
		}
		return res.Waiting[i].ID < res.Waiting[j].ID
	})
	sort.Slice(res.Overdue, func(i, j int) bool {
		if res.Overdue[i].DueAt != res.Overdue[j].DueAt {
			return res.Overdue[i].DueAt < res.Overdue[j].DueAt
		}
		return res.Overdue[i].ID < res.Overdue[j].ID
	})

	res.Counts.CompletedRecently = len(res.CompletedRecently)
	res.Counts.Blocked = len(res.Blocked)
	res.Counts.Waiting = len(res.Waiting)
	res.Counts.Overdue = len(res.Overdue)
	return res, nil
}
