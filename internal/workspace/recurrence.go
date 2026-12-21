package workspace

import (
	"context"
	"database/sql"
	"time"
)

func addOneMonthClamped(base time.Time) time.Time {
	year, month, day := base.Date()
	nextMonth := month + 1
	if nextMonth > time.December {
		year++
		nextMonth = time.January
	}
	// Find the last day of nextMonth by taking day 0 of the month after nextMonth.
	lastDay := time.Date(year, nextMonth+1, 0, 0, 0, 0, 0, time.UTC).Day()
	if day > lastDay {
		day = lastDay
	}
	return time.Date(year, nextMonth, day, base.Hour(), base.Minute(), base.Second(), base.Nanosecond(), time.UTC)
}

// nextRecurrenceTime computes the next occurrence time from base according to rule.
func nextRecurrenceTime(base time.Time, rule string) (time.Time, bool) {
	base = base.UTC()
	switch rule {
	case "daily":
		return base.AddDate(0, 0, 1), true
	case "weekdays":
		next := base.AddDate(0, 0, 1)
		switch next.Weekday() {
		case time.Saturday:
			next = next.AddDate(0, 0, 2)
		case time.Sunday:
			next = next.AddDate(0, 0, 1)
		}
		return next, true
	case "weekly":
		return base.AddDate(0, 0, 7), true
	case "monthly":
		return addOneMonthClamped(base), true
	default:
		return time.Time{}, false
	}
}

func shouldAdvanceRecurrence(flag *bool) bool {
	return flag == nil || *flag
}

// spawnNextRecurrence creates the next recurring sibling immediately after completedTask.
func spawnNextRecurrence(ctx context.Context, tx *sql.Tx, fts5 bool, completed Task, now time.Time) (Task, []TaskPosition, error) {
	baseDue := now.UTC()
	var dueParsed time.Time
	hasDue := false
	if completed.DueAt != "" {
		if parsed, err := time.Parse(time.RFC3339, completed.DueAt); err == nil {
			baseDue = parsed.UTC()
			dueParsed = baseDue
			hasDue = true
		}
	}
	nextDue, ok := nextRecurrenceTime(baseDue, completed.RecurrenceRule)
	if !ok {
		return Task{}, nil, nil
	}
	nextDefer := ""
	if completed.DeferUntil != "" {
		if deferParsed, err := time.Parse(time.RFC3339, completed.DeferUntil); err == nil {
			if hasDue {
				offset := deferParsed.UTC().Sub(dueParsed)
				nextDefer = nextDue.Add(offset).UTC().Format(time.RFC3339)
			} else if advanced, ok := nextRecurrenceTime(deferParsed.UTC(), completed.RecurrenceRule); ok {
				nextDefer = advanced.UTC().Format(time.RFC3339)
			}
		}
	}
	position, _, sortKeys, positions, err := reservePlacement(ctx, tx, completed.ProjectID, 0, Placement{
		ParentID: completed.ParentID,
		AfterID:  completed.ID,
	}, 1)
	if err != nil {
		return Task{}, nil, err
	}
	var nextCriteria []AcceptanceCriterion
	if len(completed.AcceptanceCriteria) > 0 {
		nextCriteria = make([]AcceptanceCriterion, len(completed.AcceptanceCriteria))
		for i, c := range completed.AcceptanceCriteria {
			nextCriteria[i] = AcceptanceCriterion{Text: c.Text, Done: false}
		}
	}
	fields := TaskFields{
		ProjectID:          completed.ProjectID,
		Status:             "todo",
		Priority:           completed.Priority,
		Markers:            append([]string(nil), completed.Markers...),
		Owner:              completed.Owner,
		Notes:              completed.Notes,
		Link:               completed.Link,
		Links:              append([]TaskLink(nil), completed.Links...),
		Tags:               append([]string(nil), completed.Tags...),
		DueAt:              nextDue.UTC().Format(time.RFC3339),
		DeferUntil:         nextDefer,
		RecurrenceRule:     completed.RecurrenceRule,
		AcceptanceCriteria: nextCriteria,
	}
	spawned, err := insertTaskWithSortKey(ctx, tx, fts5, completed.Title, fields, completed.ParentID, position, sortKeys[0])
	return spawned, positions, err
}
