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

func compareTimes(actual time.Time, hasActual bool, op string, rawValue string, now time.Time) bool {
	target, isNone, err := resolveFilterDateValue(rawValue, now, op)
	if err != nil {
		return false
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
	// When comparing date-only `=` or `!=` like `due = today` or `due = 2026-12-20`, compare UTC date day.
	low := strings.ToLower(strings.TrimSpace(rawValue))
	if (op == "=" || op == "!=") && (low == "today" || low == "tomorrow" || low == "yesterday" || len(strings.TrimSpace(rawValue)) == 10) {
		sameDay := actual.UTC().Format("2006-01-02") == target.UTC().Format("2006-01-02")
		if op == "=" {
			return sameDay
		}
		return !sameDay
	}
	switch op {
	case "=":
		return actual.Equal(target)
	case "!=":
		return !actual.Equal(target)
	case "<":
		return actual.Before(target)
	case "<=":
		return !actual.After(target)
	case ">":
		return actual.After(target)
	case ">=":
		return !actual.Before(target)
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
		return compareTimes(info.dueTime, info.hasDue, n.op, n.value, ctx.now)
	case "defer":
		return compareTimes(info.deferTime, info.hasDefer, n.op, n.value, ctx.now)
	case "created":
		return compareTimes(info.createdTime, info.hasCreated, n.op, n.value, ctx.now)
	case "updated":
		return compareTimes(info.updatedTime, info.hasUpdated, n.op, n.value, ctx.now)
	case "completed":
		return compareTimes(info.completedTime, info.hasCompleted, n.op, n.value, ctx.now)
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

func (s *Store) loadEvalSnapshot(ctx context.Context, projectID int64, now time.Time, needBody bool) (int64, []taskEvalInfo, error) {
	if projectID < 0 {
		return 0, nil, InvalidInput("项目编号无效。")
	}
	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return 0, nil, err
	}
	defer tx.Rollback()

	var revision int64
	if err := tx.QueryRowContext(ctx, "SELECT revision FROM workspace_meta").Scan(&revision); err != nil {
		return 0, nil, err
	}
	projects, err := readProjects(ctx, tx, false)
	if err != nil {
		return 0, nil, err
	}
	archivedByProject := make(map[int64]bool, len(projects))
	foundProject := projectID == 0
	for _, p := range projects {
		archivedByProject[p.ID] = p.Archived
		if p.ID == projectID {
			foundProject = true
		}
	}
	if !foundProject {
		return 0, nil, ErrNotFound
	}

	cols := taskSummaryColumns
	from := "tasks AS t"
	if needBody {
		cols = taskDetailColumns
		from = taskDetailJoin
	}
	taskQ := "SELECT " + cols + " FROM " + from
	var taskArgs []any
	if projectID != 0 {
		taskQ += " WHERE t.project_id = ?"
		taskArgs = append(taskArgs, projectID)
	}
	taskQ += " ORDER BY t.id"

	rows, err := tx.QueryContext(ctx, taskQ, taskArgs...)
	if err != nil {
		return 0, nil, err
	}
	tasks := make([]Task, 0, 64)
	byID := make(map[int64]int)
	hasChild := make(map[int64]bool)
	for rows.Next() {
		var t Task
		if err := scanTaskV14(rows, &t, needBody); err != nil {
			rows.Close()
			return 0, nil, err
		}
		byID[t.ID] = len(tasks)
		if t.ParentID != 0 {
			hasChild[t.ParentID] = true
		}
		tasks = append(tasks, t)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, nil, err
	}
	rows.Close()

	// Load dependency edges only for tasks in scope and track blocking prerequisites accurately
	// even when a prerequisite lives in another project.
	blockedSet := make(map[int64]bool)
	edgeQ := `SELECT d.task_id, d.prerequisite_id, d.kind, pre.status
		FROM dependencies AS d
		JOIN tasks AS pre ON pre.id = d.prerequisite_id`
	var edgeArgs []any
	if projectID != 0 {
		edgeQ += " JOIN tasks AS t ON t.id = d.task_id WHERE t.project_id = ?"
		edgeArgs = append(edgeArgs, projectID)
	}
	edgeQ += " ORDER BY d.task_id, d.prerequisite_id"
	edges, err := tx.QueryContext(ctx, edgeQ, edgeArgs...)
	if err != nil {
		return 0, nil, err
	}
	edgeCollector := newTaskEdgeCollector()
	for edges.Next() {
		var to, fromID int64
		var kind, preStatus string
		if err := edges.Scan(&to, &fromID, &kind, &preStatus); err != nil {
			edges.Close()
			return 0, nil, err
		}
		if idx, ok := byID[to]; ok {
			edgeCollector.add(idx, &tasks[idx], fromID, kind)
			if isBlockingDependencyKind(kind) && preStatus != "done" {
				blockedSet[to] = true
			}
		}
	}
	if err := edges.Err(); err != nil {
		edges.Close()
		return 0, nil, err
	}
	edges.Close()
	edgeCollector.finalize(tasks)
	if err := fillSnapshotActiveRuns(ctx, tx, tasks, byID, now.UTC().Format(time.RFC3339)); err != nil {
		return 0, nil, err
	}
	if err := tx.Commit(); err != nil {
		return 0, nil, err
	}

	now = now.UTC()
	infos := make([]taskEvalInfo, 0, len(tasks))
	for _, t := range tasks {
		blocked := blockedSet[t.ID]
		dueTime, hasDue := parseOptionalRFC3339(t.DueAt)
		deferTime, hasDefer := parseOptionalRFC3339(t.DeferUntil)
		createdTime, hasCreated := parseOptionalRFC3339(t.CreatedAt)
		updatedTime, hasUpdated := parseOptionalRFC3339(t.UpdatedAt)
		completedTime, hasCompleted := parseOptionalRFC3339(t.CompletedAt)
		deferred := hasDefer && deferTime.After(now)
		overdue := t.Status != "done" && hasDue && dueTime.Before(now)
		ready := t.Status != "done" && !blocked && !deferred
		infos = append(infos, taskEvalInfo{
			task:            t,
			projectArchived: archivedByProject[t.ProjectID],
			blocked:         blocked,
			leaf:            !hasChild[t.ID],
			deferred:        deferred,
			overdue:         overdue,
			ready:           ready,
			hasDue:          hasDue,
			dueTime:         dueTime,
			hasDefer:        hasDefer,
			deferTime:       deferTime,
			hasCreated:      hasCreated,
			createdTime:     createdTime,
			hasUpdated:      hasUpdated,
			updatedTime:     updatedTime,
			hasCompleted:    hasCompleted,
			completedTime:   completedTime,
		})
	}
	return revision, infos, nil
}

// FilterTasks evaluates a Saved Filter DSL expression against workspace tasks at now.
func (s *Store) FilterTasks(ctx context.Context, expr string, projectID int64, now time.Time) (FilterResult, error) {
	parsed, err := parseFilterExpr(expr)
	if err != nil {
		return FilterResult{}, err
	}
	if now.IsZero() {
		now = time.Now().UTC()
	} else {
		now = now.UTC()
	}
	revision, infos, err := s.loadEvalSnapshot(ctx, projectID, now, filterNeedsBody(parsed.root))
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
	for i := range infos {
		info := &infos[i]
		// Exclude archived projects by default unless scoped to a specific project or explicitly queried.
		if projectID == 0 && !parsed.explicitArchived && info.projectArchived {
			continue
		}
		if parsed.root == nil || parsed.root.eval(evalCtx, info) {
			matched = append(matched, info.task)
		}
	}
	return FilterResult{
		Expr:      strings.TrimSpace(expr),
		ProjectID: projectID,
		Tasks:     matched,
		Total:     len(matched),
		Revision:  revision,
	}, nil
}

// TodayView returns the Daily Smart View: overdue, due today, active doing,
// unblocked review, and ready high-priority leaves.
func (s *Store) TodayView(ctx context.Context, projectID int64, now time.Time) (TodayViewResult, error) {
	if now.IsZero() {
		now = time.Now().UTC()
	} else {
		now = now.UTC()
	}
	revision, infos, err := s.loadEvalSnapshot(ctx, projectID, now, false)
	if err != nil {
		return TodayViewResult{}, err
	}
	endOfToday := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC).AddDate(0, 0, 1)

	res := TodayViewResult{
		GeneratedAt: now.Format(time.RFC3339),
		ProjectID:   projectID,
		Revision:    revision,
		Overdue:     []Task{},
		DueToday:    []Task{},
		Doing:       []Task{},
		Review:      []Task{},
		ReadyLeaves: []Task{},
	}
	unique := make(map[int64]bool)
	for i := range infos {
		info := &infos[i]
		if projectID == 0 && info.projectArchived {
			continue
		}
		t := info.task
		if t.Status == "done" {
			continue
		}
		if info.overdue {
			res.Overdue = append(res.Overdue, t)
			unique[t.ID] = true
		} else if info.hasDue && !info.dueTime.Before(now) && info.dueTime.Before(endOfToday) && !info.deferred {
			res.DueToday = append(res.DueToday, t)
			unique[t.ID] = true
		}
		if t.Status == "doing" && !info.deferred {
			res.Doing = append(res.Doing, t)
			unique[t.ID] = true
		}
		if t.Status == "review" && !info.blocked && !info.deferred {
			res.Review = append(res.Review, t)
			unique[t.ID] = true
		}
		if t.Status == "todo" && info.ready && info.leaf && (t.Priority == "urgent" || t.Priority == "high") {
			res.ReadyLeaves = append(res.ReadyLeaves, t)
			unique[t.ID] = true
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
		TotalUnique: len(unique),
	}
	return res, nil
}

// ReviewView returns the Weekly Review Smart View: completed in last windowDays (default 7),
// blocked tasks, waiting tasks, overdue tasks, and summary counts.
func (s *Store) ReviewView(ctx context.Context, projectID int64, windowDays int, now time.Time) (ReviewViewResult, error) {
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
	revision, infos, err := s.loadEvalSnapshot(ctx, projectID, now, false)
	if err != nil {
		return ReviewViewResult{}, err
	}
	cutoff := now.AddDate(0, 0, -windowDays)

	res := ReviewViewResult{
		GeneratedAt:       now.Format(time.RFC3339),
		WindowDays:        windowDays,
		ProjectID:         projectID,
		Revision:          revision,
		CompletedRecently: []Task{},
		Blocked:           []Task{},
		Waiting:           []Task{},
		Overdue:           []Task{},
	}
	for i := range infos {
		info := &infos[i]
		if projectID == 0 && info.projectArchived {
			continue
		}
		t := info.task
		res.Counts.TotalTasks++
		if t.Status == "done" {
			res.Counts.DoneTasks++
			if info.hasCompleted && !info.completedTime.Before(cutoff) {
				res.CompletedRecently = append(res.CompletedRecently, t)
			}
			continue
		}
		res.Counts.ActiveTasks++
		if info.blocked {
			res.Blocked = append(res.Blocked, t)
		}
		if t.Status == "waiting" {
			res.Waiting = append(res.Waiting, t)
		}
		if info.overdue {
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
