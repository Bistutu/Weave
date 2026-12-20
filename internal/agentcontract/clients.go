package agentcontract

import (
	"slices"
	"strings"
)

// ClientConfigPaths lists standard per-OS user configuration file locations.
type ClientConfigPaths struct {
	Darwin  string `json:"darwin,omitempty"`
	Linux   string `json:"linux,omitempty"`
	Windows string `json:"windows,omitempty"`
}

// ClientSpec describes a supported MCP client integration target.
type ClientSpec struct {
	ID                string            `json:"id"`
	DisplayName       string            `json:"displayName"`
	Format            string            `json:"format"`
	RootKey           string            `json:"rootKey"`
	DefaultFilename   string            `json:"defaultFilename"`
	ConfigPaths       ClientConfigPaths `json:"configPaths,omitempty"`
	ProjectConfigPath string            `json:"projectConfigPath,omitempty"`
	Notes             string            `json:"notes,omitempty"`
	Aliases           []string          `json:"aliases,omitempty"`
}

var clientCatalog = []ClientSpec{
	{
		ID:              "claude",
		DisplayName:     "Claude Desktop",
		Format:          "json",
		RootKey:         "mcpServers",
		DefaultFilename: "claude_desktop_config.json",
		ConfigPaths: ClientConfigPaths{
			Darwin:  "~/Library/Application Support/Claude/claude_desktop_config.json",
			Linux:   "~/.config/Claude/claude_desktop_config.json",
			Windows: `%APPDATA%\Claude\claude_desktop_config.json`,
		},
		Aliases: []string{"claude-desktop", "claude_desktop"},
	},
	{
		ID:              "claude-code",
		DisplayName:     "Claude Code",
		Format:          "json",
		RootKey:         "mcpServers",
		DefaultFilename: ".mcp.json",
		ConfigPaths: ClientConfigPaths{
			Darwin:  "~/.claude.json",
			Linux:   "~/.claude.json",
			Windows: `%USERPROFILE%\.claude.json`,
		},
		ProjectConfigPath: ".mcp.json",
		Notes:             "User scope uses ~/.claude.json; project scope uses .mcp.json.",
		Aliases:           []string{"claude_code", "claudecode"},
	},
	{
		ID:              "cursor",
		DisplayName:     "Cursor",
		Format:          "json",
		RootKey:         "mcpServers",
		DefaultFilename: ".cursor/mcp.json",
		ConfigPaths: ClientConfigPaths{
			Darwin:  "~/.cursor/mcp.json",
			Linux:   "~/.cursor/mcp.json",
			Windows: `%USERPROFILE%\.cursor\mcp.json`,
		},
		ProjectConfigPath: ".cursor/mcp.json",
	},
	{
		ID:              "codex",
		DisplayName:     "Codex",
		Format:          "toml",
		RootKey:         "mcp_servers",
		DefaultFilename: "~/.codex/config.toml",
		ConfigPaths: ClientConfigPaths{
			Darwin:  "~/.codex/config.toml",
			Linux:   "~/.codex/config.toml",
			Windows: `%USERPROFILE%\.codex\config.toml`,
		},
		ProjectConfigPath: ".codex/config.toml",
		Notes:             "Uses TOML table [mcp_servers.<name>].",
	},
	{
		ID:                "vscode",
		DisplayName:       "VS Code",
		Format:            "json",
		RootKey:           "servers",
		DefaultFilename:   ".vscode/mcp.json",
		ProjectConfigPath: ".vscode/mcp.json",
		Notes:             "Workspace MCP configuration uses root key \"servers\" in .vscode/mcp.json.",
		Aliases:           []string{"vs-code", "vs_code", "code"},
	},
	{
		ID:              "antigravity",
		DisplayName:     "Antigravity",
		Format:          "json",
		RootKey:         "mcpServers",
		DefaultFilename: "~/.gemini/antigravity/mcp_config.json",
		ConfigPaths: ClientConfigPaths{
			Darwin:  "~/.gemini/antigravity/mcp_config.json",
			Linux:   "~/.gemini/antigravity/mcp_config.json",
			Windows: `%USERPROFILE%\.gemini\antigravity\mcp_config.json`,
		},
		ProjectConfigPath: ".agents/mcp_config.json",
		Notes:             "User config uses ~/.gemini/antigravity/mcp_config.json; project scope uses .agents/mcp_config.json.",
	},
}

var (
	clientByID = func() map[string]ClientSpec {
		m := make(map[string]ClientSpec, len(clientCatalog))
		for _, c := range clientCatalog {
			m[c.ID] = c
		}
		return m
	}()
	clientAliasMap = func() map[string]string {
		m := make(map[string]string, len(clientCatalog))
		for _, c := range clientCatalog {
			m[c.ID] = c.ID
			for _, alias := range c.Aliases {
				m[alias] = c.ID
			}
		}
		return m
	}()
)

func cloneClient(c ClientSpec) ClientSpec {
	c.Aliases = slices.Clone(c.Aliases)
	return c
}

// Clients returns all 6 supported MCP client specifications in deterministic order.
func Clients() []ClientSpec {
	out := make([]ClientSpec, len(clientCatalog))
	for i, c := range clientCatalog {
		out[i] = cloneClient(c)
	}
	return out
}

// NormalizeClientID lowercases, trims, and resolves known client aliases to
// canonical IDs. Unknown identifiers are returned trimmed and lowercased.
func NormalizeClientID(id string) string {
	cleaned := strings.ToLower(strings.TrimSpace(id))
	if canonical, ok := clientAliasMap[cleaned]; ok {
		return canonical
	}
	return cleaned
}

// LookupClient resolves id (including aliases) to its canonical ClientSpec.
func LookupClient(id string) (ClientSpec, bool) {
	canonical := NormalizeClientID(id)
	c, ok := clientByID[canonical]
	if !ok {
		return ClientSpec{}, false
	}
	return cloneClient(c), true
}
