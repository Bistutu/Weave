package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"parallel/internal/agentcontract"
	"parallel/internal/workspace"
)

type Handler struct {
	http.Handler
	api           *routes
	backups       *backupFiles
	stopRevisions context.CancelFunc
}

// SetReleaseInfo configures the embedded version and build metadata reported by GET /api/v1/system/version.
func (h *Handler) SetReleaseInfo(version, build string) {
	if h == nil || h.api == nil {
		return
	}
	h.api.releaseVersion = version
	h.api.releaseBuild = build
}

// StopRevisionStreams releases long-lived listeners while the server drains active requests.
func (h *Handler) StopRevisionStreams() { h.stopRevisions() }

func (h *Handler) Close() {
	h.StopRevisionStreams()
	h.backups.close()
}

func New(store *workspace.Store, assets fs.FS, host string, connection AgentConnection, session UISession) *Handler {
	revisions, stopRevisions := context.WithCancel(context.Background())
	api := &routes{store: store, updates: workspaceUpdates{changed: make(chan struct{}), stopped: revisions.Done()}}
	api.agentGrant.init(store)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, struct {
			OK bool `json:"ok"`
		}{true})
	})
	mux.HandleFunc("GET /api/agent/v1/capabilities", api.requireAgent(false, api.agentCapabilities))
	mux.HandleFunc("GET /api/agent/v1/projects", api.requireAgent(false, api.agentProjects))
	mux.HandleFunc("GET /api/agent/v1/tasks", api.requireAgent(false, api.agentTasks))
	mux.HandleFunc("GET /api/agent/v1/ready-leaves", api.requireAgent(false, api.agentReadyLeaves))
	mux.HandleFunc("GET /api/agent/v1/runs", api.requireAgent(false, api.agentListRuns))
	mux.HandleFunc("GET /api/agent/v1/tasks/{id}", api.requireAgent(false, withID(api.agentTask)))
	mux.HandleFunc("GET /api/agent/v1/tasks/{id}/backlinks", api.requireAgent(false, withID(api.agentTaskBacklinks)))
	mux.HandleFunc("PATCH /api/agent/v1/tasks/{id}", api.requireAgent(true, withID(api.agentPatchTask)))
	mux.HandleFunc("POST /api/agent/v1/plans", api.requireAgent(true, api.agentCreatePlan))
	mux.HandleFunc("POST /api/agent/v1/tasks/{id}/claim", api.requireAgent(true, withID(api.agentClaimTask)))
	mux.HandleFunc("POST /api/agent/v1/tasks/{id}/heartbeat", api.requireAgent(true, withID(api.agentHeartbeatTask)))
	mux.HandleFunc("POST /api/agent/v1/tasks/{id}/runs/{runId}/release", api.requireAgent(true, withID(api.agentReleaseLease)))
	mux.HandleFunc("POST /api/agent/v1/tasks/{id}/submit-review", api.requireAgent(true, withID(api.agentSubmitForReview)))
	mux.HandleFunc("POST /api/agent/v1/tasks/{id}/discovered", api.requireAgent(true, withID(api.agentReportDiscovered)))
	mux.HandleFunc("POST /api/agent/v1/tasks/{id}/focus", api.requireAgent(true, withID(api.agentLogFocus)))
	mux.HandleFunc("POST /api/agent/v1/batch-mutate", api.requireAgent(true, api.agentBatchMutate))
	mux.HandleFunc("GET /api/agent/v1/tasks/{id}/images", api.requireAgentScope(false, true, withID(api.agentGetTaskImages)))
	mux.HandleFunc("POST /api/agent/v1/tasks/{id}/images", api.requireAgentScope(true, true, withID(api.agentAttachTaskImage)))
	mux.HandleFunc("GET /api/agent/v1/revisions", session.resource(api.updates.stream))
	mux.HandleFunc("GET /api/export", session.resource(api.export))
	mux.HandleFunc("GET /api/v1/export/markdown", session.resource(api.exportMarkdown))
	mux.HandleFunc("GET /api/v1/export/xmind", session.resource(api.exportXMind))
	mux.HandleFunc("GET /api/v1/export/opml", session.resource(api.exportOPML))
	mux.HandleFunc("GET /api/v1/export/mermaid", session.resource(api.exportMermaid))
	mux.HandleFunc("GET /api/backup/{token}", session.resource(api.downloadBackup))
	mux.HandleFunc("GET /api/tasks/{id}/images/{image}", session.resource(withID(api.taskImage)))

	app := http.NewServeMux()
	app.HandleFunc("GET /api/workspace", api.workspace)
	app.HandleFunc("GET /api/v1/projects/{id}/snapshot", withID(api.projectSnapshot))
	app.HandleFunc("GET /api/agent/v1/connection", api.agentConnection(connection))
	app.HandleFunc("GET /api/agent/v1/client-config", api.agentClientConfig(connection))
	app.HandleFunc("PUT /api/agent/v1/access", api.setAgentAccess)
	app.HandleFunc("POST /api/agent/v1/access/rotate", api.rotateAgentAccess)
	app.HandleFunc("POST /api/agent/v1/access/revoke", api.revokeAgentAccess)
	app.HandleFunc("DELETE /api/agent/v1/access", api.revokeAgentAccess)
	app.HandleFunc("POST /api/v1/import/markdown", api.importMarkdown)
	app.HandleFunc("POST /api/v1/import/xmind", api.importXMind)
	app.HandleFunc("POST /api/v1/import/opml", api.importOPML)
	app.HandleFunc("POST /api/v1/import/mermaid", api.importMermaid)
	app.HandleFunc("GET /api/v1/sync/status", api.syncStatus)
	app.HandleFunc("PUT /api/v1/sync/config", api.putSyncConfig)
	app.HandleFunc("DELETE /api/v1/sync/config", api.deleteSyncConfig)
	app.HandleFunc("POST /api/v1/sync/now", api.syncNow)
	app.HandleFunc("POST /api/v1/sync/jsonl/export", api.exportSyncJSONL)
	app.HandleFunc("POST /api/v1/sync/jsonl/import", api.importSyncJSONL)
	app.HandleFunc("POST /api/v1/capture", api.quickCapture)
	app.HandleFunc("GET /api/v1/runs/active", api.activeRuns)
	app.HandleFunc("GET /api/v1/tasks/{id}/runs", withID(api.taskRuns))
	app.HandleFunc("POST /api/v1/tasks/{id}/runs/{runId}/release", withID(api.releaseTaskRun))
	app.HandleFunc("POST /api/v1/tasks/{id}/review", withID(api.reviewTask))
	app.HandleFunc("GET /api/v1/tasks/{id}/backlinks", withID(api.taskBacklinks))
	app.HandleFunc("POST /api/v1/tasks/{id}/focus", withID(api.logTaskFocus))
	app.HandleFunc("GET /api/v1/system/version", api.systemVersion)
	app.HandleFunc("POST /api/plans", api.createPlan)
	app.HandleFunc("POST /api/backup", api.prepareBackup)
	app.HandleFunc("POST /api/backup/import", api.importBackup)
	app.HandleFunc("POST /api/backup/import/{id}", api.importBackup)
	app.HandleFunc("GET /api/backup/import/{id}", api.backupImportReceipt)
	app.HandleFunc("POST /api/v1/backups/snapshot", api.createLocalSnapshot)
	app.HandleFunc("GET /api/v1/backups/snapshots", api.listLocalSnapshots)
	app.HandleFunc("POST /api/projects", save(0, api.project))
	app.HandleFunc("PUT /api/projects/{id}", withID(api.project))
	app.HandleFunc("PATCH /api/v1/projects/{id}", withID(api.patchProject))
	app.HandleFunc("POST /api/v1/projects/{id}/archive", withID(api.toggleProjectArchive))
	app.HandleFunc("DELETE /api/projects/{id}", withID(api.deleteProject))
	app.HandleFunc("PATCH /api/projects/order", api.reorderProjects)
	app.HandleFunc("POST /api/projects/{id}/trash", withID(api.archiveProject))
	app.HandleFunc("GET /api/tasks/{id}", withID(api.task))
	app.HandleFunc("GET /api/tasks/{id}/versions", withID(api.taskVersions))
	app.HandleFunc("POST /api/tasks/{id}/versions/{version}/restore", withID(api.restoreTaskVersion))
	app.HandleFunc("GET /api/trash", api.trash)
	app.HandleFunc("DELETE /api/v1/trash", api.emptyTrash)
	app.HandleFunc("GET /api/v1/search", api.search)
	app.HandleFunc("GET /api/v1/filter", api.filterTasks)
	app.HandleFunc("GET /api/v1/views", api.listSavedViews)
	app.HandleFunc("POST /api/v1/views", api.createSavedView)
	app.HandleFunc("GET /api/v1/views/today", api.todayView)
	app.HandleFunc("GET /api/v1/views/review", api.reviewView)
	app.HandleFunc("GET /api/v1/views/analytics", api.analyticsView)
	app.HandleFunc("PATCH /api/v1/views/{id}", withID(api.updateSavedView))
	app.HandleFunc("DELETE /api/v1/views/{id}", withID(api.deleteSavedView))
	app.HandleFunc("POST /api/trash/projects/{id}/restore", withID(api.restoreTrashedProject))
	app.HandleFunc("POST /api/trash/{id}/restore", withID(api.restoreTrash))
	app.HandleFunc("POST /api/tasks/{id}/images", withID(api.addTaskImage))
	app.HandleFunc("PATCH /api/tasks/{id}/images", withID(api.replayTaskImages))
	app.HandleFunc("DELETE /api/tasks/{id}/images/{image}", withID(api.deleteTaskImage))
	app.HandleFunc("POST /api/tasks", api.createTasks)
	app.HandleFunc("DELETE /api/task-creations/{id}", api.undoTaskCreation)
	app.HandleFunc("POST /api/task-creations/{id}/restore", api.redoTaskCreation)
	app.HandleFunc("GET /api/task-writes/{id}", api.taskWriteReceipt)
	app.HandleFunc("PUT /api/tasks/{id}", withID(api.editTask))
	app.HandleFunc("PATCH /api/tasks/{id}/status", withID(api.status))
	app.HandleFunc("PATCH /api/tasks/{id}/marks", withID(api.marks))
	app.HandleFunc("PATCH /api/tasks/{id}/title", withID(api.title))
	app.HandleFunc("PATCH /api/tasks/{id}/placement", withID(api.placement))
	app.HandleFunc("PATCH /api/tasks/placement", api.groupPlacement)
	app.HandleFunc("DELETE /api/tasks/{id}", withID(api.deleteTask))
	app.HandleFunc("POST /api/tasks/{id}/restore", withID(api.restoreTask))
	mux.Handle("/api/", session.require(app))
	static := http.FileServerFS(assets)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" && r.URL.Query().Get("window") == "settings" {
			r = r.Clone(r.Context())
			r.URL.Path = "/settings.html"
		}
		static.ServeHTTP(w, r)
	})

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		headers := w.Header()
		headers.Set("X-Content-Type-Options", "nosniff")
		headers.Set("Referrer-Policy", "no-referrer")
		headers.Set("Content-Security-Policy",
			"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; "+
				"connect-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
		if r.Host != host {
			writeError(w, http.StatusForbidden, "请使用应用启动时显示的本机地址。")
			return
		}
		switch {
		case strings.HasPrefix(r.URL.Path, "/api/"):
			headers.Set("Cache-Control", "no-store")
			headers.Set("Cross-Origin-Resource-Policy", "same-origin")
		case strings.HasPrefix(r.URL.Path, "/assets/"):
			headers.Set("Cache-Control", "public, max-age=31536000, immutable")
		default:
			headers.Set("Cache-Control", "no-cache")
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Header.Get("Origin") != "http://"+host {
			writeError(w, http.StatusForbidden, "只有工作台页面可以修改本地数据。")
			return
		}
		mux.ServeHTTP(w, r)
	})
	return &Handler{Handler: handler, api: api, backups: &api.backups, stopRevisions: stopRevisions}
}

type routes struct {
	store           *workspace.Store
	backups         backupFiles
	updates         workspaceUpdates
	agentGrant      agentAuthorization
	syncState       syncStateController
	cachedWorkspace atomic.Pointer[workspaceReply]
	projectCaches   projectSnapshotCache
	releaseVersion  string
	releaseBuild    string
}

type recordHandler func(http.ResponseWriter, *http.Request, int64)

func save(id int64, handler recordHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) { handler(w, r, id) }
}

func withID(handler recordHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if err != nil || id < 1 {
			writeError(w, http.StatusNotFound, workspace.ErrNotFound.Error())
			return
		}
		handler(w, r, id)
	}
}

func decode(w http.ResponseWriter, r *http.Request, value any) bool {
	return decodeWithLimit(w, r, value, int64(agentcontract.DefaultLimits().MaxHTTPJSONBytes), "提交的数据过大。", "提交的数据格式不正确。")
}

func decodeWithLimit(w http.ResponseWriter, r *http.Request, value any, limit int64, tooLargeMsg, badFormatMsg string) bool {
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, "请提交 JSON 数据。")
		return false
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(value); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, tooLargeMsg)
			return false
		}
		writeError(w, http.StatusBadRequest, badFormatMsg)
		return false
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		writeError(w, http.StatusBadRequest, "请一次提交一份 JSON 数据。")
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	encoded, err := json.Marshal(value)
	if err != nil {
		log.Printf("encode response: %v", err)
		http.Error(w, `{"error":"internal error"}`, http.StatusInternalServerError)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "application/json; charset=utf-8")
	h.Set("Content-Length", strconv.Itoa(len(encoded)+1))
	w.WriteHeader(status)
	if _, err := w.Write(append(encoded, '\n')); err != nil {
		log.Printf("send response: %v", err)
	}
}

func errorCodeForStatus(status int) agentcontract.ErrorCode {
	switch status {
	case http.StatusBadRequest, http.StatusUnprocessableEntity:
		return agentcontract.ErrInvalidInput
	case http.StatusUnauthorized:
		return agentcontract.ErrUnauthorized
	case http.StatusForbidden:
		return agentcontract.ErrForbidden
	case http.StatusNotFound:
		return agentcontract.ErrNotFound
	case http.StatusConflict:
		return agentcontract.ErrVersionConflict
	case http.StatusRequestEntityTooLarge:
		return agentcontract.ErrPayloadTooLarge
	case http.StatusUnsupportedMediaType:
		return agentcontract.ErrUnsupportedMediaType
	case http.StatusServiceUnavailable, http.StatusBadGateway:
		return agentcontract.ErrInstanceUnavailable
	default:
		return agentcontract.ErrInternalError
	}
}

func writeAPIError(w http.ResponseWriter, code agentcontract.ErrorCode, message string, details map[string]any) {
	apiErr := agentcontract.NewAPIError(code, message, details)
	writeJSON(w, apiErr.Status, apiErr)
}

func writeNamedConflict(w http.ResponseWriter, code string, message string) {
	spec, _ := agentcontract.LookupErrorSpec(agentcontract.ErrIdempotencyConflict)
	apiErr := agentcontract.APIError{
		ErrorMessage: message,
		Code:         agentcontract.ErrorCode(code),
		Status:       http.StatusConflict,
		Retryable:    spec.Retryable,
		RecoveryHint: spec.RecoveryHint,
		Details:      map[string]any{"canonicalCode": string(agentcontract.ErrIdempotencyConflict)},
	}
	writeJSON(w, http.StatusConflict, apiErr)
}

func writeError(w http.ResponseWriter, status int, message string) {
	apiErr := agentcontract.NewAPIError(errorCodeForStatus(status), message, nil)
	apiErr.Status = status
	if status == http.StatusBadRequest {
		apiErr.RecoveryHint = "Send valid JSON matching the endpoint schema and retry."
	}
	writeJSON(w, status, apiErr)
}

func result(w http.ResponseWriter, status int, value any, err error) {
	var invalid workspace.InvalidInput
	switch {
	case err == nil:
		writeJSON(w, status, value)
	case errors.As(err, &invalid):
		writeAPIError(w, agentcontract.ErrInvalidInput, invalid.Error(), nil)
	case errors.Is(err, workspace.ErrCreationConflict):
		writeNamedConflict(w, "creation_conflict", err.Error())
	case errors.Is(err, workspace.ErrBackupImportConflict):
		writeNamedConflict(w, "backup_import_conflict", err.Error())
	case errors.Is(err, workspace.ErrLeaseConflict):
		writeAPIError(w, agentcontract.ErrLeaseConflict, err.Error(), nil)
	case errors.Is(err, workspace.ErrLeaseOwnershipMismatch):
		writeAPIError(w, agentcontract.ErrLeaseOwnershipMismatch, err.Error(), nil)
	case errors.Is(err, workspace.ErrInvalidRunState):
		writeAPIError(w, agentcontract.ErrInvalidRunState, err.Error(), nil)
	case errors.Is(err, workspace.ErrConflict), errors.Is(err, workspace.ErrTaskWriteConflict):
		writeAPIError(w, agentcontract.ErrVersionConflict, err.Error(), nil)
	case errors.Is(err, workspace.ErrNotFound):
		writeAPIError(w, agentcontract.ErrNotFound, err.Error(), nil)
	default:
		log.Printf("workspace operation: %v", err)
		writeAPIError(w, agentcontract.ErrInternalError, "本地数据读写失败，请重试。", nil)
	}
}

func (a *routes) export(w http.ResponseWriter, r *http.Request) {
	data, err := a.store.Snapshot(r.Context(), true)
	if err == nil {
		w.Header().Set("Content-Disposition", `attachment; filename="weave-`+time.Now().Format("2006-01-02")+`.json"`)
	}
	result(w, http.StatusOK, data, err)
}

func (a *routes) project(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.ProjectInput
	if decode(w, r, &input) {
		change, err := a.store.SaveProject(r.Context(), id, input)
		status := http.StatusOK
		if id == 0 {
			status = http.StatusCreated
		}
		result(w, status, change, err)
	}
}

type deletion struct {
	Version int `json:"version"`
}

func (a *routes) deleteProject(w http.ResponseWriter, r *http.Request, id int64) {
	var input deletion
	if decode(w, r, &input) {
		change, err := a.store.DeleteProject(r.Context(), id, input.Version)
		if err == nil {
			a.agentGrant.revokeProject(id)
		}
		result(w, http.StatusOK, change, err)
	}
}

func (a *routes) task(w http.ResponseWriter, r *http.Request, id int64) {
	task, err := a.store.Task(r.Context(), id)
	result(w, http.StatusOK, task, err)
}

func (a *routes) createTasks(w http.ResponseWriter, r *http.Request) {
	var input workspace.TaskBatch
	if decode(w, r, &input) {
		change, err := a.store.CreateTasks(r.Context(), input)
		status := http.StatusCreated
		if change.Replayed {
			status = http.StatusOK
		}
		result(w, status, change, err)
	}
}

type creationHistory struct {
	Tasks []workspace.TopicVersion `json:"tasks"`
}

func (a *routes) undoTaskCreation(w http.ResponseWriter, r *http.Request) {
	var input creationHistory
	if decode(w, r, &input) {
		change, err := a.store.UndoTaskCreation(r.Context(), r.PathValue("id"), input.Tasks)
		result(w, http.StatusOK, change, err)
	}
}

func (a *routes) redoTaskCreation(w http.ResponseWriter, r *http.Request) {
	var input creationHistory
	if decode(w, r, &input) {
		change, err := a.store.RedoTaskCreation(r.Context(), r.PathValue("id"), input.Tasks)
		result(w, http.StatusOK, change, err)
	}
}

func (a *routes) editTask(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.TaskEdit
	if decode(w, r, &input) {
		change, err := a.store.EditTask(r.Context(), id, input)
		result(w, http.StatusOK, change, err)
	}
}

func (a *routes) taskWriteReceipt(w http.ResponseWriter, r *http.Request) {
	change, found, err := a.store.TaskWriteReceipt(r.Context(), r.PathValue("id"))
	if err == nil && !found {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	result(w, http.StatusOK, change, err)
}

func (a *routes) status(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.StatusEdit
	if decode(w, r, &input) {
		change, err := a.store.SetStatus(r.Context(), id, input)
		result(w, http.StatusOK, change, err)
	}
}

func (a *routes) marks(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.MarksEdit
	if decode(w, r, &input) {
		change, err := a.store.SetMarks(r.Context(), id, input)
		result(w, http.StatusOK, change, err)
	}
}

func (a *routes) deleteTask(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.TaskArchiveRequest
	if decode(w, r, &input) {
		change, err := a.store.DeleteTask(r.Context(), id, input)
		result(w, http.StatusOK, change, err)
	}
}

func (a *routes) restoreTask(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.TaskArchiveRequest
	if decode(w, r, &input) {
		change, err := a.store.RestoreTask(r.Context(), id, input)
		result(w, http.StatusOK, change, err)
	}
}

func (a *routes) title(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.TitleEdit
	if decode(w, r, &input) {
		change, err := a.store.RenameTopic(r.Context(), id, input)
		result(w, http.StatusOK, change, err)
	}
}

func (a *routes) placement(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.TopicMove
	if decode(w, r, &input) {
		change, err := a.store.MoveTopic(r.Context(), id, input)
		result(w, http.StatusOK, change, err)
	}
}

func (a *routes) groupPlacement(w http.ResponseWriter, r *http.Request) {
	var input workspace.TopicGroupEdit
	if decode(w, r, &input) {
		change, err := a.store.MoveTopicGroups(r.Context(), input)
		result(w, http.StatusOK, change, err)
	}
}
