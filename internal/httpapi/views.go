package httpapi

import (
	"net/http"
	"strconv"
	"time"

	"parallel/internal/workspace"
)

func parseOptionalProjectID(r *http.Request) (int64, error) {
	raw := r.URL.Query().Get("projectId")
	if raw == "" {
		return 0, nil
	}
	parsed, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || parsed < 1 {
		return 0, workspace.InvalidInput("项目编号无效。")
	}
	return parsed, nil
}

func (a *routes) patchProject(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.ProjectPatch
	if decode(w, r, &input) {
		change, err := a.store.PatchProject(r.Context(), id, input)
		a.workspaceChange(w, change, err)
	}
}

func (a *routes) toggleProjectArchive(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.ProjectArchiveToggle
	if decode(w, r, &input) {
		change, err := a.store.SetProjectArchived(r.Context(), id, input)
		a.workspaceChange(w, change, err)
	}
}

func (a *routes) listSavedViews(w http.ResponseWriter, r *http.Request) {
	views, err := a.store.ListSavedViews(r.Context())
	result(w, http.StatusOK, struct {
		Views []workspace.SavedView `json:"views"`
	}{Views: views}, err)
}

func (a *routes) createSavedView(w http.ResponseWriter, r *http.Request) {
	var input workspace.SavedViewInput
	if !decode(w, r, &input) {
		return
	}
	view, rev, err := a.store.CreateSavedView(r.Context(), input)
	if err == nil {
		a.updates.publish(workspace.Change{Revision: rev, Reload: true})
	}
	result(w, http.StatusCreated, struct {
		View     workspace.SavedView `json:"view"`
		Revision int64               `json:"revision"`
	}{View: view, Revision: rev}, err)
}

func (a *routes) updateSavedView(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.SavedViewPatch
	if !decode(w, r, &input) {
		return
	}
	view, rev, err := a.store.UpdateSavedView(r.Context(), id, input)
	if err == nil {
		a.updates.publish(workspace.Change{Revision: rev, Reload: true})
	}
	result(w, http.StatusOK, struct {
		View     workspace.SavedView `json:"view"`
		Revision int64               `json:"revision"`
	}{View: view, Revision: rev}, err)
}

func (a *routes) deleteSavedView(w http.ResponseWriter, r *http.Request, id int64) {
	rev, err := a.store.DeleteSavedView(r.Context(), id)
	if err == nil {
		a.updates.publish(workspace.Change{Revision: rev, Reload: true})
	}
	result(w, http.StatusOK, struct {
		DeletedID int64 `json:"deletedId"`
		Revision  int64 `json:"revision"`
	}{DeletedID: id, Revision: rev}, err)
}

func (a *routes) filterTasks(w http.ResponseWriter, r *http.Request) {
	projectID, err := parseOptionalProjectID(r)
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	res, err := a.store.FilterTasks(r.Context(), r.URL.Query().Get("expr"), projectID, time.Now().UTC())
	result(w, http.StatusOK, res, err)
}

func (a *routes) todayView(w http.ResponseWriter, r *http.Request) {
	projectID, err := parseOptionalProjectID(r)
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	res, err := a.store.TodayView(r.Context(), projectID, time.Now().UTC())
	result(w, http.StatusOK, res, err)
}

func (a *routes) reviewView(w http.ResponseWriter, r *http.Request) {
	projectID, err := parseOptionalProjectID(r)
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	windowDays := 7
	if raw := r.URL.Query().Get("days"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > 90 {
			result(w, 0, nil, workspace.InvalidInput("回顾时间范围须在 1 到 90 天之间。"))
			return
		}
		windowDays = parsed
	}
	res, err := a.store.ReviewView(r.Context(), projectID, windowDays, time.Now().UTC())
	result(w, http.StatusOK, res, err)
}
