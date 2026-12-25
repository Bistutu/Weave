package workspace

import (
	"bytes"
	"context"
	"database/sql"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"
)

func makeTestPNGBytes(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: byte(x), G: byte(y), B: 180, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func explainPlan(t *testing.T, db *sql.DB, query string, args ...any) string {
	t.Helper()
	rows, err := db.Query("EXPLAIN QUERY PLAN "+query, args...)
	if err != nil {
		t.Fatalf("EXPLAIN QUERY PLAN %s: %v", query, err)
	}
	defer rows.Close()
	var b strings.Builder
	for rows.Next() {
		var id, parent, notused int
		var detail string
		if err := rows.Scan(&id, &parent, &notused, &detail); err != nil {
			t.Fatal(err)
		}
		fmt.Fprintf(&b, "[%d/%d] %s\n", id, parent, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return b.String()
}

func TestSchemaV14MigrationIdempotentFromV13(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "v13.db")

	// Construct a pure v13 database with legacy content='tasks' FTS5 + triggers + inline notes + image.
	raw, err := sql.Open("sqlite3", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	v9DDL := schema + outlineSchema + imageSchema + creationReceiptSchema +
		backupReceiptSchema + agentAccessSchema + deletionArchive + taskVersionSchema +
		projectOrderSchema + projectArchiveSchema + taskMarksSchema + taskDeletionMarksSchema
	if _, err := raw.ExecContext(ctx, v9DDL); err != nil {
		raw.Close()
		t.Fatal(err)
	}
	tx, err := raw.BeginTx(ctx, nil)
	if err != nil {
		raw.Close()
		t.Fatal(err)
	}
	for _, fn := range []func(context.Context, *sql.Tx) error{migrateToV10, migrateToV11, migrateToV12, migrateToV13} {
		if err := fn(ctx, tx); err != nil {
			tx.Rollback()
			raw.Close()
			t.Fatal(err)
		}
	}
	pngBytes := makeTestPNGBytes(t, 16, 16)
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO projects(id, name, color, archived, position) VALUES (1, 'V13 中文项目', 'blue', 0, 1);
		INSERT INTO tasks(id, project_id, title, status, priority, markers, owner, notes, link, links, tags, acceptance_criteria, focus_seconds, parent_id, position, sort_key, created_at, updated_at)
		VALUES
			(1, 1, '目标任务', 'todo', 'high', '', 'alice', '核心目标说明（含全角标点，以及 ＡＰＩ 规范）', 'https://example.com/spec', '[]', '["core"]', '[{"text":"Done step","done":true}]', 120, NULL, 1048576, 'a0', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z'),
			(2, 1, '关联引用', 'doing', '', '', 'bob', '请参考 #1 与 weave://task/1 实现同步！', '', '[]', '[]', '[]', 0, NULL, 2097152, 'a1', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
		INSERT INTO task_images(id, task_id, name, mime, original, thumbnail) VALUES (1, 1, 'shot.png', 'image/png', ?, ?);
		UPDATE workspace_meta SET revision = 5;
	`, pngBytes, pngBytes); err != nil {
		tx.Rollback()
		raw.Close()
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		raw.Close()
		t.Fatal(err)
	}
	if err := raw.Close(); err != nil {
		t.Fatal(err)
	}

	s, err := Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("open v13 db: %v", err)
	}
	defer s.Close()

	var userVer int
	if err := s.db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&userVer); err != nil || userVer != 14 {
		t.Fatalf("user_version = %d (err=%v), want 14", userVer, err)
	}

	// Re-running migrateToV14 must be 100% idempotent.
	tx2, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := migrateToV14(ctx, tx2, s.fts5); err != nil {
		tx2.Rollback()
		t.Fatalf("second migrateToV14 failed: %v", err)
	}
	if err := tx2.Commit(); err != nil {
		t.Fatal(err)
	}

	// Inline tasks.notes must be cleared while task_bodies retains full notes.
	var inlineNotes, bodyNotes string
	if err := s.db.QueryRowContext(ctx, "SELECT notes FROM tasks WHERE id = 1").Scan(&inlineNotes); err != nil || inlineNotes != "" {
		t.Fatalf("expected inline tasks.notes cleared, got %q (%v)", inlineNotes, err)
	}
	if err := s.db.QueryRowContext(ctx, "SELECT notes FROM task_bodies WHERE task_id = 1").Scan(&bodyNotes); err != nil || !strings.Contains(bodyNotes, "ＡＰＩ") {
		t.Fatalf("task_bodies missing notes: %q (%v)", bodyNotes, err)
	}

	// Legacy FTS5 triggers dropped; tasks_fts is internal-content when enabled.
	if s.FTS5Enabled() {
		var trigCount int
		if err := s.db.QueryRowContext(ctx, "SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name LIKE 'tasks_fts%'").Scan(&trigCount); err != nil || trigCount != 0 {
			t.Fatalf("expected 0 tasks_fts triggers, got %d (%v)", trigCount, err)
		}
		var ftsSQL string
		if err := s.db.QueryRowContext(ctx, "SELECT sql FROM sqlite_master WHERE type='table' AND name='tasks_fts'").Scan(&ftsSQL); err != nil || strings.Contains(ftsSQL, "content=") {
			t.Fatalf("expected internal-content tasks_fts, got %q (%v)", ftsSQL, err)
		}
	}

	// task_images sha256 & size_bytes backfilled.
	refs, err := s.ListTaskImageRefs(ctx)
	if err != nil || len(refs) != 1 || refs[0].SHA256 != computeSHA256Hex(pngBytes) || refs[0].SizeBytes != int64(len(pngBytes)) {
		t.Fatalf("ListTaskImageRefs mismatch: %+v (%v)", refs, err)
	}
	// Backlinks backfilled.
	bl, err := s.TaskBacklinks(ctx, 1)
	if err != nil || len(bl.Backlinks) != 1 || bl.Backlinks[0].ID != 2 {
		t.Fatalf("TaskBacklinks mismatch: %+v (%v)", bl, err)
	}
	// ProjectRevision initialized from workspace_meta.
	if pr, err := s.ProjectRevision(ctx, 1); err != nil || pr != 5 {
		t.Fatalf("ProjectRevision(1) = %d (%v), want 5", pr, err)
	}
	// Search works on full-width API and 2-rune CJK.
	for _, q := range []string{"api", "同步", "目标", "#1"} {
		res, err := s.Search(ctx, q, 0)
		if err != nil || len(res.Matches) == 0 {
			t.Fatalf("migrated search %q failed: %+v (%v)", q, res, err)
		}
	}

	// Single-pass ATTACH SaveBackup produces clean v9 backup with zero v14 internal leakage.
	bakPath := filepath.Join(t.TempDir(), "v9.parallel")
	if err := os.WriteFile(bakPath, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveBackup(ctx, bakPath); err != nil {
		t.Fatalf("SaveBackup: %v", err)
	}
	bdb, err := sql.Open("sqlite3", bakPath)
	if err != nil {
		t.Fatal(err)
	}
	var leaked int
	if err := bdb.QueryRowContext(ctx, `SELECT count(*) FROM sqlite_master
		WHERE name IN ('task_bodies','task_backlinks','task_cjk_bigrams','op_log','sync_state','task_versions','task_deletions','agent_access')
		OR name LIKE 'tasks_fts%' OR type = 'trigger'`).Scan(&leaked); err != nil {
		bdb.Close()
		t.Fatal(err)
	}
	bdb.Close()
	if leaked != 0 {
		t.Fatalf("backup leaked %d live-only/v14 schema objects", leaked)
	}
	dest, _ := setup(t)
	imp, err := dest.ImportBackup(ctx, bakPath)
	if err != nil || imp.Projects != 1 || imp.Tasks != 2 || imp.Images != 1 {
		t.Fatalf("ImportBackup: %+v (%v)", imp, err)
	}
	snap, err := dest.Snapshot(ctx, true)
	if err != nil || len(snap.Tasks) != 2 || !strings.Contains(snap.Tasks[0].Notes, "ＡＰＩ") {
		t.Fatalf("restored snapshot mismatch: %+v (%v)", snap, err)
	}
}

func TestSearchV14EQPFullWidthPunctCJK2AndIDPrefix(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "中文项目")
	// Include Chinese full-width punctuation on every task to prove it does NOT defeat FTS5.
	var created []Task
	for i := 1; i <= 50; i++ {
		notes := fmt.Sprintf("常规任务说明（编号：%d），注意细节！有问题？", i)
		if i == 42 {
			notes += " unique-alpha-needle ÉTAPE ＡＰＩ 同步"
		}
		if i == 17 {
			notes += " 引用了 #42 这个目标"
		}
		ch, err := s.CreateTasks(ctx, TaskBatch{
			Titles:     []string{fmt.Sprintf("任务 %d：进度跟踪", i)},
			TaskFields: TaskFields{ProjectID: p.ID, Status: "todo", Notes: notes},
		})
		if err != nil {
			t.Fatal(err)
		}
		created = append(created, ch.Tasks[0])
	}
	t42 := created[41]

	// Exact semantics on Chinese punctuation + full-width alnum + accented + 2-rune CJK + #id prefix.
	for _, tc := range []struct {
		q    string
		want []int64
	}{
		{"unique-alpha-needle", []int64{t42.ID}},
		{"étape", []int64{t42.ID}},
		{"api", []int64{t42.ID}},
		{"同步", []int64{t42.ID}},
		{"#42", []int64{17, t42.ID}},
	} {
		res, err := s.Search(ctx, tc.q, 0)
		if err != nil {
			t.Fatalf("search %q err: %v", tc.q, err)
		}
		got := make([]int64, len(res.Matches))
		for i, m := range res.Matches {
			got[i] = m.ID
		}
		if !reflect.DeepEqual(got, tc.want) {
			t.Fatalf("search %q = %v, want %v", tc.q, got, tc.want)
		}
	}

	// Verify EXPLAIN QUERY PLAN never falls back to scanning tasks or sync_state.
	if s.FTS5Enabled() {
		planASCII := explainPlan(t, s.reader(),
			"SELECT t.id FROM "+taskDetailJoin+" WHERE t.id IN (SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH ?) ORDER BY t.id",
			fts5PhraseLiteral("unique-alpha-needle"))
		if !strings.Contains(planASCII, "SEARCH t USING INTEGER PRIMARY KEY") {
			t.Fatalf("ASCII FTS5 query did not use INTEGER PRIMARY KEY search:\n%s", planASCII)
		}
		planID := explainPlan(t, s.reader(),
			"SELECT t.id FROM "+taskDetailJoin+" WHERE t.id IN (SELECT id FROM tasks WHERE id BETWEEN ? AND ? UNION SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH ?) ORDER BY t.id",
			42, 42, fts5PhraseLiteral("#42"))
		if !strings.Contains(planID, "SEARCH t USING INTEGER PRIMARY KEY") || strings.Contains(planID, "SCAN tasks\n") {
			t.Fatalf("#id query did not use INTEGER PRIMARY KEY search:\n%s", planID)
		}
	}
	planCJK2 := explainPlan(t, s.reader(),
		"SELECT t.id FROM "+taskDetailJoin+" WHERE t.id IN (SELECT task_id FROM task_cjk_bigrams WHERE bigram = ?) ORDER BY t.id",
		"同步")
	if !strings.Contains(planCJK2, "SEARCH t USING INTEGER PRIMARY KEY") {
		t.Fatalf("2-rune CJK query did not use INTEGER PRIMARY KEY search:\n%s", planCJK2)
	}
	upper, _ := nextPrefixBound("local:task:")
	planSync := explainPlan(t, s.reader(),
		"SELECT key, value FROM sync_state WHERE key >= ? AND key < ? ORDER BY key",
		"local:task:", upper)
	if strings.Contains(planSync, "SCAN sync_state") {
		t.Fatalf("ListSyncStatePrefix unexpectedly scanned sync_state:\n%s", planSync)
	}
}

func TestPatchStatusZeroFTSChurnAndImageMetadataHelpers(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "Media")
	ch, err := s.CreateTasks(ctx, TaskBatch{
		Titles:     []string{"Image Task"},
		TaskFields: TaskFields{ProjectID: p.ID, Status: "todo", Notes: "Some searchable note needle."},
	})
	if err != nil {
		t.Fatal(err)
	}
	task := ch.Tasks[0]
	pngBytes := makeTestPNGBytes(t, 64, 64)
	if _, err := s.AddTaskImage(ctx, task.ID, "pic.png", pngBytes); err != nil {
		t.Fatal(err)
	}

	var ftsBytesBefore int64
	var ftsRowsBefore int
	if s.FTS5Enabled() {
		_ = s.db.QueryRowContext(ctx, "SELECT COALESCE(SUM(length(block)),0), count(*) FROM tasks_fts_data").Scan(&ftsBytesBefore, &ftsRowsBefore)
	}
	nextStatus := "doing"
	patched, err := s.PatchTask(ctx, task.ID, TaskPatch{
		Version:   task.Version,
		RequestID: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
		Status:    &nextStatus,
	})
	if err != nil {
		t.Fatal(err)
	}
	if s.FTS5Enabled() {
		var ftsBytesAfter int64
		var ftsRowsAfter int
		_ = s.db.QueryRowContext(ctx, "SELECT COALESCE(SUM(length(block)),0), count(*) FROM tasks_fts_data").Scan(&ftsBytesAfter, &ftsRowsAfter)
		if ftsBytesAfter != ftsBytesBefore || ftsRowsAfter != ftsRowsBefore {
			t.Fatalf("status-only PatchTask churned tasks_fts_data: bytes %d->%d rows %d->%d",
				ftsBytesBefore, ftsBytesAfter, ftsRowsBefore, ftsRowsAfter)
		}
	}

	// Verify additive image metadata helpers.
	refs, err := s.ListTaskImageRefs(ctx)
	if err != nil || len(refs) != 1 || refs[0].SizeBytes != int64(len(pngBytes)) || refs[0].SHA256 != computeSHA256Hex(pngBytes) {
		t.Fatalf("ListTaskImageRefs: %+v (%v)", refs, err)
	}
	blob, err := s.ReadTaskImageBlob(ctx, refs[0].ID)
	if err != nil || !bytes.Equal(blob.Original, pngBytes) || blob.SHA256 != refs[0].SHA256 {
		t.Fatalf("ReadTaskImageBlob mismatch: err=%v len=%d", err, len(blob.Original))
	}
	etag, err := s.TaskImageETag(ctx, task.ID, refs[0].ID, false)
	if err != nil || etag != refs[0].SHA256 {
		t.Fatalf("TaskImageETag orig=%q (%v)", etag, err)
	}
	etagThumb, err := s.TaskImageETag(ctx, task.ID, refs[0].ID, true)
	if err != nil || etagThumb != refs[0].SHA256+"-thumb" {
		t.Fatalf("TaskImageETag thumb=%q (%v)", etagThumb, err)
	}
	metaList, err := s.AgentTaskImages(ctx, []int64{p.ID}, task.ID, false, false)
	if err != nil || len(metaList.Images) != 1 || metaList.Images[0].SizeBytes != len(pngBytes) || metaList.Images[0].DataBase64 != "" {
		t.Fatalf("AgentTaskImages(includeData=false): %+v (%v)", metaList, err)
	}
	// Verify patched task kept image stats.
	if patched.Tasks[0].ImageCount != 1 || patched.Tasks[0].CoverImageID != refs[0].ID {
		t.Fatalf("patched task lost image stats: %+v", patched.Tasks[0])
	}
}

func TestProjectRevisionSetSyncStatesPatchInProjectsAndSequentialCreates(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p1 := project(t, s, "P1")
	p2 := project(t, s, "P2")
	r1Before, _ := s.ProjectRevision(ctx, p1.ID)
	r2Before, _ := s.ProjectRevision(ctx, p2.ID)

	t1 := batch(t, s, p1, []string{"T1"}).Tasks[0]
	r1After, _ := s.ProjectRevision(ctx, p1.ID)
	r2After, _ := s.ProjectRevision(ctx, p2.ID)
	if r1After <= r1Before || r2After != r2Before {
		t.Fatalf("ProjectRevision isolation broken: p1 %d->%d p2 %d->%d", r1Before, r1After, r2Before, r2After)
	}

	// PatchAgentTaskInProjects enforces allowed scope inside write tx.
	newTitle := "Renamed"
	if _, err := s.PatchAgentTaskInProjects(ctx, []int64{p2.ID}, t1.ID, TaskPatch{
		Version: t1.Version, RequestID: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", Title: &newTitle,
	}); err != ErrNotFound {
		t.Fatalf("expected ErrNotFound for out-of-scope patch, got %v", err)
	}
	upd, err := s.PatchAgentTaskInProjects(ctx, []int64{p1.ID}, t1.ID, TaskPatch{
		Version: t1.Version, RequestID: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", Title: &newTitle,
	})
	if err != nil || upd.Tasks[0].Title != "Renamed" {
		t.Fatalf("in-scope PatchAgentTaskInProjects failed: %+v (%v)", upd, err)
	}

	// SetSyncStates batch + ListSyncStatePrefix range seek.
	if err := s.SetSyncStates(ctx, map[string]string{
		"prefix:a": "1", "prefix:b": "2", "PREFIX:c": "3", "other:x": "4",
	}); err != nil {
		t.Fatal(err)
	}
	got, err := s.ListSyncStatePrefix(ctx, "prefix:")
	if err != nil || !reflect.DeepEqual(got, map[string]string{"prefix:a": "1", "prefix:b": "2"}) {
		t.Fatalf("ListSyncStatePrefix case-sensitive range mismatch: %+v (%v)", got, err)
	}

	// Large markdown note parses cleanly with strings.Builder.
	bigMD := "# Big Doc\n## Note Holder\n" + strings.Repeat("line of markdown text\n", 500)
	doc, err := ParseMarkdown(bigMD)
	if err != nil || len(doc.Nodes) != 1 || !strings.HasPrefix(doc.Nodes[0].Notes, "line of markdown text") {
		t.Fatalf("ParseMarkdown failed: %+v (%v)", doc, err)
	}

	// ImportInteropDocument skips blocking cycles in Go DFS.
	impRes, err := s.ImportInteropDocument(ctx, InteropDocument{
		ProjectName: "CycleSafe",
		Nodes: []*InteropNode{
			{Key: "a", Title: "A"},
			{Key: "b", Title: "B"},
			{Key: "c", Title: "C"},
		},
		Edges: []InteropEdge{
			{FromKey: "a", ToKey: "b", Kind: DepKindBlocks},
			{FromKey: "b", ToKey: "c", Kind: DepKindBlocks},
			{FromKey: "c", ToKey: "a", Kind: DepKindBlocks}, // cycle -> skipped!
		},
	}, InteropImportOptions{})
	if err != nil || impRes.TaskCount != 3 || impRes.EdgeCount != 2 {
		t.Fatalf("ImportInteropDocument cycle test: %+v (%v)", impRes, err)
	}

	// EmptyTrash on empty trash is fast and succeeds.
	if _, err := s.EmptyTrash(ctx); err != nil {
		t.Fatalf("EmptyTrash: %v", err)
	}

	// Sequential creates under one root stay fast (no O(N^2) sibling backfill).
	pSeq := project(t, s, "Seq")
	planSortCheck := explainPlan(t, s.reader(),
		`SELECT EXISTS(SELECT 1 FROM tasks WHERE project_id = ? AND parent_id IS NULLIF(?, 0) AND sort_key = '' LIMIT 1)`,
		pSeq.ID, int64(0))
	if !strings.Contains(planSortCheck, "tasks_by_sort_key") {
		t.Fatalf("lazy sort_key check did not use tasks_by_sort_key covering index:\n%s", planSortCheck)
	}
	var firstID int64
	var firstKey, prevKey string
	start := time.Now()
	for i := 0; i < 500; i++ {
		ch, err := s.CreateTasks(ctx, TaskBatch{
			Titles:     []string{fmt.Sprintf("S%d", i)},
			TaskFields: TaskFields{ProjectID: pSeq.ID, Status: "todo"},
		})
		if err != nil {
			t.Fatal(err)
		}
		tk := ch.Tasks[0]
		if tk.SortKey == "" || (prevKey != "" && tk.SortKey <= prevKey) {
			t.Fatalf("sequential create %d produced non-monotonic sort_key %q (prev %q)", i, tk.SortKey, prevKey)
		}
		if i == 0 {
			firstID = tk.ID
			firstKey = tk.SortKey
		}
		prevKey = tk.SortKey
	}
	var currentFirstKey string
	if err := s.db.QueryRowContext(ctx, "SELECT sort_key FROM tasks WHERE id = ?", firstID).Scan(&currentFirstKey); err != nil {
		t.Fatal(err)
	}
	if currentFirstKey != firstKey {
		t.Fatalf("first task sort_key mutated from %q to %q (unexpected sibling backfill)", firstKey, currentFirstKey)
	}
	maxElapsed := 15 * time.Second
	if runtime.GOOS == "windows" {
		// 500 sequential WAL + FTS5 commits on Windows NTFS under -race can take 20-30s on CI runners.
		maxElapsed = 60 * time.Second
	}
	if elapsed := time.Since(start); elapsed > maxElapsed {
		t.Fatalf("500 sequential creates too slow: %v (limit %v)", elapsed, maxElapsed)
	}
}

func TestSaveBackupHandlesParentIDGreaterThanID(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	p := project(t, s, "Reparented")
	ch, err := s.CreateTasks(ctx, TaskBatch{
		Titles:     []string{"Older Child", "Newer Parent"},
		TaskFields: TaskFields{ProjectID: p.ID, Status: "todo"},
	})
	if err != nil {
		t.Fatal(err)
	}
	older, newer := ch.Tasks[0], ch.Tasks[1]
	if older.ID >= newer.ID {
		t.Fatalf("expected older.ID (%d) < newer.ID (%d)", older.ID, newer.ID)
	}
	if _, err := s.MoveTopic(ctx, older.ID, TopicMove{
		ProjectID: p.ID,
		Placement: Placement{ParentID: newer.ID},
		Version:   older.Version,
	}); err != nil {
		t.Fatalf("MoveTopic: %v", err)
	}
	bakPath := filepath.Join(t.TempDir(), "reparented.parallel")
	if err := os.WriteFile(bakPath, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveBackup(ctx, bakPath); err != nil {
		t.Fatalf("SaveBackup failed when parent_id > id: %v", err)
	}
	// Verify foreign_keys remains ON on writer connection after SaveBackup.
	var fk int
	if err := s.db.QueryRowContext(ctx, "PRAGMA foreign_keys").Scan(&fk); err != nil || fk != 1 {
		t.Fatalf("PRAGMA foreign_keys after SaveBackup = %d (%v), want 1", fk, err)
	}
	dest, _ := setup(t)
	imp, err := dest.ImportBackup(ctx, bakPath)
	if err != nil || imp.Tasks != 2 {
		t.Fatalf("ImportBackup: %+v (%v)", imp, err)
	}
	snap, err := dest.Snapshot(ctx, false)
	if err != nil || len(snap.Tasks) != 2 {
		t.Fatalf("Snapshot: %+v (%v)", snap, err)
	}
	var foundChild, foundParent Task
	for _, tk := range snap.Tasks {
		if tk.Title == "Older Child" {
			foundChild = tk
		} else if tk.Title == "Newer Parent" {
			foundParent = tk
		}
	}
	if foundChild.ParentID != foundParent.ID {
		t.Fatalf("reparented hierarchy lost in backup round-trip: child.ParentID=%d want %d", foundChild.ParentID, foundParent.ID)
	}
}

func TestPatchAgentTaskInProjectsNoReceiptLeakAfterMove(t *testing.T) {
	ctx := context.Background()
	s, _ := setup(t)
	allowedProj := project(t, s, "Allowed")
	privateProj := project(t, s, "Private")
	task := batch(t, s, allowedProj, []string{"Movable"}).Tasks[0]

	reqID := "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
	title := "Edited Once"
	upd, err := s.PatchAgentTaskInProjects(ctx, []int64{allowedProj.ID}, task.ID, TaskPatch{
		Version:   task.Version,
		RequestID: reqID,
		Title:     &title,
	})
	if err != nil || upd.Tasks[0].Title != title {
		t.Fatalf("initial patch failed: %+v (%v)", upd, err)
	}
	// Move task into privateProj outside allowed scope.
	if _, err := s.MoveTopic(ctx, task.ID, TopicMove{
		ProjectID: privateProj.ID,
		Placement: Placement{ParentID: 0},
		Version:   upd.Tasks[0].Version,
	}); err != nil {
		t.Fatalf("MoveTopic: %v", err)
	}
	// Retrying the same RequestID MUST return ErrNotFound, NOT replay the cached receipt.
	if _, err := s.PatchAgentTaskInProjects(ctx, []int64{allowedProj.ID}, task.ID, TaskPatch{
		Version:   task.Version,
		RequestID: reqID,
		Title:     &title,
	}); err != ErrNotFound {
		t.Fatalf("expected ErrNotFound after move out of allowed scope, got %v", err)
	}
}
