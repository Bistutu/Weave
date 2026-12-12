package workspace

import (
	"path/filepath"
	"testing"
)

func TestExampleIsSeededOnlyWhenCreatingTheDatabase(t *testing.T) {
	path := filepath.Join(t.TempDir(), "example.db")
	db, err := OpenWithExample(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	first, err := db.Snapshot(ctx, true)
	if err != nil || len(first.Projects) != 1 || first.Projects[0].Name != "周末去看海" || len(first.Tasks) != 9 || first.Revision != 1 {
		t.Fatalf("wrong first-launch workspace: %+v, %v", first, err)
	}
	last := first.Tasks[len(first.Tasks)-1]
	if _, err := db.DeleteTask(ctx, last.ID, TaskArchiveRequest{Version: last.Version}); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenWithExample(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	got, err := reopened.Snapshot(ctx, false)
	if err != nil || len(got.Projects) != 1 || len(got.Tasks) != 8 || got.Revision != 2 {
		t.Fatalf("reopening restored removed example content: %+v, %v", got, err)
	}
}

func TestExampleDoesNotPopulateAnExistingEmptyWorkspace(t *testing.T) {
	empty, path := setup(t)
	if err := empty.Close(); err != nil {
		t.Fatal(err)
	}
	existing, err := OpenWithExample(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer existing.Close()
	got, err := existing.Snapshot(ctx, false)
	if err != nil || len(got.Projects) != 0 || len(got.Tasks) != 0 || got.Revision != 0 {
		t.Fatalf("an existing workspace was changed: %+v, %v", got, err)
	}
}
