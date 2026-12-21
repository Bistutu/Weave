package httpapi

import (
	"bytes"
	"errors"
	"io"
	"mime"
	"net/http"
	"strconv"
	"time"

	"parallel/internal/workspace"
)

func (a *routes) addTaskImage(w http.ResponseWriter, r *http.Request, id int64) {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, workspace.MaxImageBytes))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "每张图片不能超过 10 MB。")
		} else {
			writeError(w, http.StatusBadRequest, "图片上传未完成，请重试。")
		}
		return
	}
	change, err := a.store.AddTaskImageWithReceipt(r.Context(), id, r.URL.Query().Get("name"), data, imageWriteRequest(r))
	result(w, http.StatusCreated, change, err)
}

func (a *routes) taskImage(w http.ResponseWriter, r *http.Request, taskID int64) {
	imageID := imageIDFromPath(w, r)
	if imageID == 0 {
		return
	}
	thumbnail := r.URL.Query().Get("preview") == "1"
	ifNoneMatch := r.Header.Get("If-None-Match")
	if ifNoneMatch != "" {
		rawETag, err := a.store.TaskImageETag(r.Context(), taskID, imageID, thumbnail)
		if err != nil {
			result(w, http.StatusOK, nil, err)
			return
		}
		if rawETag != "" {
			quoted := `"` + rawETag + `"`
			if etagMatches(ifNoneMatch, quoted) {
				w.Header().Set("ETag", quoted)
				w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
				w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
				w.WriteHeader(http.StatusNotModified)
				return
			}
		}
	}
	item, contentType, sha256Hex, data, err := a.store.TaskImageWithHash(r.Context(), taskID, imageID, thumbnail)
	if err != nil {
		result(w, http.StatusOK, nil, err)
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	if sha256Hex != "" {
		tag := sha256Hex
		if thumbnail {
			tag += "-thumb"
		}
		w.Header().Set("ETag", `"`+tag+`"`)
	}
	if !thumbnail && r.URL.Query().Get("download") == "1" {
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": item.Name}))
	}
	http.ServeContent(w, r, item.Name, time.Time{}, bytes.NewReader(data))
}

func (a *routes) deleteTaskImage(w http.ResponseWriter, r *http.Request, taskID int64) {
	imageID := imageIDFromPath(w, r)
	if imageID == 0 {
		return
	}
	change, err := a.store.DeleteTaskImageWithReceipt(r.Context(), taskID, imageID, imageWriteRequest(r))
	result(w, http.StatusOK, change, err)
}

func imageWriteRequest(r *http.Request) workspace.ImageWriteRequest {
	return workspace.ImageWriteRequest{
		ClientID: r.Header.Get("X-Parallel-Client-Id"), RequestID: r.Header.Get("X-Parallel-Request-Id"),
	}
}

func (a *routes) replayTaskImages(w http.ResponseWriter, r *http.Request, taskID int64) {
	var request workspace.ImageHistoryRequest
	if decode(w, r, &request) {
		change, err := a.store.ReplayTaskImages(r.Context(), taskID, request)
		result(w, http.StatusOK, change, err)
	}
}

func imageIDFromPath(w http.ResponseWriter, r *http.Request) int64 {
	id, err := strconv.ParseInt(r.PathValue("image"), 10, 64)
	if err != nil || id < 1 {
		writeError(w, http.StatusNotFound, workspace.ErrNotFound.Error())
		return 0
	}
	return id
}
