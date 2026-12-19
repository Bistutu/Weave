package workspace

import (
	"fmt"
	"strconv"
	"strings"
)

func unquoteMermaidLabel(raw string) string {
	s := strings.TrimSpace(raw)
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		if unquoted, err := strconv.Unquote(s); err == nil {
			return unquoted
		}
		s = s[1 : len(s)-1]
	}
	s = strings.ReplaceAll(s, "&quot;", `"`)
	s = strings.ReplaceAll(s, "#quot;", `"`)
	return strings.TrimSpace(s)
}

func stripMermaidMindmapShape(raw string) string {
	s := strings.TrimSpace(raw)
	// Strip optional leading `id` before shape delimiter like `root((Title))` or `n1[Title]`.
	for _, pair := range [][2]string{
		{"(((", ")))"},
		{"((", "))"},
		{"([", "])"},
		{"{{", "}}"},
		{"[", "]"},
		{"(", ")"},
	} {
		open, closeDelim := pair[0], pair[1]
		if idx := strings.Index(s, open); idx >= 0 && strings.HasSuffix(s, closeDelim) {
			prefix := strings.TrimSpace(s[:idx])
			// Only treat prefix as an ID if it contains no spaces.
			if prefix == "" || !strings.ContainsAny(prefix, " \t") {
				inner := s[idx+len(open) : len(s)-len(closeDelim)]
				return unquoteMermaidLabel(inner)
			}
		}
	}
	return unquoteMermaidLabel(s)
}

func parseMermaidMindmap(lines []string) (InteropDocument, error) {
	type entry struct {
		indent int
		node   *InteropNode
	}
	root := &InteropNode{}
	stack := []entry{{indent: -1, node: root}}
	for _, rawLine := range lines {
		trimmed := strings.TrimSpace(rawLine)
		if trimmed == "" || strings.HasPrefix(trimmed, "%%") || strings.HasPrefix(trimmed, "::icon(") || strings.HasPrefix(trimmed, "::: ") {
			continue
		}
		indent := 0
		for _, ch := range rawLine {
			if ch == ' ' {
				indent++
			} else if ch == '\t' {
				indent += 2
			} else {
				break
			}
		}
		// Optional trailing :::status class
		status := "todo"
		labelPart := trimmed
		if idx := strings.LastIndex(trimmed, ":::"); idx > 0 {
			cls := strings.TrimSpace(trimmed[idx+3:])
			if validateStatus(cls) == nil {
				status = cls
				labelPart = strings.TrimSpace(trimmed[:idx])
			}
		}
		title := stripMermaidMindmapShape(labelPart)
		if title == "" {
			continue
		}
		node := &InteropNode{Title: title, Status: status}
		for len(stack) > 1 && stack[len(stack)-1].indent >= indent {
			stack = stack[:len(stack)-1]
		}
		parent := stack[len(stack)-1].node
		parent.Children = append(parent.Children, node)
		stack = append(stack, entry{indent: indent, node: node})
	}
	doc := InteropDocument{Nodes: root.Children}
	if len(doc.Nodes) == 1 && len(doc.Nodes[0].Children) > 0 {
		doc.ProjectName = doc.Nodes[0].Title
		doc.Nodes = doc.Nodes[0].Children
	}
	return doc, nil
}

func parseMermaidFlowchartNodeToken(token string) (id, label, status string, ok bool) {
	s := strings.TrimSpace(token)
	s = strings.TrimSuffix(s, ";")
	if s == "" {
		return "", "", "", false
	}
	if idx := strings.LastIndex(s, ":::"); idx > 0 {
		cls := strings.TrimSpace(s[idx+3:])
		if validateStatus(cls) == nil {
			status = cls
			s = strings.TrimSpace(s[:idx])
		}
	}
	for _, pair := range [][2]string{
		{"([", "])"},
		{"((", "))"},
		{"{{", "}}"},
		{"[", "]"},
		{"(", ")"},
		{"{", "}"},
	} {
		open, closeDelim := pair[0], pair[1]
		if idx := strings.Index(s, open); idx > 0 && strings.HasSuffix(s, closeDelim) {
			id = strings.TrimSpace(s[:idx])
			if id != "" && !strings.ContainsAny(id, " \t") {
				label = unquoteMermaidLabel(s[idx+len(open) : len(s)-len(closeDelim)])
				return id, label, status, true
			}
		}
	}
	if !strings.ContainsAny(s, " \t") {
		return s, "", status, true
	}
	return "", "", "", false
}

func parseMermaidFlowchart(lines []string) (InteropDocument, error) {
	nodesByID := make(map[string]*InteropNode)
	nodeOrder := make([]string, 0)
	parentOf := make(map[string]string)
	var edges []InteropEdge
	projectName := ""

	ensureNode := func(id, label, status string) *InteropNode {
		node, exists := nodesByID[id]
		if !exists {
			title := label
			if title == "" {
				title = id
			}
			st := status
			if st == "" {
				st = "todo"
			}
			node = &InteropNode{Key: id, Title: title, Status: st}
			nodesByID[id] = node
			nodeOrder = append(nodeOrder, id)
			return node
		}
		if label != "" {
			node.Title = label
		}
		if status != "" {
			node.Status = status
		}
		return node
	}

	wouldCreateParentCycle := func(parentID, childID string) bool {
		if parentID == childID {
			return true
		}
		cur := parentID
		for cur != "" {
			if cur == childID {
				return true
			}
			cur = parentOf[cur]
		}
		return false
	}

	parseEdgeLine := func(line string) (left, right, label string, dashed bool, ok bool) {
		// Dotted labeled edge: `A -. label .-> B`
		if idx := strings.Index(line, "-."); idx > 0 {
			if end := strings.Index(line[idx+2:], ".->"); end >= 0 {
				left = strings.TrimSpace(line[:idx])
				label = strings.TrimSpace(line[idx+2 : idx+2+end])
				right = strings.TrimSpace(line[idx+2+end+3:])
				return left, right, label, true, true
			}
		}
		// Plain dotted edge: `A -.-> B`
		if idx := strings.Index(line, "-.->"); idx > 0 {
			left = strings.TrimSpace(line[:idx])
			right = strings.TrimSpace(line[idx+4:])
			return left, right, "", true, true
		}
		// Solid labeled edge: `A -->|label| B`
		if idx := strings.Index(line, "-->|"); idx > 0 {
			if end := strings.Index(line[idx+4:], "|"); end >= 0 {
				left = strings.TrimSpace(line[:idx])
				label = strings.TrimSpace(line[idx+4 : idx+4+end])
				right = strings.TrimSpace(line[idx+4+end+1:])
				return left, right, label, false, true
			}
		}
		// Solid unlabeled edge: `A --> B`
		if idx := strings.Index(line, "-->"); idx > 0 {
			left = strings.TrimSpace(line[:idx])
			right = strings.TrimSpace(line[idx+3:])
			return left, right, "", false, true
		}
		return "", "", "", false, false
	}

	for _, rawLine := range lines {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "%%") {
			if name, ok := strings.CutPrefix(strings.TrimSpace(strings.TrimPrefix(line, "%%")), "project:"); ok {
				projectName = strings.TrimSpace(name)
			}
			continue
		}
		low := strings.ToLower(line)
		if strings.HasPrefix(low, "classdef ") || strings.HasPrefix(low, "subgraph ") || low == "end" || strings.HasPrefix(low, "direction ") {
			continue
		}
		if strings.HasPrefix(low, "class ") {
			parts := strings.Fields(line)
			if len(parts) >= 3 {
				cls := strings.ToLower(parts[len(parts)-1])
				if validateStatus(cls) == nil {
					for _, id := range strings.Split(parts[1], ",") {
						if n, ok := nodesByID[strings.TrimSpace(id)]; ok {
							n.Status = cls
						}
					}
				}
			}
			continue
		}

		if leftRaw, rightRaw, label, dashed, ok := parseEdgeLine(line); ok {
			lid, llabel, lstatus, lok := parseMermaidFlowchartNodeToken(leftRaw)
			rid, rlabel, rstatus, rok := parseMermaidFlowchartNodeToken(rightRaw)
			if !lok || !rok {
				continue
			}
			ensureNode(lid, llabel, lstatus)
			ensureNode(rid, rlabel, rstatus)
			normLabel := strings.ToLower(strings.TrimSpace(label))
			switch {
			case normLabel == DepKindDiscoveredFrom:
				// In flowchart export: `discoveredTask -. discovered_from .-> sourceTask`
				edges = append(edges, InteropEdge{FromKey: rid, ToKey: lid, Kind: DepKindDiscoveredFrom})
			case normLabel == DepKindWaitsFor:
				edges = append(edges, InteropEdge{FromKey: lid, ToKey: rid, Kind: DepKindWaitsFor})
			case normLabel == DepKindBlocks || dashed:
				edges = append(edges, InteropEdge{FromKey: lid, ToKey: rid, Kind: DepKindBlocks})
			default:
				// Solid unlabeled arrow `parent --> child` builds hierarchy when child has no parent yet.
				if _, hasParent := parentOf[rid]; !hasParent && !wouldCreateParentCycle(lid, rid) {
					parentOf[rid] = lid
				} else {
					edges = append(edges, InteropEdge{FromKey: lid, ToKey: rid, Kind: DepKindBlocks})
				}
			}
			continue
		}

		if id, label, status, ok := parseMermaidFlowchartNodeToken(line); ok {
			ensureNode(id, label, status)
		}
	}

	var roots []*InteropNode
	for _, id := range nodeOrder {
		node := nodesByID[id]
		if pid, ok := parentOf[id]; ok {
			parent := nodesByID[pid]
			parent.Children = append(parent.Children, node)
		} else {
			roots = append(roots, node)
		}
	}
	return InteropDocument{
		ProjectName: projectName,
		Nodes:       roots,
		Edges:       edges,
	}, nil
}

// ParseMermaid parses either a Mermaid `mindmap` or `flowchart` / `graph` diagram
// (including optional fenced ```mermaid blocks) into an InteropDocument.
func ParseMermaid(raw string) (InteropDocument, error) {
	cleaned := strings.TrimPrefix(strings.ReplaceAll(raw, "\r\n", "\n"), "\xef\xbb\xbf")
	allLines := strings.Split(cleaned, "\n")
	// Strip optional markdown ```mermaid fence.
	lines := make([]string, 0, len(allLines))
	for _, l := range allLines {
		t := strings.TrimSpace(l)
		if strings.HasPrefix(t, "```") {
			continue
		}
		lines = append(lines, l)
	}
	headerIdx := -1
	header := ""
	for i, l := range lines {
		t := strings.TrimSpace(l)
		if t == "" || strings.HasPrefix(t, "%%") {
			continue
		}
		headerIdx = i
		header = strings.ToLower(t)
		break
	}
	if headerIdx < 0 {
		return InteropDocument{}, InvalidInput("Mermaid 内容为空。")
	}
	body := lines[headerIdx+1:]
	switch {
	case header == "mindmap" || strings.HasPrefix(header, "mindmap "):
		return parseMermaidMindmap(body)
	case strings.HasPrefix(header, "flowchart") || strings.HasPrefix(header, "graph"):
		return parseMermaidFlowchart(lines)
	default:
		return InteropDocument{}, InvalidInput("仅支持 Mermaid mindmap 或 flowchart / graph 格式。")
	}
}

func quoteMermaidFlowchartLabel(title string) string {
	escaped := strings.ReplaceAll(title, `"`, `&quot;`)
	return `"` + escaped + `"`
}

func sanitizeMindmapLabel(title string) string {
	escaped := strings.ReplaceAll(title, `"`, `'`)
	// Wrap in square brackets with quotes if label starts with a delimiter or contains brackets.
	if strings.ContainsAny(escaped, "()[]{}") {
		return `["` + escaped + `"]`
	}
	return escaped
}

// FormatMermaid exports an InteropDocument as Mermaid `mindmap` or `flowchart`
// (the latter includes both hierarchy edges and typed dependency edges).
func FormatMermaid(doc InteropDocument, format string) (string, error) {
	mode := strings.ToLower(strings.TrimSpace(format))
	if mode == "" {
		mode = "mindmap"
	}
	projectName := sanitizeInteropProjectName(doc.ProjectName)

	switch mode {
	case "mindmap":
		var b strings.Builder
		b.WriteString("mindmap\n")
		b.WriteString("  root((")
		b.WriteString(strings.ReplaceAll(projectName, ")", ""))
		b.WriteString("))\n")
		var walk func(nodes []*InteropNode, depth int)
		walk = func(nodes []*InteropNode, depth int) {
			indent := strings.Repeat("  ", depth+2)
			for _, n := range nodes {
				if n == nil {
					continue
				}
				b.WriteString(indent)
				b.WriteString(sanitizeMindmapLabel(n.Title))
				if n.Status != "" && n.Status != "todo" {
					b.WriteString(":::")
					b.WriteString(n.Status)
				}
				b.WriteByte('\n')
				walk(n.Children, depth+1)
			}
		}
		walk(doc.Nodes, 0)
		return b.String(), nil

	case "flowchart":
		var b strings.Builder
		b.WriteString("flowchart LR\n")
		b.WriteString("  %% project: ")
		b.WriteString(projectName)
		b.WriteByte('\n')
		b.WriteString("  classDef done fill:#e7f5ec,stroke:#2f855a\n")
		b.WriteString("  classDef doing fill:#e8f1ff,stroke:#2b6cb0\n")
		b.WriteString("  classDef review fill:#f3ecff,stroke:#6b46c1\n")
		b.WriteString("  classDef waiting fill:#fef5e7,stroke:#b7791f\n")

		seq := 0
		keyFor := make(map[*InteropNode]string)
		var assignKeys func(nodes []*InteropNode)
		assignKeys = func(nodes []*InteropNode) {
			for _, n := range nodes {
				if n == nil {
					continue
				}
				k := n.Key
				if k == "" {
					seq++
					k = fmt.Sprintf("n%d", seq)
				}
				keyFor[n] = k
				b.WriteString("  ")
				b.WriteString(k)
				b.WriteByte('[')
				b.WriteString(quoteMermaidFlowchartLabel(n.Title))
				b.WriteByte(']')
				if n.Status != "" && n.Status != "todo" {
					b.WriteString(":::")
					b.WriteString(n.Status)
				}
				b.WriteByte('\n')
				assignKeys(n.Children)
			}
		}
		assignKeys(doc.Nodes)

		// Hierarchy edges: parent --> child
		var writeHierarchy func(nodes []*InteropNode)
		writeHierarchy = func(nodes []*InteropNode) {
			for _, n := range nodes {
				if n == nil {
					continue
				}
				pk := keyFor[n]
				for _, child := range n.Children {
					if child == nil {
						continue
					}
					b.WriteString("  ")
					b.WriteString(pk)
					b.WriteString(" --> ")
					b.WriteString(keyFor[child])
					b.WriteByte('\n')
				}
				writeHierarchy(n.Children)
			}
		}
		writeHierarchy(doc.Nodes)

		// Dependency edges: prerequisite -. kind .-> dependent (or task -. discovered_from .-> source)
		for _, edge := range doc.Edges {
			kind := edge.Kind
			if kind == "" {
				kind = DepKindBlocks
			}
			b.WriteString("  ")
			if kind == DepKindDiscoveredFrom {
				b.WriteString(edge.ToKey)
				b.WriteString(" -. discovered_from .-> ")
				b.WriteString(edge.FromKey)
			} else {
				b.WriteString(edge.FromKey)
				b.WriteString(" -. ")
				b.WriteString(kind)
				b.WriteString(" .-> ")
				b.WriteString(edge.ToKey)
			}
			b.WriteByte('\n')
		}
		return b.String(), nil

	default:
		return "", InvalidInput("Mermaid 导出格式仅支持 mindmap 或 flowchart。")
	}
}
