package agent

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"testing"

	"parallel/internal/agentcontract"
)

func TestManifestDrift(t *testing.T) {
	manifestPath := filepath.Join("..", "..", "contracts", "agent-contract.json")
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		t.Fatalf("read %s: %v (generate with: go run . mcp schema > contracts/agent-contract.json)", manifestPath, err)
	}

	// Ensure strict decoding into agentcontract.Manifest rejects unknown fields or trailing tokens.
	var decoded agentcontract.Manifest
	strictDec := json.NewDecoder(bytes.NewReader(raw))
	strictDec.DisallowUnknownFields()
	if err := strictDec.Decode(&decoded); err != nil {
		t.Fatalf("strict decode %s failed: %v", manifestPath, err)
	}
	if err := strictDec.Decode(&struct{}{}); err != io.EOF {
		t.Fatalf("unexpected trailing JSON data in %s: %v", manifestPath, err)
	}

	if decoded.StandardVersion != agentcontract.StandardVersion {
		t.Fatalf("manifest standardVersion = %q, want %q", decoded.StandardVersion, agentcontract.StandardVersion)
	}
	if decoded.HTTPProtocolVersion != agentcontract.HTTPProtocolVersion {
		t.Fatalf("manifest httpProtocolVersion = %q, want %q", decoded.HTTPProtocolVersion, agentcontract.HTTPProtocolVersion)
	}
	if decoded.SchemaVersion != agentcontract.SchemaVersion {
		t.Fatalf("manifest schemaVersion = %d, want %d", decoded.SchemaVersion, agentcontract.SchemaVersion)
	}
	if decoded.SchemaVersion != 14 {
		t.Fatalf("manifest schemaVersion = %d, want 14", decoded.SchemaVersion)
	}
	if decoded.ServerName != agentcontract.ServerName || decoded.ServerTitle != agentcontract.ServerTitle {
		t.Fatalf("manifest server identity = (%q, %q), want (%q, %q)", decoded.ServerName, decoded.ServerTitle, agentcontract.ServerName, agentcontract.ServerTitle)
	}
	if decoded.Limits.SSERingSize != agentcontract.DefaultLimits().SSERingSize {
		t.Fatalf("manifest limits.sseRingSize = %d, want DefaultLimits()=%d", decoded.Limits.SSERingSize, agentcontract.DefaultLimits().SSERingSize)
	}
	if decoded.Limits.SSERingSize != 4096 {
		t.Fatalf("manifest limits.sseRingSize = %d, want 4096", decoded.Limits.SSERingSize)
	}
	if len(decoded.Tools) != 22 || len(decoded.Resources) != 6 || len(decoded.Prompts) != 4 || len(decoded.Clients) != 6 || len(decoded.Errors) != 14 {
		t.Fatalf(
			"unexpected manifest catalog counts: tools=%d resources=%d prompts=%d clients=%d errors=%d",
			len(decoded.Tools), len(decoded.Resources), len(decoded.Prompts), len(decoded.Clients), len(decoded.Errors),
		)
	}
	var coreTools, mediaTools, legacyTools int
	for _, tool := range decoded.Tools {
		switch tool.Tier {
		case agentcontract.ToolTierCore:
			coreTools++
		case agentcontract.ToolTierMedia:
			mediaTools++
		case agentcontract.ToolTierLegacy:
			legacyTools++
		}
	}
	if coreTools != 15 || mediaTools != 2 || legacyTools != 5 {
		t.Fatalf("unexpected tool tier counts: core=%d media=%d legacy=%d (want 15/2/5)", coreTools, mediaTools, legacyTools)
	}

	var gotMap map[string]any
	if err := json.Unmarshal(raw, &gotMap); err != nil {
		t.Fatalf("unmarshal %s into map: %v", manifestPath, err)
	}

	var wantBuf bytes.Buffer
	if err := writeJSONIndented(&wantBuf, agentcontract.BuildManifest("", 0, false)); err != nil {
		t.Fatalf("encode BuildManifest: %v", err)
	}
	var wantMap map[string]any
	if err := json.Unmarshal(wantBuf.Bytes(), &wantMap); err != nil {
		t.Fatalf("unmarshal BuildManifest into map: %v", err)
	}

	// Runtime/build-specific fields may vary between the exported manifest and test binary.
	for _, field := range []string{"appVersion", "build", "fts5"} {
		delete(gotMap, field)
		delete(wantMap, field)
	}

	if reflect.DeepEqual(gotMap, wantMap) {
		return
	}

	keySet := make(map[string]struct{}, len(gotMap)+len(wantMap))
	for k := range gotMap {
		keySet[k] = struct{}{}
	}
	for k := range wantMap {
		keySet[k] = struct{}{}
	}
	keys := make([]string, 0, len(keySet))
	for k := range keySet {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	var diffKeys []string
	for _, k := range keys {
		gv, gok := gotMap[k]
		wv, wok := wantMap[k]
		if gok != wok || !reflect.DeepEqual(gv, wv) {
			diffKeys = append(diffKeys, k)
		}
	}
	t.Fatalf("contracts/agent-contract.json drifted from agentcontract.BuildManifest on keys %v; regenerate with: go run . mcp schema > contracts/agent-contract.json", diffKeys)
}
