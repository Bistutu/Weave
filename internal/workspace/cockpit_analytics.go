package workspace

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	minFocusSeconds        = 1
	maxFocusSeconds        = 28800
	defaultAnalyticsDays   = 14
	minAnalyticsDays       = 7
	maxAnalyticsDays       = 90
	backlinkExcerptMaxRune = 120
)

// ActiveRunItem enriches a running or pending-review TaskRun with its task and project context.
type ActiveRunItem struct {
	Run              TaskRun `json:"run"`
	TaskID           int64   `json:"taskId"`
	TaskTitle        string  `json:"taskTitle"`
	TaskStatus       string  `json:"taskStatus"`
	ProjectID        int64   `json:"projectId"`
	ProjectName      string  `json:"projectName"`
	RemainingSeconds int64   `json:"remainingSeconds,omitempty"`
}

type ActiveRunsCounts struct {
	Running       int `json:"running"`
	PendingReview int `json:"pendingReview"`
}

type ActiveRunsResult struct {
	GeneratedAt   string           `json:"generatedAt"`
	Running       []ActiveRunItem  `json:"running"`
	PendingReview []ActiveRunItem  `json:"pendingReview"`
	Counts        ActiveRunsCounts `json:"counts"`
}

// ActiveRuns returns all currently running (unexpired lease) and pending-review
// Agent runs across all non-archived projects.
func (s *Store) ActiveRuns(ctx context.Context, now time.Time) (ActiveRunsResult, error) {
	if now.IsZero() {
		now = time.Now().UTC()
	} else {
		now = now.UTC()
	}
	nowStr := now.Format(time.RFC3339)

	res := ActiveRunsResult{
		GeneratedAt:   nowStr,
		Running:       []ActiveRunItem{},
		PendingReview: []ActiveRunItem{},
	}

	rows, err := s.reader().QueryContext(ctx, `SELECT
		r.id, r.task_id, r.agent_name, r.session_id, r.status,
		r.branch, r.commit_sha, r.diff_summary, r.test_summary, r.artifact_links,
		r.review_note, r.lease_expires_at, r.heartbeat_at, r.started_at, r.finished_at,
		t.title, t.status, t.project_id, p.name
		FROM task_runs AS r
		JOIN tasks AS t ON t.id = r.task_id
		JOIN projects AS p ON p.id = t.project_id
		WHERE p.archived = 0
		  AND (r.status = 'review' OR (r.status = 'running' AND (r.lease_expires_at = '' OR r.lease_expires_at > ?)))
		ORDER BY r.id DESC`, nowStr)
	if err != nil {
		return ActiveRunsResult{}, err
	}
	defer rows.Close()

	for rows.Next() {
		var item ActiveRunItem
		var rawArtifacts string
		if err := rows.Scan(
			&item.Run.ID, &item.Run.TaskID, &item.Run.AgentName, &item.Run.SessionID, &item.Run.Status,
			&item.Run.Branch, &item.Run.CommitSHA, &item.Run.DiffSummary, &item.Run.TestSummary, &rawArtifacts,
			&item.Run.ReviewNote, &item.Run.LeaseExpiresAt, &item.Run.HeartbeatAt, &item.Run.StartedAt, &item.Run.FinishedAt,
			&item.TaskTitle, &item.TaskStatus, &item.ProjectID, &item.ProjectName,
		); err != nil {
			return ActiveRunsResult{}, err
		}
		item.Run.ArtifactLinks = decodeTaskLinks(rawArtifacts)
		item.TaskID = item.Run.TaskID
		if item.Run.Status == "running" {
			if item.Run.LeaseExpiresAt != "" {
				if expires, ok := parseOptionalRFC3339(item.Run.LeaseExpiresAt); ok {
					rem := int64(math.Ceil(expires.Sub(now).Seconds()))
					if rem < 0 {
						rem = 0
					}
					item.RemainingSeconds = rem
				}
			}
			res.Running = append(res.Running, item)
		} else if item.Run.Status == "review" {
			res.PendingReview = append(res.PendingReview, item)
		}
	}
	if err := rows.Err(); err != nil {
		return ActiveRunsResult{}, err
	}

	sort.Slice(res.Running, func(i, j int) bool {
		a, b := res.Running[i], res.Running[j]
		if a.Run.LeaseExpiresAt != b.Run.LeaseExpiresAt {
			if a.Run.LeaseExpiresAt == "" {
				return false
			}
			if b.Run.LeaseExpiresAt == "" {
				return true
			}
			return a.Run.LeaseExpiresAt < b.Run.LeaseExpiresAt
		}
		return a.Run.ID > b.Run.ID
	})
	sort.Slice(res.PendingReview, func(i, j int) bool {
		a, b := res.PendingReview[i], res.PendingReview[j]
		if a.Run.FinishedAt != b.Run.FinishedAt {
			return a.Run.FinishedAt > b.Run.FinishedAt
		}
		return a.Run.ID > b.Run.ID
	})

	res.Counts = ActiveRunsCounts{
		Running:       len(res.Running),
		PendingReview: len(res.PendingReview),
	}
	return res, nil
}

type ReleaseRunInput struct {
	Note string `json:"note,omitempty"`
}

type ReleaseRunResult struct {
	Change
	Task Task    `json:"task"`
	Run  TaskRun `json:"run"`
}

// ReleaseTaskRun force-releases an active running Agent lease on a task,
// transitioning the run to 'failed' with reviewNote (default "Released by user"),
// clearing lease_expires_at, bumping revision and task version.
func (s *Store) ReleaseTaskRun(ctx context.Context, taskID, runID int64, input ReleaseRunInput) (ReleaseRunResult, error) {
	if taskID < 1 || runID < 1 {
		return ReleaseRunResult{}, ErrNotFound
	}
	note, err := validateShortText("note", input.Note, maxRunTextRunes)
	if err != nil {
		return ReleaseRunResult{}, err
	}
	if note == "" {
		note = "Released by user"
	}
	nowStr := nowUTC()

	var outTask Task
	var outRun TaskRun
	change, err := s.write(ctx, func(tx *sql.Tx) (Change, error) {
		var taskExists bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM tasks WHERE id = ?)", taskID).Scan(&taskExists); err != nil {
			return Change{}, err
		}
		if !taskExists {
			return Change{}, ErrNotFound
		}
		run, err := readTaskRunByID(ctx, tx, runID)
		if err != nil {
			return Change{}, err
		}
		if run.TaskID != taskID {
			return Change{}, ErrNotFound
		}
		if run.Status != "running" {
			return Change{}, ErrLeaseConflict
		}
		if _, err := tx.ExecContext(ctx, `UPDATE task_runs
			SET status = 'failed', review_note = ?, lease_expires_at = '', finished_at = ?
			WHERE id = ?`, note, nowStr, runID); err != nil {
			return Change{}, err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE tasks SET updated_at = ?, version = version + 1 WHERE id = ?", nowStr, taskID); err != nil {
			return Change{}, err
		}
		outRun, err = readTaskRunByID(ctx, tx, runID)
		if err != nil {
			return Change{}, err
		}
		outTask, err = readTask(ctx, tx, taskID)
		if err != nil {
			return Change{}, err
		}
		return Change{Tasks: []Task{outTask}}, nil
	})
	if err != nil {
		return ReleaseRunResult{}, err
	}
	return ReleaseRunResult{
		Change: change,
		Task:   outTask,
		Run:    outRun,
	}, nil
}

// --- Cross-Task Backlinks ---

type TaskBacklink struct {
	ID          int64  `json:"id"`
	ProjectID   int64  `json:"projectId"`
	ProjectName string `json:"projectName"`
	Title       string `json:"title"`
	Status      string `json:"status"`
	Excerpt     string `json:"excerpt"`
}

type TaskBacklinksResult struct {
	TaskID    int64          `json:"taskId"`
	Backlinks []TaskBacklink `json:"backlinks"`
}

func isASCIIWordByte(b byte) bool {
	return (b >= '0' && b <= '9') || (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || b == '_'
}

// findTaskRefPosition searches text for word-bounded `#<id>` or case-insensitive
// `weave://task/<id>`, returning the starting byte index and matched length.
func findTaskRefPosition(text, idStr string) (int, int, bool) {
	if text == "" {
		return 0, 0, false
	}
	hashNeedle := "#" + idStr
	bestIdx := -1
	bestLen := 0

	for off := 0; off < len(text); {
		idx := strings.Index(text[off:], hashNeedle)
		if idx < 0 {
			break
		}
		pos := off + idx
		end := pos + len(hashNeedle)
		beforeOK := pos == 0 || (!isASCIIWordByte(text[pos-1]) && text[pos-1] != '#')
		afterOK := end == len(text) || !isASCIIWordByte(text[end])
		if beforeOK && afterOK {
			bestIdx = pos
			bestLen = len(hashNeedle)
			break
		}
		off = pos + 1
	}

	lower := strings.ToLower(text)
	uriNeedle := "weave://task/" + idStr
	for off := 0; off < len(lower); {
		idx := strings.Index(lower[off:], uriNeedle)
		if idx < 0 {
			break
		}
		pos := off + idx
		end := pos + len(uriNeedle)
		beforeOK := pos == 0 || !isASCIIWordByte(lower[pos-1])
		afterOK := end == len(lower) || !isASCIIWordByte(lower[end])
		if beforeOK && afterOK {
			if bestIdx < 0 || pos < bestIdx {
				bestIdx = pos
				bestLen = len(uriNeedle)
			}
			break
		}
		off = pos + 1
	}

	if bestIdx < 0 {
		return 0, 0, false
	}
	return bestIdx, bestLen, true
}

func buildBacklinkExcerpt(text string, matchStart, matchLen int) string {
	// Locate the match in rune offsets so multi-byte UTF-8 text is never split mid-rune.
	beforeRunes := []rune(strings.Join(strings.Fields(text[:matchStart]), " "))
	matchRunes := []rune(text[matchStart : matchStart+matchLen])
	afterRunes := []rune(strings.Join(strings.Fields(text[matchStart+matchLen:]), " "))

	var combined []rune
	matchRuneStart := 0
	if len(beforeRunes) > 0 {
		combined = append(combined, beforeRunes...)
		if matchStart > 0 && (text[matchStart-1] == ' ' || text[matchStart-1] == '\t' || text[matchStart-1] == '\n' || text[matchStart-1] == '\r') {
			combined = append(combined, ' ')
		}
		matchRuneStart = len(combined)
	}
	combined = append(combined, matchRunes...)
	matchRuneEnd := len(combined)
	if len(afterRunes) > 0 {
		endByte := matchStart + matchLen
		if endByte < len(text) && (text[endByte] == ' ' || text[endByte] == '\t' || text[endByte] == '\n' || text[endByte] == '\r') {
			combined = append(combined, ' ')
		}
		combined = append(combined, afterRunes...)
	}

	if len(combined) <= backlinkExcerptMaxRune {
		return string(combined)
	}

	budget := backlinkExcerptMaxRune - (matchRuneEnd - matchRuneStart)
	if budget < 0 {
		budget = 0
	}
	leftCtx := budget / 2
	start := matchRuneStart - leftCtx
	if start < 0 {
		start = 0
	}
	end := start + backlinkExcerptMaxRune
	if end > len(combined) {
		end = len(combined)
		start = max(0, end-backlinkExcerptMaxRune)
	}
	snippet := string(combined[start:end])
	if start > 0 {
		snippet = "…" + snippet
	}
	if end < len(combined) {
		snippet = snippet + "…"
	}
	return snippet
}

// TaskBacklinks scans active tasks whose notes or links reference `#<id>`
// (word-bounded) or `weave://task/<id>`.
func (s *Store) TaskBacklinks(ctx context.Context, taskID int64) (TaskBacklinksResult, error) {
	if taskID < 1 {
		return TaskBacklinksResult{}, ErrNotFound
	}
	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return TaskBacklinksResult{}, err
	}
	defer tx.Rollback()

	var targetProjectID int64
	if err := tx.QueryRowContext(ctx, "SELECT project_id FROM tasks WHERE id = ?", taskID).Scan(&targetProjectID); errors.Is(err, sql.ErrNoRows) {
		return TaskBacklinksResult{}, ErrNotFound
	} else if err != nil {
		return TaskBacklinksResult{}, err
	}

	idStr := strconv.FormatInt(taskID, 10)
	rows, err := tx.QueryContext(ctx, `SELECT t.id, t.project_id, p.name, t.title, t.status, COALESCE(b.notes, ''), COALESCE(b.link, ''), COALESCE(b.links, '[]')
		FROM task_backlinks AS bl
		JOIN tasks AS t ON t.id = bl.source_id
		JOIN projects AS p ON p.id = t.project_id
		LEFT JOIN task_bodies AS b ON b.task_id = t.id
		WHERE bl.target_id = ? AND t.id <> ? AND (p.archived = 0 OR t.project_id = ?)
		ORDER BY t.id`, taskID, taskID, targetProjectID)
	if err != nil {
		return TaskBacklinksResult{}, err
	}
	defer rows.Close()

	backlinks := []TaskBacklink{}
	for rows.Next() {
		var id, projID int64
		var projName, title, status, notes, link, rawLinks string
		if err := rows.Scan(&id, &projID, &projName, &title, &status, &notes, &link, &rawLinks); err != nil {
			return TaskBacklinksResult{}, err
		}
		excerpt := ""
		matched := false
		if pos, mlen, ok := findTaskRefPosition(notes, idStr); ok {
			matched = true
			excerpt = buildBacklinkExcerpt(notes, pos, mlen)
		}
		if !matched && link != "" {
			if pos, mlen, ok := findTaskRefPosition(link, idStr); ok {
				matched = true
				excerpt = buildBacklinkExcerpt(link, pos, mlen)
			}
		}
		if !matched && rawLinks != "" && rawLinks != "[]" {
			for _, entry := range decodeTaskLinks(rawLinks) {
				if pos, mlen, ok := findTaskRefPosition(entry.Label, idStr); ok {
					matched = true
					excerpt = buildBacklinkExcerpt(entry.Label, pos, mlen)
					break
				}
				if pos, mlen, ok := findTaskRefPosition(entry.URL, idStr); ok {
					matched = true
					excerpt = buildBacklinkExcerpt(entry.URL, pos, mlen)
					break
				}
			}
		}
		if matched {
			backlinks = append(backlinks, TaskBacklink{
				ID:          id,
				ProjectID:   projID,
				ProjectName: projName,
				Title:       title,
				Status:      status,
				Excerpt:     excerpt,
			})
		}
	}
	if err := rows.Err(); err != nil {
		return TaskBacklinksResult{}, err
	}
	return TaskBacklinksResult{
		TaskID:    taskID,
		Backlinks: backlinks,
	}, tx.Commit()
}

// --- Velocity Analytics View ---

type DailyCompletedPoint struct {
	Date  string `json:"date"`
	Count int    `json:"count"`
}

type TagCountItem struct {
	Tag   string `json:"tag"`
	Count int    `json:"count"`
}

type AnalyticsViewResult struct {
	GeneratedAt       string                `json:"generatedAt"`
	WindowDays        int                   `json:"windowDays"`
	ProjectID         int64                 `json:"projectId,omitempty"`
	DailyCompleted    []DailyCompletedPoint `json:"dailyCompleted"`
	AvgCycleHours     float64               `json:"avgCycleHours"`
	MedianCycleHours  float64               `json:"medianCycleHours"`
	BlockedCount      int                   `json:"blockedCount"`
	WaitingCount      int                   `json:"waitingCount"`
	ReviewCount       int                   `json:"reviewCount"`
	TotalFocusSeconds int64                 `json:"totalFocusSeconds"`
	TagCounts         []TagCountItem        `json:"tagCounts"`
}

func roundTwoDecimals(v float64) float64 {
	return math.Round(v*100) / 100
}

// AnalyticsView computes velocity, cycle-time, focus-time, status distribution,
// and tag frequency analytics over a clamped 7..90 day window (default 14)
// reading only hot tasks columns and blocking edges (zero task_bodies/images/runs).
func (s *Store) AnalyticsView(ctx context.Context, projectID int64, windowDays int, now time.Time) (AnalyticsViewResult, error) {
	if projectID < 0 {
		return AnalyticsViewResult{}, InvalidInput("项目编号无效。")
	}
	if windowDays == 0 {
		windowDays = defaultAnalyticsDays
	}
	if windowDays < minAnalyticsDays {
		windowDays = minAnalyticsDays
	}
	if windowDays > maxAnalyticsDays {
		windowDays = maxAnalyticsDays
	}
	if now.IsZero() {
		now = time.Now().UTC()
	} else {
		now = now.UTC()
	}

	tx, err := s.reader().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return AnalyticsViewResult{}, err
	}
	defer tx.Rollback()

	var projIDs []int64
	if projectID != 0 {
		var exists bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?)", projectID).Scan(&exists); err != nil {
			return AnalyticsViewResult{}, err
		}
		if !exists {
			return AnalyticsViewResult{}, ErrNotFound
		}
		projIDs = []int64{projectID}
	} else {
		pRows, err := tx.QueryContext(ctx, "SELECT id FROM projects WHERE archived = 0 ORDER BY id")
		if err != nil {
			return AnalyticsViewResult{}, err
		}
		for pRows.Next() {
			var pid int64
			if err := pRows.Scan(&pid); err != nil {
				pRows.Close()
				return AnalyticsViewResult{}, err
			}
			projIDs = append(projIDs, pid)
		}
		if err := pRows.Err(); err != nil {
			pRows.Close()
			return AnalyticsViewResult{}, err
		}
		pRows.Close()
	}

	todayUTC := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	startDay := todayUTC.AddDate(0, 0, -(windowDays - 1))
	endExclusive := todayUTC.AddDate(0, 0, 1)

	daily := make([]DailyCompletedPoint, windowDays)
	dayIndex := make(map[string]int, windowDays)
	for i := 0; i < windowDays; i++ {
		d := startDay.AddDate(0, 0, i).Format("2006-01-02")
		daily[i] = DailyCompletedPoint{Date: d, Count: 0}
		dayIndex[d] = i
	}

	if len(projIDs) == 0 {
		if err := tx.Commit(); err != nil {
			return AnalyticsViewResult{}, err
		}
		return AnalyticsViewResult{
			GeneratedAt:    now.Format(time.RFC3339),
			WindowDays:     windowDays,
			ProjectID:      projectID,
			DailyCompleted: daily,
			TagCounts:      []TagCountItem{},
		}, nil
	}

	projFilter, projArgs := sqlProjectFilter("t.project_id", projIDs)

	// 1. Aggregate waitingCount, reviewCount, and totalFocusSeconds in SQL (zero row scanning).
	var blockedCount, waitingCount, reviewCount int
	var totalFocusSeconds int64
	if err := tx.QueryRowContext(ctx, `SELECT
		COALESCE(SUM(CASE WHEN t.status = 'waiting' THEN 1 ELSE 0 END), 0),
		COALESCE(SUM(CASE WHEN t.status = 'review' THEN 1 ELSE 0 END), 0),
		COALESCE(SUM(t.focus_seconds), 0)
		FROM tasks AS t WHERE `+projFilter, projArgs...).
		Scan(&waitingCount, &reviewCount, &totalFocusSeconds); err != nil {
		return AnalyticsViewResult{}, err
	}

	// 2. Count distinct blocked non-done tasks in one indexed JOIN query instead of correlated EXISTS.
	if err := tx.QueryRowContext(ctx, `SELECT count(DISTINCT t.id)
		FROM tasks AS t
		JOIN dependencies AS d ON d.task_id = t.id
		JOIN tasks AS pre ON pre.id = d.prerequisite_id
		WHERE `+projFilter+`
		  AND t.status IN ('todo', 'doing', 'waiting', 'review')
		  AND d.kind IN ('blocks', 'waits_for', '')
		  AND pre.status != 'done'`, projArgs...).Scan(&blockedCount); err != nil {
		return AnalyticsViewResult{}, err
	}

	// 3. Scan ONLY done tasks completed near the window via tasks_by_proj_status_completed.
	// Use a 1-day outer safety margin for SQL range filtering to stay exact even for non-UTC offsets.
	sqlStart := startDay.AddDate(0, 0, -1).Format(time.RFC3339)
	sqlEnd := endExclusive.AddDate(0, 0, 1).Format(time.RFC3339)
	doneArgs := make([]any, 0, len(projArgs)+2)
	doneArgs = append(doneArgs, projArgs...)
	doneArgs = append(doneArgs, sqlStart, sqlEnd)
	doneRows, err := tx.QueryContext(ctx, `SELECT t.created_at, t.completed_at
		FROM tasks AS t
		WHERE `+projFilter+`
		  AND t.status = 'done'
		  AND t.completed_at >= ?
		  AND t.completed_at < ?`, doneArgs...)
	if err != nil {
		return AnalyticsViewResult{}, err
	}
	var cycleHours []float64
	startDayStr := startDay.Format(time.RFC3339)
	endExclStr := endExclusive.Format(time.RFC3339)
	for doneRows.Next() {
		var createdAt, completedAt string
		if err := doneRows.Scan(&createdAt, &completedAt); err != nil {
			doneRows.Close()
			return AnalyticsViewResult{}, err
		}
		if completedAt == "" {
			continue
		}
		var ct time.Time
		var dayKey string
		if isCanonicalRFC3339UTC(completedAt) {
			if completedAt < startDayStr || completedAt >= endExclStr {
				continue
			}
			dayKey = completedAt[:10]
			var ok bool
			ct, ok = parseFastRFC3339UTC(completedAt)
			if !ok {
				continue
			}
		} else {
			var ok bool
			ct, ok = parseOptionalRFC3339(completedAt)
			if !ok || ct.Before(startDay) || !ct.Before(endExclusive) {
				continue
			}
			dayKey = ct.UTC().Format("2006-01-02")
		}
		if idx, ok := dayIndex[dayKey]; ok {
			daily[idx].Count++
		}
		if cr, ok := parseFastRFC3339UTC(createdAt); ok {
			hrs := ct.Sub(cr).Hours()
			if hrs < 0 {
				hrs = 0
			}
			cycleHours = append(cycleHours, hrs)
		}
	}
	if err := doneRows.Err(); err != nil {
		doneRows.Close()
		return AnalyticsViewResult{}, err
	}
	doneRows.Close()

	// 4. Aggregate tag frequencies via GROUP BY tags ordered by first-seen task ID.
	type tagAgg struct {
		display string
		count   int
	}
	tagMap := make(map[string]*tagAgg)
	tagRows, err := tx.QueryContext(ctx, `SELECT t.tags, count(*)
		FROM tasks AS t
		WHERE `+projFilter+` AND t.tags != '[]' AND t.tags != ''
		GROUP BY t.tags
		ORDER BY min(t.id)`, projArgs...)
	if err != nil {
		return AnalyticsViewResult{}, err
	}
	for tagRows.Next() {
		var rawTags string
		var cnt int
		if err := tagRows.Scan(&rawTags, &cnt); err != nil {
			tagRows.Close()
			return AnalyticsViewResult{}, err
		}
		for _, tag := range decodeTags(rawTags) {
			key := strings.ToLower(tag)
			if agg, ok := tagMap[key]; ok {
				agg.count += cnt
			} else {
				tagMap[key] = &tagAgg{display: tag, count: cnt}
			}
		}
	}
	if err := tagRows.Err(); err != nil {
		tagRows.Close()
		return AnalyticsViewResult{}, err
	}
	tagRows.Close()

	if err := tx.Commit(); err != nil {
		return AnalyticsViewResult{}, err
	}

	var avgCycle, medianCycle float64
	if len(cycleHours) > 0 {
		var sum float64
		for _, h := range cycleHours {
			sum += h
		}
		avgCycle = roundTwoDecimals(sum / float64(len(cycleHours)))
		sort.Float64s(cycleHours)
		mid := len(cycleHours) / 2
		if len(cycleHours)%2 == 1 {
			medianCycle = roundTwoDecimals(cycleHours[mid])
		} else {
			medianCycle = roundTwoDecimals((cycleHours[mid-1] + cycleHours[mid]) / 2)
		}
	}

	tagCounts := make([]TagCountItem, 0, len(tagMap))
	for _, agg := range tagMap {
		tagCounts = append(tagCounts, TagCountItem{Tag: agg.display, Count: agg.count})
	}
	sort.Slice(tagCounts, func(i, j int) bool {
		if tagCounts[i].Count != tagCounts[j].Count {
			return tagCounts[i].Count > tagCounts[j].Count
		}
		return strings.ToLower(tagCounts[i].Tag) < strings.ToLower(tagCounts[j].Tag)
	})

	return AnalyticsViewResult{
		GeneratedAt:       now.Format(time.RFC3339),
		WindowDays:        windowDays,
		ProjectID:         projectID,
		DailyCompleted:    daily,
		AvgCycleHours:     avgCycle,
		MedianCycleHours:  medianCycle,
		BlockedCount:      blockedCount,
		WaitingCount:      waitingCount,
		ReviewCount:       reviewCount,
		TotalFocusSeconds: totalFocusSeconds,
		TagCounts:         tagCounts,
	}, nil
}

// --- Focus Session Logging ---

type FocusSessionInput struct {
	Seconds  int64 `json:"seconds"`
	SetDoing bool  `json:"setDoing,omitempty"`
}

type FocusSessionResult struct {
	Revision     int64 `json:"revision"`
	Task         Task  `json:"task"`
	FocusSeconds int64 `json:"focusSeconds"`
}

// LogTaskFocus atomically increments a task's focus_seconds by 1..28800 seconds,
// optionally transitions status from todo -> doing, bumps revision, and returns
// both the API response payload and the workspace Change for SSE publishing.
func (s *Store) LogTaskFocus(ctx context.Context, taskID int64, input FocusSessionInput) (FocusSessionResult, Change, error) {
	if taskID < 1 {
		return FocusSessionResult{}, Change{}, ErrNotFound
	}
	if input.Seconds < minFocusSeconds || input.Seconds > maxFocusSeconds {
		return FocusSessionResult{}, Change{}, InvalidInput("专注时长须在 1 到 28800 秒（8 小时）之间。")
	}
	nowStr := nowUTC()
	var updated Task
	change, err := s.write(ctx, func(tx *sql.Tx) (Change, error) {
		var status string
		err := tx.QueryRowContext(ctx, "SELECT status FROM tasks WHERE id = ?", taskID).Scan(&status)
		if errors.Is(err, sql.ErrNoRows) {
			return Change{}, ErrNotFound
		}
		if err != nil {
			return Change{}, err
		}
		if input.SetDoing && status == "todo" {
			if _, err := tx.ExecContext(ctx, `UPDATE tasks
				SET focus_seconds = focus_seconds + ?, status = 'doing', updated_at = ?, version = version + 1
				WHERE id = ?`, input.Seconds, nowStr, taskID); err != nil {
				return Change{}, err
			}
		} else {
			if _, err := tx.ExecContext(ctx, `UPDATE tasks
				SET focus_seconds = focus_seconds + ?, updated_at = ?, version = version + 1
				WHERE id = ?`, input.Seconds, nowStr, taskID); err != nil {
				return Change{}, err
			}
		}
		updated, err = readTask(ctx, tx, taskID)
		if err != nil {
			return Change{}, err
		}
		return Change{Tasks: []Task{updated}}, nil
	})
	if err != nil {
		return FocusSessionResult{}, Change{}, err
	}
	return FocusSessionResult{
		Revision:     change.Revision,
		Task:         updated,
		FocusSeconds: updated.FocusSeconds,
	}, change, nil
}
