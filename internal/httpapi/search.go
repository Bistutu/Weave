package httpapi

import (
	"net/http"
	"strconv"

	"parallel/internal/workspace"
)

func (a *routes) search(w http.ResponseWriter, r *http.Request) {
	var projectID int64
	if raw := r.URL.Query().Get("projectId"); raw != "" {
		parsed, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || parsed < 1 {
			result(w, 0, nil, workspace.InvalidInput("项目编号无效。"))
			return
		}
		projectID = parsed
	}
	res, err := a.store.Search(r.Context(), r.URL.Query().Get("q"), projectID)
	result(w, http.StatusOK, res, err)
}
