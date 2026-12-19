package deeplink

import (
	"net/url"
	"testing"
)

func TestParseAndApplyDeepLinks(t *testing.T) {
	cases := []struct {
		raw      string
		wantOK   bool
		wantKind string
		wantID   int64
	}{
		{"weave://task/42", true, "task", 42},
		{"WEAVE://TASK/99/", true, "task", 99},
		{"weave://project/7", true, "project", 7},
		{"weave://capture?title=Ship+v1&notes=Check+sync&projectId=3&dueAt=2026-12-30&tags=p3,sync&priority=high", true, "capture", 0},
		{"weave://capture", true, "capture", 0},
		{"weave://task/0", false, "", 0},
		{"weave://task/-5", false, "", 0},
		{"weave://task/abc", false, "", 0},
		{"weave://task/1/extra", false, "", 0},
		{"weave://unknown/1", false, "", 0},
		{"https://example.com/task/1", false, "", 0},
		{"", false, "", 0},
	}
	for _, tc := range cases {
		got, ok := Parse(tc.raw)
		if ok != tc.wantOK {
			t.Fatalf("Parse(%q) ok=%v, want %v (got=%+v)", tc.raw, ok, tc.wantOK, got)
		}
		if !ok {
			continue
		}
		if got.Kind != tc.wantKind || got.ID != tc.wantID {
			t.Fatalf("Parse(%q) = %+v, want kind=%q id=%d", tc.raw, got, tc.wantKind, tc.wantID)
		}
	}

	capTarget, ok := ExtractArg([]string{"--ignored", "weave://capture?title=Quick+Note&projectId=5&priority=urgent&tags=ops"})
	if !ok || capTarget.Kind != "capture" || capTarget.Title != "Quick Note" || capTarget.ProjectID != 5 || capTarget.Priority != "urgent" || capTarget.Tags != "ops" {
		t.Fatalf("ExtractArg capture failed: %+v (%v)", capTarget, ok)
	}
	q := url.Values{"desktop": {"1"}}
	ApplyToQuery(q, capTarget)
	if q.Get("deeplink") != "capture" || q.Get("captureTitle") != "Quick Note" || q.Get("projectId") != "5" || q.Get("capturePriority") != "urgent" {
		t.Fatalf("ApplyToQuery capture mismatch: %v", q)
	}

	taskTarget, ok := Parse("weave://task/123")
	if !ok {
		t.Fatal("expected valid task deep link")
	}
	q2 := url.Values{"desktop": {"1"}}
	ApplyToQuery(q2, taskTarget)
	if q2.Get("deeplink") != "task" || q2.Get("taskId") != "123" {
		t.Fatalf("ApplyToQuery task mismatch: %v", q2)
	}
}
