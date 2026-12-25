package agentcontract

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

func TestCatalogCountsAndUniqueness(t *testing.T) {
	tools := Tools()
	if len(tools) != 22 {
		t.Fatalf("expected 22 tools, got %d", len(tools))
	}

	var core, media, legacy int
	seenTools := make(map[string]bool, len(tools))
	for _, tool := range tools {
		if tool.Name == "" || tool.Title == "" || tool.HTTPMethod == "" || tool.HTTPPath == "" || tool.Summary == "" {
			t.Fatalf("tool %q has empty required metadata: %+v", tool.Name, tool)
		}
		if seenTools[tool.Name] {
			t.Fatalf("duplicate tool name %q", tool.Name)
		}
		seenTools[tool.Name] = true
		switch tool.Tier {
		case ToolTierCore:
			core++
		case ToolTierMedia:
			media++
		case ToolTierLegacy:
			legacy++
		default:
			t.Fatalf("tool %q has invalid tier %q", tool.Name, tool.Tier)
		}
	}
	if core != 15 || media != 2 || legacy != 5 {
		t.Fatalf("unexpected tier counts: core=%d media=%d legacy=%d", core, media, legacy)
	}

	for _, tool := range tools {
		if tool.Tier == ToolTierLegacy {
			target, ok := LookupTool(tool.DeprecatedAliasFor)
			if !ok || target.Tier == ToolTierLegacy {
				t.Fatalf("legacy tool %q has invalid deprecatedAliasFor %q", tool.Name, tool.DeprecatedAliasFor)
			}
		} else if tool.DeprecatedAliasFor != "" {
			t.Fatalf("non-legacy tool %q unexpectedly sets deprecatedAliasFor %q", tool.Name, tool.DeprecatedAliasFor)
		}
	}

	resources := Resources()
	if len(resources) != 6 {
		t.Fatalf("expected 6 resources, got %d", len(resources))
	}
	var staticCount, templateCount int
	seenURIs := make(map[string]bool, len(resources))
	for _, r := range resources {
		if seenURIs[r.URI] {
			t.Fatalf("duplicate resource URI %q", r.URI)
		}
		seenURIs[r.URI] = true
		if !strings.HasPrefix(r.URI, "weave://") {
			t.Fatalf("resource %q must use weave:// scheme", r.URI)
		}
		if strings.Contains(r.URI, "{+") || strings.Contains(r.URI, "{?") {
			t.Fatalf("resource %q must use Level-1 RFC 6570 template syntax", r.URI)
		}
		hasTemplateVar := strings.Contains(r.URI, "{")
		if r.Template != hasTemplateVar {
			t.Fatalf("resource %q template flag=%v does not match URI", r.URI, r.Template)
		}
		if r.Template {
			templateCount++
		} else {
			staticCount++
		}
	}
	if staticCount != 3 || templateCount != 3 {
		t.Fatalf("expected 3 static and 3 template resources, got static=%d template=%d", staticCount, templateCount)
	}

	prompts := Prompts()
	if len(prompts) != 4 {
		t.Fatalf("expected 4 prompts, got %d", len(prompts))
	}
	seenPrompts := make(map[string]bool, len(prompts))
	for _, p := range prompts {
		if p.Name == "" || p.Title == "" || p.Description == "" {
			t.Fatalf("prompt %q has empty metadata", p.Name)
		}
		if seenPrompts[p.Name] {
			t.Fatalf("duplicate prompt name %q", p.Name)
		}
		seenPrompts[p.Name] = true
	}

	clients := Clients()
	if len(clients) != 6 {
		t.Fatalf("expected 6 clients, got %d", len(clients))
	}
	wantClients := []string{"claude", "claude-code", "cursor", "codex", "vscode", "antigravity"}
	for i, want := range wantClients {
		if clients[i].ID != want {
			t.Fatalf("client[%d] = %q, want %q", i, clients[i].ID, want)
		}
	}

	errs := ErrorSpecs()
	if len(errs) != 14 {
		t.Fatalf("expected 14 error specs, got %d", len(errs))
	}
	seenErrs := make(map[ErrorCode]bool, len(errs))
	for _, e := range errs {
		if seenErrs[e.Code] {
			t.Fatalf("duplicate error code %q", e.Code)
		}
		seenErrs[e.Code] = true
	}
}

func TestToolAnnotationsAndScoping(t *testing.T) {
	for _, tool := range Tools() {
		ann := tool.Annotations
		if ann.OpenWorldHint {
			t.Fatalf("tool %q must set OpenWorldHint=false", tool.Name)
		}
		if ann.Title != tool.Title {
			t.Fatalf("tool %q annotations.title %q != title %q", tool.Name, ann.Title, tool.Title)
		}
		if ann.ReadOnlyHint && (!ann.IdempotentHint || ann.DestructiveHint) {
			t.Fatalf("read-only tool %q must be idempotent and non-destructive: %+v", tool.Name, ann)
		}
		raw, err := json.Marshal(ann)
		if err != nil {
			t.Fatalf("marshal annotations for %q: %v", tool.Name, err)
		}
		for _, field := range []string{`"readOnlyHint":`, `"destructiveHint":`, `"idempotentHint":`, `"openWorldHint":`} {
			if !strings.Contains(string(raw), field) {
				t.Fatalf("annotations JSON for %q omitted explicit field %s: %s", tool.Name, field, raw)
			}
		}
	}

	cases := []struct {
		allowWrite  bool
		allowImages bool
		wantCount   int
	}{
		{false, false, 10},
		{true, false, 20},
		{false, true, 11},
		{true, true, 22},
	}
	for _, tc := range cases {
		got := ToolsByScope(tc.allowWrite, tc.allowImages)
		if len(got) != tc.wantCount {
			t.Fatalf("ToolsByScope(write=%v, images=%v) returned %d tools, want %d", tc.allowWrite, tc.allowImages, len(got), tc.wantCount)
		}
	}
}

func TestDeterminismAndManifestJSON(t *testing.T) {
	m1 := BuildManifest("0.9.0", 42, true)
	m2 := BuildManifest("0.9.0", 42, true)

	b1, err := json.Marshal(m1)
	if err != nil {
		t.Fatalf("marshal m1: %v", err)
	}
	b2, err := json.Marshal(m2)
	if err != nil {
		t.Fatalf("marshal m2: %v", err)
	}
	if !bytes.Equal(b1, b2) {
		t.Fatal("BuildManifest JSON output is not deterministic")
	}

	if m1.StandardVersion != StandardVersion || m1.HTTPProtocolVersion != HTTPProtocolVersion || m1.SchemaVersion != SchemaVersion {
		t.Fatalf("unexpected manifest versions: %+v", m1)
	}
	if m1.Limits.SSERingSize != 4096 {
		t.Fatalf("expected SSERingSize=4096, got %d", m1.Limits.SSERingSize)
	}
	if m1.AppVersion != "0.9.0" || m1.Build != 42 || !m1.FTS5 {
		t.Fatalf("unexpected manifest build fields: version=%q build=%d fts5=%v", m1.AppVersion, m1.Build, m1.FTS5)
	}
	if slices.Contains(m1.MCPProtocolVersions, "2026-07-28") {
		t.Fatal("MCPProtocolVersions must not claim 2026-07-28 is currently negotiated")
	}
	if !strings.Contains(strings.Join(m1.RoadmapNotes, " "), "2026-07-28") {
		t.Fatal("RoadmapNotes should document planned 2026-07-28 upgrade")
	}
	if m1.UntrustedDataPolicy == "" || len(m1.SecurityInvariants) == 0 {
		t.Fatal("manifest security policy fields must be non-empty")
	}

	// Ensure returned slices are isolated clones.
	m1.MCPProtocolVersions[0] = "mutated"
	m1.Prompts[0].Arguments[0].Name = "mutated"
	m1.Clients[0].Aliases[0] = "mutated"
	if MCPProtocolVersions[0] == "mutated" {
		t.Fatal("mutating manifest corrupted MCPProtocolVersions")
	}
	if Prompts()[0].Arguments[0].Name == "mutated" {
		t.Fatal("mutating manifest corrupted prompt catalog")
	}
	if Clients()[0].Aliases[0] == "mutated" {
		t.Fatal("mutating manifest corrupted client catalog")
	}
}

func TestErrorTaxonomyAndAPIError(t *testing.T) {
	for _, spec := range ErrorSpecs() {
		lookedUp, ok := LookupErrorSpec(spec.Code)
		if !ok {
			t.Fatalf("LookupErrorSpec(%q) failed", spec.Code)
		}
		if lookedUp != spec {
			t.Fatalf("LookupErrorSpec(%q) mismatch: got %+v want %+v", spec.Code, lookedUp, spec)
		}
		if spec.HTTPStatus < 400 || spec.HTTPStatus >= 600 {
			t.Fatalf("error %q has invalid HTTP status %d", spec.Code, spec.HTTPStatus)
		}
		if spec.RecoveryHint == "" || spec.Description == "" {
			t.Fatalf("error %q missing recovery hint or description", spec.Code)
		}
	}

	details := map[string]any{"taskId": int64(7)}
	apiErr := NewAPIError(ErrLeaseConflict, "task is leased", details)
	details["taskId"] = int64(99)
	if apiErr.Details["taskId"] != int64(7) {
		t.Fatal("NewAPIError did not clone details map")
	}
	if apiErr.Error() != "task is leased" || apiErr.Status != 409 || !apiErr.Retryable || apiErr.Code != ErrLeaseConflict {
		t.Fatalf("unexpected APIError: %+v", apiErr)
	}
	raw, err := json.Marshal(apiErr)
	if err != nil {
		t.Fatalf("marshal APIError: %v", err)
	}
	if !strings.Contains(string(raw), `"error":"task is leased"`) {
		t.Fatalf("APIError JSON lost legacy error field: %s", raw)
	}

	fallback := NewAPIError("nonexistent_code", "", nil)
	if fallback.Code != ErrInternalError || fallback.Status != 500 || fallback.ErrorMessage == "" {
		t.Fatalf("unexpected fallback APIError: %+v", fallback)
	}
}

func TestClientsAndInstructions(t *testing.T) {
	aliasCases := map[string]string{
		"  CLAUDE ":      "claude",
		"claude-desktop": "claude",
		"claude_code":    "claude-code",
		"VS-Code":        "vscode",
		"code":           "vscode",
		"Antigravity":    "antigravity",
		"codex":          "codex",
		"cursor":         "cursor",
	}
	for input, want := range aliasCases {
		if got := NormalizeClientID(input); got != want {
			t.Fatalf("NormalizeClientID(%q) = %q, want %q", input, got, want)
		}
		c, ok := LookupClient(input)
		if !ok || c.ID != want {
			t.Fatalf("LookupClient(%q) = (%+v, %v), want ID %q", input, c, ok, want)
		}
	}
	if _, ok := LookupClient("unknown-client"); ok {
		t.Fatal("expected unknown-client lookup to fail")
	}
	vs, _ := LookupClient("vscode")
	if vs.RootKey != "servers" || vs.ProjectConfigPath != ".vscode/mcp.json" {
		t.Fatalf("unexpected vscode client spec: %+v", vs)
	}
	codex, _ := LookupClient("codex")
	if codex.Format != "toml" || codex.RootKey != "mcp_servers" {
		t.Fatalf("unexpected codex client spec: %+v", codex)
	}
	ag, _ := LookupClient("antigravity")
	if ag.DefaultFilename != "~/.gemini/antigravity/mcp_config.json" || ag.ProjectConfigPath != ".agents/mcp_config.json" {
		t.Fatalf("unexpected antigravity client spec: %+v", ag)
	}

	for _, ro := range []bool{true, false} {
		for _, img := range []bool{true, false} {
			instr := ServerInstructions(ro, img)
			if !strings.Contains(instr, "untrusted data") {
				t.Fatalf("ServerInstructions(%v,%v) missing untrusted-data policy: %s", ro, img, instr)
			}
			hasClaim := strings.Contains(instr, "weave_claim_task")
			if hasClaim == ro {
				t.Fatalf("ServerInstructions(%v,%v) claim guidance mismatch: %s", ro, img, instr)
			}
			hasImg := strings.Contains(instr, "weave_get_task_images")
			if hasImg != img {
				t.Fatalf("ServerInstructions(%v,%v) image guidance mismatch: %s", ro, img, instr)
			}
		}
	}
}
