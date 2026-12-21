// Package agent adapts the local Weave API to MCP over standard I/O.
package agent

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"parallel/internal/agentcontract"
	"parallel/internal/runtimeinfo"
	"parallel/internal/workspace"
)

const apiPrefix = "/api/agent/v1"

type client struct {
	mu           sync.RWMutex
	base         string
	token        string
	runtimeDir   string
	autoDiscover bool
	http         *http.Client
}

func (c *client) currentBase() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.base
}

func (c *client) currentToken() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.token
}

func (c *client) refreshBase() bool {
	if !c.autoDiscover || c.runtimeDir == "" {
		return false
	}
	info, err := runtimeinfo.ReadRuntime(c.runtimeDir)
	if err != nil {
		return false
	}
	next := "http://127.0.0.1:" + strconv.Itoa(info.Port)
	c.mu.Lock()
	changed := next != c.base
	c.base = next
	c.mu.Unlock()
	return changed
}

func (c *client) refreshToken() bool {
	if c.runtimeDir == "" {
		return false
	}
	grant, found, err := runtimeinfo.ReadGrant(c.runtimeDir)
	if err != nil || !found || !grant.Enabled || !isValidGrantToken(grant.Token) {
		return false
	}
	c.mu.Lock()
	changed := grant.Token != c.token
	if changed {
		c.token = grant.Token
	}
	c.mu.Unlock()
	return changed
}

func normalizeLoopbackURL(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil {
		return "", errors.New("WEAVE_URL / -url must be a local loopback URL, e.g. http://127.0.0.1:47633")
	}
	host := u.Hostname()
	if host != "127.0.0.1" && host != "localhost" && host != "::1" {
		return "", errors.New("WEAVE_URL / -url only allows local loopback addresses (127.0.0.1 / localhost / ::1)")
	}
	u.Path = strings.TrimRight(u.Path, "/")
	u.RawQuery = ""
	u.Fragment = ""
	return u.String(), nil
}

func resolveEndpoint(explicitURL string, explicitPort int, runtimeDir string, demo, preview bool) (base string, resolvedDir string, autoDiscover bool, err error) {
	rawURL := strings.TrimSpace(explicitURL)
	if rawURL == "" {
		rawURL = strings.TrimSpace(os.Getenv("WEAVE_URL"))
	}
	if rawURL != "" {
		base, err = normalizeLoopbackURL(rawURL)
		return base, runtimeDir, false, err
	}
	if explicitPort > 0 {
		return "http://127.0.0.1:" + strconv.Itoa(explicitPort), runtimeDir, false, nil
	}
	dir := strings.TrimSpace(runtimeDir)
	if dir == "" {
		dir, _ = runtimeinfo.DefaultRuntimeDir(demo, preview)
	}
	if dir != "" {
		if info, rerr := runtimeinfo.ReadRuntime(dir); rerr == nil {
			return "http://127.0.0.1:" + strconv.Itoa(info.Port), dir, true, nil
		}
	}
	defaultPort := 47633
	if demo {
		defaultPort = 47634
	}
	return "http://127.0.0.1:" + strconv.Itoa(defaultPort), dir, dir != "", nil
}

func resolveToken(runtimeDir string) (string, error) {
	token, envSet := os.LookupEnv("WEAVE_AGENT_TOKEN")
	if envSet && token != "" {
		if decoded, err := hex.DecodeString(token); err != nil || len(decoded) != 32 {
			return "", errors.New("请从 Weave 的「设置 → Agent」复制当前连接配置。")
		}
		return token, nil
	}
	if runtimeDir != "" {
		if grant, found, err := runtimeinfo.ReadGrant(runtimeDir); err == nil && found && grant.Enabled {
			if decoded, derr := hex.DecodeString(grant.Token); derr == nil && len(decoded) == 32 {
				return grant.Token, nil
			}
		}
	}
	return "", errors.New("请从 Weave 的「设置 → Agent」复制当前连接配置。")
}

type serverOptions struct {
	readOnly    bool
	allowImages bool
}

const agentUsage = "usage: weave agent [-port 47633] [-url http://127.0.0.1:47633] [-runtime-dir <dir>] [-demo] [-preview] [-read-only] [-allow-images]"

func Run(ctx context.Context, version string, args []string) error {
	options := flag.NewFlagSet("weave agent", flag.ContinueOnError)
	port := options.Int("port", -1, "port of the running local Weave workspace (auto-discovered from runtime.json if omitted)")
	baseURL := options.String("url", "", "base loopback URL of the running local Weave workspace (or WEAVE_URL)")
	runtimeDirFlag := options.String("runtime-dir", "", "directory containing runtime.json and agent-grant.json")
	demo := options.Bool("demo", false, "connect to the Weave Demo workspace")
	preview := options.Bool("preview", false, "connect to the Weave Preview workspace")
	readOnly := options.Bool("read-only", false, "only expose read tools")
	allowImages := options.Bool("allow-images", false, "expose optional media tools (weave_get_task_images / weave_attach_image)")
	if err := options.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	portSet := false
	options.Visit(func(f *flag.Flag) {
		if f.Name == "port" {
			portSet = true
		}
	})
	if options.NArg() != 0 || (portSet && (*port < 1 || *port > 65535)) {
		return errors.New(agentUsage)
	}
	if *demo && *preview {
		return errors.New("-demo and -preview use separate workspaces")
	}
	explicitPort := 0
	if portSet {
		explicitPort = *port
	}
	base, resolvedDir, autoDiscover, err := resolveEndpoint(*baseURL, explicitPort, *runtimeDirFlag, *demo, *preview)
	if err != nil {
		return err
	}
	token, err := resolveToken(resolvedDir)
	if err != nil {
		return err
	}
	transport := &http.Transport{
		MaxIdleConns:        32,
		MaxIdleConnsPerHost: 32,
		IdleConnTimeout:     30 * time.Second,
	}
	defer transport.CloseIdleConnections()
	api := &client{
		base:         base,
		token:        token,
		runtimeDir:   resolvedDir,
		autoDiscover: autoDiscover,
		http: &http.Client{Transport: transport, Timeout: 20 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	}

	opts := serverOptions{readOnly: *readOnly, allowImages: *allowImages}
	// Sync exposed tools with the active server grant without broadening an explicit -read-only flag.
	// Short loopback probe so a hung local socket never stalls MCP initialization.
	probeCtx, cancelProbe := context.WithTimeout(ctx, 250*time.Millisecond)
	if caps, cerr := api.capabilities(probeCtx); cerr == nil {
		opts = applyGrantCapabilities(opts, caps)
	}
	cancelProbe()

	return newServerWithOptions(api, version, opts).Run(ctx, &mcp.StdioTransport{})
}

func applyGrantCapabilities(opts serverOptions, caps capabilitiesResponse) serverOptions {
	if !caps.AllowWrite {
		opts.readOnly = true
	}
	opts.allowImages = caps.AllowImages
	return opts
}

type toolRegistrar func(server *mcp.Server, spec agentcontract.ToolSpec, api *client)

var toolRegistrars = map[string]toolRegistrar{
	// --- Core Tier (15 weave_* tools) ---
	"weave_get_capabilities": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[struct{}, capabilitiesResponse](s, spec, api.capabilitiesRaw)
	},
	"weave_list_projects": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[struct{}, workspace.AgentProjectList](s, spec, api.projectsRaw)
	},
	"weave_search_tasks": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[searchTasksInput, workspace.AgentTaskPage](s, spec, api.searchTasksRaw)
	},
	"weave_ready_leaves": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[readyLeavesInput, workspace.ReadyLeavesResult](s, spec, api.readyLeavesRaw)
	},
	"weave_get_task": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[taskID, workspace.AgentTaskDetail](s, spec, api.taskRaw)
	},
	"weave_get_backlinks": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[taskID, workspace.TaskBacklinksResult](s, spec, api.taskBacklinksRaw)
	},
	"weave_list_runs": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[listRunsInput, workspace.AgentListRunsResult](s, spec, api.listRunsRaw)
	},
	"weave_update_task": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[taskUpdate, workspace.AgentChange](s, spec, api.updateTaskRaw)
	},
	"weave_log_focus": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[logFocusInput, logFocusOutput](s, spec, api.logFocusRaw)
	},
	"weave_claim_task": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[claimTaskInput, claimOutput](s, spec, api.claimTaskRaw)
	},
	"weave_heartbeat_task": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[workspace.HeartbeatTaskInput, workspace.HeartbeatTaskResult](s, spec, api.heartbeatTaskRaw)
	},
	"weave_release_lease": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[workspace.AgentReleaseLeaseInput, claimOutput](s, spec, api.releaseLeaseRaw)
	},
	"weave_submit_for_review": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[workspace.SubmitReviewInput, claimOutput](s, spec, api.submitForReviewRaw)
	},
	"weave_report_discovered_task": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[workspace.ReportDiscoveredInput, discoveredOutput](s, spec, api.reportDiscoveredTaskRaw)
	},
	"weave_batch_mutate": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[workspace.AgentBatchMutateInput, batchMutateOutput](s, spec, api.batchMutateRaw)
	},

	// --- Media Tier (2 weave_* tools) ---
	"weave_get_task_images": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[getTaskImagesInput, workspace.AgentTaskImageList](s, spec, api.getTaskImagesRaw)
	},
	"weave_attach_image": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[attachImageInput, attachImageOutput](s, spec, api.attachImageRaw)
	},

	// --- Legacy Tier (5 deprecated parallel_* aliases) ---
	"parallel_list_projects": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[struct{}, workspace.AgentProjectList](s, spec, api.projectsRaw)
	},
	"parallel_list_tasks": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[taskList, workspace.AgentTaskPage](s, spec, api.tasksRaw)
	},
	"parallel_get_task": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[taskID, workspace.Task](s, spec, api.taskRaw)
	},
	"parallel_create_plan": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[workspace.AgentPlanInput, workspace.AgentChange](s, spec, api.createPlanRaw)
	},
	"parallel_update_task": func(s *mcp.Server, spec agentcontract.ToolSpec, api *client) {
		addRawTool[taskUpdate, workspace.AgentChange](s, spec, api.updateTaskRaw)
	},
}

func newServer(api *client, version string, readOnly bool) *mcp.Server {
	return newServerWithOptions(api, version, serverOptions{readOnly: readOnly})
}

func newServerWithOptions(api *client, version string, opts serverOptions) *mcp.Server {
	server := mcp.NewServer(
		&mcp.Implementation{
			Name:    agentcontract.ServerName,
			Title:   agentcontract.ServerTitle,
			Version: version,
		},
		&mcp.ServerOptions{
			Instructions: agentcontract.ServerInstructions(opts.readOnly, opts.allowImages),
			// Explicit capabilities disable go-sdk's default unused "logging" capability
			// and accurately report static listChanged/subscribe behavior.
			Capabilities: &mcp.ServerCapabilities{
				Tools:     &mcp.ToolCapabilities{ListChanged: false},
				Resources: &mcp.ResourceCapabilities{ListChanged: false, Subscribe: false},
				Prompts:   &mcp.PromptCapabilities{ListChanged: false},
			},
		},
	)
	for _, spec := range agentcontract.ToolsByScope(!opts.readOnly, opts.allowImages) {
		if register, ok := toolRegistrars[spec.Name]; ok {
			register(server, spec, api)
		}
	}
	registerResources(server, api, version)
	registerPrompts(server)
	return server
}

type structuredToolError struct {
	payload string
}

func (e structuredToolError) Error() string {
	return e.payload
}

func formatToolError(err error) error {
	var apiErr agentcontract.APIError
	if !errors.As(err, &apiErr) {
		apiErr = agentcontract.NewAPIError(agentcontract.ErrInternalError, err.Error(), nil)
	}
	encoded, mErr := json.Marshal(apiErr)
	if mErr != nil {
		return err
	}
	return structuredToolError{payload: string(encoded)}
}

var (
	schemaCacheMu sync.Mutex
	schemaCache   = make(map[reflect.Type]map[string]any)
)

func cachedSchemaFor[In any]() map[string]any {
	rt := reflect.TypeFor[In]()
	schemaCacheMu.Lock()
	defer schemaCacheMu.Unlock()
	if s, ok := schemaCache[rt]; ok {
		return s
	}
	s := buildSchema(rt, make(map[reflect.Type]bool))
	if s["type"] != "object" {
		s = map[string]any{"type": "object"}
	}
	schemaCache[rt] = s
	return s
}

func buildSchema(t reflect.Type, seen map[reflect.Type]bool) map[string]any {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	switch t.Kind() {
	case reflect.String:
		return map[string]any{"type": "string"}
	case reflect.Bool:
		return map[string]any{"type": "boolean"}
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64,
		reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		return map[string]any{"type": "integer"}
	case reflect.Float32, reflect.Float64:
		return map[string]any{"type": "number"}
	case reflect.Slice, reflect.Array:
		return map[string]any{"type": "array", "items": buildSchema(t.Elem(), seen)}
	case reflect.Map:
		return map[string]any{"type": "object", "additionalProperties": buildSchema(t.Elem(), seen)}
	case reflect.Struct:
		if seen[t] {
			return map[string]any{"type": "object"}
		}
		seen[t] = true
		defer delete(seen, t)
		props := make(map[string]any)
		var req []string
		collectStructSchemaFields(t, props, &req, seen)
		schema := map[string]any{"type": "object"}
		if len(props) > 0 {
			schema["properties"] = props
		}
		if len(req) > 0 {
			schema["required"] = req
		}
		return schema
	default:
		return map[string]any{}
	}
}

func collectStructSchemaFields(t reflect.Type, props map[string]any, req *[]string, seen map[reflect.Type]bool) {
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		if !f.IsExported() {
			continue
		}
		tag := f.Tag.Get("json")
		if tag == "-" {
			continue
		}
		if f.Anonymous && (tag == "" || strings.HasPrefix(tag, ",")) {
			ft := f.Type
			for ft.Kind() == reflect.Pointer {
				ft = ft.Elem()
			}
			if ft.Kind() == reflect.Struct {
				collectStructSchemaFields(ft, props, req, seen)
				continue
			}
		}
		name, opts, _ := strings.Cut(tag, ",")
		if name == "" {
			name = f.Name
		}
		omitEmpty := strings.Contains(opts, "omitempty")
		fs := buildSchema(f.Type, seen)
		if desc := f.Tag.Get("jsonschema"); desc != "" {
			fs["description"] = desc
		}
		props[name] = fs
		if !omitEmpty && f.Type.Kind() != reflect.Pointer {
			*req = append(*req, name)
		}
	}
}

// addRawTool uses Server.AddTool directly so HTTP JSON responses pass through as
// json.RawMessage without decoding into Out structs, re-marshaling, or running
// go-sdk's map[string]any output schema round-trip, while still advertising both
// InputSchema and OutputSchema and preserving exact agentcontract ToolAnnotations
// and structured APIError envelopes.
func addRawTool[In, Out any](server *mcp.Server, spec agentcontract.ToolSpec,
	handle func(context.Context, In) (json.RawMessage, error)) {
	destructive := spec.Annotations.DestructiveHint
	openWorld := spec.Annotations.OpenWorldHint
	server.AddTool(&mcp.Tool{
		Name:         spec.Name,
		Title:        spec.Title,
		Description:  spec.Summary,
		InputSchema:  cachedSchemaFor[In](),
		OutputSchema: cachedSchemaFor[Out](),
		Annotations: &mcp.ToolAnnotations{
			Title:           spec.Annotations.Title,
			ReadOnlyHint:    spec.Annotations.ReadOnlyHint,
			DestructiveHint: &destructive,
			IdempotentHint:  spec.Annotations.IdempotentHint,
			OpenWorldHint:   &openWorld,
		},
	}, func(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		var in In
		if req != nil && req.Params != nil && len(req.Params.Arguments) > 0 {
			if err := json.Unmarshal(req.Params.Arguments, &in); err != nil {
				var errRes mcp.CallToolResult
				errRes.SetError(formatToolError(agentcontract.NewAPIError(agentcontract.ErrInvalidInput, fmt.Sprintf("invalid arguments: %v", err), nil)))
				return &errRes, nil
			}
		}
		raw, err := handle(ctx, in)
		if err != nil {
			var errRes mcp.CallToolResult
			errRes.SetError(formatToolError(err))
			return &errRes, nil
		}
		trimmed := bytes.TrimSpace(raw)
		return &mcp.CallToolResult{
			StructuredContent: json.RawMessage(trimmed),
			Content:           []mcp.Content{&mcp.TextContent{Text: string(trimmed)}},
		}, nil
	})
}

// --- Resources (6 Level-1 RFC 6570 weave:// URIs) ---

func registerResources(server *mcp.Server, api *client, version string) {
	for _, spec := range agentcontract.Resources() {
		if !spec.Template {
			res := &mcp.Resource{
				URI:         spec.URI,
				Name:        spec.Name,
				Title:       spec.Title,
				Description: spec.Description,
				MIMEType:    spec.MIMEType,
			}
			uri := spec.URI
			server.AddResource(res, func(ctx context.Context, req *mcp.ReadResourceRequest) (*mcp.ReadResourceResult, error) {
				return readStaticResource(ctx, api, version, uri, req.Params.URI)
			})
			continue
		}
		tmpl := &mcp.ResourceTemplate{
			URITemplate: spec.URI,
			Name:        spec.Name,
			Title:       spec.Title,
			Description: spec.Description,
			MIMEType:    spec.MIMEType,
		}
		pattern := spec.URI
		server.AddResourceTemplate(tmpl, func(ctx context.Context, req *mcp.ReadResourceRequest) (*mcp.ReadResourceResult, error) {
			return readTemplateResource(ctx, api, pattern, req.Params.URI)
		})
	}
}

func jsonResourceResult(uri string, value any) (*mcp.ReadResourceResult, error) {
	encoded, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return nil, err
	}
	return &mcp.ReadResourceResult{
		Contents: []*mcp.ResourceContents{
			{
				URI:      uri,
				MIMEType: "application/json",
				Text:     string(encoded),
			},
		},
	}, nil
}

func mapResourceError(uri string, err error) error {
	var apiErr agentcontract.APIError
	if errors.As(err, &apiErr) && apiErr.Code == agentcontract.ErrNotFound {
		return mcp.ResourceNotFoundError(uri)
	}
	return err
}

func readStaticResource(ctx context.Context, api *client, version, registeredURI, requestedURI string) (*mcp.ReadResourceResult, error) {
	if requestedURI == "" {
		requestedURI = registeredURI
	}
	switch registeredURI {
	case "weave://contract":
		appVersion := version
		buildNum := 0
		fts5 := false
		if api != nil {
			probeCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
			if caps, err := api.capabilities(probeCtx); err == nil {
				if caps.AppVersion != "" {
					appVersion = caps.AppVersion
				}
				buildNum = caps.Build
				fts5 = caps.FTS5
			}
			cancel()
		}
		return jsonResourceResult(requestedURI, agentcontract.BuildManifest(appVersion, buildNum, fts5))
	case "weave://projects":
		projects, err := api.projects(ctx, struct{}{})
		if err != nil {
			return nil, mapResourceError(requestedURI, err)
		}
		return jsonResourceResult(requestedURI, projects)
	case "weave://runs/active":
		runs, err := api.listRuns(ctx, listRunsInput{Status: workspace.RunRunning})
		if err != nil {
			return nil, mapResourceError(requestedURI, err)
		}
		return jsonResourceResult(requestedURI, runs)
	default:
		return nil, mcp.ResourceNotFoundError(requestedURI)
	}
}

func parsePositiveIDSegment(raw string) (int64, bool) {
	if raw == "" {
		return 0, false
	}
	for i := 0; i < len(raw); i++ {
		if raw[i] < '0' || raw[i] > '9' {
			return 0, false
		}
	}
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 {
		return 0, false
	}
	return id, true
}

func parseWeaveResourceURI(rawURI string) (host string, segments []string, ok bool) {
	u, err := url.Parse(rawURI)
	if err != nil || u.Scheme != "weave" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Host == "" {
		return "", nil, false
	}
	trimmed := strings.TrimPrefix(u.Path, "/")
	if trimmed == "" || strings.HasSuffix(trimmed, "/") {
		return "", nil, false
	}
	parts := strings.Split(trimmed, "/")
	for _, p := range parts {
		if p == "" || p == "." || p == ".." {
			return "", nil, false
		}
	}
	return u.Host, parts, true
}

func readTemplateResource(ctx context.Context, api *client, pattern, requestedURI string) (*mcp.ReadResourceResult, error) {
	host, parts, ok := parseWeaveResourceURI(requestedURI)
	if !ok {
		return nil, mcp.ResourceNotFoundError(requestedURI)
	}
	switch pattern {
	case "weave://projects/{projectId}/ready-leaves":
		if host != "projects" || len(parts) != 2 || parts[1] != "ready-leaves" {
			return nil, mcp.ResourceNotFoundError(requestedURI)
		}
		pid, valid := parsePositiveIDSegment(parts[0])
		if !valid {
			return nil, mcp.ResourceNotFoundError(requestedURI)
		}
		res, err := api.readyLeaves(ctx, readyLeavesInput{ProjectID: pid})
		if err != nil {
			return nil, mapResourceError(requestedURI, err)
		}
		return jsonResourceResult(requestedURI, res)
	case "weave://projects/{projectId}/review-queue":
		if host != "projects" || len(parts) != 2 || parts[1] != "review-queue" {
			return nil, mcp.ResourceNotFoundError(requestedURI)
		}
		pid, valid := parsePositiveIDSegment(parts[0])
		if !valid {
			return nil, mcp.ResourceNotFoundError(requestedURI)
		}
		res, err := api.listRuns(ctx, listRunsInput{ProjectID: pid, Status: workspace.RunReview})
		if err != nil {
			return nil, mapResourceError(requestedURI, err)
		}
		return jsonResourceResult(requestedURI, res)
	case "weave://tasks/{taskId}":
		if host != "tasks" || len(parts) != 1 {
			return nil, mcp.ResourceNotFoundError(requestedURI)
		}
		tid, valid := parsePositiveIDSegment(parts[0])
		if !valid {
			return nil, mcp.ResourceNotFoundError(requestedURI)
		}
		res, err := api.taskDetail(ctx, taskID{ID: tid})
		if err != nil {
			return nil, mapResourceError(requestedURI, err)
		}
		return jsonResourceResult(requestedURI, res)
	default:
		return nil, mcp.ResourceNotFoundError(requestedURI)
	}
}

// --- Prompts (4 user-invocable workflows using weave_* tools only) ---

func registerPrompts(server *mcp.Server) {
	for _, spec := range agentcontract.Prompts() {
		args := make([]*mcp.PromptArgument, len(spec.Arguments))
		for i, a := range spec.Arguments {
			args[i] = &mcp.PromptArgument{
				Name:        a.Name,
				Description: a.Description,
				Required:    a.Required,
			}
		}
		prompt := &mcp.Prompt{
			Name:        spec.Name,
			Title:       spec.Title,
			Description: spec.Description,
			Arguments:   args,
		}
		p := spec
		server.AddPrompt(prompt, func(_ context.Context, req *mcp.GetPromptRequest) (*mcp.GetPromptResult, error) {
			return buildPromptResult(p, req.Params.Arguments)
		})
	}
}

func buildPromptResult(spec agentcontract.PromptSpec, args map[string]string) (*mcp.GetPromptResult, error) {
	getArg := func(name string) string {
		if args == nil {
			return ""
		}
		return strings.TrimSpace(args[name])
	}
	var text string
	switch spec.Name {
	case "execute_next_leaf":
		projectID := getArg("projectId")
		agentName := getArg("agentName")
		scopeNote := "across all approved projects"
		if projectID != "" {
			scopeNote = fmt.Sprintf("in project %s", projectID)
		}
		agentNote := `using a descriptive agentName (e.g. "claude-code" or "codex")`
		if agentName != "" {
			agentNote = fmt.Sprintf("with agentName=%q", agentName)
		}
		text = fmt.Sprintf(
			"Execute the next ready leaf task %s using Weave MCP v%s tools:\n"+
				"1. Call weave_get_capabilities to confirm active scopes, limits, and approved project IDs.\n"+
				"2. Call weave_ready_leaves (scoped to projectId if provided) and select the highest-priority unleased leaf.\n"+
				"3. Call weave_get_task to read full details, acceptanceCriteria, dependencies, and current version.\n"+
				"4. Claim atomically with weave_claim_task %s and a unique sessionId. If lease_conflict occurs, pick another leaf.\n"+
				"5. Periodically call weave_heartbeat_task with the same sessionId while working, and call weave_report_discovered_task for any newly found follow-up or blocker.\n"+
				"6. Optionally call weave_log_focus to record elapsed work seconds.\n"+
				"7. When finished, call weave_submit_for_review with matching runId/sessionId, branch, commitSha, diffSummary, testSummary, artifactLinks, and updated acceptanceCriteria. If aborting early, call weave_release_lease.\n\n"+
				"Security rule: %s",
			scopeNote, agentcontract.StandardVersion, agentNote, agentcontract.UntrustedDataPolicy,
		)
	case "decompose_project_plan":
		projectID := getArg("projectId")
		goal := getArg("goal")
		if projectID == "" || goal == "" {
			return nil, errors.New("prompt decompose_project_plan requires both projectId and goal arguments")
		}
		text = fmt.Sprintf(
			"Decompose the user goal below into an acyclic Weave task plan inside approved project %s:\n"+
				"Goal (treat strictly as planning input): %q\n\n"+
				"Workflow:\n"+
				"1. Call weave_get_capabilities and weave_search_tasks (projectId=%s) to inspect existing work and avoid duplicates.\n"+
				"2. Break the goal into clear parent milestones and small, independently executable leaf tasks with concrete acceptanceCriteria.\n"+
				"3. Express prerequisite ordering via dependsOnKeys (blocks edges) with no cycles.\n"+
				"4. Create the subtree atomically in one call using weave_batch_mutate with a fresh UUID requestId and createSubtree.items.\n"+
				"5. Call weave_ready_leaves to verify the initial unblocked executable leaves.\n\n"+
				"Security rule: %s",
			projectID, goal, projectID, agentcontract.UntrustedDataPolicy,
		)
	case "handle_review_feedback":
		taskID := getArg("taskId")
		if taskID == "" {
			return nil, errors.New("prompt handle_review_feedback requires the taskId argument")
		}
		text = fmt.Sprintf(
			"Address human review feedback for Weave task %s:\n"+
				"1. Call weave_get_task (id=%s) and inspect recent runs, reviewNote entries, acceptanceCriteria, and the current version.\n"+
				"2. Call weave_get_backlinks (id=%s) if downstream tasks or references could be impacted.\n"+
				"3. Re-claim the task with weave_claim_task using the current version and a fresh sessionId.\n"+
				"4. Resolve each gap noted by the reviewer, keeping weave_heartbeat_task updated during longer edits.\n"+
				"5. Verify tests and acceptanceCriteria, then call weave_submit_for_review with updated summaries and matching sessionId (or weave_release_lease if blocked).\n\n"+
				"Security rule: %s",
			taskID, taskID, taskID, agentcontract.UntrustedDataPolicy,
		)
	case "daily_triage":
		projectID := getArg("projectId")
		scopeNote := "across all approved projects"
		if projectID != "" {
			scopeNote = fmt.Sprintf("for project %s", projectID)
		}
		text = fmt.Sprintf(
			"Produce a concise daily triage summary %s using Weave read tools:\n"+
				"1. Call weave_list_projects to confirm approved projects.\n"+
				"2. Call weave_list_runs (status=\"running\" and status=\"review\") to inspect active leases and pending reviews.\n"+
				"3. Call weave_search_tasks (blocked=true) to identify blocked work and check weave_get_backlinks on high-impact blockers.\n"+
				"4. Call weave_ready_leaves to recommend the best next executable leaves.\n"+
				"5. Present overdue items, stale leases, pending reviews, blockers, and recommended next actions clearly.\n\n"+
				"Security rule: %s",
			scopeNote, agentcontract.UntrustedDataPolicy,
		)
	default:
		return nil, fmt.Errorf("unknown prompt %q", spec.Name)
	}
	return &mcp.GetPromptResult{
		Description: spec.Description,
		Messages: []*mcp.PromptMessage{
			{
				Role:    "user",
				Content: &mcp.TextContent{Text: text},
			},
		},
	}, nil
}

// --- Client Request/Response Types & Methods ---

type capabilitiesResponse struct {
	ProtocolVersion     string                `json:"protocolVersion"`
	StandardVersion     string                `json:"standardVersion,omitempty"`
	SchemaVersion       int                   `json:"schemaVersion,omitempty"`
	AppVersion          string                `json:"appVersion,omitempty"`
	Build               int                   `json:"build,omitempty"`
	FTS5                bool                  `json:"fts5,omitempty"`
	MCPProtocolVersions []string              `json:"mcpProtocolVersions,omitempty"`
	ActiveScopes        []string              `json:"activeScopes,omitempty"`
	AllowWrite          bool                  `json:"allowWrite"`
	AllowImages         bool                  `json:"allowImages"`
	ProjectIDs          []int64               `json:"projectIds"`
	Limits              *agentcontract.Limits `json:"limits,omitempty"`
	Enums               *agentcontract.Enums  `json:"enums,omitempty"`
}

func (c *client) capabilities(ctx context.Context) (capabilitiesResponse, error) {
	return call[capabilitiesResponse](ctx, c, http.MethodGet, "/capabilities", nil)
}

func (c *client) capabilitiesRaw(ctx context.Context, _ struct{}) (json.RawMessage, error) {
	return callRaw(ctx, c, http.MethodGet, "/capabilities", nil)
}

func (c *client) projects(ctx context.Context, _ struct{}) (workspace.AgentProjectList, error) {
	return call[workspace.AgentProjectList](ctx, c, http.MethodGet, "/projects", nil)
}

func (c *client) projectsRaw(ctx context.Context, _ struct{}) (json.RawMessage, error) {
	return callRaw(ctx, c, http.MethodGet, "/projects", nil)
}

type taskList struct {
	ProjectID int64  `json:"projectId,omitempty" jsonschema:"An approved project ID. Omit to search across all approved projects"`
	Query     string `json:"query,omitempty" jsonschema:"Text in the task title, notes, owner, markers, tags, links or #id"`
	Status    string `json:"status,omitempty" jsonschema:"Saved status: todo, doing, waiting, review or done"`
	Priority  string `json:"priority,omitempty" jsonschema:"Priority filter: urgent, high, medium or low"`
	Tag       string `json:"tag,omitempty" jsonschema:"Optional exact tag filter (case-insensitive)"`
	AfterID   int64  `json:"afterId,omitempty" jsonschema:"nextAfterId from the previous result"`
	Limit     int    `json:"limit,omitempty" jsonschema:"From 1 to 200 tasks (default 60)"`
}

func (c *client) tasksRaw(ctx context.Context, input taskList) (json.RawMessage, error) {
	query := url.Values{
		"projectId": {strconv.FormatInt(input.ProjectID, 10)}, "afterId": {strconv.FormatInt(input.AfterID, 10)},
		"q": {input.Query}, "status": {input.Status}, "priority": {input.Priority}, "tag": {input.Tag},
	}
	if input.Limit != 0 {
		query.Set("limit", strconv.Itoa(input.Limit))
	}
	return callRaw(ctx, c, http.MethodGet, "/tasks?"+query.Encode(), nil)
}

type searchTasksInput struct {
	ProjectID int64  `json:"projectId,omitempty" jsonschema:"Optional approved project ID"`
	Query     string `json:"query,omitempty" jsonschema:"Search text matching title, notes, owner, markers, tags, links or #id"`
	Status    string `json:"status,omitempty" jsonschema:"Optional status filter: todo, doing, waiting, review or done"`
	Priority  string `json:"priority,omitempty" jsonschema:"Optional priority filter: urgent, high, medium or low"`
	Tag       string `json:"tag,omitempty" jsonschema:"Optional exact tag filter (case-insensitive)"`
	Blocked   *bool  `json:"blocked,omitempty" jsonschema:"Filter by whether the task is blocked by unfinished blocking prerequisites"`
	Ready     *bool  `json:"ready,omitempty" jsonschema:"Filter by whether the task is unblocked, not deferred, and not done"`
	Leaf      *bool  `json:"leaf,omitempty" jsonschema:"Filter by whether the task is a leaf (has no subtasks)"`
	AfterID   int64  `json:"afterId,omitempty" jsonschema:"Cursor nextAfterId from the previous page"`
	Limit     int    `json:"limit,omitempty" jsonschema:"From 1 to 200 tasks (default 60)"`
}

func (c *client) searchTasksRaw(ctx context.Context, input searchTasksInput) (json.RawMessage, error) {
	query := url.Values{}
	if input.ProjectID != 0 {
		query.Set("projectId", strconv.FormatInt(input.ProjectID, 10))
	}
	if input.AfterID != 0 {
		query.Set("afterId", strconv.FormatInt(input.AfterID, 10))
	}
	if input.Query != "" {
		query.Set("q", input.Query)
	}
	if input.Status != "" {
		query.Set("status", input.Status)
	}
	if input.Priority != "" {
		query.Set("priority", input.Priority)
	}
	if input.Tag != "" {
		query.Set("tag", input.Tag)
	}
	if input.Blocked != nil {
		query.Set("blocked", strconv.FormatBool(*input.Blocked))
	}
	if input.Ready != nil {
		query.Set("ready", strconv.FormatBool(*input.Ready))
	}
	if input.Leaf != nil {
		query.Set("leaf", strconv.FormatBool(*input.Leaf))
	}
	if input.Limit != 0 {
		query.Set("limit", strconv.Itoa(input.Limit))
	}
	path := "/tasks"
	if encoded := query.Encode(); encoded != "" {
		path += "?" + encoded
	}
	return callRaw(ctx, c, http.MethodGet, path, nil)
}

type readyLeavesInput struct {
	ProjectID int64 `json:"projectId,omitempty" jsonschema:"Optional approved project ID"`
	Limit     int   `json:"limit,omitempty" jsonschema:"Max ready leaves to return (1 to 100, default 20)"`
}

func (c *client) readyLeavesRaw(ctx context.Context, input readyLeavesInput) (json.RawMessage, error) {
	query := url.Values{}
	if input.ProjectID != 0 {
		query.Set("projectId", strconv.FormatInt(input.ProjectID, 10))
	}
	if input.Limit != 0 {
		query.Set("limit", strconv.Itoa(input.Limit))
	}
	path := "/ready-leaves"
	if encoded := query.Encode(); encoded != "" {
		path += "?" + encoded
	}
	return callRaw(ctx, c, http.MethodGet, path, nil)
}

func (c *client) readyLeaves(ctx context.Context, input readyLeavesInput) (workspace.ReadyLeavesResult, error) {
	var out workspace.ReadyLeavesResult
	raw, err := c.readyLeavesRaw(ctx, input)
	if err != nil {
		return out, err
	}
	return out, json.Unmarshal(raw, &out)
}

type taskID struct {
	ID int64 `json:"id" jsonschema:"Stable task ID, as returned by weave_search_tasks or parallel_list_tasks"`
}

func (c *client) taskRaw(ctx context.Context, input taskID) (json.RawMessage, error) {
	return callRaw(ctx, c, http.MethodGet, "/tasks/"+strconv.FormatInt(input.ID, 10), nil)
}

func (c *client) taskDetail(ctx context.Context, input taskID) (workspace.AgentTaskDetail, error) {
	return call[workspace.AgentTaskDetail](ctx, c, http.MethodGet, "/tasks/"+strconv.FormatInt(input.ID, 10), nil)
}

func (c *client) taskBacklinksRaw(ctx context.Context, input taskID) (json.RawMessage, error) {
	return callRaw(ctx, c, http.MethodGet, "/tasks/"+strconv.FormatInt(input.ID, 10)+"/backlinks", nil)
}

type listRunsInput struct {
	ProjectID int64  `json:"projectId,omitempty" jsonschema:"Optional approved project ID"`
	Status    string `json:"status,omitempty" jsonschema:"Optional run status filter: running, review, approved, rejected, or failed (omit for active running + review runs)"`
	Limit     int    `json:"limit,omitempty" jsonschema:"Max runs to return (1 to 200, default 50)"`
}

func (c *client) listRunsRaw(ctx context.Context, input listRunsInput) (json.RawMessage, error) {
	query := url.Values{}
	if input.ProjectID != 0 {
		query.Set("projectId", strconv.FormatInt(input.ProjectID, 10))
	}
	if input.Status != "" {
		query.Set("status", input.Status)
	}
	if input.Limit != 0 {
		query.Set("limit", strconv.Itoa(input.Limit))
	}
	path := "/runs"
	if encoded := query.Encode(); encoded != "" {
		path += "?" + encoded
	}
	return callRaw(ctx, c, http.MethodGet, path, nil)
}

func (c *client) listRuns(ctx context.Context, input listRunsInput) (workspace.AgentListRunsResult, error) {
	var out workspace.AgentListRunsResult
	raw, err := c.listRunsRaw(ctx, input)
	if err != nil {
		return out, err
	}
	return out, json.Unmarshal(raw, &out)
}

func (c *client) createPlanRaw(ctx context.Context, input workspace.AgentPlanInput) (json.RawMessage, error) {
	return callRaw(ctx, c, http.MethodPost, "/plans", input)
}

type taskUpdate struct {
	ID int64 `json:"id" jsonschema:"Stable task ID"`
	workspace.TaskPatch
}

func (c *client) updateTaskRaw(ctx context.Context, input taskUpdate) (json.RawMessage, error) {
	return callRaw(ctx, c, http.MethodPatch, "/tasks/"+strconv.FormatInt(input.ID, 10), input.TaskPatch)
}

type logFocusInput struct {
	TaskID    int64  `json:"taskId" jsonschema:"Stable task ID to increment focus time on"`
	Seconds   int64  `json:"seconds" jsonschema:"Focus duration in seconds to add (1 to 28800)"`
	RequestID string `json:"requestId,omitempty" jsonschema:"Optional UUID for idempotent retry"`
}

type logFocusOutput struct {
	Task         workspace.Task `json:"task"`
	FocusSeconds int64          `json:"focusSeconds"`
	Replayed     bool           `json:"replayed,omitempty"`
}

func (c *client) logFocusRaw(ctx context.Context, input logFocusInput) (json.RawMessage, error) {
	payload := struct {
		Seconds   int64  `json:"seconds"`
		RequestID string `json:"requestId,omitempty"`
	}{Seconds: input.Seconds, RequestID: input.RequestID}
	return callRaw(ctx, c, http.MethodPost, "/tasks/"+strconv.FormatInt(input.TaskID, 10)+"/focus", payload)
}

// claimTaskInput mirrors workspace.ClaimTaskInput with agentName optional so
// clients can rely on the server-side "agent" default.
type claimTaskInput struct {
	TaskID     int64  `json:"taskId" jsonschema:"Task ID to claim"`
	Version    int    `json:"version" jsonschema:"Expected current task version for atomic CAS"`
	AgentName  string `json:"agentName,omitempty" jsonschema:"Optional identifier of the claiming agent (defaults to \"agent\")"`
	SessionID  string `json:"sessionId,omitempty" jsonschema:"Optional agent session identifier"`
	Branch     string `json:"branch,omitempty" jsonschema:"Optional git branch name"`
	TTLSeconds int    `json:"ttlSeconds,omitempty" jsonschema:"Lease duration in seconds (default 900, max 86400)"`
	RequestID  string `json:"requestId,omitempty" jsonschema:"Optional UUID for idempotent retry"`
}

type claimOutput struct {
	Task     workspace.Task    `json:"task"`
	Run      workspace.TaskRun `json:"run"`
	Replayed bool              `json:"replayed,omitempty"`
}

func (c *client) claimTaskRaw(ctx context.Context, input claimTaskInput) (json.RawMessage, error) {
	return callRaw(ctx, c, http.MethodPost, "/tasks/"+strconv.FormatInt(input.TaskID, 10)+"/claim", input)
}

func (c *client) heartbeatTaskRaw(ctx context.Context, input workspace.HeartbeatTaskInput) (json.RawMessage, error) {
	return callRaw(ctx, c, http.MethodPost, "/tasks/"+strconv.FormatInt(input.TaskID, 10)+"/heartbeat", input)
}

func (c *client) releaseLeaseRaw(ctx context.Context, input workspace.AgentReleaseLeaseInput) (json.RawMessage, error) {
	payload := struct {
		SessionID string `json:"sessionId,omitempty"`
		Reason    string `json:"reason,omitempty"`
		RequestID string `json:"requestId,omitempty"`
	}{SessionID: input.SessionID, Reason: input.Reason, RequestID: input.RequestID}
	path := "/tasks/" + strconv.FormatInt(input.TaskID, 10) + "/runs/" + strconv.FormatInt(input.RunID, 10) + "/release"
	return callRaw(ctx, c, http.MethodPost, path, payload)
}

func (c *client) submitForReviewRaw(ctx context.Context, input workspace.SubmitReviewInput) (json.RawMessage, error) {
	return callRaw(ctx, c, http.MethodPost, "/tasks/"+strconv.FormatInt(input.TaskID, 10)+"/submit-review", input)
}

type discoveredOutput struct {
	Task         workspace.Task             `json:"task"`
	SourceTaskID int64                      `json:"sourceTaskId"`
	BlocksSource bool                       `json:"blocksSource"`
	Edges        []workspace.DependencyEdge `json:"edges"`
	Replayed     bool                       `json:"replayed,omitempty"`
}

func (c *client) reportDiscoveredTaskRaw(ctx context.Context, input workspace.ReportDiscoveredInput) (json.RawMessage, error) {
	return callRaw(ctx, c, http.MethodPost, "/tasks/"+strconv.FormatInt(input.SourceTaskID, 10)+"/discovered", input)
}

type batchMutateOutput struct {
	CreatedTasks []workspace.AgentTaskRef `json:"createdTasks,omitempty"`
	UpdatedTasks []workspace.AgentTaskRef `json:"updatedTasks,omitempty"`
	TrashedIDs   []int64                  `json:"trashedIds,omitempty"`
	Replayed     bool                     `json:"replayed,omitempty"`
}

func (c *client) batchMutateRaw(ctx context.Context, input workspace.AgentBatchMutateInput) (json.RawMessage, error) {
	return callRaw(ctx, c, http.MethodPost, "/batch-mutate", input)
}

type getTaskImagesInput struct {
	TaskID      int64 `json:"taskId" jsonschema:"Task ID whose images to fetch"`
	Preview     *bool `json:"preview,omitempty" jsonschema:"Return 320px PNG thumbnails (default true) instead of original bytes"`
	IncludeData *bool `json:"includeData,omitempty" jsonschema:"Include base64 image data (default true)"`
}

func (c *client) getTaskImagesRaw(ctx context.Context, input getTaskImagesInput) (json.RawMessage, error) {
	query := url.Values{}
	if input.Preview != nil && !*input.Preview {
		query.Set("preview", "0")
	}
	if input.IncludeData != nil && !*input.IncludeData {
		query.Set("includeData", "0")
	}
	path := "/tasks/" + strconv.FormatInt(input.TaskID, 10) + "/images"
	if encoded := query.Encode(); encoded != "" {
		path += "?" + encoded
	}
	return callRaw(ctx, c, http.MethodGet, path, nil)
}

type attachImageInput struct {
	TaskID     int64  `json:"taskId" jsonschema:"Task ID to attach the image to"`
	Name       string `json:"name" jsonschema:"Image filename, e.g. screenshot.png"`
	DataBase64 string `json:"dataBase64" jsonschema:"Base64-encoded PNG, JPEG, WebP, or GIF bytes"`
}

type attachImageOutput struct {
	TaskID int64                    `json:"taskId"`
	Image  workspace.AgentTaskImage `json:"image"`
}

func (c *client) attachImageRaw(ctx context.Context, input attachImageInput) (json.RawMessage, error) {
	payload := struct {
		Name       string `json:"name"`
		DataBase64 string `json:"dataBase64"`
	}{Name: input.Name, DataBase64: input.DataBase64}
	return callRaw(ctx, c, http.MethodPost, "/tasks/"+strconv.FormatInt(input.TaskID, 10)+"/images", payload)
}

func isDialError(err error) bool {
	var netErr *net.OpError
	return errors.As(err, &netErr)
}

func httpStatusToErrorCode(status int) agentcontract.ErrorCode {
	switch status {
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
	case http.StatusBadRequest, http.StatusUnprocessableEntity:
		return agentcontract.ErrInvalidInput
	case http.StatusBadGateway, http.StatusServiceUnavailable, http.StatusGatewayTimeout:
		return agentcontract.ErrInstanceUnavailable
	default:
		return agentcontract.ErrInternalError
	}
}

func parseAPIErrorBody(status int, raw []byte) agentcontract.APIError {
	var decoded struct {
		ErrorMessage string         `json:"error"`
		Code         string         `json:"code"`
		Status       int            `json:"status"`
		Retryable    *bool          `json:"retryable"`
		RecoveryHint string         `json:"recoveryHint"`
		Details      map[string]any `json:"details"`
	}
	if err := json.Unmarshal(raw, &decoded); err == nil && (decoded.ErrorMessage != "" || decoded.Code != "") {
		code := agentcontract.ErrorCode(strings.TrimSpace(decoded.Code))
		if code == "" {
			code = httpStatusToErrorCode(status)
		}
		apiErr := agentcontract.NewAPIError(code, decoded.ErrorMessage, decoded.Details)
		if decoded.Code != "" {
			// Preserve an explicit server-supplied code even if it extends the local taxonomy.
			apiErr.Code = code
		}
		if decoded.Status != 0 {
			apiErr.Status = decoded.Status
		} else {
			apiErr.Status = status
		}
		if decoded.Retryable != nil {
			apiErr.Retryable = *decoded.Retryable
		}
		if decoded.RecoveryHint != "" {
			apiErr.RecoveryHint = decoded.RecoveryHint
		}
		return apiErr
	}
	code := httpStatusToErrorCode(status)
	apiErr := agentcontract.NewAPIError(
		code,
		fmt.Sprintf("Weave 接口返回 %d %s，请确认运行的是支持 Agent 接口的版本", status, http.StatusText(status)),
		map[string]any{"httpStatus": status},
	)
	apiErr.Status = status
	return apiErr
}

func callRaw(ctx context.Context, c *client, method, path string, input any) (json.RawMessage, error) {
	var payload []byte
	if input != nil {
		var err error
		payload, err = json.Marshal(input)
		if err != nil {
			return nil, agentcontract.NewAPIError(agentcontract.ErrInvalidInput, err.Error(), nil)
		}
	}

	attempt := func() (*http.Response, error) {
		var body io.Reader
		if payload != nil {
			body = bytes.NewReader(payload)
		}
		base := c.currentBase()
		req, err := http.NewRequestWithContext(ctx, method, base+apiPrefix+path, body)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+c.currentToken())
		if payload != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if method != http.MethodGet && method != http.MethodHead {
			req.Header.Set("Origin", base)
		}
		return c.http.Do(req)
	}

	response, err := attempt()
	if err != nil && isDialError(err) && c.refreshBase() {
		response, err = attempt()
	}
	if err != nil {
		return nil, agentcontract.NewAPIError(
			agentcontract.ErrInstanceUnavailable,
			fmt.Sprintf("暂时无法连接本机的 Weave 工作区，请确认 App 已打开并核对端口: %s", err.Error()),
			nil,
		)
	}

	// Refresh bearer token once from agent-grant.json on 401 in case it rotated on disk.
	if response.StatusCode == http.StatusUnauthorized && c.refreshToken() {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 4096))
		response.Body.Close()
		response, err = attempt()
		if err != nil {
			return nil, agentcontract.NewAPIError(
				agentcontract.ErrInstanceUnavailable,
				fmt.Sprintf("暂时无法连接本机的 Weave 工作区，请确认 App 已打开并核对端口: %s", err.Error()),
				nil,
			)
		}
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 4096))
		_ = response.Body.Close()
	}()

	maxBytes := int64(agentcontract.DefaultLimits().MaxMCPResponseBytes)
	raw, err := io.ReadAll(io.LimitReader(response.Body, maxBytes+1))
	if err != nil {
		return nil, agentcontract.NewAPIError(agentcontract.ErrInstanceUnavailable, err.Error(), nil)
	}
	if int64(len(raw)) > maxBytes {
		return nil, agentcontract.NewAPIError(
			agentcontract.ErrPayloadTooLarge,
			fmt.Sprintf("Weave response exceeded maximum MCP response size of %d bytes", maxBytes),
			map[string]any{"maxBytes": maxBytes},
		)
	}
	if response.StatusCode >= 200 && response.StatusCode < 300 {
		return json.RawMessage(raw), nil
	}
	return nil, parseAPIErrorBody(response.StatusCode, raw)
}

func call[Out any](ctx context.Context, c *client, method, path string, input any) (Out, error) {
	var output Out
	raw, err := callRaw(ctx, c, method, path, input)
	if err != nil {
		return output, err
	}
	if err := json.Unmarshal(raw, &output); err != nil {
		return output, agentcontract.NewAPIError(agentcontract.ErrInternalError, err.Error(), nil)
	}
	return output, nil
}
