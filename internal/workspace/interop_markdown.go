package workspace

import (
	"strings"
)

func parseMarkdownCheckbox(raw string) (title, status string) {
	trimmed := strings.TrimSpace(raw)
	switch {
	case strings.HasPrefix(trimmed, "[x] "), strings.HasPrefix(trimmed, "[X] "):
		return strings.TrimSpace(trimmed[4:]), "done"
	case strings.HasPrefix(trimmed, "[ ] "):
		return strings.TrimSpace(trimmed[4:]), "todo"
	case strings.HasPrefix(trimmed, "[~] "), strings.HasPrefix(trimmed, "[-] "):
		return strings.TrimSpace(trimmed[4:]), "doing"
	case trimmed == "[x]" || trimmed == "[X]":
		return "", "done"
	case trimmed == "[ ]":
		return "", "todo"
	default:
		return trimmed, "todo"
	}
}

func parseMarkdownHeading(line string) (level int, text string, ok bool) {
	trimmed := strings.TrimLeft(line, " \t")
	if !strings.HasPrefix(trimmed, "#") {
		return 0, "", false
	}
	i := 0
	for i < len(trimmed) && i < 6 && trimmed[i] == '#' {
		i++
	}
	if i == 0 || i >= len(trimmed) || (trimmed[i] != ' ' && trimmed[i] != '\t') {
		return 0, "", false
	}
	rest := strings.TrimSpace(trimmed[i:])
	rest = strings.TrimRight(rest, "#")
	rest = strings.TrimSpace(rest)
	return i, rest, true
}

func parseMarkdownListItem(line string) (indent int, text string, ok bool) {
	i := 0
	for i < len(line) {
		if line[i] == ' ' {
			indent++
			i++
		} else if line[i] == '\t' {
			indent += 2
			i++
		} else {
			break
		}
	}
	rest := line[i:]
	if len(rest) >= 2 && (rest[0] == '-' || rest[0] == '*' || rest[0] == '+') && (rest[1] == ' ' || rest[1] == '\t') {
		return indent, strings.TrimSpace(rest[2:]), true
	}
	// Ordered list item: `1. foo` or `1) foo`.
	digits := 0
	for digits < len(rest) && rest[digits] >= '0' && rest[digits] <= '9' {
		digits++
	}
	if digits > 0 && digits+1 < len(rest) && (rest[digits] == '.' || rest[digits] == ')') && (rest[digits+1] == ' ' || rest[digits+1] == '\t') {
		return indent, strings.TrimSpace(rest[digits+2:]), true
	}
	return 0, "", false
}

// ParseMarkdown parses headings (monotonic stack), indented bullet/numbered lists,
// [x]/[ ]/[~] checkboxes, and blockquote/paragraph notes into an InteropDocument.
func ParseMarkdown(raw string) (InteropDocument, error) {
	raw = strings.TrimPrefix(raw, "\xef\xbb\xbf")
	lines := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n")

	type stackEntry struct {
		depth int // 1..6 for headings; 100 + indent for list items
		node  *InteropNode
	}

	root := &InteropNode{}
	stack := []stackEntry{{depth: 0, node: root}}
	var lastNode *InteropNode
	inFence := false
	noteBuilders := make(map[*InteropNode]*strings.Builder)

	appendNote := func(target *InteropNode, line string) {
		if target == nil {
			return
		}
		nb := noteBuilders[target]
		if nb == nil {
			nb = &strings.Builder{}
			noteBuilders[target] = nb
		} else {
			nb.WriteByte('\n')
		}
		nb.WriteString(line)
	}

	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~") {
			inFence = !inFence
			if lastNode != nil {
				appendNote(lastNode, line)
			}
			continue
		}
		if inFence {
			if lastNode != nil {
				appendNote(lastNode, line)
			}
			continue
		}
		if trimmed == "" {
			continue
		}
		if level, headingText, ok := parseMarkdownHeading(line); ok {
			title, status := parseMarkdownCheckbox(headingText)
			node := &InteropNode{Title: title, Status: status}
			for len(stack) > 1 && stack[len(stack)-1].depth >= level {
				stack = stack[:len(stack)-1]
			}
			parent := stack[len(stack)-1].node
			parent.Children = append(parent.Children, node)
			stack = append(stack, stackEntry{depth: level, node: node})
			lastNode = node
			continue
		}
		if indent, itemText, ok := parseMarkdownListItem(line); ok {
			title, status := parseMarkdownCheckbox(itemText)
			node := &InteropNode{Title: title, Status: status}
			depth := 100 + indent
			for len(stack) > 1 && stack[len(stack)-1].depth >= depth {
				stack = stack[:len(stack)-1]
			}
			parent := stack[len(stack)-1].node
			parent.Children = append(parent.Children, node)
			stack = append(stack, stackEntry{depth: depth, node: node})
			lastNode = node
			continue
		}
		if strings.HasPrefix(trimmed, ">") {
			noteLine := strings.TrimSpace(strings.TrimPrefix(trimmed, ">"))
			appendNote(lastNode, noteLine)
			continue
		}
		// Plain paragraph line attaches as a note to the most recent node.
		if lastNode != nil {
			appendNote(lastNode, trimmed)
		} else {
			node := &InteropNode{Title: trimmed, Status: "todo"}
			root.Children = append(root.Children, node)
			lastNode = node
		}
	}
	for node, nb := range noteBuilders {
		node.Notes = nb.String()
	}

	doc := InteropDocument{Nodes: root.Children}
	// If the document has a single top-level H1 with children and no notes/done checkbox on it,
	// treat it as the project name and promote its children as top-level tasks so export->import
	// round-trips with exact node count!
	if len(doc.Nodes) == 1 && len(doc.Nodes[0].Children) > 0 && doc.Nodes[0].Notes == "" && doc.Nodes[0].Status == "todo" {
		firstLine := ""
		for _, l := range lines {
			if strings.TrimSpace(l) != "" {
				firstLine = l
				break
			}
		}
		if lvl, _, ok := parseMarkdownHeading(firstLine); ok && lvl == 1 {
			doc.ProjectName = doc.Nodes[0].Title
			doc.Nodes = doc.Nodes[0].Children
		}
	}
	return doc, nil
}

// FormatMarkdown exports an InteropDocument as Markdown using headings for levels 1..5
// and indented task lists for deeper levels, preserving checkbox states and notes.
func FormatMarkdown(doc InteropDocument) string {
	var b strings.Builder
	projectName := sanitizeInteropProjectName(doc.ProjectName)
	b.WriteString("# ")
	b.WriteString(projectName)
	b.WriteString("\n")

	writeNotes := func(indent, notes string) {
		trimmed := strings.TrimSpace(notes)
		if trimmed == "" {
			return
		}
		for _, line := range strings.Split(strings.ReplaceAll(trimmed, "\r\n", "\n"), "\n") {
			b.WriteString(indent)
			b.WriteString("> ")
			b.WriteString(line)
			b.WriteString("\n")
		}
	}

	checkbox := func(status string) string {
		switch status {
		case "done":
			return "[x] "
		case "doing":
			return "[~] "
		default:
			return "[ ] "
		}
	}

	var walk func(nodes []*InteropNode, depth int)
	walk = func(nodes []*InteropNode, depth int) {
		for _, node := range nodes {
			if node == nil {
				continue
			}
			if depth <= 4 {
				// depth 0 -> ##, depth 1 -> ###, ..., depth 4 -> ######
				b.WriteString("\n")
				b.WriteString(strings.Repeat("#", depth+2))
				b.WriteString(" ")
				b.WriteString(checkbox(node.Status))
				b.WriteString(node.Title)
				b.WriteString("\n")
				writeNotes("", node.Notes)
			} else {
				indent := strings.Repeat("  ", depth-5)
				b.WriteString(indent)
				b.WriteString("- ")
				b.WriteString(checkbox(node.Status))
				b.WriteString(node.Title)
				b.WriteString("\n")
				writeNotes(indent+"  ", node.Notes)
			}
			walk(node.Children, depth+1)
		}
	}

	walk(doc.Nodes, 0)
	return b.String()
}
