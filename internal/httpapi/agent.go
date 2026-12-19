package httpapi

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"net/http"
	"strconv"
	"strings"
	"sync"

	"parallel/internal/workspace"
)

type AgentConnection struct {
	Name    string   `json:"name"`
	Command string   `json:"command"`
	Args    []string `json:"args"`
}

type agentAccess struct {
	Enabled    bool   `json:"enabled"`
	ProjectID  int64  `json:"projectId,omitempty"`
	AllowWrite bool   `json:"allowWrite,omitempty"`
	Token      string `json:"token,omitempty"`
}

type agentAuthorization struct {
	mu       sync.Mutex
	access   agentAccess
	lifetime context.Context
	cancel   context.CancelFunc
}

func (g *agentAuthorization) revokeProject(id int64) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.access.ProjectID == id {
		g.clear()
	}
}

func (g *agentAuthorization) clear() {
	if g.cancel != nil {
		g.cancel()
	}
	g.access, g.lifetime, g.cancel = agentAccess{}, nil, nil
}

func (a *routes) agentConnection(connection AgentConnection) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if connection.Command == "" {
			writeError(w, http.StatusServiceUnavailable, "无法定位 Weave，请重新打开后重试。")
			return
		}
		projects, err := a.store.ListProjects(r.Context())
		a.agentGrant.mu.Lock()
		access := a.agentGrant.access
		a.agentGrant.mu.Unlock()
		result(w, http.StatusOK, struct {
			AgentConnection
			agentAccess
			Projects []workspace.Project `json:"projects"`
		}{connection, access, projects.Projects}, err)
	}
}

func (a *routes) setAgentAccess(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Enabled    *bool `json:"enabled"`
		ProjectID  int64 `json:"projectId,omitempty"`
		AllowWrite bool  `json:"allowWrite,omitempty"`
	}
	if !decode(w, r, &input) {
		return
	}
	if input.Enabled == nil {
		result(w, 0, nil, workspace.InvalidInput("请选择是否启用 MCP。"))
		return
	}
	access, err := a.agentGrant.set(r.Context(), a.store, *input.Enabled, input.ProjectID, input.AllowWrite)
	result(w, http.StatusOK, access, err)
}

func (g *agentAuthorization) set(ctx context.Context, store *workspace.Store, enabled bool, projectID int64, allowWrite bool) (agentAccess, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !enabled {
		g.clear()
		return g.access, nil
	}
	if projectID < 1 {
		return agentAccess{}, workspace.InvalidInput("请选择一个允许 Agent 访问的项目。")
	}
	if _, err := store.AgentProject(ctx, projectID); err != nil {
		return agentAccess{}, err
	}
	if g.access.Enabled && g.access.ProjectID == projectID && g.access.AllowWrite == allowWrite {
		return g.access, nil
	}
	var key [32]byte
	if _, err := rand.Read(key[:]); err != nil {
		return agentAccess{}, err
	}
	g.clear()
	g.lifetime, g.cancel = context.WithCancel(context.Background())
	g.access = agentAccess{Enabled: true, ProjectID: projectID, AllowWrite: allowWrite, Token: hex.EncodeToString(key[:])}
	return g.access, nil
}

type agentProjectKey struct{}

func agentProject(r *http.Request) int64 {
	project, _ := r.Context().Value(agentProjectKey{}).(int64)
	return project
}

func (a *routes) requireAgent(write bool, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		a.agentGrant.mu.Lock()
		access, lifetime := a.agentGrant.access, a.agentGrant.lifetime
		a.agentGrant.mu.Unlock()
		if !access.Enabled {
			writeError(w, http.StatusForbidden, "请先在 Weave 的「设置 → Agent」启用 MCP。")
			return
		}
		token, bearer := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !bearer || !matchesKey(access.Token, token) {
			writeError(w, http.StatusUnauthorized, "Agent 配置已失效，请在 Weave 中重新复制配置。")
			return
		}
		if write && !access.AllowWrite {
			writeError(w, http.StatusForbidden, "此 Agent 连接仅允许读取。")
			return
		}
		ctx, cancel := context.WithCancel(lifetime)
		defer cancel()
		stop := context.AfterFunc(r.Context(), cancel)
		defer stop()
		next(w, r.WithContext(context.WithValue(ctx, agentProjectKey{}, access.ProjectID)))
	}
}

func (a *routes) agentProjects(w http.ResponseWriter, r *http.Request) {
	project, err := a.store.AgentProject(r.Context(), agentProject(r))
	agentReply(w, r, http.StatusOK, workspace.AgentProjectList{Projects: []workspace.Project{project}}, err)
}

func (a *routes) agentTasks(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	from, afterErr := strconv.ParseInt(query.Get("afterId"), 10, 64)
	project, projectErr := strconv.ParseInt(query.Get("projectId"), 10, 64)
	limit, limitErr := strconv.Atoi(query.Get("limit"))
	if query.Get("limit") == "" {
		limit, limitErr = 60, nil
	}
	if (query.Get("afterId") != "" && afterErr != nil) ||
		(query.Get("projectId") != "" && projectErr != nil) || limitErr != nil {
		result(w, 0, nil, workspace.InvalidInput("项目、翻页位置或数量无效，每页可读取 1 到 200 项。"))
		return
	}
	page, err := a.store.AgentTasks(r.Context(), agentProject(r), workspace.TaskQuery{
		ProjectID: project, AfterID: from, Limit: limit, Text: query.Get("q"),
		Status: query.Get("status"), Priority: query.Get("priority"), Tag: query.Get("tag"),
	})
	agentReply(w, r, http.StatusOK, page, err)
}

func (a *routes) agentTask(w http.ResponseWriter, r *http.Request, id int64) {
	task, err := a.store.AgentTask(r.Context(), agentProject(r), id)
	agentReply(w, r, http.StatusOK, task, err)
}

func (a *routes) createPlan(w http.ResponseWriter, r *http.Request) {
	var input workspace.PlanInput
	if !decode(w, r, &input) {
		return
	}
	change, err := a.store.CreatePlan(r.Context(), input)
	result(w, planStatus(change), change, err)
}

func (a *routes) agentCreatePlan(w http.ResponseWriter, r *http.Request) {
	var input workspace.AgentPlanInput
	if decode(w, r, &input) {
		change, err := a.store.CreateAgentPlan(r.Context(), agentProject(r), input)
		a.agentResult(w, r, planStatus(change), change, err)
	}
}

func planStatus(change workspace.Change) int {
	if change.Replayed {
		return http.StatusOK
	}
	return http.StatusCreated
}

func (a *routes) agentPatchTask(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.TaskPatch
	if decode(w, r, &input) {
		change, err := a.store.PatchAgentTask(r.Context(), agentProject(r), id, input)
		a.agentResult(w, r, http.StatusOK, change, err)
	}
}

func (a *routes) agentResult(w http.ResponseWriter, r *http.Request, status int, change workspace.Change, err error) {
	if err != nil {
		agentReply(w, r, status, nil, err)
		return
	}
	a.updates.publish(change)
	project := agentProject(r)
	visible := workspace.AgentChange{Tasks: make([]workspace.AgentTaskRef, 0, len(change.Tasks)), Replayed: change.Replayed}
	for _, task := range change.Tasks {
		if task.ProjectID == project {
			visible.Tasks = append(visible.Tasks, workspace.AgentTaskRef{ID: task.ID, ProjectID: task.ProjectID,
				ParentID: task.ParentID, Title: task.Title, Status: task.Status, Priority: task.Priority,
				Markers: task.Markers, Tags: task.Tags, DueAt: task.DueAt, RecurrenceRule: task.RecurrenceRule, Version: task.Version})
		}
	}
	agentReply(w, r, status, visible, nil)
}

func agentReply(w http.ResponseWriter, r *http.Request, status int, value any, err error) {
	if r.Context().Err() != nil {
		writeError(w, http.StatusForbidden, "此 Agent 授权已结束。")
		return
	}
	result(w, status, value, err)
}
