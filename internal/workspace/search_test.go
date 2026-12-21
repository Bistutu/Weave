package workspace

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func TestSearchNormalizedFieldsMultiTermAndExcerpts(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "search.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	longPrefix := strings.Repeat("前期背景说明记录，", 12)
	longSuffix := strings.Repeat("后续验收检查清单，", 12)
	longNotes := longPrefix + "关键同步策略 SyncEngine 需要支持离线队列 #release " + longSuffix

	first, err := s.CreatePlan(ctx, PlanInput{
		ProjectName: "核心研发",
		RequestID:   "6a51f710-2004-4e1e-9a4f-70d4456a6f01",
		Items: []PlanItem{
			{
				Key:      "sync",
				Title:    "配置同步改造",
				Owner:    "Alice",
				Markers:  []string{"🚀", "Sync"},
				Notes:    longNotes,
				Link:     "https://docs.example.com/sync-spec",
				Priority: "high",
			},
			{
				Key:     "stage",
				Title:   "ÉTAPE 发布验收",
				Owner:   "张伟",
				Markers: []string{"🔥"},
				Notes:   "检查 Safari 插件与 Zotero 兼容问题（ＡＰＩ 升级）",
				Link:    "https://github.com/example/weave/issues/99",
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.CreatePlan(ctx, PlanInput{
		ProjectName: "个人事项",
		RequestID:   "6a51f710-2004-4e1e-9a4f-70d4456a6f02",
		Items: []PlanItem{
			{
				Key:   "other",
				Title: "整理桌面文档",
				Notes: "SyncEngine 设计草稿备忘",
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	syncTask := first.Tasks[0]
	stageTask := first.Tasks[1]
	otherTask := second.Tasks[0]

	// Empty query returns non-nil empty matches slice.
	empty, err := s.Search(ctx, "   ", 0)
	if err != nil || empty.Query != "" || empty.Matches == nil || len(empty.Matches) != 0 {
		t.Fatalf("empty query: %+v, %v", empty, err)
	}

	// Search inside long notes (>200 chars) + excerpt windowing.
	noteRes, err := s.Search(ctx, "syncengine", 0)
	if err != nil || len(noteRes.Matches) != 2 {
		t.Fatalf("note search: %+v, %v", noteRes, err)
	}
	if noteRes.Matches[0].ID != syncTask.ID || !reflect.DeepEqual(noteRes.Matches[0].MatchedIn, []string{"notes"}) {
		t.Fatalf("unexpected first note match: %+v", noteRes.Matches[0])
	}
	excerpt := noteRes.Matches[0].NoteExcerpt
	if !utf8.ValidString(excerpt) || !strings.Contains(excerpt, "SyncEngine") ||
		!strings.HasPrefix(excerpt, "…") || !strings.HasSuffix(excerpt, "…") {
		t.Fatalf("unexpected note excerpt: %q", excerpt)
	}
	if noteRes.Matches[1].ID != otherTask.ID || noteRes.Matches[1].NoteExcerpt != "SyncEngine 设计草稿备忘" {
		t.Fatalf("unexpected second note match: %+v", noteRes.Matches[1])
	}

	// Multi-term space-separated AND across Chinese/English + different fields (title + notes + owner).
	multi, err := s.Search(ctx, "配置   syncengine  ALICE", 0)
	if err != nil || len(multi.Matches) != 1 || multi.Matches[0].ID != syncTask.ID {
		t.Fatalf("multi-term search: %+v, %v", multi, err)
	}
	if !reflect.DeepEqual(multi.Matches[0].MatchedIn, []string{"title", "notes", "owner"}) {
		t.Fatalf("unexpected matchedIn: %+v", multi.Matches[0].MatchedIn)
	}

	// Unicode case folding + full-width ASCII normalization (both query and DB side) + link & markers.
	accent, err := s.Search(ctx, "étape ｚｏｔｅｒｏ api", 0)
	if err != nil || len(accent.Matches) != 1 || accent.Matches[0].ID != stageTask.ID {
		t.Fatalf("unicode/fullwidth search: %+v, %v", accent, err)
	}
	linkRes, err := s.Search(ctx, "sync-spec", 0)
	if err != nil || len(linkRes.Matches) != 1 || !reflect.DeepEqual(linkRes.Matches[0].MatchedIn, []string{"link"}) || linkRes.Matches[0].NoteExcerpt != "" {
		t.Fatalf("link search: %+v, %v", linkRes, err)
	}
	markerRes, err := s.Search(ctx, "🔥", 0)
	if err != nil || len(markerRes.Matches) != 1 || markerRes.Matches[0].ID != stageTask.ID || !reflect.DeepEqual(markerRes.Matches[0].MatchedIn, []string{"markers"}) {
		t.Fatalf("marker search: %+v, %v", markerRes, err)
	}

	// #id search (including leading zeros) and #tag in notes.
	idRes, err := s.Search(ctx, fmt.Sprintf("#00%d", stageTask.ID), 0)
	if err != nil || len(idRes.Matches) != 1 || idRes.Matches[0].ID != stageTask.ID || !reflect.DeepEqual(idRes.Matches[0].MatchedIn, []string{"id"}) {
		t.Fatalf("#id search: %+v, %v", idRes, err)
	}
	tagRes, err := s.Search(ctx, "#RELEASE", 0)
	if err != nil || len(tagRes.Matches) != 1 || tagRes.Matches[0].ID != syncTask.ID || !reflect.DeepEqual(tagRes.Matches[0].MatchedIn, []string{"notes"}) {
		t.Fatalf("#tag search: %+v, %v", tagRes, err)
	}

	// Project filter scoping + error cases.
	scoped, err := s.Search(ctx, "syncengine", first.Projects[0].ID)
	if err != nil || len(scoped.Matches) != 1 || scoped.Matches[0].ID != syncTask.ID {
		t.Fatalf("scoped search: %+v, %v", scoped, err)
	}
	if _, err := s.Search(ctx, "sync", 99999); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound for missing project, got %v", err)
	}
	if _, err := s.Search(ctx, "sync", -1); err == nil {
		t.Fatal("expected error for negative projectId")
	}
	if _, err := s.Search(ctx, strings.Repeat("a", maxSearchQueryRunes+1), 0); err == nil {
		t.Fatal("expected error for overly long search query")
	}

	// ListTasks (used by MCP parallel_list_tasks) must also match long notes (>200 chars)
	// while keeping summary Task.Notes empty.
	page, err := s.ListTasks(ctx, TaskQuery{ProjectID: first.Projects[0].ID, Text: "离线队列", Limit: 10})
	if err != nil || len(page.Tasks) != 1 || page.Tasks[0].ID != syncTask.ID {
		t.Fatalf("ListTasks note search: %+v, %v", page, err)
	}
	if page.Tasks[0].Notes != "" || page.Tasks[0].NoteSnippet == "" {
		t.Fatalf("ListTasks should return summary task fields: %+v", page.Tasks[0])
	}
}

func TestSearchPerformanceAt5000Tasks(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "perf.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	proj, err := s.SaveProject(ctx, 0, ProjectInput{Name: "Perf", Color: "blue"})
	if err != nil {
		t.Fatal(err)
	}
	projectID := proj.Projects[0].ID

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	stmt, err := tx.PrepareContext(ctx, `INSERT INTO tasks(project_id, title, status, priority, markers, owner, notes, link, parent_id, position)
		VALUES (?, ?, 'todo', '', '', ?, ?, '', NULL, ?)`)
	if err != nil {
		t.Fatal(err)
	}
	for i := 1; i <= 5000; i++ {
		notes := fmt.Sprintf("Task %d implementation details and milestone checklist.", i)
		if i == 4200 {
			notes += " unique-needle-keyword 中文检索命中"
		}
		if _, err := stmt.ExecContext(ctx, projectID, fmt.Sprintf("Task item %d", i), "dev", notes, int64(i)*1024); err != nil {
			t.Fatal(err)
		}
	}
	stmt.Close()
	if _, err := tx.ExecContext(ctx, `INSERT INTO task_bodies(task_id, notes, link, links, acceptance_criteria) SELECT id, notes, link, links, acceptance_criteria FROM tasks;
		UPDATE tasks SET notes = '', link = '', links = '[]', acceptance_criteria = '[]';`); err != nil {
		t.Fatal(err)
	}
	if err := rebuildSearchAndRefsTx(ctx, tx, s.fts5); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}

	// Warm up once, then measure both mixed CJK/ASCII and pure-ASCII queries.
	if _, err := s.Search(ctx, "unique-needle-keyword 中文检索", projectID); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	res, err := s.Search(ctx, "unique-needle-keyword 中文检索", projectID)
	elapsed := time.Since(start)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Matches) != 1 || res.Matches[0].ID != 4200 {
		t.Fatalf("unexpected match: %+v", res.Matches)
	}
	startASCII := time.Now()
	resASCII, err := s.Search(ctx, "unique-needle-keyword", projectID)
	elapsedASCII := time.Since(startASCII)
	if err != nil || len(resASCII.Matches) != 1 || resASCII.Matches[0].ID != 4200 {
		t.Fatalf("unexpected ASCII match: %+v, %v", resASCII, err)
	}
	t.Logf("5,000-task search: mixed=%v ascii=%v", elapsed, elapsedASCII)
}
