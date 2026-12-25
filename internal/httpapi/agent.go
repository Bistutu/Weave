package httpapi

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"parallel/internal/agentcontract"
	"parallel/internal/runtimeinfo"
	"parallel/internal/workspace"
)

type AgentConnection struct {
	Name    string   `json:"name"`
	Command string   `json:"command"`
	Args    []string `json:"args"`
}

type agentAccess struct {
	Enabled     bool    `json:"enabled"`
	ProjectID   int64   `json:"projectId,omitempty"`
	ProjectIDs  []int64 `json:"projectIds,omitempty"`
	AllowWrite  bool    `json:"allowWrite,omitempty"`
	AllowImages bool    `json:"allowImages,omitempty"`
	Remember    bool    `json:"remember,omitempty"`
	Token       string  `json:"token,omitempty"`
	allowed     []int64
}

func (a agentAccess) allowedProjects() []int64 {
	if len(a.allowed) > 0 {
		return a.allowed
	}
	if len(a.ProjectIDs) > 0 {
		return slices.Clone(a.ProjectIDs)
	}
	if a.ProjectID > 0 {
		return []int64{a.ProjectID}
	}
	return nil
}

type agentAuthorization struct {
	mu         sync.Mutex
	runtimeDir string
	access     agentAccess
	lifetime   context.Context
	cancel     context.CancelFunc
}

func (g *agentAuthorization) init(store *workspace.Store) {
	if store == nil {
		return
	}
	g.runtimeDir = runtimeinfo.RuntimeDirForDB(store.DBPath())
	if g.runtimeDir == "" {
		return
	}
	saved, found, err := runtimeinfo.ReadGrant(g.runtimeDir)
	if err != nil {
		log.Printf("load persisted agent grant: %v", err)
		return
	}
	if !found || !saved.Enabled || len(saved.Token) != tokenLength {
		return
	}
	if _, err := hex.DecodeString(saved.Token); err != nil {
		return
	}
	ids := saved.ProjectIDs
	if len(ids) == 0 && saved.ProjectID > 0 {
		ids = []int64{saved.ProjectID}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	validIDs, err := store.FilterExistingProjects(ctx, ids)
	if err != nil || len(validIDs) == 0 {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	g.lifetime, g.cancel = context.WithCancel(context.Background())
	immutableIDs := slices.Clone(validIDs)
	g.access = agentAccess{
		Enabled:     true,
		ProjectID:   immutableIDs[0],
		ProjectIDs:  immutableIDs,
		AllowWrite:  saved.AllowWrite,
		AllowImages: saved.AllowImages,
		Remember:    true,
		Token:       saved.Token,
		allowed:     immutableIDs,
	}
}

func (g *agentAuthorization) persistLocked() error {
	if g.runtimeDir == "" {
		return nil
	}
	if !g.access.Enabled || !g.access.Remember {
		return runtimeinfo.RemoveGrant(g.runtimeDir)
	}
	_, err := runtimeinfo.WriteGrant(g.runtimeDir, runtimeinfo.PersistedGrant{
		Enabled:     true,
		ProjectID:   g.access.ProjectID,
		ProjectIDs:  slices.Clone(g.access.ProjectIDs),
		AllowWrite:  g.access.AllowWrite,
		AllowImages: g.access.AllowImages,
		Token:       g.access.Token,
		UpdatedAt:   time.Now().UTC().Format(time.RFC3339),
	})
	return err
}

func (g *agentAuthorization) revokeProject(id int64) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !g.access.Enabled {
		return
	}
	ids := g.access.allowedProjects()
	filtered := make([]int64, 0, len(ids))
	removed := false
	for _, pid := range ids {
		if pid == id {
			removed = true
			continue
		}
		filtered = append(filtered, pid)
	}
	if !removed {
		return
	}
	if len(filtered) == 0 {
		g.clear()
		_ = g.persistLocked()
		return
	}
	immutableIDs := slices.Clone(filtered)
	g.access.ProjectID = immutableIDs[0]
	g.access.ProjectIDs = immutableIDs
	g.access.allowed = immutableIDs
	_ = g.persistLocked()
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
		Enabled     *bool   `json:"enabled"`
		ProjectID   int64   `json:"projectId,omitempty"`
		ProjectIDs  []int64 `json:"projectIds,omitempty"`
		AllowWrite  bool    `json:"allowWrite,omitempty"`
		AllowImages bool    `json:"allowImages,omitempty"`
		Remember    bool    `json:"remember,omitempty"`
	}
	if !decode(w, r, &input) {
		return
	}
	if input.Enabled == nil {
		result(w, 0, nil, workspace.InvalidInput("请选择是否启用 MCP。"))
		return
	}
	access, err := a.agentGrant.set(r.Context(), a.store, *input.Enabled, input.ProjectID, input.ProjectIDs, input.AllowWrite, input.AllowImages, input.Remember)
	result(w, http.StatusOK, access, err)
}

func (a *routes) rotateAgentAccess(w http.ResponseWriter, r *http.Request) {
	access, err := a.agentGrant.rotate()
	result(w, http.StatusOK, access, err)
}

func (a *routes) revokeAgentAccess(w http.ResponseWriter, r *http.Request) {
	access, err := a.agentGrant.revoke()
	result(w, http.StatusOK, access, err)
}

func normalizeProjectIDs(primary int64, list []int64) ([]int64, error) {
	seen := make(map[int64]bool, len(list)+1)
	out := make([]int64, 0, len(list)+1)
	if len(list) > 0 {
		for _, id := range list {
			if id < 1 {
				return nil, workspace.InvalidInput("项目编号无效。")
			}
			if !seen[id] {
				seen[id] = true
				out = append(out, id)
			}
		}
	}
	if primary > 0 && !seen[primary] {
		out = append([]int64{primary}, out...)
	}
	if len(out) == 0 {
		return nil, workspace.InvalidInput("请选择一个允许 Agent 访问的项目。")
	}
	return out, nil
}

func newAgentToken() (string, error) {
	var key [32]byte
	if _, err := rand.Read(key[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(key[:]), nil
}

func (g *agentAuthorization) set(ctx context.Context, store *workspace.Store, enabled bool, projectID int64, projectIDs []int64, allowWrite, allowImages, remember bool) (agentAccess, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !enabled {
		g.clear()
		if err := g.persistLocked(); err != nil {
			return agentAccess{}, err
		}
		return g.access, nil
	}
	ids, err := normalizeProjectIDs(projectID, projectIDs)
	if err != nil {
		return agentAccess{}, err
	}
	validIDs, err := store.FilterExistingProjects(ctx, ids)
	if err != nil {
		return agentAccess{}, err
	}
	if len(validIDs) != len(ids) {
		return agentAccess{}, workspace.ErrNotFound
	}
	if remember && g.runtimeDir == "" {
		return agentAccess{}, workspace.InvalidInput("内存工作区无法持久化保存 MCP 授权。")
	}
	if g.access.Enabled && slices.Equal(g.access.allowedProjects(), ids) &&
		g.access.AllowWrite == allowWrite && g.access.AllowImages == allowImages && g.access.Remember == remember {
		return g.access, nil
	}
	token, err := newAgentToken()
	if err != nil {
		return agentAccess{}, err
	}
	g.clear()
	g.lifetime, g.cancel = context.WithCancel(context.Background())
	immutableIDs := slices.Clone(ids)
	g.access = agentAccess{
		Enabled:     true,
		ProjectID:   immutableIDs[0],
		ProjectIDs:  immutableIDs,
		AllowWrite:  allowWrite,
		AllowImages: allowImages,
		Remember:    remember,
		Token:       token,
		allowed:     immutableIDs,
	}
	if err := g.persistLocked(); err != nil {
		g.clear()
		return agentAccess{}, err
	}
	return g.access, nil
}

func (g *agentAuthorization) rotate() (agentAccess, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !g.access.Enabled {
		return agentAccess{}, workspace.InvalidInput("请先启用 MCP 授权后再轮换令牌。")
	}
	token, err := newAgentToken()
	if err != nil {
		return agentAccess{}, err
	}
	prev := g.access
	g.clear()
	g.lifetime, g.cancel = context.WithCancel(context.Background())
	prev.Token = token
	g.access = prev
	if err := g.persistLocked(); err != nil {
		return agentAccess{}, err
	}
	return g.access, nil
}

func (g *agentAuthorization) revoke() (agentAccess, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.clear()
	if err := g.persistLocked(); err != nil {
		return agentAccess{}, err
	}
	return g.access, nil
}

type agentClientConfigResponse struct {
	Client   string            `json:"client"`
	Format   string            `json:"format"`
	Filename string            `json:"filename"`
	Snippet  string            `json:"snippet"`
	Command  string            `json:"command"`
	Args     []string          `json:"args"`
	Env      map[string]string `json:"env"`
	Enabled  bool              `json:"enabled"`
	Remember bool              `json:"remember,omitempty"`
}

func (a *routes) agentClientConfig(connection AgentConnection) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		rawClient := strings.TrimSpace(r.URL.Query().Get("client"))
		if rawClient == "" {
			rawClient = "claude"
		}
		spec, ok := agentcontract.LookupClient(rawClient)
		if !ok {
			clients := agentcontract.Clients()
			ids := make([]string, len(clients))
			for i, c := range clients {
				ids[i] = c.ID
			}
			result(w, 0, nil, workspace.InvalidInput("仅支持生成以下客户端的 MCP 配置："+strings.Join(ids, "、")+"。"))
			return
		}
		command := connection.Command
		if command == "" {
			command = "weave"
		}
		serverName := connection.Name
		if serverName == "" || serverName == "parallel" {
			serverName = agentcontract.ServerName
		}
		a.agentGrant.mu.Lock()
		access := a.agentGrant.access
		a.agentGrant.mu.Unlock()

		// Prefer dynamic runtime.json port discovery (omitting hardcoded -port) so
		// Windows/Linux restarts reconnect automatically.
		args := []string{"agent"}
		switch connection.Name {
		case "weave-preview":
			args = append(args, "-preview")
		case "parallel-demo":
			args = append(args, "-demo")
		}
		if access.Enabled && !access.AllowWrite {
			args = append(args, "-read-only")
		}
		if access.Enabled && access.AllowImages {
			args = append(args, "-allow-images")
		}
		tokenValue := access.Token
		if tokenValue == "" {
			tokenValue = "<ENABLE_MCP_IN_WEAVE_SETTINGS>"
		}
		env := map[string]string{
			"WEAVE_AGENT_TOKEN": tokenValue,
		}

		resp := agentClientConfigResponse{
			Client:   spec.ID,
			Format:   spec.Format,
			Filename: spec.DefaultFilename,
			Command:  command,
			Args:     args,
			Env:      env,
			Enabled:  access.Enabled,
			Remember: access.Remember,
		}
		if spec.Format == "toml" {
			quotedArgs := make([]string, len(args))
			for i, arg := range args {
				quotedArgs[i] = strconv.Quote(arg)
			}
			resp.Snippet = fmt.Sprintf(
				"[%s.%s]\ncommand = %s\nargs = [%s]\n\n[%s.%s.env]\nWEAVE_AGENT_TOKEN = %s\n",
				spec.RootKey,
				serverName,
				strconv.Quote(command),
				strings.Join(quotedArgs, ", "),
				spec.RootKey,
				serverName,
				strconv.Quote(tokenValue),
			)
		} else {
			entry := map[string]any{
				"command": command,
				"args":    args,
				"env":     env,
			}
			if spec.ID == "vscode" {
				entry["type"] = "stdio"
			}
			encoded, _ := json.MarshalIndent(map[string]any{
				spec.RootKey: map[string]any{
					serverName: entry,
				},
			}, "", "  ")
			resp.Snippet = string(encoded)
		}
		writeJSON(w, http.StatusOK, resp)
	}
}

type agentGrantContextKey struct{}

type agentRequestGrant struct {
	primaryProject int64
	projectIDs     []int64
	allowWrite     bool
	allowImages    bool
}

func agentGrantFromRequest(r *http.Request) agentRequestGrant {
	grant, _ := r.Context().Value(agentGrantContextKey{}).(agentRequestGrant)
	return grant
}

func agentProject(r *http.Request) int64 {
	return agentGrantFromRequest(r).primaryProject
}

func agentAllowedProjects(r *http.Request) []int64 {
	return agentGrantFromRequest(r).projectIDs
}

func (a *routes) requireAgent(write bool, next http.HandlerFunc) http.HandlerFunc {
	return a.requireAgentScope(write, false, next)
}

func (a *routes) requireAgentScope(write, requireImages bool, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		a.agentGrant.mu.Lock()
		access, lifetime := a.agentGrant.access, a.agentGrant.lifetime
		a.agentGrant.mu.Unlock()
		if !access.Enabled {
			writeAPIError(w, agentcontract.ErrScopeDisabled, "请先在 Weave 的「设置 → Agent」启用 MCP。", nil)
			return
		}
		token, bearer := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !bearer || !matchesKey(access.Token, token) {
			writeAPIError(w, agentcontract.ErrUnauthorized, "Agent 配置已失效，请在 Weave 中重新复制配置。", nil)
			return
		}
		if write && !access.AllowWrite {
			writeAPIError(w, agentcontract.ErrScopeDisabled, "此 Agent 连接仅允许读取。", nil)
			return
		}
		if requireImages && !access.AllowImages {
			writeAPIError(w, agentcontract.ErrScopeDisabled, "此 Agent 连接未启用图片读写权限。", nil)
			return
		}
		ctx, cancel := context.WithCancel(lifetime)
		defer cancel()
		stop := context.AfterFunc(r.Context(), cancel)
		defer stop()
		grant := agentRequestGrant{
			primaryProject: access.ProjectID,
			projectIDs:     access.allowedProjects(),
			allowWrite:     access.AllowWrite,
			allowImages:    access.AllowImages,
		}
		next(w, r.WithContext(context.WithValue(ctx, agentGrantContextKey{}, grant)))
	}
}

type AgentCapabilities struct {
	ProtocolVersion     string               `json:"protocolVersion"`
	AllowWrite          bool                 `json:"allowWrite"`
	AllowImages         bool                 `json:"allowImages"`
	ProjectIDs          []int64              `json:"projectIds"`
	StandardVersion     string               `json:"standardVersion"`
	MCPProtocolVersions []string             `json:"mcpProtocolVersions"`
	SchemaVersion       int                  `json:"schemaVersion"`
	AppVersion          string               `json:"appVersion"`
	Build               int                  `json:"build"`
	FTS5                bool                 `json:"fts5"`
	ActiveScopes        []string             `json:"activeScopes"`
	Limits              agentcontract.Limits `json:"limits"`
	Enums               agentcontract.Enums  `json:"enums"`
}

func (a *routes) agentCapabilities(w http.ResponseWriter, r *http.Request) {
	grant := agentGrantFromRequest(r)
	fts5 := false
	if a.store != nil {
		fts5 = a.store.FTS5Enabled()
	}
	buildNum, _ := strconv.Atoi(strings.TrimSpace(a.releaseBuild))
	manifest := agentcontract.BuildManifest(a.releaseVersion, buildNum, fts5)
	scopes := []string{agentcontract.ScopeRead}
	if grant.allowWrite {
		scopes = append(scopes, agentcontract.ScopeWrite)
	}
	if grant.allowImages {
		scopes = append(scopes, agentcontract.ScopeMedia)
	}
	agentReply(w, r, http.StatusOK, AgentCapabilities{
		ProtocolVersion:     runtimeinfo.ProtocolVersion,
		AllowWrite:          grant.allowWrite,
		AllowImages:         grant.allowImages,
		ProjectIDs:          grant.projectIDs,
		StandardVersion:     manifest.StandardVersion,
		MCPProtocolVersions: manifest.MCPProtocolVersions,
		SchemaVersion:       workspace.SchemaVersion(),
		AppVersion:          manifest.AppVersion,
		Build:               manifest.Build,
		FTS5:                manifest.FTS5,
		ActiveScopes:        scopes,
		Limits:              manifest.Limits,
		Enums:               manifest.Enums,
	}, nil)
}

func (a *routes) agentProjects(w http.ResponseWriter, r *http.Request) {
	projects, err := a.store.AgentProjects(r.Context(), agentAllowedProjects(r))
	agentReply(w, r, http.StatusOK, projects, err)
}

func parseOptionalBoolQuery(raw string) (*bool, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	v, err := strconv.ParseBool(trimmed)
	if err != nil {
		return nil, workspace.InvalidInput("布尔筛选参数无效（仅支持 true 或 false）。")
	}
	return &v, nil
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
		agentReply(w, r, 0, nil, workspace.InvalidInput("项目、翻页位置或数量无效，每页可读取 1 到 200 项。"))
		return
	}
	blocked, err := parseOptionalBoolQuery(query.Get("blocked"))
	if err != nil {
		agentReply(w, r, 0, nil, err)
		return
	}
	ready, err := parseOptionalBoolQuery(query.Get("ready"))
	if err != nil {
		agentReply(w, r, 0, nil, err)
		return
	}
	leaf, err := parseOptionalBoolQuery(query.Get("leaf"))
	if err != nil {
		agentReply(w, r, 0, nil, err)
		return
	}
	page, err := a.store.AgentSearchTasks(r.Context(), agentAllowedProjects(r), workspace.AgentSearchQuery{
		ProjectID: project,
		AfterID:   from,
		Limit:     limit,
		Query:     query.Get("q"),
		Status:    query.Get("status"),
		Priority:  query.Get("priority"),
		Tag:       query.Get("tag"),
		Blocked:   blocked,
		Ready:     ready,
		Leaf:      leaf,
	})
	agentReply(w, r, http.StatusOK, page, err)
}

func (a *routes) agentReadyLeaves(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	var projectID int64
	if raw := strings.TrimSpace(query.Get("projectId")); raw != "" {
		var err error
		projectID, err = strconv.ParseInt(raw, 10, 64)
		if err != nil || projectID < 0 {
			agentReply(w, r, 0, nil, workspace.InvalidInput("项目编号无效。"))
			return
		}
	}
	limit := 20
	if raw := strings.TrimSpace(query.Get("limit")); raw != "" {
		var err error
		limit, err = strconv.Atoi(raw)
		if err != nil {
			agentReply(w, r, 0, nil, workspace.InvalidInput("就绪任务查询数量须在 1 到 100 之间。"))
			return
		}
	}
	res, err := a.store.ReadyLeaves(r.Context(), agentAllowedProjects(r), projectID, limit, time.Now().UTC())
	agentReply(w, r, http.StatusOK, res, err)
}

func (a *routes) agentTask(w http.ResponseWriter, r *http.Request, id int64) {
	task, err := a.store.AgentTaskInProjects(r.Context(), agentAllowedProjects(r), id)
	agentReply(w, r, http.StatusOK, task, err)
}

func (a *routes) createPlan(w http.ResponseWriter, r *http.Request) {
	var input workspace.PlanInput
	if !decode(w, r, &input) {
		return
	}
	change, err := a.store.CreatePlan(r.Context(), input)
	if err == nil {
		a.updates.publish(change)
	}
	result(w, planStatus(change), change, err)
}

func (a *routes) agentCreatePlan(w http.ResponseWriter, r *http.Request) {
	var input workspace.AgentPlanInput
	if !decode(w, r, &input) {
		return
	}
	allowed := agentAllowedProjects(r)
	targetProject := input.ProjectID
	if targetProject == 0 {
		targetProject = agentProject(r)
	}
	if !slices.Contains(allowed, targetProject) {
		agentReply(w, r, 0, nil, workspace.ErrNotFound)
		return
	}
	change, err := a.store.CreateAgentPlan(r.Context(), targetProject, input)
	a.agentResult(w, r, planStatus(change), change, err)
}

func planStatus(change workspace.Change) int {
	if change.Replayed {
		return http.StatusOK
	}
	return http.StatusCreated
}

func (a *routes) agentPatchTask(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.TaskPatch
	if !decode(w, r, &input) {
		return
	}
	change, err := a.store.PatchAgentTaskInProjects(r.Context(), agentAllowedProjects(r), id, input)
	a.agentResult(w, r, http.StatusOK, change, err)
}

func (a *routes) agentClaimTask(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.ClaimTaskInput
	if !decode(w, r, &input) {
		return
	}
	input.TaskID = id
	res, err := a.store.ClaimTask(r.Context(), agentAllowedProjects(r), input)
	if err != nil {
		agentReply(w, r, 0, nil, err)
		return
	}
	a.updates.publish(res.Change)
	agentReply(w, r, http.StatusOK, struct {
		Task     workspace.Task    `json:"task"`
		Run      workspace.TaskRun `json:"run"`
		Replayed bool              `json:"replayed,omitempty"`
	}{Task: res.Task, Run: res.Run, Replayed: res.Replayed}, nil)
}

func (a *routes) agentHeartbeatTask(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.HeartbeatTaskInput
	if !decode(w, r, &input) {
		return
	}
	input.TaskID = id
	res, err := a.store.HeartbeatTask(r.Context(), agentAllowedProjects(r), input)
	agentReply(w, r, http.StatusOK, res, err)
}

func (a *routes) agentSubmitForReview(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.SubmitReviewInput
	if !decode(w, r, &input) {
		return
	}
	input.TaskID = id
	res, err := a.store.SubmitTaskForReview(r.Context(), agentAllowedProjects(r), input)
	if err != nil {
		agentReply(w, r, 0, nil, err)
		return
	}
	a.updates.publish(res.Change)
	agentReply(w, r, http.StatusOK, struct {
		Task     workspace.Task    `json:"task"`
		Run      workspace.TaskRun `json:"run"`
		Replayed bool              `json:"replayed,omitempty"`
	}{Task: res.Task, Run: res.Run, Replayed: res.Replayed}, nil)
}

func (a *routes) agentReportDiscovered(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.ReportDiscoveredInput
	if !decode(w, r, &input) {
		return
	}
	input.SourceTaskID = id
	res, err := a.store.ReportDiscoveredTask(r.Context(), agentAllowedProjects(r), input)
	if err != nil {
		agentReply(w, r, 0, nil, err)
		return
	}
	a.updates.publish(res.Change)
	status := http.StatusCreated
	if res.Replayed {
		status = http.StatusOK
	}
	agentReply(w, r, status, struct {
		Task         workspace.Task             `json:"task"`
		SourceTaskID int64                      `json:"sourceTaskId"`
		BlocksSource bool                       `json:"blocksSource"`
		Edges        []workspace.DependencyEdge `json:"edges"`
		Replayed     bool                       `json:"replayed,omitempty"`
	}{
		Task: res.Task, SourceTaskID: res.SourceTaskID, BlocksSource: res.BlocksSource,
		Edges: res.Edges, Replayed: res.Replayed,
	}, nil)
}

func (a *routes) agentBatchMutate(w http.ResponseWriter, r *http.Request) {
	var input workspace.AgentBatchMutateInput
	if !decode(w, r, &input) {
		return
	}
	res, err := a.store.AgentBatchMutate(r.Context(), agentAllowedProjects(r), input)
	if err != nil {
		agentReply(w, r, 0, nil, err)
		return
	}
	a.updates.publish(res.Change)
	agentReply(w, r, http.StatusOK, struct {
		CreatedTasks []workspace.AgentTaskRef `json:"createdTasks,omitempty"`
		UpdatedTasks []workspace.AgentTaskRef `json:"updatedTasks,omitempty"`
		TrashedIDs   []int64                  `json:"trashedIds,omitempty"`
		Replayed     bool                     `json:"replayed,omitempty"`
	}{
		CreatedTasks: res.CreatedTasks,
		UpdatedTasks: res.UpdatedTasks,
		TrashedIDs:   res.TrashedIDs,
		Replayed:     res.Replayed,
	}, nil)
}

func (a *routes) agentListRuns(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	var projectID int64
	if raw := strings.TrimSpace(query.Get("projectId")); raw != "" {
		var err error
		projectID, err = strconv.ParseInt(raw, 10, 64)
		if err != nil || projectID < 0 {
			agentReply(w, r, 0, nil, workspace.InvalidInput("项目编号无效。"))
			return
		}
	}
	limit := 0
	if raw := strings.TrimSpace(query.Get("limit")); raw != "" {
		var err error
		limit, err = strconv.Atoi(raw)
		if err != nil || limit < 1 {
			agentReply(w, r, 0, nil, workspace.InvalidInput("运行记录查询数量须在 1 到 200 之间。"))
			return
		}
	}
	res, err := a.store.AgentListRuns(r.Context(), agentAllowedProjects(r), projectID, query.Get("status"), limit)
	agentReply(w, r, http.StatusOK, res, err)
}

func (a *routes) agentReleaseLease(w http.ResponseWriter, r *http.Request, id int64) {
	runID, err := strconv.ParseInt(r.PathValue("runId"), 10, 64)
	if err != nil || runID < 1 {
		agentReply(w, r, 0, nil, workspace.ErrNotFound)
		return
	}
	var input struct {
		SessionID string `json:"sessionId,omitempty"`
		Reason    string `json:"reason,omitempty"`
		RequestID string `json:"requestId,omitempty"`
	}
	if r.ContentLength != 0 || strings.TrimSpace(r.Header.Get("Content-Type")) != "" {
		if !decode(w, r, &input) {
			return
		}
	}
	res, err := a.store.AgentReleaseLease(r.Context(), agentAllowedProjects(r), workspace.AgentReleaseLeaseInput{
		TaskID:    id,
		RunID:     runID,
		SessionID: input.SessionID,
		Reason:    input.Reason,
		RequestID: input.RequestID,
	})
	if err != nil {
		agentReply(w, r, 0, nil, err)
		return
	}
	a.updates.publish(res.Change)
	agentReply(w, r, http.StatusOK, struct {
		Task     workspace.Task    `json:"task"`
		Run      workspace.TaskRun `json:"run"`
		Replayed bool              `json:"replayed,omitempty"`
	}{Task: res.Task, Run: res.Run, Replayed: res.Replayed}, nil)
}

func (a *routes) agentTaskBacklinks(w http.ResponseWriter, r *http.Request, id int64) {
	res, err := a.store.AgentTaskBacklinks(r.Context(), agentAllowedProjects(r), id)
	agentReply(w, r, http.StatusOK, res, err)
}

func (a *routes) agentLogFocus(w http.ResponseWriter, r *http.Request, id int64) {
	var input struct {
		Seconds   int64  `json:"seconds"`
		RequestID string `json:"requestId,omitempty"`
	}
	if !decode(w, r, &input) {
		return
	}
	res, err := a.store.AgentLogFocus(r.Context(), agentAllowedProjects(r), id, input.Seconds, input.RequestID)
	if err != nil {
		agentReply(w, r, 0, nil, err)
		return
	}
	a.updates.publish(res.Change)
	agentReply(w, r, http.StatusOK, struct {
		Task         workspace.Task `json:"task"`
		FocusSeconds int64          `json:"focusSeconds"`
		Replayed     bool           `json:"replayed,omitempty"`
	}{Task: res.Task, FocusSeconds: res.FocusSeconds, Replayed: res.Replayed}, nil)
}

func (a *routes) agentGetTaskImages(w http.ResponseWriter, r *http.Request, id int64) {
	preview := r.URL.Query().Get("preview") != "0"
	includeData := r.URL.Query().Get("includeData") != "0"
	res, err := a.store.AgentTaskImages(r.Context(), agentAllowedProjects(r), id, preview, includeData)
	agentReply(w, r, http.StatusOK, res, err)
}

func (a *routes) agentAttachTaskImage(w http.ResponseWriter, r *http.Request, id int64) {
	var name string
	var data []byte
	rawContentType := strings.TrimSpace(r.Header.Get("Content-Type"))
	var media string
	var mediaErr error
	if rawContentType != "" {
		media, _, mediaErr = mime.ParseMediaType(rawContentType)
		if mediaErr != nil {
			writeError(w, http.StatusUnsupportedMediaType, "请提交 JSON 或图片二进制数据。")
			return
		}
	}
	if media == "application/json" {
		var input struct {
			Name       string `json:"name"`
			DataBase64 string `json:"dataBase64"`
		}
		// Allow up to ~14 MiB JSON body for 10 MiB base64 image.
		if !decodeWithLimit(w, r, &input, 15*1024*1024, "每张图片不能超过 10 MB。", "提交的图片 JSON 格式不正确。") {
			return
		}
		decoded, err := base64.StdEncoding.DecodeString(strings.TrimSpace(input.DataBase64))
		if err != nil {
			agentReply(w, r, 0, nil, workspace.InvalidInput("图片 base64 编码无效。"))
			return
		}
		name = input.Name
		data = decoded
	} else {
		var err error
		data, err = io.ReadAll(http.MaxBytesReader(w, r.Body, workspace.MaxImageBytes))
		if err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				writeError(w, http.StatusRequestEntityTooLarge, "每张图片不能超过 10 MB。")
			} else {
				writeError(w, http.StatusBadRequest, "图片上传未完成，请重试。")
			}
			return
		}
		name = r.URL.Query().Get("name")
	}
	res, err := a.store.AgentAttachTaskImage(r.Context(), agentAllowedProjects(r), id, name, data)
	if err != nil {
		agentReply(w, r, 0, nil, err)
		return
	}
	a.updates.publish(res.Change)
	agentReply(w, r, http.StatusCreated, struct {
		TaskID int64                    `json:"taskId"`
		Image  workspace.AgentTaskImage `json:"image"`
	}{TaskID: res.TaskID, Image: res.Image}, nil)
}

func (a *routes) agentResult(w http.ResponseWriter, r *http.Request, status int, change workspace.Change, err error) {
	if err != nil {
		agentReply(w, r, status, nil, err)
		return
	}
	a.updates.publish(change)
	allowed := agentAllowedProjects(r)
	visible := workspace.AgentChange{Tasks: make([]workspace.AgentTaskRef, 0, len(change.Tasks)), Replayed: change.Replayed}
	for _, task := range change.Tasks {
		if slices.Contains(allowed, task.ProjectID) {
			visible.Tasks = append(visible.Tasks, workspace.AgentTaskRef{ID: task.ID, ProjectID: task.ProjectID,
				ParentID: task.ParentID, Title: task.Title, Status: task.Status, Priority: task.Priority,
				Markers: task.Markers, Tags: task.Tags, DueAt: task.DueAt, RecurrenceRule: task.RecurrenceRule,
				AcceptanceTotal: task.AcceptanceTotal, AcceptanceDone: task.AcceptanceDone,
				FocusSeconds: task.FocusSeconds, Version: task.Version})
		}
	}
	agentReply(w, r, status, visible, nil)
}

func agentReply(w http.ResponseWriter, r *http.Request, status int, value any, err error) {
	if r.Context().Err() != nil {
		writeAPIError(w, agentcontract.ErrScopeDisabled, "此 Agent 授权已结束。", nil)
		return
	}
	result(w, status, value, err)
}

// --- HITL UI endpoints ---

func (a *routes) taskRuns(w http.ResponseWriter, r *http.Request, id int64) {
	runs, err := a.store.TaskRuns(r.Context(), id)
	result(w, http.StatusOK, struct {
		TaskID int64               `json:"taskId"`
		Runs   []workspace.TaskRun `json:"runs"`
	}{TaskID: id, Runs: runs}, err)
}

func (a *routes) reviewTask(w http.ResponseWriter, r *http.Request, id int64) {
	var input workspace.ReviewDecisionInput
	if !decode(w, r, &input) {
		return
	}
	res, err := a.store.ReviewTask(r.Context(), id, input)
	if err == nil {
		a.updates.publish(res.Change)
	}
	result(w, http.StatusOK, res, err)
}

// --- Scoped per-project snapshot endpoint ---

const (
	maxCachedProjectSnapshots = 32
	maxProjectSnapshotBytes   = 16 * 1024 * 1024
)

type projectSnapshotKey struct {
	projectID int64
	detail    bool
}

type projectSnapshotEntry struct {
	projRev      int64
	workspaceRev int64
	etag         string
	body         []byte

	gzipOnce sync.Once
	gzipBody []byte
}

func (e *projectSnapshotEntry) compressedBody() []byte {
	if e == nil || len(e.body) < minGzipResponseBytes {
		return nil
	}
	e.gzipOnce.Do(func() {
		e.gzipBody = compressResponseGzip(e.body)
	})
	return e.gzipBody
}

type projectSnapshotCache struct {
	mu      sync.Mutex
	entries map[projectSnapshotKey]*projectSnapshotEntry
	order   []projectSnapshotKey
}

func (c *projectSnapshotCache) get(k projectSnapshotKey) *projectSnapshotEntry {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.entries == nil {
		return nil
	}
	return c.entries[k]
}

func (c *projectSnapshotCache) put(k projectSnapshotKey, entry *projectSnapshotEntry) {
	if len(entry.body) > maxProjectSnapshotBytes {
		entry = &projectSnapshotEntry{
			projRev:      entry.projRev,
			workspaceRev: entry.workspaceRev,
			etag:         entry.etag,
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.entries == nil {
		c.entries = make(map[projectSnapshotKey]*projectSnapshotEntry)
	}
	if cur, ok := c.entries[k]; ok {
		if cur.projRev > entry.projRev || (cur.projRev == entry.projRev && cur.workspaceRev > entry.workspaceRev) {
			return
		}
		c.entries[k] = entry
		return
	}
	if len(c.order) >= maxCachedProjectSnapshots {
		oldest := c.order[0]
		c.order = c.order[1:]
		delete(c.entries, oldest)
	}
	c.entries[k] = entry
	c.order = append(c.order, k)
}

func formatProjectETag(projectID, projRev int64, detail bool) string {
	mode := "s"
	if detail {
		mode = "d"
	}
	return `"proj-` + strconv.FormatInt(projectID, 10) + `-` + mode + `-rev-` + strconv.FormatInt(projRev, 10) + `"`
}

func (a *routes) projectSnapshot(w http.ResponseWriter, r *http.Request, id int64) {
	clientRevision, parseErr := strconv.ParseInt(r.URL.Query().Get("knownRevision"), 10, 64)
	conditional := parseErr == nil && clientRevision >= 0
	detail := r.URL.Query().Get("detail") == "1"
	key := projectSnapshotKey{projectID: id, detail: detail}

	projRev, revErr := a.store.ProjectRevision(r.Context(), id)
	if revErr != nil {
		result(w, http.StatusOK, nil, revErr)
		return
	}
	rawETag := formatProjectETag(id, projRev, detail)
	wantGzip := acceptsGzip(r)
	ifNoneMatch := r.Header.Values("If-None-Match")
	if len(ifNoneMatch) > 0 {
		if !wantGzip && etagMatchesValues(ifNoneMatch, rawETag, true) {
			w.Header().Set("Vary", "Accept-Encoding")
			w.Header().Set("ETag", rawETag)
			w.WriteHeader(http.StatusNotModified)
			return
		}
		if wantGzip {
			gzETag := formatGzipETag(rawETag)
			// Do not match wildcard "*" before confirming body is actually gzip-compressed (>= minGzipResponseBytes).
			if etagMatchesValues(ifNoneMatch, gzETag, false) {
				w.Header().Set("Vary", "Accept-Encoding")
				w.Header().Set("ETag", gzETag)
				w.WriteHeader(http.StatusNotModified)
				return
			}
		}
	}
	cached := a.projectCaches.get(key)
	if cached != nil && cached.projRev == projRev {
		if conditional && clientRevision == cached.workspaceRev {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if len(cached.body) > 0 {
			writeCachedJSONResponse(w, r, cached.etag, cached.body, cached.compressedBody)
			return
		}
	}

	var known []int64
	if conditional {
		known = []int64{clientRevision}
	}
	snap, changed, err := a.store.ProjectSnapshot(r.Context(), id, detail, known...)
	if err != nil {
		result(w, http.StatusOK, nil, err)
		return
	}
	if conditional && !changed {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	var encoded bytes.Buffer
	encoded.Grow(len(snap.Tasks)*210 + 256)
	if err := json.NewEncoder(&encoded).Encode(snap); err != nil {
		result(w, http.StatusOK, nil, err)
		return
	}
	body := slices.Clip(encoded.Bytes())
	entry := &projectSnapshotEntry{
		projRev:      projRev,
		workspaceRev: snap.Revision,
		etag:         rawETag,
		body:         body,
	}
	a.projectCaches.put(key, entry)
	writeCachedJSONResponse(w, r, rawETag, body, entry.compressedBody)
}
