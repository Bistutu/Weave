package workspace

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
)

var ctx = context.Background()

func TestSQLiteURIWithSpacesAndDrive(t *testing.T) {
	for _, test := range []struct{ path, expected string }{
		{"C:/My Tasks/晚上#1.db", "file:///C:/My%20Tasks/%E6%99%9A%E4%B8%8A%231.db"},
		{"/My Tasks/晚上#1.db", "file:///My%20Tasks/%E6%99%9A%E4%B8%8A%231.db"},
	} {
		dsn := sqliteURI(test.path)
		dsn.RawQuery = ""
		if actual := dsn.String(); actual != test.expected {
			t.Errorf("sqliteURI(%q) = %q, want %q", test.path, actual, test.expected)
		}
	}
}

func TestFutureWorkspaceFormatIsRejectedWithoutDowngradingIt(t *testing.T) {
	file := filepath.Join(t.TempDir(), "future.sqlite")
	db, err := sql.Open("sqlite3", file)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	future := currentSchemaVersion + 1
	if _, err := db.ExecContext(ctx, fmt.Sprintf("PRAGMA user_version = %d", future)); err != nil {
		t.Fatal(err)
	}
	store, err := Open(ctx, file)
	if store != nil {
		store.Close()
	}
	if err == nil || !strings.Contains(err.Error(), fmt.Sprintf("database format %d", future)) {
		t.Fatalf("unexpected migration result: %v", err)
	}
	var version int
	if err := db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil || version != future {
		t.Fatalf("expected the original format, got %d (%v)", version, err)
	}
}

func TestProjectEditsRetainTheCommittedNameWhenAnOlderWindowSubmits(t *testing.T) {
	store, _ := setup(t)
	initial := project(t, store, "草稿")
	change, err := store.SaveProject(ctx, initial.ID, ProjectInput{Name: "阅读计划", Color: "blue", Version: initial.Version})
	if err != nil || len(change.Projects) != 1 || change.Projects[0].Version != initial.Version+1 {
		t.Fatalf("project rename failed: %+v %v", change, err)
	}
	_, err = store.SaveProject(ctx, initial.ID, ProjectInput{Name: "旧草稿", Color: "green", Version: initial.Version})
	if !errors.Is(err, ErrConflict) {
		t.Fatalf("expected a project version conflict, got %v", err)
	}
	view, err := store.Snapshot(ctx, false)
	if err != nil || len(view.Projects) != 1 || view.Projects[0] != change.Projects[0] || view.Revision != change.Revision {
		t.Fatalf("stale edit touched the workspace: %+v %v", view, err)
	}
}

func setup(t testing.TB) (*Store, string) {
	t.Helper()
	file := filepath.Join(t.TempDir(), "workspace 试验.sqlite")
	store, err := Open(ctx, file)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	return store, file
}

func project(t testing.TB, s *Store, name string) Project {
	t.Helper()
	change, err := s.SaveProject(ctx, 0, ProjectInput{Name: name, Color: "green"})
	if err != nil {
		t.Fatal(err)
	}
	return change.Projects[0]
}

func batch(t testing.TB, s *Store, p Project, titles []string, deps ...int64) Change {
	t.Helper()
	change, err := s.CreateTasks(ctx, TaskBatch{Titles: titles, TaskFields: TaskFields{
		ProjectID: p.ID, Status: "todo", Owner: "我", Notes: "验收记录", Link: "https://example.com/session", DependsOn: deps,
	}})
	if err != nil {
		t.Fatal(err)
	}
	return change
}

func edit(t Task, deps ...int64) TaskEdit {
	return TaskEdit{Title: t.Title, Version: t.Version, TaskFields: TaskFields{
		ProjectID: t.ProjectID, Status: t.Status, Owner: t.Owner, Notes: t.Notes, Link: t.Link, DependsOn: deps,
	}}
}

func wantInvalid(t *testing.T, err error) {
	t.Helper()
	var invalid InvalidInput
	if !errors.As(err, &invalid) {
		t.Fatalf("want invalid input, got %v", err)
	}
}

func TestPersistenceAndExport(t *testing.T) {
	store, path := setup(t)
	p := project(t, store, "我的项目")
	a := batch(t, store, p, []string{"  阶段一 ", "阶段二"}).Tasks
	b := batch(t, store, p, []string{" 阶段三 "}, a[0].ID, a[1].ID)
	toggled, err := store.SetStatus(ctx, a[0].ID, StatusEdit{Status: "done", Version: 1})
	if err != nil || toggled.Revision != b.Revision+1 || toggled.Tasks[0].Version != 2 {
		t.Fatalf("status delta: %+v %v", toggled, err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store, err = Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	summary, err := store.Snapshot(ctx, false)
	if err != nil || summary.Format != 2 || summary.Revision != 4 || len(summary.Tasks) != 3 ||
		summary.Tasks[0].Title != "阶段一" || summary.Tasks[0].Status != "done" || summary.Tasks[0].Notes != "" ||
		len(summary.Tasks[2].DependsOn) != 2 {
		t.Fatalf("summary after restart: %+v %v", summary, err)
	}
	unchanged, changed, err := store.SnapshotIfChanged(ctx, summary.Revision)
	if err != nil || changed || unchanged.Revision != summary.Revision ||
		len(unchanged.Projects) != 0 || len(unchanged.Tasks) != 0 {
		t.Fatalf("unchanged snapshot after restart: %+v %v", unchanged, err)
	}
	latest, changed, err := store.SnapshotIfChanged(ctx, b.Revision)
	if err != nil || !changed || !reflect.DeepEqual(latest, summary) {
		t.Fatalf("changed snapshot after restart: %+v %v", latest, err)
	}
	export, err := store.Snapshot(ctx, true)
	if err != nil || export.Tasks[2].Notes != "验收记录" || export.Tasks[2].Link != "https://example.com/session" {
		t.Fatalf("export: %+v %v", export, err)
	}
}

func TestBatchValidationDoesNotPartiallyCommit(t *testing.T) {
	store, _ := setup(t)
	p := project(t, store, "P")
	f := TaskFields{ProjectID: p.ID, Status: "todo"}
	for name, input := range map[string]TaskBatch{
		"empty title":          {TaskFields: f, Titles: []string{"有效", "  "}},
		"multiline title":      {TaskFields: f, Titles: []string{"有效", "多\n行"}},
		"missing dependency":   {TaskFields: TaskFields{ProjectID: p.ID, Status: "todo", DependsOn: []int64{999}}, Titles: []string{"有效"}},
		"duplicate dependency": {TaskFields: TaskFields{ProjectID: p.ID, Status: "todo", DependsOn: []int64{999, 999}}, Titles: []string{"有效"}},
		"unsafe link scheme":   {TaskFields: TaskFields{ProjectID: p.ID, Status: "todo", Link: "file:///etc/hosts"}, Titles: []string{"有效"}},
		"invalid status":       {TaskFields: TaskFields{ProjectID: p.ID, Status: "other"}, Titles: []string{"有效"}},
		"missing project":      {TaskFields: TaskFields{ProjectID: 999, Status: "todo"}, Titles: []string{"有效"}},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := store.CreateTasks(ctx, input)
			wantInvalid(t, err)
		})
	}
	data, err := store.Snapshot(ctx, false)
	if err != nil || len(data.Tasks) != 0 || data.Revision != 1 {
		t.Fatalf("invalid batches changed workspace: %+v %v", data, err)
	}
}

func TestCrossProjectDependenciesAndDeletion(t *testing.T) {
	store, _ := setup(t)
	p1 := project(t, store, "A")
	p2 := project(t, store, "B")
	a := batch(t, store, p1, []string{"A"}).Tasks[0]
	b := batch(t, store, p2, []string{"B"}, a.ID).Tasks[0]
	c := batch(t, store, p2, []string{"C"}, b.ID).Tasks[0]

	_, err := store.EditTask(ctx, a.ID, edit(a, c.ID))
	wantInvalid(t, err)
	_, err = store.EditTask(ctx, a.ID, edit(a, a.ID))
	wantInvalid(t, err)
	_, err = store.DeleteTask(ctx, a.ID, TaskArchiveRequest{Version: a.Version})
	wantInvalid(t, err)
	_, err = store.DeleteProject(ctx, p1.ID, p1.Version)
	wantInvalid(t, err)
	if result, err := store.EditTask(ctx, b.ID, edit(b)); err != nil || len(result.Tasks[0].DependsOn) != 0 {
		t.Fatalf("remove dependency: %+v %v", result, err)
	}
	if _, err := store.DeleteTask(ctx, a.ID, TaskArchiveRequest{Version: a.Version}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.DeleteProject(ctx, p1.ID, p1.Version); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Task(ctx, a.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("deleted task: %v", err)
	}
}

func TestConcurrentWritersFromTwoStores(t *testing.T) {
	store, path := setup(t)
	p := project(t, store, "P")
	tasks := batch(t, store, p, []string{"A", "B"}).Tasks
	other, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()

	run := func(f, g func() error) []error {
		var wg sync.WaitGroup
		start := make(chan struct{})
		results := make(chan error, 2)
		for _, work := range []func() error{f, g} {
			wg.Add(1)
			go func(work func() error) {
				defer wg.Done()
				<-start
				results <- work()
			}(work)
		}
		close(start)
		wg.Wait()
		return []error{<-results, <-results}
	}
	a, b := tasks[0], tasks[1]
	results := run(
		func() error { _, err := store.EditTask(ctx, a.ID, edit(a, b.ID)); return err },
		func() error { _, err := other.EditTask(ctx, b.ID, edit(b, a.ID)); return err },
	)
	if results[0] != nil && results[1] == nil {
		results[0], results[1] = results[1], results[0]
	}
	if results[0] != nil {
		t.Fatalf("expected one edit to succeed: %v", results)
	}
	wantInvalid(t, results[1])

	current, err := store.Task(ctx, a.ID)
	if err != nil {
		t.Fatal(err)
	}
	results = run(
		func() error {
			_, err := store.SetStatus(ctx, a.ID, StatusEdit{Status: "doing", Version: current.Version})
			return err
		},
		func() error {
			_, err := other.SetStatus(ctx, a.ID, StatusEdit{Status: "done", Version: current.Version})
			return err
		},
	)
	if results[0] != nil && results[1] == nil {
		results[0], results[1] = results[1], results[0]
	}
	if results[0] != nil || !errors.Is(results[1], ErrConflict) {
		t.Fatalf("want a successful update and a version conflict: %v", results)
	}
}

func TestSeedOnlyInNewDatabase(t *testing.T) {
	store, _ := setup(t)
	if err := store.SeedDemo(ctx); err != nil {
		t.Fatal(err)
	}
	if err := store.SeedDemo(ctx); err != nil {
		t.Fatal(err)
	}
	data, err := store.Snapshot(ctx, false)
	if err != nil || len(data.Tasks) != 12 || len(data.Projects) != 3 || data.Revision != 1 {
		t.Fatalf("repeated seed: %+v %v", data, err)
	}
	moving := data.Projects[2]
	booking, arrival := data.Tasks[9], data.Tasks[10]
	if moving.Name != "搬进新家" || booking.ProjectID != moving.ID || booking.Owner != "家人" ||
		arrival.ParentID != booking.ID || !reflect.DeepEqual(arrival.DependsOn, []int64{booking.ID}) {
		t.Fatalf("missing household example: %+v %+v %+v", moving, booking, arrival)
	}
	date, handover := data.Tasks[8], data.Tasks[11]
	if date.Status != "done" || handover.ParentID != 0 || handover.Status != "todo" ||
		!reflect.DeepEqual(handover.DependsOn, []int64{date.ID}) {
		t.Fatalf("expected the key handover to be ready: %+v %+v", date, handover)
	}
	database, _ := setup(t)
	project(t, database, "用户项目")
	if err := database.SeedDemo(ctx); err != nil {
		t.Fatal(err)
	}
	data, err = database.Snapshot(ctx, false)
	if err != nil || len(data.Projects) != 1 || len(data.Tasks) != 0 {
		t.Fatalf("seed modified a user workspace: %+v %v", data, err)
	}
}

func BenchmarkSnapshot5000(b *testing.B) {
	store, _ := setup(b)
	p := project(b, store, "Benchmark")
	titles := make([]string, 100)
	for i := range titles {
		titles[i] = fmt.Sprintf("任务 %03d · 验收回归", i+1)
	}
	var tail []int64
	for i := 0; i < 50; i++ {
		change := batch(b, store, p, titles, tail...)
		tail = []int64{change.Tasks[0].ID}
	}
	current, err := store.Snapshot(ctx, false)
	if err != nil {
		b.Fatal(err)
	}
	b.Run("full", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			data, err := store.Snapshot(ctx, false)
			if err != nil || len(data.Tasks) != 5000 {
				b.Fatalf("snapshot contains %d tasks: %v", len(data.Tasks), err)
			}
		}
	})
	b.Run("unchanged", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			data, changed, err := store.SnapshotIfChanged(ctx, current.Revision)
			if err != nil || changed || len(data.Projects) != 0 || len(data.Tasks) != 0 {
				b.Fatalf("expected an unchanged workspace, got %d projects and %d tasks: %v", len(data.Projects), len(data.Tasks), err)
			}
		}
	})
}
