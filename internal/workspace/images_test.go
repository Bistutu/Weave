package workspace

import (
	"bytes"
	"database/sql"
	"errors"
	"image"
	"image/png"
	"path/filepath"
	"sync"
	"testing"
)

func sampleImage(t *testing.T, width, height int) []byte {
	t.Helper()
	var out bytes.Buffer
	if err := png.Encode(&out, image.NewNRGBA(image.Rect(0, 0, width, height))); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func TestTaskImagesMigrateAndPersist(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "v2.db")
	old, err := sql.Open("sqlite3", filename)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := old.ExecContext(ctx, schema+outlineSchema+`
		INSERT INTO projects (id, name, color) VALUES (1, '旧工作区', 'blue');
		INSERT INTO tasks (id, project_id, title, status, owner, notes, link, version, position)
		VALUES (3, 1, '验收', 'review', '我', '原有备注', '', 7, 20);
		UPDATE workspace_meta SET revision=12;
	`); err != nil {
		t.Fatal(err)
	}
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}

	store, err := Open(ctx, filename)
	if err != nil {
		t.Fatal(err)
	}
	input := sampleImage(t, 640, 200)
	added, err := store.AddTaskImage(ctx, 3, "测试/验收截图.png", input)
	if err != nil || added.Revision != 13 {
		t.Fatalf("add image: %+v %v", added, err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store, err = Open(ctx, filename)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	task, err := store.Task(ctx, 3)
	if err != nil || task.Version != 7 || task.Notes != "原有备注" || task.Status != "review" ||
		len(task.Images) != 1 || task.Images[0].Name != "验收截图.png" {
		t.Fatalf("stored task: %+v %v", task, err)
	}
	imageID := task.Images[0].ID
	_, kind, original, err := store.TaskImage(ctx, 3, imageID, false)
	if err != nil || kind != "image/png" || !bytes.Equal(original, input) {
		t.Fatalf("original image: %s %v", kind, err)
	}
	_, kind, preview, err := store.TaskImage(ctx, 3, imageID, true)
	if err != nil || kind != "image/png" {
		t.Fatalf("thumbnail: %s %v", kind, err)
	}
	size, err := png.DecodeConfig(bytes.NewReader(preview))
	if err != nil || size.Width != 320 || size.Height != 100 {
		t.Fatalf("thumbnail dimensions: %+v %v", size, err)
	}
	snapshot, err := store.Snapshot(ctx, false)
	if err != nil || snapshot.Revision != 13 || len(snapshot.Tasks) != 1 || len(snapshot.Tasks[0].Images) != 0 {
		t.Fatalf("map snapshot: %+v %v", snapshot, err)
	}
	if _, err := store.DeleteTaskImage(ctx, 4, imageID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("image ownership: %v", err)
	}
	if _, err := store.DeleteTask(ctx, 3, TaskArchiveRequest{Version: 7}); err != nil {
		t.Fatal(err)
	}
	var imageCount int
	if err := store.db.QueryRow("SELECT COUNT(*) FROM task_images").Scan(&imageCount); err != nil || imageCount != 0 {
		t.Fatalf("task deletion should remove its images: %d %v", imageCount, err)
	}
}

func TestImageCapacityAndInvalidInput(t *testing.T) {
	store, _ := setup(t)
	id := batch(t, store, project(t, store, "试验"), []string{"截图"}).Tasks[0].ID
	data := sampleImage(t, 8, 12)
	for _, invalid := range [][]byte{nil, []byte("<svg></svg>"), data[:len(data)/2], make([]byte, MaxImageBytes+1)} {
		_, err := store.AddTaskImage(ctx, id, "样例.png", invalid)
		wantInvalid(t, err)
	}

	results := make(chan error, maxImages+2)
	var group sync.WaitGroup
	for i := 0; i < cap(results); i++ {
		group.Add(1)
		go func() {
			defer group.Done()
			_, err := store.AddTaskImage(ctx, id, "截图.png", data)
			results <- err
		}()
	}
	group.Wait()
	close(results)
	var successes, rejected int
	for err := range results {
		if err == nil {
			successes++
		} else {
			wantInvalid(t, err)
			rejected++
		}
	}
	if successes != maxImages || rejected != 2 {
		t.Fatalf("image limit in concurrent calls: %d successful, %d rejected", successes, rejected)
	}
	task, err := store.Task(ctx, id)
	if err != nil || len(task.Images) != maxImages {
		t.Fatalf("image list: %+v %v", task.Images, err)
	}
	if _, err := store.DeleteTaskImage(ctx, id, task.Images[0].ID); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AddTaskImage(ctx, id, "补充.png", data); err != nil {
		t.Fatal(err)
	}
}

func TestCardPreviewMetadataInSnapshotAndImageChanges(t *testing.T) {
	store, _ := setup(t)
	pid := project(t, store, "预览")
	longNotes := "第一行说明\n   第二行要点   " + string(bytes.Repeat([]byte("甲"), 70))
	created, err := store.CreateTasks(ctx, TaskBatch{
		TaskFields: TaskFields{
			ProjectID: pid.ID,
			Status:    "todo",
			Notes:     longNotes,
			Link:      "https://example.com/spec",
		},
		Titles: []string{"富信息卡片"},
	})
	if err != nil {
		t.Fatal(err)
	}
	id := created.Tasks[0].ID
	if !created.Tasks[0].HasLink || created.Tasks[0].NoteSnippet == "" || len([]rune(created.Tasks[0].NoteSnippet)) > 64 {
		t.Fatalf("created preview metadata: %+v", created.Tasks[0])
	}

	data := sampleImage(t, 16, 16)
	clientID := "11111111-1111-4111-8111-111111111111"
	added, err := store.AddTaskImageWithReceipt(ctx, id, "one.png", data, ImageWriteRequest{
		ClientID:  clientID,
		RequestID: "22222222-2222-4222-8222-222222222222",
	})
	if err != nil || added.ImageChange == nil || added.ImageChange.ImageCount != 1 || added.ImageChange.CoverImageID == 0 {
		t.Fatalf("add image change metadata: %+v %v", added, err)
	}
	coverID := added.ImageChange.CoverImageID

	snap, err := store.Snapshot(ctx, false)
	if err != nil || len(snap.Tasks) != 1 {
		t.Fatalf("snapshot: %+v %v", snap, err)
	}
	card := snap.Tasks[0]
	if card.Notes != "" || card.NoteSnippet == "" || !card.HasLink || card.ImageCount != 1 || card.CoverImageID != coverID {
		t.Fatalf("snapshot card metadata: %+v", card)
	}

	deleted, err := store.DeleteTaskImageWithReceipt(ctx, id, coverID, ImageWriteRequest{
		ClientID:  clientID,
		RequestID: "33333333-3333-4333-8333-333333333333",
	})
	if err != nil || deleted.ImageChange == nil || deleted.ImageChange.ImageCount != 0 || deleted.ImageChange.CoverImageID != 0 {
		t.Fatalf("delete image change metadata: %+v %v", deleted, err)
	}
	replayed, err := store.ReplayTaskImages(ctx, id, ImageHistoryRequest{
		ImageWriteRequest: ImageWriteRequest{
			ClientID:  clientID,
			RequestID: "44444444-4444-4444-8444-444444444444",
		},
		ImageIDs: []int64{coverID},
		Attach:   true,
	})
	if err != nil || replayed.ImageChange == nil || replayed.ImageChange.ImageCount != 1 || replayed.ImageChange.CoverImageID != coverID {
		t.Fatalf("replay image change metadata: %+v %v", replayed, err)
	}
}
