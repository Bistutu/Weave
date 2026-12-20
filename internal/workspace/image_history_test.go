package workspace

import (
	"bytes"
	"errors"
	"fmt"
	"reflect"
	"testing"
)

const firstImageWriter = "7c77ac6c-f7ea-464f-964f-70f8b5487e33"
const secondImageWriter = "262ded16-304b-4341-bf8d-cac035ff194a"

func imageReceipt(writer string, request int) ImageWriteRequest {
	return ImageWriteRequest{ClientID: writer, RequestID: fmt.Sprintf("7c77ac6c-f7ea-464f-964f-%012d", request)}
}

func TestTrackedImageBatchKeepsTheOriginalsAndTaskVersion(t *testing.T) {
	store, _ := setup(t)
	item := batch(t, store, project(t, store, "图像验收"), []string{"记录截图"}).Tasks[0]
	data := [][]byte{sampleImage(t, 10, 20), sampleImage(t, 400, 100)}
	var ids []int64
	for i, original := range data {
		req := imageReceipt(firstImageWriter, i+1)
		change, err := store.AddTaskImageWithReceipt(ctx, item.ID, fmt.Sprintf("%d.png", i), original, req)
		if err != nil || change.ImageChange == nil || !change.ImageChange.Attached {
			t.Fatalf("attach: %+v %v", change, err)
		}
		ids = append(ids, change.ImageChange.ImageIDs[0])
		same, err := store.AddTaskImageWithReceipt(ctx, item.ID, fmt.Sprintf("%d.png", i), original, req)
		wantSame := change
		wantSame.Replayed = true
		if err != nil || !reflect.DeepEqual(wantSame, same) {
			t.Fatalf("retry changed the result: %+v %v", same, err)
		}
		if _, err := store.AddTaskImageWithReceipt(ctx, item.ID, "另一个文件.png", original, req); !errors.Is(err, ErrTaskWriteConflict) {
			t.Fatalf("same receipt used for different file: %v", err)
		}
	}

	invalid := ImageHistoryRequest{ImageWriteRequest: imageReceipt(firstImageWriter, 3), ImageIDs: []int64{ids[0], 999}}
	if _, err := store.ReplayTaskImages(ctx, item.ID, invalid); !errors.Is(err, ErrNotFound) {
		t.Fatalf("bad image ID did not reject the full batch: %v", err)
	}
	before, err := store.Task(ctx, item.ID)
	if err != nil || len(before.Images) != 2 {
		t.Fatalf("bad batch changed the gallery: %+v %v", before, err)
	}
	remove := ImageHistoryRequest{ImageWriteRequest: imageReceipt(firstImageWriter, 4), ImageIDs: ids}
	detached, err := store.ReplayTaskImages(ctx, item.ID, remove)
	if err != nil || detached.ImageChange.Attached || len(detached.ImageChange.ImageIDs) != 2 {
		t.Fatalf("detach: %+v %v", detached, err)
	}
	current, err := store.Task(ctx, item.ID)
	if err != nil || len(current.Images) != 0 || current.Version != item.Version {
		t.Fatalf("detached images or task version: %+v %v", current, err)
	}
	bad := ImageHistoryRequest{ImageWriteRequest: imageReceipt(secondImageWriter, 5), ImageIDs: ids, Attach: true}
	if _, err := store.ReplayTaskImages(ctx, item.ID, bad); !errors.Is(err, ErrConflict) {
		t.Fatalf("another window restored an unrelated receipt: %v", err)
	}
	restore := ImageHistoryRequest{ImageWriteRequest: imageReceipt(firstImageWriter, 6), ImageIDs: ids, Attach: true}
	restored, err := store.ReplayTaskImages(ctx, item.ID, restore)
	if err != nil || restored.Revision != detached.Revision+1 || !restored.ImageChange.Attached {
		t.Fatalf("restore: %+v %v", restored, err)
	}
	current, err = store.Task(ctx, item.ID)
	if err != nil || !reflect.DeepEqual(current, before) {
		t.Fatalf("restore changed metadata: %+v %v", current, err)
	}
	for i, id := range ids {
		_, _, original, err := store.TaskImage(ctx, item.ID, id, false)
		if err != nil || !bytes.Equal(original, data[i]) {
			t.Fatalf("restored image %d changed: %v", id, err)
		}
	}
	wantAgain := restored
	wantAgain.Replayed = true
	again, err := store.ReplayTaskImages(ctx, item.ID, restore)
	if err != nil || !reflect.DeepEqual(again, wantAgain) {
		t.Fatalf("retry changed restoration: %+v %v", again, err)
	}
}

func TestImageHistoryChecksCapacityAndLaterEdits(t *testing.T) {
	store, _ := setup(t)
	item := batch(t, store, project(t, store, "旧工作区"), []string{"已有图片"}).Tasks[0]
	data := sampleImage(t, 10, 10)
	for i := 0; i < maxImages; i++ {
		if _, err := store.AddTaskImage(ctx, item.ID, "旧图.png", data); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := store.DeleteTaskImageWithReceipt(ctx, item.ID, 1, imageReceipt(firstImageWriter, 1)); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AddTaskImage(ctx, item.ID, "新图.png", data); err != nil {
		t.Fatal(err)
	}
	restore := ImageHistoryRequest{ImageWriteRequest: imageReceipt(firstImageWriter, 2), ImageIDs: []int64{1}, Attach: true}
	_, err := store.ReplayTaskImages(ctx, item.ID, restore)
	wantInvalid(t, err)
	if _, err := store.DeleteTaskImage(ctx, item.ID, int64(maxImages+1)); err != nil {
		t.Fatal(err)
	}
	if _, err := store.ReplayTaskImages(ctx, item.ID, restore); err != nil {
		t.Fatal(err)
	}
	if _, err := store.DeleteTaskImageWithReceipt(ctx, item.ID, 1, imageReceipt(secondImageWriter, 3)); err != nil {
		t.Fatal(err)
	}
	secondRestore := ImageHistoryRequest{ImageWriteRequest: imageReceipt(secondImageWriter, 4), ImageIDs: []int64{1}, Attach: true}
	if _, err := store.ReplayTaskImages(ctx, item.ID, secondRestore); err != nil {
		t.Fatal(err)
	}
	stale := ImageHistoryRequest{ImageWriteRequest: imageReceipt(firstImageWriter, 5), ImageIDs: []int64{1}}
	if _, err := store.ReplayTaskImages(ctx, item.ID, stale); !errors.Is(err, ErrConflict) {
		t.Fatalf("history overwrote another window: %v", err)
	}
	current, err := store.Task(ctx, item.ID)
	if err != nil || len(current.Images) != maxImages || current.Images[0].ID != 1 {
		t.Fatalf("later image lost: %+v %v", current, err)
	}
}
