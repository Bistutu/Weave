package httpapi

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"parallel/internal/workspace"
)

func (a *routes) activeRuns(w http.ResponseWriter, r *http.Request) {
	res, err := a.store.ActiveRuns(r.Context(), time.Now().UTC())
	result(w, http.StatusOK, res, err)
}

func (a *routes) releaseTaskRun(w http.ResponseWriter, r *http.Request, id int64) {
	runID, err := strconv.ParseInt(r.PathValue("runId"), 10, 64)
	if err != nil || runID < 1 {
		writeError(w, http.StatusNotFound, workspace.ErrNotFound.Error())
		return
	}
	var input workspace.ReleaseRunInput
	if r.ContentLength != 0 || strings.TrimSpace(r.Header.Get("Content-Type")) != "" {
		if !decode(w, r, &input) {
			return
		}
	}
	res, err := a.store.ReleaseTaskRun(r.Context(), id, runID, input)
	if err == nil {
		a.updates.publish(res.Change)
	}
	result(w, http.StatusOK, res, err)
}

func (a *routes) taskBacklinks(w http.ResponseWriter, r *http.Request, id int64) {
	res, err := a.store.TaskBacklinks(r.Context(), id)
	result(w, http.StatusOK, res, err)
}

func (a *routes) analyticsView(w http.ResponseWriter, r *http.Request) {
	projectID, err := parseOptionalProjectID(r)
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	days := 14
	if raw := strings.TrimSpace(r.URL.Query().Get("days")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil {
			result(w, 0, nil, workspace.InvalidInput("分析窗口天数须为整数（7 到 90 天）。"))
			return
		}
		if parsed < 7 {
			parsed = 7
		}
		if parsed > 90 {
			parsed = 90
		}
		days = parsed
	}
	res, err := a.store.AnalyticsView(r.Context(), projectID, days, time.Now().UTC())
	result(w, http.StatusOK, res, err)
}

func (a *routes) logTaskFocus(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.FocusSessionInput
	if !decode(w, r, &input) {
		return
	}
	res, change, err := a.store.LogTaskFocus(r.Context(), id, input)
	if err == nil {
		a.updates.publish(change)
	}
	result(w, http.StatusOK, res, err)
}

type SystemVersion struct {
	Version       string `json:"version"`
	Build         string `json:"build"`
	FTS5Enabled   bool   `json:"fts5Enabled"`
	SchemaVersion int    `json:"schemaVersion"`
}

func (a *routes) systemVersion(w http.ResponseWriter, _ *http.Request) {
	fts5 := false
	if a.store != nil {
		fts5 = a.store.FTS5Enabled()
	}
	writeJSON(w, http.StatusOK, SystemVersion{
		Version:       a.releaseVersion,
		Build:         a.releaseBuild,
		FTS5Enabled:   fts5,
		SchemaVersion: workspace.SchemaVersion(),
	})
}
