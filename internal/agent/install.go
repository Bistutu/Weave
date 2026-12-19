package agent

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"parallel/internal/runtimeinfo"
	"parallel/internal/workspace"
)

const (
	mcpClientClaude      = "claude"
	mcpClientCursor      = "cursor"
	mcpClientCodex       = "codex"
	mcpClientAntigravity = "antigravity"
)

var supportedMCPClients = []string{
	mcpClientClaude,
	mcpClientCursor,
	mcpClientCodex,
	mcpClientAntigravity,
}

// RunMCP dispatches `weave mcp <install|status>` CLI subcommands.
func RunMCP(ctx context.Context, version string, args []string, stdout io.Writer) error {
	if stdout == nil {
		stdout = os.Stdout
	}
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		printMCPUsage(stdout)
		return nil
	}
	switch args[0] {
	case "install":
		return runMCPInstall(ctx, version, args[1:], stdout)
	case "status":
		return runMCPStatus(ctx, version, args[1:], stdout)
	default:
		return fmt.Errorf("unknown mcp subcommand %q (usage: weave mcp <install|status> [flags])", args[0])
	}
}

func printMCPUsage(w io.Writer) {
	fmt.Fprintln(w, "Usage:")
	fmt.Fprintln(w, "  weave mcp install --client claude|cursor|codex|antigravity [--config <path>] [--project-id N] [--write] [--images] [--dry-run] [--db <path>]")
	fmt.Fprintln(w, "  weave mcp status [--db <path>] [--json]")
}

type mcpInstallOptions struct {
	Client     string
	ConfigPath string
	DBPath     string
	RuntimeDir string
	Command    string
	ProjectID  int64
	Write      bool
	Images     bool
	DryRun     bool
	Demo       bool
	Preview    bool
}

type mcpInstallResult struct {
	Client      string   `json:"client"`
	ServerName  string   `json:"serverName"`
	ConfigPath  string   `json:"configPath"`
	BackupPath  string   `json:"backupPath,omitempty"`
	GrantPath   string   `json:"grantPath"`
	ProjectIDs  []int64  `json:"projectIds"`
	AllowWrite  bool     `json:"allowWrite"`
	AllowImages bool     `json:"allowImages"`
	DryRun      bool     `json:"dryRun"`
	Preview     string   `json:"preview,omitempty"`
	Command     string   `json:"command"`
	Args        []string `json:"args"`
}

func runMCPInstall(ctx context.Context, _ string, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("weave mcp install", flag.ContinueOnError)
	fs.SetOutput(stdout)
	var opts mcpInstallOptions
	fs.StringVar(&opts.Client, "client", "", "target MCP client: claude, cursor, codex, or antigravity")
	fs.StringVar(&opts.ConfigPath, "config", "", "explicit path to the client's MCP config file")
	fs.StringVar(&opts.DBPath, "db", "", "path to workspace SQLite database")
	fs.StringVar(&opts.RuntimeDir, "runtime-dir", "", "explicit runtime directory for agent-grant.json and runtime.json")
	fs.StringVar(&opts.Command, "command", "", "explicit path to the weave binary")
	fs.Int64Var(&opts.ProjectID, "project-id", 0, "project ID to grant access to")
	fs.BoolVar(&opts.Write, "write", false, "grant write permissions (claim, update, submit, batch-mutate)")
	fs.BoolVar(&opts.Images, "images", false, "grant task image read/attach permissions")
	fs.BoolVar(&opts.DryRun, "dry-run", false, "print planned grant and merged config without modifying files")
	fs.BoolVar(&opts.Demo, "demo", false, "target the isolated Weave Demo workspace")
	fs.BoolVar(&opts.Preview, "preview", false, "target the isolated Weave Preview workspace")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if fs.NArg() != 0 {
		return errors.New("unexpected positional arguments (usage: weave mcp install --client claude|cursor|codex|antigravity [flags])")
	}
	res, err := executeMCPInstall(ctx, opts)
	if err != nil {
		return err
	}
	mode := "read-only"
	if res.AllowWrite {
		mode = "read-write"
	}
	if res.AllowImages {
		mode += "+images"
	}
	if res.DryRun {
		fmt.Fprintf(stdout, "[dry-run] Weave MCP install for %s\n", res.Client)
		fmt.Fprintf(stdout, "  Server:     %s\n", res.ServerName)
		fmt.Fprintf(stdout, "  Grant:      %s (projects=%v, permissions=%s)\n", res.GrantPath, res.ProjectIDs, mode)
		fmt.Fprintf(stdout, "  Config:     %s\n", res.ConfigPath)
		fmt.Fprintf(stdout, "\n--- Merged Config Preview ---\n%s", res.Preview)
		if !strings.HasSuffix(res.Preview, "\n") {
			fmt.Fprintln(stdout)
		}
		return nil
	}
	fmt.Fprintf(stdout, "Installed Weave MCP server for %s\n", res.Client)
	fmt.Fprintf(stdout, "  Server:     %s\n", res.ServerName)
	fmt.Fprintf(stdout, "  Grant:      %s (0600, projects=%v, permissions=%s)\n", res.GrantPath, res.ProjectIDs, mode)
	fmt.Fprintf(stdout, "  Config:     %s\n", res.ConfigPath)
	if res.BackupPath != "" {
		fmt.Fprintf(stdout, "  Backup:     %s\n", res.BackupPath)
	}
	return nil
}

func isValidMCPClient(client string) bool {
	switch client {
	case mcpClientClaude, mcpClientCursor, mcpClientCodex, mcpClientAntigravity:
		return true
	default:
		return false
	}
}

func serverNameForProfile(demo, preview bool) string {
	switch {
	case preview:
		return "weave-preview"
	case demo:
		return "parallel-demo"
	default:
		return "weave"
	}
}

func resolveWorkspaceAndRuntime(dbFlag, runtimeDirFlag string, demo, preview bool) (dbPath, runtimeDir string, customRuntime bool, err error) {
	if demo && preview {
		return "", "", false, errors.New("--demo and --preview use separate workspaces")
	}
	dbFlag = expandUserPath(strings.TrimSpace(dbFlag))
	runtimeDirFlag = expandUserPath(strings.TrimSpace(runtimeDirFlag))

	if dbFlag != "" {
		absDB, absErr := filepath.Abs(dbFlag)
		if absErr != nil {
			return "", "", false, absErr
		}
		dbPath = absDB
	} else {
		configDir, cfgErr := os.UserConfigDir()
		if cfgErr == nil {
			switch {
			case preview:
				dbPath = filepath.Join(configDir, "Weave Preview", "workspace.db")
			case demo:
				dbPath = filepath.Join(configDir, "Parallel", "demo-v2.db")
			default:
				dbPath = filepath.Join(configDir, "Parallel", "workspace.db")
			}
		}
	}

	if runtimeDirFlag != "" {
		absDir, absErr := filepath.Abs(runtimeDirFlag)
		if absErr != nil {
			return "", "", false, absErr
		}
		return dbPath, absDir, true, nil
	}
	if dbFlag != "" {
		return dbPath, runtimeinfo.RuntimeDirForDB(dbPath), true, nil
	}
	dir, dirErr := runtimeinfo.DefaultRuntimeDir(demo, preview)
	if dirErr != nil {
		return "", "", false, dirErr
	}
	return dbPath, dir, false, nil
}

func expandUserPath(raw string) string {
	if raw == "" {
		return ""
	}
	if raw == "~" {
		if home, err := os.UserHomeDir(); err == nil {
			return home
		}
		return raw
	}
	if strings.HasPrefix(raw, "~/") || strings.HasPrefix(raw, `~\`) {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, raw[2:])
		}
	}
	return raw
}

func defaultClientConfigPath(clientName string) (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	switch clientName {
	case mcpClientClaude:
		switch runtime.GOOS {
		case "darwin":
			return filepath.Join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json"), nil
		case "windows":
			cfgDir, err := os.UserConfigDir()
			if err != nil {
				return "", err
			}
			return filepath.Join(cfgDir, "Claude", "claude_desktop_config.json"), nil
		default:
			cfgDir, err := os.UserConfigDir()
			if err != nil {
				return "", err
			}
			return filepath.Join(cfgDir, "Claude", "claude_desktop_config.json"), nil
		}
	case mcpClientCursor:
		return filepath.Join(home, ".cursor", "mcp.json"), nil
	case mcpClientAntigravity:
		return filepath.Join(home, ".gemini", "antigravity", "mcp_config.json"), nil
	case mcpClientCodex:
		return filepath.Join(home, ".codex", "config.toml"), nil
	default:
		return "", fmt.Errorf("unsupported MCP client %q (choose claude, cursor, codex, or antigravity)", clientName)
	}
}

func generateGrantToken() (string, error) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw[:]), nil
}

func isValidGrantToken(token string) bool {
	if len(token) != 64 {
		return false
	}
	_, err := hex.DecodeString(token)
	return err == nil
}

func resolveInstallProjectIDs(ctx context.Context, dbPath string, requestedID int64, existing runtimeinfo.PersistedGrant, existingFound bool) ([]int64, error) {
	dbExists := false
	if dbPath != "" {
		if st, err := os.Stat(dbPath); err == nil && !st.IsDir() {
			dbExists = true
		}
	}
	if requestedID > 0 {
		if dbExists {
			store, err := workspace.Open(ctx, dbPath)
			if err != nil {
				return nil, fmt.Errorf("open workspace database %s: %w", dbPath, err)
			}
			defer store.Close()
			if _, err := store.AgentProject(ctx, requestedID); err != nil {
				return nil, fmt.Errorf("project %d not found in %s: %w", requestedID, dbPath, err)
			}
		}
		return []int64{requestedID}, nil
	}

	var existingIDs []int64
	if existingFound && existing.Enabled {
		if len(existing.ProjectIDs) > 0 {
			existingIDs = append(existingIDs, existing.ProjectIDs...)
		} else if existing.ProjectID > 0 {
			existingIDs = []int64{existing.ProjectID}
		}
	}

	if dbExists {
		store, err := workspace.Open(ctx, dbPath)
		if err != nil {
			return nil, fmt.Errorf("open workspace database %s: %w", dbPath, err)
		}
		defer store.Close()
		if len(existingIDs) > 0 {
			valid, err := store.FilterExistingProjects(ctx, existingIDs)
			if err == nil && len(valid) > 0 {
				return valid, nil
			}
		}
		list, err := store.ListProjects(ctx)
		if err != nil {
			return nil, err
		}
		for _, p := range list.Projects {
			if !p.Archived {
				return []int64{p.ID}, nil
			}
		}
		if len(list.Projects) > 0 {
			return []int64{list.Projects[0].ID}, nil
		}
	}

	if len(existingIDs) > 0 {
		return existingIDs, nil
	}
	return []int64{1}, nil
}

func executeMCPInstall(ctx context.Context, opts mcpInstallOptions) (mcpInstallResult, error) {
	clientName := strings.ToLower(strings.TrimSpace(opts.Client))
	if !isValidMCPClient(clientName) {
		return mcpInstallResult{}, fmt.Errorf("invalid --client %q: must be one of claude, cursor, codex, antigravity", opts.Client)
	}
	if opts.ProjectID < 0 {
		return mcpInstallResult{}, errors.New("--project-id must be a positive integer")
	}

	dbPath, runtimeDir, customRuntime, err := resolveWorkspaceAndRuntime(opts.DBPath, opts.RuntimeDir, opts.Demo, opts.Preview)
	if err != nil {
		return mcpInstallResult{}, err
	}
	if runtimeDir == "" {
		return mcpInstallResult{}, errors.New("could not resolve runtime directory for agent-grant.json")
	}

	configPath := expandUserPath(strings.TrimSpace(opts.ConfigPath))
	if configPath == "" {
		configPath, err = defaultClientConfigPath(clientName)
		if err != nil {
			return mcpInstallResult{}, err
		}
	} else {
		configPath, err = filepath.Abs(configPath)
		if err != nil {
			return mcpInstallResult{}, err
		}
	}

	existingGrant, existingFound, err := runtimeinfo.ReadGrant(runtimeDir)
	if err != nil {
		return mcpInstallResult{}, fmt.Errorf("read existing agent grant: %w", err)
	}
	projectIDs, err := resolveInstallProjectIDs(ctx, dbPath, opts.ProjectID, existingGrant, existingFound)
	if err != nil {
		return mcpInstallResult{}, err
	}

	token := ""
	if existingFound && existingGrant.Enabled && isValidGrantToken(existingGrant.Token) {
		token = existingGrant.Token
	} else {
		token, err = generateGrantToken()
		if err != nil {
			return mcpInstallResult{}, err
		}
	}

	command := strings.TrimSpace(opts.Command)
	if command == "" {
		if exe, exeErr := os.Executable(); exeErr == nil && exe != "" {
			command = exe
		} else {
			command = "weave"
		}
	}

	serverName := serverNameForProfile(opts.Demo, opts.Preview)
	mcpArgs := []string{"agent"}
	switch {
	case opts.Preview:
		mcpArgs = append(mcpArgs, "-preview")
	case opts.Demo:
		mcpArgs = append(mcpArgs, "-demo")
	}
	if customRuntime {
		mcpArgs = append(mcpArgs, "-runtime-dir", runtimeDir)
	}
	if !opts.Write {
		mcpArgs = append(mcpArgs, "-read-only")
	}
	if opts.Images {
		mcpArgs = append(mcpArgs, "-allow-images")
	}
	env := map[string]string{
		"WEAVE_AGENT_TOKEN": token,
	}

	var existingConfig []byte
	hadExistingConfig := false
	if raw, readErr := os.ReadFile(configPath); readErr == nil {
		existingConfig = raw
		hadExistingConfig = true
	} else if !errors.Is(readErr, os.ErrNotExist) {
		return mcpInstallResult{}, fmt.Errorf("read target config %s: %w", configPath, readErr)
	}

	var merged []byte
	if clientName == mcpClientCodex {
		merged, err = mergeCodexTOMLConfig(existingConfig, serverName, command, mcpArgs, env)
	} else {
		merged, err = mergeJSONMCPConfig(existingConfig, serverName, command, mcpArgs, env)
	}
	if err != nil {
		return mcpInstallResult{}, fmt.Errorf("merge %s config %s: %w", clientName, configPath, err)
	}

	grantPath := filepath.Join(runtimeDir, runtimeinfo.GrantFileName)
	res := mcpInstallResult{
		Client:      clientName,
		ServerName:  serverName,
		ConfigPath:  configPath,
		GrantPath:   grantPath,
		ProjectIDs:  projectIDs,
		AllowWrite:  opts.Write,
		AllowImages: opts.Images,
		DryRun:      opts.DryRun,
		Command:     command,
		Args:        mcpArgs,
	}
	if opts.DryRun {
		res.Preview = string(merged)
		return res, nil
	}

	grant := runtimeinfo.PersistedGrant{
		Enabled:     true,
		ProjectID:   projectIDs[0],
		ProjectIDs:  projectIDs,
		AllowWrite:  opts.Write,
		AllowImages: opts.Images,
		Token:       token,
		UpdatedAt:   time.Now().UTC().Format(time.RFC3339),
	}
	writtenGrantPath, err := runtimeinfo.WriteGrant(runtimeDir, grant)
	if err != nil {
		return mcpInstallResult{}, fmt.Errorf("write agent-grant.json: %w", err)
	}
	res.GrantPath = writtenGrantPath

	if hadExistingConfig {
		backupPath := configPath + ".bak"
		if err := writeFileAtomically(backupPath, existingConfig, 0600); err != nil {
			return mcpInstallResult{}, fmt.Errorf("write config backup %s: %w", backupPath, err)
		}
		res.BackupPath = backupPath
	}

	if err := writeFileAtomically(configPath, merged, 0600); err != nil {
		return mcpInstallResult{}, fmt.Errorf("write client config %s: %w", configPath, err)
	}
	return res, nil
}

func writeFileAtomically(targetPath string, content []byte, perm os.FileMode) error {
	dir := filepath.Dir(targetPath)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	var suffix [6]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return err
	}
	tmpPath := filepath.Join(dir, "."+filepath.Base(targetPath)+"."+hex.EncodeToString(suffix[:])+".tmp")
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, perm)
	if err != nil {
		return err
	}
	_, writeErr := f.Write(content)
	closeErr := f.Close()
	if writeErr != nil || closeErr != nil {
		_ = os.Remove(tmpPath)
		if writeErr != nil {
			return writeErr
		}
		return closeErr
	}
	if runtime.GOOS != "windows" {
		if err := os.Chmod(tmpPath, perm); err != nil {
			_ = os.Remove(tmpPath)
			return err
		}
	}
	if err := os.Rename(tmpPath, targetPath); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}

func mergeJSONMCPConfig(existing []byte, serverName, command string, args []string, env map[string]string) ([]byte, error) {
	root := make(map[string]any)
	trimmed := bytes.TrimSpace(existing)
	if len(trimmed) > 0 {
		if err := json.Unmarshal(trimmed, &root); err != nil {
			return nil, fmt.Errorf("existing JSON is invalid: %w", err)
		}
		if root == nil {
			root = make(map[string]any)
		}
	}
	var servers map[string]any
	if rawServers, exists := root["mcpServers"]; exists && rawServers != nil {
		asMap, ok := rawServers.(map[string]any)
		if !ok {
			return nil, errors.New(`existing "mcpServers" field is not a JSON object`)
		}
		servers = asMap
	} else {
		servers = make(map[string]any)
	}
	servers[serverName] = map[string]any{
		"command": command,
		"args":    args,
		"env":     env,
	}
	root["mcpServers"] = servers
	encoded, err := json.MarshalIndent(root, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(encoded, '\n'), nil
}

// parseTOMLSectionHeader extracts the normalized table path if a line is a TOML
// table header `[a.b]` or `[[a.b]]`.
func parseTOMLSectionHeader(line string) (string, bool) {
	trimmed := strings.TrimSpace(line)
	if !strings.HasPrefix(trimmed, "[") {
		return "", false
	}
	isArray := strings.HasPrefix(trimmed, "[[")
	openLen := 1
	closeMarker := "]"
	if isArray {
		openLen = 2
		closeMarker = "]]"
	}
	rest := trimmed[openLen:]
	endIdx := strings.Index(rest, closeMarker)
	if endIdx < 0 {
		return "", false
	}
	after := strings.TrimSpace(rest[endIdx+len(closeMarker):])
	if after != "" && !strings.HasPrefix(after, "#") {
		return "", false
	}
	header := strings.TrimSpace(rest[:endIdx])
	return header, header != ""
}

func isMatchingCodexServerTable(header, serverName string) bool {
	// Normalize simple quoted segments like `mcp_servers."weave"` -> `mcp_servers.weave`.
	parts := strings.Split(header, ".")
	for i, p := range parts {
		p = strings.TrimSpace(p)
		if len(p) >= 2 && ((p[0] == '"' && p[len(p)-1] == '"') || (p[0] == '\'' && p[len(p)-1] == '\'')) {
			p = p[1 : len(p)-1]
		}
		parts[i] = p
	}
	if len(parts) < 2 || parts[0] != "mcp_servers" || parts[1] != serverName {
		return false
	}
	return len(parts) == 2 || (len(parts) == 3 && parts[2] == "env")
}

func formatCodexServerTOML(serverName, command string, args []string, env map[string]string) string {
	quotedArgs := make([]string, len(args))
	for i, arg := range args {
		quotedArgs[i] = strconv.Quote(arg)
	}
	var b strings.Builder
	fmt.Fprintf(&b, "[mcp_servers.%s]\n", serverName)
	fmt.Fprintf(&b, "command = %s\n", strconv.Quote(command))
	fmt.Fprintf(&b, "args = [%s]\n", strings.Join(quotedArgs, ", "))
	if len(env) > 0 {
		fmt.Fprintf(&b, "\n[mcp_servers.%s.env]\n", serverName)
		if token, ok := env["WEAVE_AGENT_TOKEN"]; ok {
			fmt.Fprintf(&b, "WEAVE_AGENT_TOKEN = %s\n", strconv.Quote(token))
		}
	}
	return b.String()
}

func mergeCodexTOMLConfig(existing []byte, serverName, command string, args []string, env map[string]string) ([]byte, error) {
	normalized := strings.ReplaceAll(string(existing), "\r\n", "\n")
	var kept []string
	if strings.TrimSpace(normalized) != "" {
		lines := strings.Split(normalized, "\n")
		skip := false
		for _, line := range lines {
			if header, ok := parseTOMLSectionHeader(line); ok {
				skip = isMatchingCodexServerTable(header, serverName)
			}
			if !skip {
				kept = append(kept, line)
			}
		}
	}
	// Trim trailing blank lines so repeated merges stay clean and deterministic.
	for len(kept) > 0 && strings.TrimSpace(kept[len(kept)-1]) == "" {
		kept = kept[:len(kept)-1]
	}

	var out strings.Builder
	if len(kept) > 0 {
		out.WriteString(strings.Join(kept, "\n"))
		out.WriteString("\n\n")
	}
	out.WriteString(formatCodexServerTOML(serverName, command, args, env))
	return []byte(out.String()), nil
}

// --- weave mcp status ---

type mcpGrantStatus struct {
	Configured   bool    `json:"configured"`
	Enabled      bool    `json:"enabled"`
	Path         string  `json:"path"`
	ProjectIDs   []int64 `json:"projectIds,omitempty"`
	AllowWrite   bool    `json:"allowWrite"`
	AllowImages  bool    `json:"allowImages"`
	TokenPreview string  `json:"tokenPreview,omitempty"`
	UpdatedAt    string  `json:"updatedAt,omitempty"`
}

type mcpRuntimeStatus struct {
	Found           bool   `json:"found"`
	Healthy         bool   `json:"healthy"`
	Path            string `json:"path"`
	PID             int    `json:"pid,omitempty"`
	Port            int    `json:"port,omitempty"`
	ProtocolVersion string `json:"protocolVersion,omitempty"`
	StartedAt       string `json:"startedAt,omitempty"`
	HealthError     string `json:"healthError,omitempty"`
}

type mcpClientStatus struct {
	Client       string `json:"client"`
	ConfigPath   string `json:"configPath"`
	ConfigExists bool   `json:"configExists"`
	Installed    bool   `json:"installed"`
}

type mcpStatusReport struct {
	ServerName string            `json:"serverName"`
	DBPath     string            `json:"dbPath,omitempty"`
	RuntimeDir string            `json:"runtimeDir"`
	Grant      mcpGrantStatus    `json:"grant"`
	Runtime    mcpRuntimeStatus  `json:"runtime"`
	Clients    []mcpClientStatus `json:"clients"`
}

type mcpStatusOptions struct {
	DBPath      string
	RuntimeDir  string
	Demo        bool
	Preview     bool
	JSONOutput  bool
	ClientPaths map[string]string // optional override for tests
}

func runMCPStatus(ctx context.Context, _ string, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("weave mcp status", flag.ContinueOnError)
	fs.SetOutput(stdout)
	var opts mcpStatusOptions
	fs.StringVar(&opts.DBPath, "db", "", "path to workspace SQLite database")
	fs.StringVar(&opts.RuntimeDir, "runtime-dir", "", "explicit runtime directory")
	fs.BoolVar(&opts.Demo, "demo", false, "inspect the isolated Weave Demo workspace")
	fs.BoolVar(&opts.Preview, "preview", false, "inspect the isolated Weave Preview workspace")
	fs.BoolVar(&opts.JSONOutput, "json", false, "output status as JSON")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if fs.NArg() != 0 {
		return errors.New("unexpected positional arguments (usage: weave mcp status [--db <path>] [--json])")
	}

	report, err := collectMCPStatus(ctx, opts)
	if err != nil {
		return err
	}
	if opts.JSONOutput {
		enc := json.NewEncoder(stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(report)
	}
	writeMCPStatusHuman(stdout, report)
	return nil
}

func redactToken(token string) string {
	if len(token) < 12 {
		return ""
	}
	return token[:4] + "…" + token[len(token)-4:]
}

func probeLocalHealth(ctx context.Context, port int) (bool, string) {
	if port < 1 || port > 65535 {
		return false, "invalid port"
	}
	probeCtx, cancel := context.WithTimeout(ctx, 1200*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(probeCtx, http.MethodGet, "http://127.0.0.1:"+strconv.Itoa(port)+"/api/health", nil)
	if err != nil {
		return false, err.Error()
	}
	c := &http.Client{Timeout: 1200 * time.Millisecond}
	resp, err := c.Do(req)
	if err != nil {
		return false, err.Error()
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false, fmt.Sprintf("HTTP %d", resp.StatusCode)
	}
	return true, ""
}

func inspectClientConfigInstalled(clientName, configPath, serverName string) (exists bool, installed bool) {
	raw, err := os.ReadFile(configPath)
	if err != nil {
		return false, false
	}
	if clientName == mcpClientCodex {
		normalized := strings.ReplaceAll(string(raw), "\r\n", "\n")
		for _, line := range strings.Split(normalized, "\n") {
			if header, ok := parseTOMLSectionHeader(line); ok && isMatchingCodexServerTable(header, serverName) {
				return true, true
			}
		}
		return true, false
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return true, false
	}
	servers, ok := doc["mcpServers"].(map[string]any)
	if !ok {
		return true, false
	}
	_, found := servers[serverName]
	return true, found
}

func collectMCPStatus(ctx context.Context, opts mcpStatusOptions) (mcpStatusReport, error) {
	dbPath, runtimeDir, _, err := resolveWorkspaceAndRuntime(opts.DBPath, opts.RuntimeDir, opts.Demo, opts.Preview)
	if err != nil {
		return mcpStatusReport{}, err
	}
	serverName := serverNameForProfile(opts.Demo, opts.Preview)
	report := mcpStatusReport{
		ServerName: serverName,
		DBPath:     dbPath,
		RuntimeDir: runtimeDir,
		Grant: mcpGrantStatus{
			Path: filepath.Join(runtimeDir, runtimeinfo.GrantFileName),
		},
		Runtime: mcpRuntimeStatus{
			Path: filepath.Join(runtimeDir, runtimeinfo.RuntimeFileName),
		},
		Clients: make([]mcpClientStatus, 0, len(supportedMCPClients)),
	}

	if grant, found, gerr := runtimeinfo.ReadGrant(runtimeDir); gerr == nil && found {
		ids := grant.ProjectIDs
		if len(ids) == 0 && grant.ProjectID > 0 {
			ids = []int64{grant.ProjectID}
		}
		report.Grant.Configured = true
		report.Grant.Enabled = grant.Enabled
		report.Grant.ProjectIDs = ids
		report.Grant.AllowWrite = grant.AllowWrite
		report.Grant.AllowImages = grant.AllowImages
		report.Grant.TokenPreview = redactToken(grant.Token)
		report.Grant.UpdatedAt = grant.UpdatedAt
	}

	if rt, rerr := runtimeinfo.ReadRuntime(runtimeDir); rerr == nil {
		report.Runtime.Found = true
		report.Runtime.PID = rt.PID
		report.Runtime.Port = rt.Port
		report.Runtime.ProtocolVersion = rt.ProtocolVersion
		report.Runtime.StartedAt = rt.StartedAt
		report.Runtime.Healthy, report.Runtime.HealthError = probeLocalHealth(ctx, rt.Port)
	}

	for _, clientName := range supportedMCPClients {
		cfgPath := ""
		if opts.ClientPaths != nil && opts.ClientPaths[clientName] != "" {
			cfgPath = opts.ClientPaths[clientName]
		} else {
			cfgPath, _ = defaultClientConfigPath(clientName)
		}
		exists, installed := inspectClientConfigInstalled(clientName, cfgPath, serverName)
		report.Clients = append(report.Clients, mcpClientStatus{
			Client:       clientName,
			ConfigPath:   cfgPath,
			ConfigExists: exists,
			Installed:    installed,
		})
	}
	return report, nil
}

func writeMCPStatusHuman(w io.Writer, r mcpStatusReport) {
	fmt.Fprintf(w, "Weave MCP Status (server: %s)\n", r.ServerName)
	fmt.Fprintf(w, "  Runtime dir: %s\n", r.RuntimeDir)

	if r.Grant.Configured && r.Grant.Enabled {
		mode := "read-only"
		if r.Grant.AllowWrite {
			mode = "read-write"
		}
		if r.Grant.AllowImages {
			mode += "+images"
		}
		fmt.Fprintf(w, "  Grant:       active (projects=%v, permissions=%s, token=%s)\n", r.Grant.ProjectIDs, mode, r.Grant.TokenPreview)
	} else {
		fmt.Fprintf(w, "  Grant:       not configured (%s)\n", r.Grant.Path)
	}

	if r.Runtime.Found {
		state := "unreachable"
		if r.Runtime.Healthy {
			state = "healthy"
		}
		fmt.Fprintf(w, "  Runtime:     %s (127.0.0.1:%d, pid=%d, protocol=v%s)\n", state, r.Runtime.Port, r.Runtime.PID, r.Runtime.ProtocolVersion)
	} else {
		fmt.Fprintf(w, "  Runtime:     not running (%s)\n", r.Runtime.Path)
	}

	fmt.Fprintln(w, "  Clients:")
	for _, c := range r.Clients {
		state := "not configured"
		if c.Installed {
			state = "installed"
		} else if c.ConfigExists {
			state = "config present (weave not registered)"
		}
		fmt.Fprintf(w, "    - %-12s %s (%s)\n", c.Client+":", state, c.ConfigPath)
	}
}
