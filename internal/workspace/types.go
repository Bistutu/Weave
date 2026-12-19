package workspace

import (
	"encoding/json"
	"errors"
	"net/url"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type Project struct {
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	Color    string `json:"color"`
	Archived bool   `json:"archived,omitempty"`
	Version  int    `json:"version"`
	Position int64  `json:"position,omitempty"`
}

type TaskLink struct {
	URL   string `json:"url"`
	Label string `json:"label,omitempty"`
}

type AcceptanceCriterion struct {
	Text string `json:"text" jsonschema:"Concrete acceptance criterion text (1 to 240 chars)"`
	Done bool   `json:"done" jsonschema:"Whether this acceptance criterion is satisfied"`
}

const (
	DepKindBlocks         = "blocks"
	DepKindDiscoveredFrom = "discovered_from"
	DepKindWaitsFor       = "waits_for"
)

type DependencyEdge struct {
	PrerequisiteID int64  `json:"prerequisiteId"`
	Kind           string `json:"kind"`
}

type ActiveRunSummary struct {
	ID             int64  `json:"id"`
	AgentName      string `json:"agentName"`
	Status         string `json:"status"`
	Branch         string `json:"branch,omitempty"`
	LeaseExpiresAt string `json:"leaseExpiresAt,omitempty"`
}

type TaskRun struct {
	ID             int64      `json:"id"`
	TaskID         int64      `json:"taskId"`
	AgentName      string     `json:"agentName"`
	SessionID      string     `json:"sessionId,omitempty"`
	Status         string     `json:"status"`
	Branch         string     `json:"branch,omitempty"`
	CommitSHA      string     `json:"commitSha,omitempty"`
	DiffSummary    string     `json:"diffSummary,omitempty"`
	TestSummary    string     `json:"testSummary,omitempty"`
	ArtifactLinks  []TaskLink `json:"artifactLinks,omitempty"`
	ReviewNote     string     `json:"reviewNote,omitempty"`
	LeaseExpiresAt string     `json:"leaseExpiresAt,omitempty"`
	HeartbeatAt    string     `json:"heartbeatAt,omitempty"`
	StartedAt      string     `json:"startedAt"`
	FinishedAt     string     `json:"finishedAt,omitempty"`
}

type Task struct {
	ID              int64             `json:"id"`
	ProjectID       int64             `json:"projectId"`
	ParentID        int64             `json:"parentId"`
	Position        int64             `json:"position"`
	SortKey         string            `json:"sortKey,omitempty"`
	Title           string            `json:"title"`
	Status          string            `json:"status"`
	Priority        string            `json:"priority,omitempty"`
	Markers         []string          `json:"markers,omitempty"`
	Owner           string            `json:"owner"`
	Notes           string            `json:"notes,omitempty"`
	Link            string            `json:"link,omitempty"`
	Links           []TaskLink        `json:"links,omitempty"`
	Tags            []string          `json:"tags,omitempty"`
	CreatedAt       string            `json:"createdAt,omitempty"`
	UpdatedAt       string            `json:"updatedAt,omitempty"`
	CompletedAt     string            `json:"completedAt,omitempty"`
	DueAt           string            `json:"dueAt,omitempty"`
	DeferUntil      string            `json:"deferUntil,omitempty"`
	RecurrenceRule  string            `json:"recurrenceRule,omitempty"`
	NoteSnippet     string            `json:"noteSnippet,omitempty"`
	ImageCount         int                   `json:"imageCount,omitempty"`
	CoverImageID       int64                 `json:"coverImageId,omitempty"`
	HasLink            bool                  `json:"hasLink,omitempty"`
	AcceptanceCriteria []AcceptanceCriterion `json:"acceptanceCriteria,omitempty"`
	AcceptanceTotal    int                   `json:"acceptanceTotal,omitempty"`
	AcceptanceDone     int                   `json:"acceptanceDone,omitempty"`
	FocusSeconds       int64                 `json:"focusSeconds,omitempty"`
	DependsOn          []int64               `json:"dependsOn"`
	DependencyEdges    []DependencyEdge      `json:"dependencyEdges,omitempty"`
	ActiveRun          *ActiveRunSummary     `json:"activeRun,omitempty"`
	Version            int                   `json:"version"`
	Images             []TaskImage           `json:"images,omitempty"`
}

type SavedView struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Query     string `json:"query"`
	ProjectID int64  `json:"projectId,omitempty"`
	Position  int64  `json:"position"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
}

type SavedViewInput struct {
	Name      string `json:"name"`
	Query     string `json:"query"`
	ProjectID int64  `json:"projectId,omitempty"`
	Position  *int64 `json:"position,omitempty"`
}

type SavedViewPatch struct {
	Name      *string `json:"name,omitempty"`
	Query     *string `json:"query,omitempty"`
	ProjectID *int64  `json:"projectId,omitempty"`
	Position  *int64  `json:"position,omitempty"`
}

type Snapshot struct {
	Format     int         `json:"format"`
	Revision   int64       `json:"revision"`
	Projects   []Project   `json:"projects"`
	Tasks      []Task      `json:"tasks"`
	SavedViews []SavedView `json:"savedViews,omitempty"`
}

type ProjectSnapshot struct {
	Format     int         `json:"format"`
	Revision   int64       `json:"revision"`
	Project    Project     `json:"project"`
	Projects   []Project   `json:"projects"`
	Tasks      []Task      `json:"tasks"`
	SavedViews []SavedView `json:"savedViews,omitempty"`
}

type TaskPosition struct {
	ID       int64 `json:"id"`
	Position int64 `json:"position"`
}

type Change struct {
	Revision          int64            `json:"revision"`
	Projects          []Project        `json:"projects,omitempty"`
	Tasks             []Task           `json:"tasks,omitempty"`
	RemovedProject    int64            `json:"removedProject,omitempty"`
	RemovedTask       int64            `json:"removedTask,omitempty"`
	RemovedTasks      []int64          `json:"removedTasks,omitempty"`
	Reload            bool             `json:"reload,omitempty"`
	PreviousPlacement *TopicPlacement  `json:"previousPlacement,omitempty"`
	PreviousMoves     []TopicMoveGroup `json:"previousMoves,omitempty"`
	ImageChange       *ImageChange     `json:"imageChange,omitempty"`
	// Each listed version advanced once in the same transaction as the branch root.
	MovedDescendants []int64 `json:"movedDescendants,omitempty"`
	Replayed         bool    `json:"replayed,omitempty"`
	// When present, these positions and the other fields complete the change.
	// Older clients use Reload to refresh after a sibling rebalance.
	TaskPositions       []TaskPosition `json:"taskPositions,omitempty"`
	MissingDependencies int64          `json:"missingDependencies,omitempty"`
	SpawnedTask         *Task          `json:"spawnedTask,omitempty"`
}

func (c *Change) includeTaskPositions(positions []TaskPosition) {
	if len(positions) != 0 {
		c.TaskPositions = append(c.TaskPositions, positions...)
		c.Reload = true
	}
}

type ProjectInput struct {
	Name     string `json:"name"`
	Color    string `json:"color"`
	Archived *bool  `json:"archived,omitempty"`
	Version  int    `json:"version"`
}

type ProjectPatch struct {
	Name     *string `json:"name,omitempty"`
	Color    *string `json:"color,omitempty"`
	Archived *bool   `json:"archived,omitempty"`
	Version  int     `json:"version"`
}

type ProjectArchiveToggle struct {
	Archived *bool `json:"archived,omitempty"`
	Version  int   `json:"version"`
}

type TaskFields struct {
	ProjectID          int64                 `json:"projectId"`
	Status             string                `json:"status"`
	Priority           string                `json:"priority,omitempty"`
	Markers            []string              `json:"markers,omitempty"`
	Owner              string                `json:"owner"`
	Notes              string                `json:"notes"`
	Link               string                `json:"link"`
	Links              []TaskLink            `json:"links,omitempty"`
	Tags               []string              `json:"tags,omitempty"`
	DueAt              string                `json:"dueAt,omitempty"`
	DeferUntil         string                `json:"deferUntil,omitempty"`
	RecurrenceRule     string                `json:"recurrenceRule,omitempty"`
	AcceptanceCriteria []AcceptanceCriterion `json:"acceptanceCriteria,omitempty"`
	FocusSeconds       *int64                `json:"focusSeconds,omitempty"`
	DependsOn          []int64               `json:"dependsOn"`
}

type TaskBatch struct {
	TaskFields
	Placement
	Titles    []string `json:"titles"`
	RequestID string   `json:"requestId,omitempty"`
	Inbox     bool     `json:"inbox,omitempty"`
}

type TaskEdit struct {
	TaskFields
	Title             string     `json:"title"`
	Version           int        `json:"version"`
	Placement         *Placement `json:"placement,omitempty"`
	RequestID         string     `json:"requestId,omitempty"`
	AdvanceRecurrence *bool      `json:"advanceRecurrence,omitempty"`
}

type Placement struct {
	ParentID int64 `json:"parentId"`
	BeforeID int64 `json:"beforeId,omitempty"`
	AfterID  int64 `json:"afterId,omitempty"`
}

type TopicPlacement struct {
	Placement
	ProjectID int64 `json:"projectId"`
}

type TopicMove struct {
	Placement
	ProjectID int64  `json:"projectId"`
	Version   int    `json:"version"`
	RequestID string `json:"requestId,omitempty"`
}

type TopicVersion struct {
	ID      int64 `json:"id"`
	Version int   `json:"version"`
}

type TaskArchiveRequest struct {
	Version     int            `json:"version"`
	ClientID    string         `json:"clientId,omitempty"`
	Descendants []TopicVersion `json:"descendants,omitempty"`
	ToInbox     bool           `json:"toInbox,omitempty"`
}

type TopicMoveGroup struct {
	TopicPlacement
	Tasks []TopicVersion `json:"tasks"`
}

type TopicGroupEdit struct {
	Moves     []TopicMoveGroup `json:"moves"`
	RequestID string           `json:"requestId,omitempty"`
}

type TitleEdit struct {
	Title     string `json:"title"`
	Version   int    `json:"version"`
	RequestID string `json:"requestId,omitempty"`
}

type StatusEdit struct {
	Status            string `json:"status"`
	Version           int    `json:"version"`
	RequestID         string `json:"requestId,omitempty"`
	AdvanceRecurrence *bool  `json:"advanceRecurrence,omitempty"`
}

type MarksEdit struct {
	Priority  *string   `json:"priority,omitempty"`
	Markers   *[]string `json:"markers,omitempty"`
	Version   int       `json:"version"`
	RequestID string    `json:"requestId,omitempty"`
}

var (
	ErrNotFound      = errors.New("找不到这条记录，可能已在另一窗口删除。")
	ErrConflict      = errors.New("这条记录已在另一窗口更新，请载入最新版本。")
	ErrLeaseConflict = errors.New("这项任务正被其他 Agent 执行中，请稍后重试或选择其他就绪任务。")
)

func validateDependencyKind(kind string) error {
	switch kind {
	case DepKindBlocks, DepKindDiscoveredFrom, DepKindWaitsFor:
		return nil
	default:
		return InvalidInput("无效的依赖关系类型（仅支持 blocks、discovered_from 或 waits_for）。")
	}
}

func isBlockingDependencyKind(kind string) bool {
	return kind == "" || kind == DepKindBlocks || kind == DepKindWaitsFor
}

func validateRunStatus(status string) error {
	switch status {
	case "running", "review", "approved", "rejected", "failed":
		return nil
	default:
		return InvalidInput("无效的任务运行状态。")
	}
}

type InvalidInput string

func (e InvalidInput) Error() string { return string(e) }

func (p *ProjectInput) validate() error {
	p.Name = strings.TrimSpace(p.Name)
	if p.Name == "" || utf8.RuneCountInString(p.Name) > 60 {
		return InvalidInput("项目名称须为 1 到 60 个字符。")
	}
	switch p.Color {
	case "violet", "blue", "amber", "green", "rose", "slate":
		return nil
	default:
		return InvalidInput("请选择可用的项目颜色。")
	}
}

func validateStatus(status string) error {
	switch status {
	case "todo", "doing", "waiting", "review", "done":
		return nil
	default:
		return InvalidInput("请选择有效的任务状态。")
	}
}

func validatePriority(priority string) error {
	switch priority {
	case "", "urgent", "high", "medium", "low":
		return nil
	default:
		return InvalidInput("请选择有效的重要等级。")
	}
}

const (
	maxTaskMarkers        = 8
	maxTaskTags           = 16
	maxTaskLinks          = 16
	maxAcceptanceCriteria = 32
	maxCriterionRunes     = 240
)

func nowUTC() string {
	return time.Now().UTC().Format(time.RFC3339)
}

func validateRecurrenceRule(rule string) error {
	switch rule {
	case "", "daily", "weekdays", "weekly", "monthly":
		return nil
	default:
		return InvalidInput("请选择有效的重复规则（daily、weekdays、weekly 或 monthly）。")
	}
}

func normalizeDateTime(raw string, endOfDay bool) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	if len(trimmed) == 10 {
		if d, err := time.Parse("2006-01-02", trimmed); err == nil {
			if endOfDay {
				d = time.Date(d.Year(), d.Month(), d.Day(), 23, 59, 59, 0, time.UTC)
			} else {
				d = time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, time.UTC)
			}
			return d.Format(time.RFC3339), nil
		}
	}
	if t, err := time.Parse(time.RFC3339Nano, trimmed); err == nil {
		return t.UTC().Format(time.RFC3339), nil
	}
	return "", InvalidInput("日期时间格式无效，请使用 RFC3339 或 YYYY-MM-DD 格式。")
}

func validateTags(tags []string) ([]string, error) {
	if len(tags) == 0 {
		return nil, nil
	}
	if len(tags) > maxTaskTags {
		return nil, InvalidInput("单项任务最多添加 16 个标签。")
	}
	cleaned := make([]string, 0, len(tags))
	seen := make(map[string]bool, len(tags))
	for _, raw := range tags {
		tag := strings.TrimSpace(raw)
		if tag == "" || utf8.RuneCountInString(tag) > 32 {
			return nil, InvalidInput("标签须为 1 到 32 个非空字符。")
		}
		for _, r := range tag {
			if unicode.IsControl(r) || unicode.IsSpace(r) {
				return nil, InvalidInput("标签不能包含空格或控制字符。")
			}
		}
		key := strings.ToLower(tag)
		if seen[key] {
			continue
		}
		seen[key] = true
		cleaned = append(cleaned, tag)
	}
	if len(cleaned) == 0 {
		return nil, nil
	}
	return cleaned, nil
}

func encodeTags(tags []string) string {
	if len(tags) == 0 {
		return "[]"
	}
	encoded, err := json.Marshal(tags)
	if err != nil {
		return "[]"
	}
	return string(encoded)
}

func decodeTags(raw string) []string {
	if raw == "" || raw == "[]" {
		return nil
	}
	var tags []string
	if err := json.Unmarshal([]byte(raw), &tags); err != nil || len(tags) == 0 {
		return nil
	}
	return tags
}

func validateHTTPURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	u, err := url.Parse(trimmed)
	if err != nil || len(trimmed) > 2048 || u.Hostname() == "" || u.User != nil ||
		(u.Scheme != "http" && u.Scheme != "https") {
		return "", InvalidInput("任务来源须为有效的 http 或 https 链接。")
	}
	return trimmed, nil
}

func validateTaskLinks(link string, links []TaskLink) (string, []TaskLink, error) {
	cleanLink, err := validateHTTPURL(link)
	if err != nil {
		return "", nil, err
	}
	if len(links) == 0 {
		return cleanLink, nil, nil
	}
	if len(links) > maxTaskLinks {
		return "", nil, InvalidInput("单项任务最多关联 16 条链接。")
	}
	cleaned := make([]TaskLink, 0, len(links))
	seen := make(map[string]bool, len(links))
	for _, entry := range links {
		cleanURL, err := validateHTTPURL(entry.URL)
		if err != nil || cleanURL == "" {
			return "", nil, InvalidInput("任务链接须为有效的 http 或 https 链接。")
		}
		label := strings.TrimSpace(entry.Label)
		if utf8.RuneCountInString(label) > 80 {
			return "", nil, InvalidInput("链接名称最多 80 个字符。")
		}
		for _, r := range label {
			if unicode.IsControl(r) {
				return "", nil, InvalidInput("链接名称不能包含控制字符。")
			}
		}
		if seen[cleanURL] {
			continue
		}
		seen[cleanURL] = true
		cleaned = append(cleaned, TaskLink{URL: cleanURL, Label: label})
	}
	if cleanLink != "" && !seen[cleanLink] {
		if len(cleaned) >= maxTaskLinks {
			return "", nil, InvalidInput("单项任务最多关联 16 条链接。")
		}
		cleaned = append([]TaskLink{{URL: cleanLink}}, cleaned...)
	}
	if cleanLink == "" && len(cleaned) > 0 {
		cleanLink = cleaned[0].URL
	}
	return cleanLink, cleaned, nil
}

func encodeTaskLinks(links []TaskLink) string {
	if len(links) == 0 {
		return "[]"
	}
	encoded, err := json.Marshal(links)
	if err != nil {
		return "[]"
	}
	return string(encoded)
}

func decodeTaskLinks(raw string) []TaskLink {
	if raw == "" || raw == "[]" {
		return nil
	}
	var links []TaskLink
	if err := json.Unmarshal([]byte(raw), &links); err != nil || len(links) == 0 {
		return nil
	}
	return links
}

func validateAcceptanceCriteria(items []AcceptanceCriterion) ([]AcceptanceCriterion, error) {
	if len(items) == 0 {
		return nil, nil
	}
	if len(items) > maxAcceptanceCriteria {
		return nil, InvalidInput("单项任务最多添加 32 条验收标准。")
	}
	cleaned := make([]AcceptanceCriterion, 0, len(items))
	for _, item := range items {
		text := strings.TrimSpace(item.Text)
		if text == "" || utf8.RuneCountInString(text) > maxCriterionRunes {
			return nil, InvalidInput("每条验收标准须为 1 到 240 个非空字符。")
		}
		for _, r := range text {
			if unicode.IsControl(r) {
				return nil, InvalidInput("验收标准不能包含换行或控制字符。")
			}
		}
		cleaned = append(cleaned, AcceptanceCriterion{Text: text, Done: item.Done})
	}
	return cleaned, nil
}

func encodeAcceptanceCriteria(items []AcceptanceCriterion) string {
	if len(items) == 0 {
		return "[]"
	}
	encoded, err := json.Marshal(items)
	if err != nil {
		return "[]"
	}
	return string(encoded)
}

func decodeAcceptanceCriteria(raw string) []AcceptanceCriterion {
	if raw == "" || raw == "[]" {
		return nil
	}
	var items []AcceptanceCriterion
	if err := json.Unmarshal([]byte(raw), &items); err != nil || len(items) == 0 {
		return nil
	}
	return items
}

func countAcceptanceCriteria(items []AcceptanceCriterion) (total, done int) {
	total = len(items)
	for _, item := range items {
		if item.Done {
			done++
		}
	}
	return total, done
}

func validateMarkers(markers []string) ([]string, error) {
	if len(markers) == 0 {
		return nil, nil
	}
	if len(markers) > maxTaskMarkers {
		return nil, InvalidInput("单项任务最多添加 8 个表情标记。")
	}
	cleaned := make([]string, 0, len(markers))
	seen := make(map[string]bool, len(markers))
	for _, raw := range markers {
		marker := strings.TrimSpace(raw)
		if marker == "" || len(marker) > 32 || utf8.RuneCountInString(marker) > 10 || seen[marker] {
			return nil, InvalidInput("表情标记无效或重复。")
		}
		for _, r := range marker {
			if unicode.IsControl(r) {
				return nil, InvalidInput("表情标记无效或重复。")
			}
		}
		seen[marker] = true
		cleaned = append(cleaned, marker)
	}
	return cleaned, nil
}

func encodeMarkers(markers []string) string {
	if len(markers) == 0 {
		return ""
	}
	encoded, err := json.Marshal(markers)
	if err != nil {
		return ""
	}
	return string(encoded)
}

func decodeMarkers(raw string) []string {
	if raw == "" {
		return nil
	}
	var markers []string
	if err := json.Unmarshal([]byte(raw), &markers); err != nil || len(markers) == 0 {
		return nil
	}
	return markers
}

func validateTitle(title string) (string, error) {
	title = strings.TrimSpace(title)
	if title == "" || strings.ContainsAny(title, "\r\n") || utf8.RuneCountInString(title) > 140 {
		return "", InvalidInput("每项任务标题须为单行、1 到 140 个字符。")
	}
	return title, nil
}

func (t *TaskFields) validate() error {
	return t.validateForDestination(false)
}

func (t *TaskFields) validateForDestination(allowInbox bool) error {
	if err := validateStatus(t.Status); err != nil {
		return err
	}
	if err := validatePriority(t.Priority); err != nil {
		return err
	}
	markers, err := validateMarkers(t.Markers)
	if err != nil {
		return err
	}
	t.Markers = markers
	if t.ProjectID < 1 && !(allowInbox && t.ProjectID == 0) {
		return InvalidInput("请选择项目。")
	}
	t.Owner = strings.TrimSpace(t.Owner)
	t.Notes = strings.TrimSpace(t.Notes)
	if utf8.RuneCountInString(t.Owner) > 40 || utf8.RuneCountInString(t.Notes) > 4000 {
		return InvalidInput("负责人最多 40 个字符，备注最多 4,000 个字符。")
	}
	cleanLink, cleanLinks, err := validateTaskLinks(t.Link, t.Links)
	if err != nil {
		return err
	}
	t.Link = cleanLink
	t.Links = cleanLinks
	tags, err := validateTags(t.Tags)
	if err != nil {
		return err
	}
	t.Tags = tags
	dueAt, err := normalizeDateTime(t.DueAt, true)
	if err != nil {
		return err
	}
	t.DueAt = dueAt
	deferUntil, err := normalizeDateTime(t.DeferUntil, false)
	if err != nil {
		return err
	}
	t.DeferUntil = deferUntil
	t.RecurrenceRule = strings.TrimSpace(t.RecurrenceRule)
	if err := validateRecurrenceRule(t.RecurrenceRule); err != nil {
		return err
	}
	criteria, err := validateAcceptanceCriteria(t.AcceptanceCriteria)
	if err != nil {
		return err
	}
	t.AcceptanceCriteria = criteria
	if t.FocusSeconds != nil && *t.FocusSeconds < 0 {
		return InvalidInput("专注时长不能为负数。")
	}
	if len(t.DependsOn) > 200 {
		return InvalidInput("单项任务最多关联 200 项前置任务。")
	}
	seen := make(map[int64]bool, len(t.DependsOn))
	for _, id := range t.DependsOn {
		if id < 1 || seen[id] {
			return InvalidInput("前置任务无效或重复。")
		}
		seen[id] = true
	}
	return nil
}
