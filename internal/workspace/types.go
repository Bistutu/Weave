package workspace

import (
	"encoding/json"
	"errors"
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"
)

type Project struct {
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	Color    string `json:"color"`
	Version  int    `json:"version"`
	Position int64  `json:"position,omitempty"`
}

type Task struct {
	ID           int64       `json:"id"`
	ProjectID    int64       `json:"projectId"`
	ParentID     int64       `json:"parentId"`
	Position     int64       `json:"position"`
	Title        string      `json:"title"`
	Status       string      `json:"status"`
	Priority     string      `json:"priority,omitempty"`
	Markers      []string    `json:"markers,omitempty"`
	Owner        string      `json:"owner"`
	Notes        string      `json:"notes,omitempty"`
	Link         string      `json:"link,omitempty"`
	NoteSnippet  string      `json:"noteSnippet,omitempty"`
	ImageCount   int         `json:"imageCount,omitempty"`
	CoverImageID int64       `json:"coverImageId,omitempty"`
	HasLink      bool        `json:"hasLink,omitempty"`
	DependsOn    []int64     `json:"dependsOn"`
	Version      int         `json:"version"`
	Images       []TaskImage `json:"images,omitempty"`
}

type Snapshot struct {
	Format   int       `json:"format"`
	Revision int64     `json:"revision"`
	Projects []Project `json:"projects"`
	Tasks    []Task    `json:"tasks"`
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
}

func (c *Change) includeTaskPositions(positions []TaskPosition) {
	if len(positions) != 0 {
		c.TaskPositions = append(c.TaskPositions, positions...)
		c.Reload = true
	}
}

type ProjectInput struct {
	Name    string `json:"name"`
	Color   string `json:"color"`
	Version int    `json:"version"`
}

type TaskFields struct {
	ProjectID int64    `json:"projectId"`
	Status    string   `json:"status"`
	Priority  string   `json:"priority,omitempty"`
	Markers   []string `json:"markers,omitempty"`
	Owner     string   `json:"owner"`
	Notes     string   `json:"notes"`
	Link      string   `json:"link"`
	DependsOn []int64  `json:"dependsOn"`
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
	Title     string     `json:"title"`
	Version   int        `json:"version"`
	Placement *Placement `json:"placement,omitempty"`
	RequestID string     `json:"requestId,omitempty"`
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
	Status    string `json:"status"`
	Version   int    `json:"version"`
	RequestID string `json:"requestId,omitempty"`
}

type MarksEdit struct {
	Priority  *string   `json:"priority,omitempty"`
	Markers   *[]string `json:"markers,omitempty"`
	Version   int       `json:"version"`
	RequestID string    `json:"requestId,omitempty"`
}

var (
	ErrNotFound = errors.New("找不到这条记录，可能已在另一窗口删除。")
	ErrConflict = errors.New("这条记录已在另一窗口更新，请载入最新版本。")
)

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

const maxTaskMarkers = 8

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
	t.Link = strings.TrimSpace(t.Link)
	if utf8.RuneCountInString(t.Owner) > 40 || utf8.RuneCountInString(t.Notes) > 4000 {
		return InvalidInput("负责人最多 40 个字符，备注最多 4,000 个字符。")
	}
	if t.Link != "" {
		u, err := url.Parse(t.Link)
		if err != nil || len(t.Link) > 2048 || u.Hostname() == "" || u.User != nil ||
			(u.Scheme != "http" && u.Scheme != "https") {
			return InvalidInput("任务来源须为有效的 http 或 https 链接。")
		}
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
