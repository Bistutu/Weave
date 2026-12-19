package httpapi

import (
	"net/http"
	"strconv"

	"parallel/internal/workspace"
)

func historyCursor(w http.ResponseWriter, r *http.Request) (int, bool) {
	before := r.URL.Query().Get("before")
	if before == "" {
		return 0, true
	}
	cursor, err := strconv.Atoi(before)
	if err != nil || cursor < 1 {
		result(w, 0, nil, workspace.InvalidInput("记录的翻页位置无效。"))
		return 0, false
	}
	return cursor, true
}

func (a *routes) trash(w http.ResponseWriter, r *http.Request) {
	before, ok := historyCursor(w, r)
	if ok {
		page, err := a.store.Trash(r.Context(), int64(before))
		result(w, http.StatusOK, page, err)
	}
}

func (a *routes) emptyTrash(w http.ResponseWriter, r *http.Request) {
	res, err := a.store.EmptyTrash(r.Context())
	if err == nil {
		a.updates.publish(res.Change)
	}
	result(w, http.StatusOK, res, err)
}

func (a *routes) restoreTrash(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.TaskArchiveRequest
	if decode(w, r, &input) {
		change, err := a.store.RestoreTask(r.Context(), id, input)
		a.workspaceChange(w, change, err)
	}
}

func (a *routes) reorderProjects(w http.ResponseWriter, r *http.Request) {
	var input workspace.ProjectOrder
	if decode(w, r, &input) {
		change, err := a.store.ReorderProjects(r.Context(), input)
		a.workspaceChange(w, change, err)
	}
}

func (a *routes) archiveProject(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.ProjectArchiveRequest
	if decode(w, r, &input) {
		change, err := a.store.ArchiveProject(r.Context(), id, input)
		if err == nil {
			a.agentGrant.revokeProject(id)
		}
		a.workspaceChange(w, change, err)
	}
}

func (a *routes) restoreTrashedProject(w http.ResponseWriter, r *http.Request, id int64) {
	var input deletion
	if decode(w, r, &input) {
		change, err := a.store.RestoreProject(r.Context(), id, input.Version)
		a.workspaceChange(w, change, err)
	}
}

func (a *routes) taskVersions(w http.ResponseWriter, r *http.Request, id int64) {
	before, ok := historyCursor(w, r)
	if ok {
		page, err := a.store.TaskVersions(r.Context(), id, before)
		result(w, http.StatusOK, page, err)
	}
}

func (a *routes) restoreTaskVersion(w http.ResponseWriter, r *http.Request, id int64) {
	target, err := strconv.Atoi(r.PathValue("version"))
	if err != nil || target < 1 {
		result(w, 0, nil, workspace.InvalidInput("目标版本无效。"))
		return
	}
	var input workspace.RestoreVersionRequest
	if decode(w, r, &input) {
		change, err := a.store.RestoreTaskVersion(r.Context(), id, target, input)
		a.workspaceChange(w, change, err)
	}
}

func (a *routes) workspaceChange(w http.ResponseWriter, change workspace.Change, err error) {
	if err == nil {
		a.updates.publish(change)
	}
	result(w, http.StatusOK, change, err)
}
