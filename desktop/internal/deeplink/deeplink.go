package deeplink

import (
	"net/url"
	"strconv"
	"strings"
)

// Target represents a validated weave:// deep link destination.
type Target struct {
	Kind      string
	ID        int64
	Title     string
	Notes     string
	DueAt     string
	Priority  string
	Tags      string
	ProjectID int64
	RawURL    string
}

func parsePositiveID(raw string) (int64, bool) {
	if raw == "" || len(raw) > 18 {
		return 0, false
	}
	for i := 0; i < len(raw); i++ {
		if raw[i] < '0' || raw[i] > '9' {
			return 0, false
		}
	}
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id < 1 {
		return 0, false
	}
	return id, true
}

// Parse validates and parses weave://task/<id>, weave://project/<id>, and
// weave://capture[?title=...&notes=...&projectId=...&dueAt=...&tags=...&priority=...].
func Parse(raw string) (Target, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return Target{}, false
	}
	u, err := url.Parse(trimmed)
	if err != nil || !strings.EqualFold(u.Scheme, "weave") {
		return Target{}, false
	}
	host := strings.ToLower(strings.TrimSpace(u.Host))
	switch host {
	case "task", "project":
		seg := strings.Trim(u.Path, "/")
		if strings.Contains(seg, "/") {
			return Target{}, false
		}
		id, ok := parsePositiveID(seg)
		if !ok {
			return Target{}, false
		}
		return Target{Kind: host, ID: id, RawURL: trimmed}, true
	case "capture":
		q := u.Query()
		t := Target{
			Kind:     "capture",
			Title:    strings.TrimSpace(q.Get("title")),
			Notes:    strings.TrimSpace(q.Get("notes")),
			DueAt:    strings.TrimSpace(q.Get("dueAt")),
			Priority: strings.TrimSpace(q.Get("priority")),
			Tags:     strings.TrimSpace(q.Get("tags")),
			RawURL:   trimmed,
		}
		if rawPID := strings.TrimSpace(q.Get("projectId")); rawPID != "" {
			if pid, ok := parsePositiveID(rawPID); ok {
				t.ProjectID = pid
			}
		}
		return t, true
	default:
		return Target{}, false
	}
}

// ExtractArg finds and parses the first valid weave:// URL in CLI arguments.
func ExtractArg(args []string) (Target, bool) {
	for _, arg := range args {
		if target, ok := Parse(arg); ok {
			return target, true
		}
	}
	return Target{}, false
}

// ApplyToQuery encodes a parsed deep link target onto the workspace startup URL query.
func ApplyToQuery(query url.Values, target Target) {
	if query == nil || target.Kind == "" {
		return
	}
	query.Set("deeplink", target.Kind)
	switch target.Kind {
	case "task":
		query.Set("taskId", strconv.FormatInt(target.ID, 10))
	case "project":
		query.Set("projectId", strconv.FormatInt(target.ID, 10))
	case "capture":
		if target.Title != "" {
			query.Set("captureTitle", target.Title)
		}
		if target.Notes != "" {
			query.Set("captureNotes", target.Notes)
		}
		if target.DueAt != "" {
			query.Set("captureDueAt", target.DueAt)
		}
		if target.Priority != "" {
			query.Set("capturePriority", target.Priority)
		}
		if target.Tags != "" {
			query.Set("captureTags", target.Tags)
		}
		if target.ProjectID > 0 {
			query.Set("projectId", strconv.FormatInt(target.ProjectID, 10))
		}
	}
}
