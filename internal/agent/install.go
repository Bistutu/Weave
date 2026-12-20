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
	"slices"
	"strconv"
	"strings"
	"time"

	"parallel/internal/agentcontract"
	"parallel/internal/runtimeinfo"
	"parallel/internal/workspace"
)

// int64ListFlag parses repeatable (or comma-separated) positive integer flags.
type int64ListFlag []int64

func (f *int64ListFlag) String() string {
	parts := make([]string, len(*f))
	for i, v := range *f {
		parts[i] = strconv.FormatInt(v, 10)
	}
	return strings.Join(parts, ",")
}

func (f *int64ListFlag) Set(raw string) error {
	for _, part := range strings.Split(raw, ",") {
		trimmed := strings.TrimSpace(part)
		if trimmed == "" {
			return errors.New("--project-id must be a positive integer")
		}
		v, err := strconv.ParseInt(trimmed, 10, 64)
		if err != nil || v <= 0 {
			return fmt.Errorf("invalid --project-id %q: must be a positive integer", trimmed)
		}
		if !slices.Contains(*f, v) {
			*f = append(*f, v)
		}
	}
	return nil
}

func supportedClientIDs() []string {
	clients := agentcontract.Clients()
	ids := make([]string, len(clients))
	for i, c := range clients {
		ids[i] = c.ID
	}
	return ids
}

func supportedClientListText() string {
	return strings.Join(supportedClientIDs(), "|")
}

// RunMCP dispatches `weave mcp <install|uninstall|print|status|doctor|schema>` CLI subcommands.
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
	case "uninstall":
		return runMCPUninstall(ctx, version, args[1:], stdout)
	case "print":
		return runMCPPrint(ctx, version, args[1:], stdout)
	case "status":
		return runMCPStatus(ctx, version, args[1:], stdout)
	case "doctor":
		return runMCPDoctor(ctx, version, args[1:], stdout)
	case "schema":
		return runMCPSchema(version, args[1:], stdout)
	default:
		return fmt.Errorf("unknown mcp subcommand %q (usage: weave mcp <install|uninstall|print|status|doctor|schema> [flags])", args[0])
	}
}

func printMCPUsage(w io.Writer) {
	clients := supportedClientListText()
	fmt.Fprintln(w, "Usage:")
	fmt.Fprintf(w, "  weave mcp install --client %s [--config <path>] [--project-id N ...] [--write] [--images] [--dry-run] [--json] [--db <path>] [--runtime-dir <dir>] [--command <path>] [--demo|--preview]\n", clients)
	fmt.Fprintf(w, "  weave mcp uninstall --client %s [--config <path>] [--dry-run] [--json] [--demo|--preview]\n", clients)
	fmt.Fprintf(w, "  weave mcp print --client %s [--db <path>] [--runtime-dir <dir>] [--project-id N ...] [--write] [--images] [--command <path>] [--json] [--demo|--preview]\n", clients)
	fmt.Fprintln(w, "  weave mcp status [--db <path>] [--runtime-dir <dir>] [--demo|--preview] [--json]")
	fmt.Fprintln(w, "  weave mcp doctor [--db <path>] [--runtime-dir <dir>] [--demo|--preview] [--json]")
	fmt.Fprintln(w, "  weave mcp schema [--json]")
}

func writeJSONIndented(w io.Writer, value any) error {
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	return enc.Encode(value)
}

func permissionModeText(allowWrite, allowImages bool) string {
	mode := "read-only"
	if allowWrite {
		mode = "read-write"
	}
	if allowImages {
		mode += "+images"
	}
	return mode
}

func sanitizeSecretText(text, secret string) string {
	if secret == "" || text == "" {
		return text
	}
	return strings.ReplaceAll(text, secret, redactToken(secret))
}

func isValidMCPClient(client string) bool {
	_, ok := agentcontract.LookupClient(client)
	return ok
}

func resolveClientSpec(raw string) (agentcontract.ClientSpec, error) {
	spec, ok := agentcontract.LookupClient(raw)
	if !ok {
		return agentcontract.ClientSpec{}, fmt.Errorf("invalid --client %q: must be one of %s", raw, strings.Join(supportedClientIDs(), ", "))
	}
	return spec, nil
}

func serverNameForProfile(demo, preview bool) string {
	switch {
	case preview:
		return "weave-preview"
	case demo:
		return "parallel-demo"
	default:
		return agentcontract.ServerName
	}
}

func buildLaunchArgs(demo, preview, customRuntime bool, runtimeDir string, allowWrite, allowImages bool) []string {
	mcpArgs := []string{"agent"}
	switch {
	case preview:
		mcpArgs = append(mcpArgs, "-preview")
	case demo:
		mcpArgs = append(mcpArgs, "-demo")
	}
	if customRuntime && runtimeDir != "" {
		mcpArgs = append(mcpArgs, "-runtime-dir", runtimeDir)
	}
	if !allowWrite {
		mcpArgs = append(mcpArgs, "-read-only")
	}
	if allowImages {
		mcpArgs = append(mcpArgs, "-allow-images")
	}
	return mcpArgs
}

func resolveWeaveCommand(explicit string) string {
	command := strings.TrimSpace(explicit)
	if command != "" {
		return command
	}
	if exe, exeErr := os.Executable(); exeErr == nil && exe != "" {
		return exe
	}
	return "weave"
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
	spec, ok := agentcontract.LookupClient(clientName)
	if !ok {
		return "", fmt.Errorf("unsupported MCP client %q (choose %s)", clientName, strings.Join(supportedClientIDs(), ", "))
	}
	home, err := os.UserHomeDir()
	if err != nil && spec.ID != "vscode" {
		return "", err
	}
	switch spec.ID {
	case "claude":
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
	case "claude-code":
		return filepath.Join(home, ".claude.json"), nil
	case "cursor":
		return filepath.Join(home, ".cursor", "mcp.json"), nil
	case "codex":
		return filepath.Join(home, ".codex", "config.toml"), nil
	case "vscode":
		return filepath.Abs(filepath.Join(".vscode", "mcp.json"))
	case "antigravity":
		return filepath.Join(home, ".gemini", "antigravity", "mcp_config.json"), nil
	default:
		return "", fmt.Errorf("unsupported MCP client %q (choose %s)", clientName, strings.Join(supportedClientIDs(), ", "))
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

func mergeRequestedProjectIDs(single int64, list []int64) ([]int64, error) {
	var out []int64
	if single < 0 {
		return nil, errors.New("--project-id must be a positive integer")
	}
	if single > 0 {
		out = append(out, single)
	}
	for _, id := range list {
		if id <= 0 {
			return nil, errors.New("--project-id must be a positive integer")
		}
		if !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	return out, nil
}

func resolveInstallProjectIDs(ctx context.Context, dbPath string, requestedIDs []int64, existing runtimeinfo.PersistedGrant, existingFound bool) ([]int64, error) {
	dbExists := false
	if dbPath != "" {
		if st, err := os.Stat(dbPath); err == nil && !st.IsDir() {
			dbExists = true
		}
	}
	if len(requestedIDs) > 0 {
		if dbExists {
			store, err := workspace.Open(ctx, dbPath)
			if err != nil {
				return nil, fmt.Errorf("open workspace database %s: %w", dbPath, err)
			}
			defer store.Close()
			for _, id := range requestedIDs {
				if _, err := store.AgentProject(ctx, id); err != nil {
					return nil, fmt.Errorf("project %d not found in %s: %w", id, dbPath, err)
				}
			}
		}
		return slices.Clone(requestedIDs), nil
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

// --- weave mcp install ---

type mcpInstallOptions struct {
	Client     string
	ConfigPath string
	DBPath     string
	RuntimeDir string
	Command    string
	ProjectID  int64
	ProjectIDs []int64
	Write      bool
	Images     bool
	DryRun     bool
	JSONOutput bool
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
	var projectIDs int64ListFlag
	fs.StringVar(&opts.Client, "client", "", fmt.Sprintf("target MCP client: %s", strings.Join(supportedClientIDs(), ", ")))
	fs.StringVar(&opts.ConfigPath, "config", "", "explicit path to the client's MCP config file")
	fs.StringVar(&opts.DBPath, "db", "", "path to workspace SQLite database")
	fs.StringVar(&opts.RuntimeDir, "runtime-dir", "", "explicit runtime directory for agent-grant.json and runtime.json")
	fs.StringVar(&opts.Command, "command", "", "explicit path to the weave binary")
	fs.Var(&projectIDs, "project-id", "project ID to grant access to (repeatable)")
	fs.BoolVar(&opts.Write, "write", false, "grant write permissions (claim, update, release, focus, submit, batch-mutate)")
	fs.BoolVar(&opts.Images, "images", false, "grant task image read/attach permissions")
	fs.BoolVar(&opts.DryRun, "dry-run", false, "print planned grant and merged config without modifying files")
	fs.BoolVar(&opts.JSONOutput, "json", false, "output result as JSON")
	fs.BoolVar(&opts.Demo, "demo", false, "target the isolated Weave Demo workspace")
	fs.BoolVar(&opts.Preview, "preview", false, "target the isolated Weave Preview workspace")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if fs.NArg() != 0 {
		return fmt.Errorf("unexpected positional arguments (usage: weave mcp install --client %s [flags])", supportedClientListText())
	}
	opts.ProjectIDs = []int64(projectIDs)
	res, err := executeMCPInstall(ctx, opts)
	if err != nil {
		return err
	}
	if opts.JSONOutput {
		return writeJSONIndented(stdout, res)
	}
	mode := permissionModeText(res.AllowWrite, res.AllowImages)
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

func executeMCPInstall(ctx context.Context, opts mcpInstallOptions) (mcpInstallResult, error) {
	spec, err := resolveClientSpec(opts.Client)
	if err != nil {
		return mcpInstallResult{}, err
	}
	requestedIDs, err := mergeRequestedProjectIDs(opts.ProjectID, opts.ProjectIDs)
	if err != nil {
		return mcpInstallResult{}, err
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
		configPath, err = defaultClientConfigPath(spec.ID)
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
	projectIDs, err := resolveInstallProjectIDs(ctx, dbPath, requestedIDs, existingGrant, existingFound)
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

	command := resolveWeaveCommand(opts.Command)
	serverName := serverNameForProfile(opts.Demo, opts.Preview)
	mcpArgs := buildLaunchArgs(opts.Demo, opts.Preview, customRuntime, runtimeDir, opts.Write, opts.Images)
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
	if spec.Format == "toml" {
		merged, err = mergeCodexTOMLConfig(existingConfig, serverName, command, mcpArgs, env)
	} else {
		merged, err = mergeJSONMCPConfigForRoot(existingConfig, spec.RootKey, serverName, command, mcpArgs, env)
	}
	if err != nil {
		return mcpInstallResult{}, fmt.Errorf("merge %s config %s: %w", spec.ID, configPath, err)
	}

	grantPath := filepath.Join(runtimeDir, runtimeinfo.GrantFileName)
	res := mcpInstallResult{
		Client:      spec.ID,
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

// --- weave mcp uninstall ---

type mcpUninstallOptions struct {
	Client     string
	ConfigPath string
	DryRun     bool
	JSONOutput bool
	Demo       bool
	Preview    bool
}

type mcpUninstallResult struct {
	Client     string `json:"client"`
	ServerName string `json:"serverName"`
	ConfigPath string `json:"configPath"`
	BackupPath string `json:"backupPath,omitempty"`
	Removed    bool   `json:"removed"`
	DryRun     bool   `json:"dryRun"`
	Preview    string `json:"preview,omitempty"`
}

func runMCPUninstall(_ context.Context, _ string, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("weave mcp uninstall", flag.ContinueOnError)
	fs.SetOutput(stdout)
	var opts mcpUninstallOptions
	fs.StringVar(&opts.Client, "client", "", fmt.Sprintf("target MCP client: %s", strings.Join(supportedClientIDs(), ", ")))
	fs.StringVar(&opts.ConfigPath, "config", "", "explicit path to the client's MCP config file")
	fs.BoolVar(&opts.DryRun, "dry-run", false, "preview config removal without modifying files")
	fs.BoolVar(&opts.JSONOutput, "json", false, "output result as JSON")
	fs.BoolVar(&opts.Demo, "demo", false, "target the isolated Weave Demo workspace")
	fs.BoolVar(&opts.Preview, "preview", false, "target the isolated Weave Preview workspace")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if fs.NArg() != 0 {
		return fmt.Errorf("unexpected positional arguments (usage: weave mcp uninstall --client %s [flags])", supportedClientListText())
	}
	res, err := executeMCPUninstall(opts)
	if err != nil {
		return err
	}
	if opts.JSONOutput {
		return writeJSONIndented(stdout, res)
	}
	if !res.Removed {
		fmt.Fprintf(stdout, "Weave MCP server %q is not registered in %s (%s)\n", res.ServerName, res.Client, res.ConfigPath)
		return nil
	}
	if res.DryRun {
		fmt.Fprintf(stdout, "[dry-run] Would remove %q from %s (%s)\n", res.ServerName, res.Client, res.ConfigPath)
		fmt.Fprintf(stdout, "\n--- Updated Config Preview ---\n%s", res.Preview)
		if !strings.HasSuffix(res.Preview, "\n") {
			fmt.Fprintln(stdout)
		}
		return nil
	}
	fmt.Fprintf(stdout, "Removed Weave MCP server %q from %s\n", res.ServerName, res.Client)
	fmt.Fprintf(stdout, "  Config:     %s\n", res.ConfigPath)
	if res.BackupPath != "" {
		fmt.Fprintf(stdout, "  Backup:     %s\n", res.BackupPath)
	}
	fmt.Fprintln(stdout, "  Note:       agent-grant.json was left intact (other clients may share it).")
	return nil
}

func executeMCPUninstall(opts mcpUninstallOptions) (mcpUninstallResult, error) {
	if opts.Demo && opts.Preview {
		return mcpUninstallResult{}, errors.New("--demo and --preview use separate workspaces")
	}
	spec, err := resolveClientSpec(opts.Client)
	if err != nil {
		return mcpUninstallResult{}, err
	}
	configPath := expandUserPath(strings.TrimSpace(opts.ConfigPath))
	if configPath == "" {
		configPath, err = defaultClientConfigPath(spec.ID)
		if err != nil {
			return mcpUninstallResult{}, err
		}
	} else {
		configPath, err = filepath.Abs(configPath)
		if err != nil {
			return mcpUninstallResult{}, err
		}
	}
	serverName := serverNameForProfile(opts.Demo, opts.Preview)
	res := mcpUninstallResult{
		Client:     spec.ID,
		ServerName: serverName,
		ConfigPath: configPath,
		DryRun:     opts.DryRun,
	}

	existing, err := os.ReadFile(configPath)
	if errors.Is(err, os.ErrNotExist) {
		return res, nil
	}
	if err != nil {
		return mcpUninstallResult{}, fmt.Errorf("read target config %s: %w", configPath, err)
	}

	var updated []byte
	var removed bool
	if spec.Format == "toml" {
		updated, removed = removeCodexTOMLConfig(existing, serverName)
	} else {
		updated, removed, err = removeJSONMCPConfigForRoot(existing, spec.RootKey, serverName)
		if err != nil {
			return mcpUninstallResult{}, fmt.Errorf("update %s config %s: %w", spec.ID, configPath, err)
		}
	}
	res.Removed = removed
	if !removed {
		return res, nil
	}
	if opts.DryRun {
		res.Preview = string(updated)
		return res, nil
	}
	backupPath := configPath + ".bak"
	if err := writeFileAtomically(backupPath, existing, 0600); err != nil {
		return mcpUninstallResult{}, fmt.Errorf("write config backup %s: %w", backupPath, err)
	}
	res.BackupPath = backupPath
	if err := writeFileAtomically(configPath, updated, 0600); err != nil {
		return mcpUninstallResult{}, fmt.Errorf("write client config %s: %w", configPath, err)
	}
	return res, nil
}

// --- weave mcp print ---

type mcpPrintOptions struct {
	Client     string
	DBPath     string
	RuntimeDir string
	Command    string
	ProjectIDs []int64
	Write      bool
	Images     bool
	Demo       bool
	Preview    bool
	JSONOutput bool
}

type mcpPrintResult struct {
	Client       string   `json:"client"`
	Format       string   `json:"format"`
	RootKey      string   `json:"rootKey"`
	ServerName   string   `json:"serverName"`
	ConfigPath   string   `json:"configPath"`
	Command      string   `json:"command"`
	Args         []string `json:"args"`
	ProjectIDs   []int64  `json:"projectIds,omitempty"`
	AllowWrite   bool     `json:"allowWrite"`
	AllowImages  bool     `json:"allowImages"`
	TokenPreview string   `json:"tokenPreview,omitempty"`
	TokenWarning string   `json:"tokenWarning,omitempty"`
	HasLiveToken bool     `json:"hasLiveToken"`
	Snippet      string   `json:"snippet"`
}

func runMCPPrint(_ context.Context, _ string, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("weave mcp print", flag.ContinueOnError)
	fs.SetOutput(stdout)
	var opts mcpPrintOptions
	var projectIDs int64ListFlag
	fs.StringVar(&opts.Client, "client", "", fmt.Sprintf("target MCP client: %s", strings.Join(supportedClientIDs(), ", ")))
	fs.StringVar(&opts.DBPath, "db", "", "path to workspace SQLite database")
	fs.StringVar(&opts.RuntimeDir, "runtime-dir", "", "explicit runtime directory")
	fs.StringVar(&opts.Command, "command", "", "explicit path to the weave binary")
	fs.Var(&projectIDs, "project-id", "project ID context (repeatable)")
	fs.BoolVar(&opts.Write, "write", false, "omit -read-only in printed launch args")
	fs.BoolVar(&opts.Images, "images", false, "include -allow-images in printed launch args")
	fs.BoolVar(&opts.Demo, "demo", false, "target the isolated Weave Demo workspace")
	fs.BoolVar(&opts.Preview, "preview", false, "target the isolated Weave Preview workspace")
	fs.BoolVar(&opts.JSONOutput, "json", false, "output snippet and metadata as JSON")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if fs.NArg() != 0 {
		return fmt.Errorf("unexpected positional arguments (usage: weave mcp print --client %s [flags])", supportedClientListText())
	}
	opts.ProjectIDs = []int64(projectIDs)
	res, err := buildMCPPrintResult(opts)
	if err != nil {
		return err
	}
	if opts.JSONOutput {
		return writeJSONIndented(stdout, res)
	}
	if res.TokenWarning != "" {
		fmt.Fprintf(stdout, "# %s (token=%s)\n", res.TokenWarning, res.TokenPreview)
	}
	fmt.Fprintf(stdout, "# Target: %s (%s)\n", res.Client, res.ConfigPath)
	fmt.Fprint(stdout, res.Snippet)
	if !strings.HasSuffix(res.Snippet, "\n") {
		fmt.Fprintln(stdout)
	}
	return nil
}

func buildMCPPrintResult(opts mcpPrintOptions) (mcpPrintResult, error) {
	spec, err := resolveClientSpec(opts.Client)
	if err != nil {
		return mcpPrintResult{}, err
	}
	_, runtimeDir, customRuntime, err := resolveWorkspaceAndRuntime(opts.DBPath, opts.RuntimeDir, opts.Demo, opts.Preview)
	if err != nil {
		return mcpPrintResult{}, err
	}
	configPath, err := defaultClientConfigPath(spec.ID)
	if err != nil {
		return mcpPrintResult{}, err
	}
	command := resolveWeaveCommand(opts.Command)
	serverName := serverNameForProfile(opts.Demo, opts.Preview)
	mcpArgs := buildLaunchArgs(opts.Demo, opts.Preview, customRuntime, runtimeDir, opts.Write, opts.Images)

	tokenValue := "<ENABLE_MCP_IN_WEAVE_SETTINGS>"
	hasLiveToken := false
	tokenPreview := ""
	tokenWarning := "Placeholder token shown; enable MCP in Weave settings or run `weave mcp install` to generate agent-grant.json."
	if grant, found, gerr := runtimeinfo.ReadGrant(runtimeDir); gerr == nil && found && grant.Enabled && isValidGrantToken(grant.Token) {
		tokenValue = grant.Token
		hasLiveToken = true
		tokenPreview = redactToken(grant.Token)
		tokenWarning = "Snippet contains live WEAVE_AGENT_TOKEN from agent-grant.json; do not commit this config to source control."
	}
	env := map[string]string{"WEAVE_AGENT_TOKEN": tokenValue}

	var snippet []byte
	if spec.Format == "toml" {
		snippet = []byte(formatCodexServerTOML(serverName, command, mcpArgs, env))
	} else {
		snippet, err = mergeJSONMCPConfigForRoot(nil, spec.RootKey, serverName, command, mcpArgs, env)
		if err != nil {
			return mcpPrintResult{}, err
		}
	}

	return mcpPrintResult{
		Client:       spec.ID,
		Format:       spec.Format,
		RootKey:      spec.RootKey,
		ServerName:   serverName,
		ConfigPath:   configPath,
		Command:      command,
		Args:         mcpArgs,
		ProjectIDs:   slices.Clone(opts.ProjectIDs),
		AllowWrite:   opts.Write,
		AllowImages:  opts.Images,
		TokenPreview: tokenPreview,
		TokenWarning: tokenWarning,
		HasLiveToken: hasLiveToken,
		Snippet:      string(snippet),
	}, nil
}

// --- weave mcp schema ---

func runMCPSchema(version string, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("weave mcp schema", flag.ContinueOnError)
	fs.SetOutput(stdout)
	jsonFlag := fs.Bool("json", true, "output Weave Agent Standard manifest as JSON")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if fs.NArg() != 0 {
		return errors.New("unexpected positional arguments (usage: weave mcp schema [--json])")
	}
	_ = jsonFlag
	manifest := agentcontract.BuildManifest(version, 0, false)
	return writeJSONIndented(stdout, manifest)
}

// --- weave mcp doctor ---

type mcpDoctorCheck struct {
	Name    string `json:"name"`
	Status  string `json:"status"` // pass | warn | fail
	Message string `json:"message"`
	Detail  string `json:"detail,omitempty"`
}

type mcpDoctorReport struct {
	OK              bool             `json:"ok"`
	Status          string           `json:"status"` // pass | warn | fail
	ServerName      string           `json:"serverName"`
	StandardVersion string           `json:"standardVersion"`
	SchemaVersion   int              `json:"schemaVersion"`
	RuntimeDir      string           `json:"runtimeDir"`
	TokenPreview    string           `json:"tokenPreview,omitempty"`
	Checks          []mcpDoctorCheck `json:"checks"`
}

type mcpDoctorOptions struct {
	DBPath      string
	RuntimeDir  string
	Demo        bool
	Preview     bool
	JSONOutput  bool
	ClientPaths map[string]string
}

func runMCPDoctor(ctx context.Context, _ string, args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("weave mcp doctor", flag.ContinueOnError)
	fs.SetOutput(stdout)
	var opts mcpDoctorOptions
	fs.StringVar(&opts.DBPath, "db", "", "path to workspace SQLite database")
	fs.StringVar(&opts.RuntimeDir, "runtime-dir", "", "explicit runtime directory")
	fs.BoolVar(&opts.Demo, "demo", false, "diagnose the isolated Weave Demo workspace")
	fs.BoolVar(&opts.Preview, "preview", false, "diagnose the isolated Weave Preview workspace")
	fs.BoolVar(&opts.JSONOutput, "json", false, "output diagnostics as JSON")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if fs.NArg() != 0 {
		return errors.New("unexpected positional arguments (usage: weave mcp doctor [--db <path>] [--runtime-dir <dir>] [--demo|--preview] [--json])")
	}
	report, err := collectMCPDoctor(ctx, opts)
	if err != nil {
		return err
	}
	if opts.JSONOutput {
		return writeJSONIndented(stdout, report)
	}
	writeMCPDoctorHuman(stdout, report)
	return nil
}

func checkPrivateFilePerm(path string, expected os.FileMode) (status, msg string) {
	if runtime.GOOS == "windows" {
		return "pass", "permissions check skipped on Windows"
	}
	st, err := os.Stat(path)
	if err != nil {
		return "fail", err.Error()
	}
	perm := st.Mode().Perm()
	if perm != expected {
		return "warn", fmt.Sprintf("permissions are %04o (expected %04o)", perm, expected)
	}
	return "pass", fmt.Sprintf("permissions %04o", perm)
}

func probeLocalCapabilities(ctx context.Context, port int, token string) (capabilitiesResponse, int, error) {
	probeCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(probeCtx, http.MethodGet, "http://127.0.0.1:"+strconv.Itoa(port)+apiPrefix+"/capabilities", nil)
	if err != nil {
		return capabilitiesResponse{}, 0, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	c := &http.Client{Timeout: 1500 * time.Millisecond}
	resp, err := c.Do(req)
	if err != nil {
		return capabilitiesResponse{}, 0, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return capabilitiesResponse{}, resp.StatusCode, err
	}
	if resp.StatusCode != http.StatusOK {
		apiErr := parseAPIErrorBody(resp.StatusCode, raw)
		return capabilitiesResponse{}, resp.StatusCode, errors.New(sanitizeSecretText(apiErr.Error(), token))
	}
	var caps capabilitiesResponse
	if err := json.Unmarshal(raw, &caps); err != nil {
		return capabilitiesResponse{}, resp.StatusCode, err
	}
	return caps, resp.StatusCode, nil
}

func collectMCPDoctor(ctx context.Context, opts mcpDoctorOptions) (mcpDoctorReport, error) {
	_, runtimeDir, _, err := resolveWorkspaceAndRuntime(opts.DBPath, opts.RuntimeDir, opts.Demo, opts.Preview)
	if err != nil {
		return mcpDoctorReport{}, err
	}
	report := mcpDoctorReport{
		OK:              true,
		Status:          "pass",
		ServerName:      serverNameForProfile(opts.Demo, opts.Preview),
		StandardVersion: agentcontract.StandardVersion,
		SchemaVersion:   agentcontract.SchemaVersion,
		RuntimeDir:      runtimeDir,
	}
	add := func(name, status, message, detail string) {
		report.Checks = append(report.Checks, mcpDoctorCheck{
			Name:    name,
			Status:  status,
			Message: message,
			Detail:  detail,
		})
		if status == "fail" {
			report.OK = false
			report.Status = "fail"
		} else if status == "warn" && report.Status == "pass" {
			report.Status = "warn"
		}
	}

	// 1. Runtime directory permissions.
	if st, serr := os.Stat(runtimeDir); serr != nil {
		if errors.Is(serr, os.ErrNotExist) {
			add("runtime_dir", "warn", "runtime directory does not exist yet", runtimeDir)
		} else {
			add("runtime_dir", "fail", "cannot access runtime directory", serr.Error())
		}
	} else if !st.IsDir() {
		add("runtime_dir", "fail", "runtime path is not a directory", runtimeDir)
	} else {
		pStatus, pMsg := checkPrivateFilePerm(runtimeDir, 0700)
		add("runtime_dir", pStatus, "runtime directory "+pMsg, runtimeDir)
	}

	// 2. runtime.json check.
	rtPath := filepath.Join(runtimeDir, runtimeinfo.RuntimeFileName)
	var rtInfo runtimeinfo.RuntimeInfo
	rtOK := false
	rt, rerr := runtimeinfo.ReadRuntime(runtimeDir)
	if rerr != nil {
		if errors.Is(rerr, os.ErrNotExist) {
			add("runtime_file", "fail", "runtime.json not found (is Weave running?)", rtPath)
		} else {
			add("runtime_file", "fail", "invalid runtime.json: "+rerr.Error(), rtPath)
		}
	} else {
		rtInfo = rt
		rtOK = true
		pStatus, pMsg := checkPrivateFilePerm(rtPath, 0600)
		detail := fmt.Sprintf("%s (127.0.0.1:%d, pid=%d, protocol=v%s)", rtPath, rt.Port, rt.PID, rt.ProtocolVersion)
		if pStatus == "warn" {
			add("runtime_file", "warn", "runtime.json readable, "+pMsg, detail)
		} else {
			add("runtime_file", "pass", "runtime.json valid, "+pMsg, detail)
		}
	}

	// 3. agent-grant.json check.
	grantPath := filepath.Join(runtimeDir, runtimeinfo.GrantFileName)
	var activeToken string
	grant, found, gerr := runtimeinfo.ReadGrant(runtimeDir)
	if gerr != nil {
		add("grant_file", "fail", "invalid agent-grant.json: "+sanitizeSecretText(gerr.Error(), grant.Token), grantPath)
	} else if !found {
		add("grant_file", "fail", "agent-grant.json not found (enable MCP in Weave settings or run `weave mcp install`)", grantPath)
	} else {
		report.TokenPreview = redactToken(grant.Token)
		pStatus, pMsg := checkPrivateFilePerm(grantPath, 0600)
		if !grant.Enabled {
			add("grant_file", "fail", "agent grant is disabled", grantPath)
		} else if !isValidGrantToken(grant.Token) {
			add("grant_file", "fail", "agent grant token is missing or invalid", grantPath)
		} else {
			activeToken = grant.Token
			mode := permissionModeText(grant.AllowWrite, grant.AllowImages)
			detail := fmt.Sprintf("%s (projects=%v, permissions=%s, token=%s)", grantPath, grantProjectIDs(grant), mode, report.TokenPreview)
			if pStatus == "warn" {
				add("grant_file", "warn", "agent-grant.json active, "+pMsg, detail)
			} else {
				add("grant_file", "pass", "agent-grant.json active, "+pMsg, detail)
			}
		}
	}

	// 4. Local /api/agent/v1/capabilities reachability & version match.
	if rtOK && activeToken != "" {
		caps, statusCode, cerr := probeLocalCapabilities(ctx, rtInfo.Port, activeToken)
		if cerr != nil {
			detail := sanitizeSecretText(cerr.Error(), activeToken)
			if statusCode > 0 {
				add("capabilities", "fail", fmt.Sprintf("capabilities endpoint returned HTTP %d", statusCode), detail)
			} else {
				add("capabilities", "fail", "capabilities endpoint unreachable", detail)
			}
			// Fall back to /api/health to pinpoint backend vs token issue.
			if healthy, herr := probeLocalHealth(ctx, rtInfo.Port); healthy {
				add("health", "pass", "local /api/health reachable (token or scope mismatch likely)", fmt.Sprintf("http://127.0.0.1:%d/api/health", rtInfo.Port))
			} else {
				add("health", "fail", "local /api/health unreachable", herr)
			}
		} else {
			mode := permissionModeText(caps.AllowWrite, caps.AllowImages)
			detail := fmt.Sprintf("protocol=v%s, standard=%s, schema=v%d, projects=%v, permissions=%s, fts5=%t",
				caps.ProtocolVersion, caps.StandardVersion, caps.SchemaVersion, caps.ProjectIDs, mode, caps.FTS5)
			add("capabilities", "pass", "agent capabilities endpoint reachable", detail)

			if caps.ProtocolVersion != agentcontract.HTTPProtocolVersion {
				add("protocol_version", "warn", fmt.Sprintf("HTTP protocol version mismatch (got %q, expected %q)", caps.ProtocolVersion, agentcontract.HTTPProtocolVersion), detail)
			}
			if caps.StandardVersion != "" && caps.StandardVersion != agentcontract.StandardVersion {
				add("standard_version", "warn", fmt.Sprintf("standard version mismatch (got %q, expected %q)", caps.StandardVersion, agentcontract.StandardVersion), detail)
			}
			if caps.SchemaVersion != 0 && caps.SchemaVersion != agentcontract.SchemaVersion {
				add("schema_version", "warn", fmt.Sprintf("schema version mismatch (got v%d, expected v%d)", caps.SchemaVersion, agentcontract.SchemaVersion), detail)
			}
		}
	} else if rtOK {
		if healthy, herr := probeLocalHealth(ctx, rtInfo.Port); healthy {
			add("health", "pass", "local /api/health reachable", fmt.Sprintf("http://127.0.0.1:%d/api/health", rtInfo.Port))
		} else {
			add("health", "fail", "local /api/health unreachable", herr)
		}
		add("capabilities", "warn", "skipped capabilities probe because no active valid grant was found", grantPath)
	}

	// 5. Client installation scan.
	installed := []string{}
	for _, spec := range agentcontract.Clients() {
		cfgPath := ""
		if opts.ClientPaths != nil && opts.ClientPaths[spec.ID] != "" {
			cfgPath = opts.ClientPaths[spec.ID]
		} else {
			cfgPath, _ = defaultClientConfigPath(spec.ID)
		}
		if _, found := inspectClientConfigInstalled(spec.ID, cfgPath, report.ServerName); found {
			installed = append(installed, spec.ID)
		}
	}
	if len(installed) > 0 {
		add("clients", "pass", fmt.Sprintf("registered in %d client(s): %s", len(installed), strings.Join(installed, ", ")), "")
	} else {
		add("clients", "warn", "no MCP client registrations detected in default config paths", "run `weave mcp install --client <id>` to register")
	}
	return report, nil
}

func grantProjectIDs(grant runtimeinfo.PersistedGrant) []int64 {
	if len(grant.ProjectIDs) > 0 {
		return grant.ProjectIDs
	}
	if grant.ProjectID > 0 {
		return []int64{grant.ProjectID}
	}
	return nil
}

func writeMCPDoctorHuman(w io.Writer, r mcpDoctorReport) {
	fmt.Fprintf(w, "Weave MCP Doctor (server: %s, standard: v%s, status: %s)\n", r.ServerName, r.StandardVersion, strings.ToUpper(r.Status))
	fmt.Fprintf(w, "  Runtime dir: %s\n", r.RuntimeDir)
	for _, c := range r.Checks {
		label := strings.ToUpper(c.Status)
		if c.Detail != "" {
			fmt.Fprintf(w, "  [%-4s] %-16s %s — %s\n", label, c.Name, c.Message, c.Detail)
		} else {
			fmt.Fprintf(w, "  [%-4s] %-16s %s\n", label, c.Name, c.Message)
		}
	}
}

// --- File atomic writes & JSON/TOML config helpers ---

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
	return mergeJSONMCPConfigForRoot(existing, "mcpServers", serverName, command, args, env)
}

func marshalJSONUnescaped(root map[string]any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(root); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func mergeJSONMCPConfigForRoot(existing []byte, rootKey, serverName, command string, args []string, env map[string]string) ([]byte, error) {
	if rootKey == "" {
		rootKey = "mcpServers"
	}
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
	if rawServers, exists := root[rootKey]; exists && rawServers != nil {
		asMap, ok := rawServers.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("existing %q field is not a JSON object", rootKey)
		}
		servers = asMap
	} else {
		servers = make(map[string]any)
	}
	entry := map[string]any{
		"command": command,
		"args":    args,
		"env":     env,
	}
	if rootKey == "servers" {
		entry["type"] = "stdio"
	}
	servers[serverName] = entry
	root[rootKey] = servers
	return marshalJSONUnescaped(root)
}

func removeJSONMCPConfigForRoot(existing []byte, rootKey, serverName string) ([]byte, bool, error) {
	if rootKey == "" {
		rootKey = "mcpServers"
	}
	trimmed := bytes.TrimSpace(existing)
	if len(trimmed) == 0 {
		return existing, false, nil
	}
	var root map[string]any
	if err := json.Unmarshal(trimmed, &root); err != nil {
		return nil, false, fmt.Errorf("existing JSON is invalid: %w", err)
	}
	rawServers, exists := root[rootKey]
	if !exists || rawServers == nil {
		return existing, false, nil
	}
	servers, ok := rawServers.(map[string]any)
	if !ok {
		return nil, false, fmt.Errorf("existing %q field is not a JSON object", rootKey)
	}
	if _, found := servers[serverName]; !found {
		return existing, false, nil
	}
	delete(servers, serverName)
	root[rootKey] = servers
	encoded, err := marshalJSONUnescaped(root)
	if err != nil {
		return nil, false, err
	}
	return encoded, true, nil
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
	return len(parts) >= 2 && parts[0] == "mcp_servers" && parts[1] == serverName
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

func stripCodexServerTables(existing []byte, serverName string) (kept []string, removed bool) {
	normalized := strings.ReplaceAll(string(existing), "\r\n", "\n")
	if strings.TrimSpace(normalized) == "" {
		return nil, false
	}
	skip := false
	for _, line := range strings.Split(normalized, "\n") {
		if header, ok := parseTOMLSectionHeader(line); ok {
			skip = isMatchingCodexServerTable(header, serverName)
			if skip {
				removed = true
			}
		}
		if !skip {
			kept = append(kept, line)
		}
	}
	for len(kept) > 0 && strings.TrimSpace(kept[len(kept)-1]) == "" {
		kept = kept[:len(kept)-1]
	}
	return kept, removed
}

func mergeCodexTOMLConfig(existing []byte, serverName, command string, args []string, env map[string]string) ([]byte, error) {
	kept, _ := stripCodexServerTables(existing, serverName)
	var out strings.Builder
	if len(kept) > 0 {
		out.WriteString(strings.Join(kept, "\n"))
		out.WriteString("\n\n")
	}
	out.WriteString(formatCodexServerTOML(serverName, command, args, env))
	return []byte(out.String()), nil
}

func removeCodexTOMLConfig(existing []byte, serverName string) ([]byte, bool) {
	kept, removed := stripCodexServerTables(existing, serverName)
	if !removed {
		return existing, false
	}
	if len(kept) == 0 {
		return []byte{}, true
	}
	return []byte(strings.Join(kept, "\n") + "\n"), true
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
		return errors.New("unexpected positional arguments (usage: weave mcp status [--db <path>] [--runtime-dir <dir>] [--demo|--preview] [--json])")
	}

	report, err := collectMCPStatus(ctx, opts)
	if err != nil {
		return err
	}
	if opts.JSONOutput {
		return writeJSONIndented(stdout, report)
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
	spec, ok := agentcontract.LookupClient(clientName)
	if !ok {
		return false, false
	}
	raw, err := os.ReadFile(configPath)
	if err != nil {
		return false, false
	}
	if spec.Format == "toml" {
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
	servers, ok := doc[spec.RootKey].(map[string]any)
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
	clients := agentcontract.Clients()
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
		Clients: make([]mcpClientStatus, 0, len(clients)),
	}

	if grant, found, gerr := runtimeinfo.ReadGrant(runtimeDir); gerr == nil && found {
		report.Grant.Configured = true
		report.Grant.Enabled = grant.Enabled
		report.Grant.ProjectIDs = grantProjectIDs(grant)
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

	for _, spec := range clients {
		cfgPath := ""
		if opts.ClientPaths != nil && opts.ClientPaths[spec.ID] != "" {
			cfgPath = opts.ClientPaths[spec.ID]
		} else {
			cfgPath, _ = defaultClientConfigPath(spec.ID)
		}
		exists, installed := inspectClientConfigInstalled(spec.ID, cfgPath, serverName)
		report.Clients = append(report.Clients, mcpClientStatus{
			Client:       spec.ID,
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
		mode := permissionModeText(r.Grant.AllowWrite, r.Grant.AllowImages)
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
