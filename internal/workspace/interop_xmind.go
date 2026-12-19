package workspace

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"html"
	"io"
	"strconv"
	"strings"
)

// Modern XMind (content.json) structures.
type xmindSheet struct {
	ID        string     `json:"id"`
	Class     string     `json:"class,omitempty"`
	Title     string     `json:"title"`
	RootTopic xmindTopic `json:"rootTopic"`
}

type xmindTopic struct {
	ID             string         `json:"id"`
	Class          string         `json:"class,omitempty"`
	StructureClass string         `json:"structureClass,omitempty"`
	Title          string         `json:"title"`
	Href           string         `json:"href,omitempty"`
	Labels         []string       `json:"labels,omitempty"`
	Markers        []xmindMarker  `json:"markers,omitempty"`
	Notes          *xmindNotes    `json:"notes,omitempty"`
	Children       *xmindChildren `json:"children,omitempty"`
}

type xmindMarker struct {
	MarkerID string `json:"markerId"`
}

type xmindNotes struct {
	Plain    *xmindNoteContent `json:"plain,omitempty"`
	RealHTML *xmindNoteContent `json:"realHTML,omitempty"`
}

type xmindNoteContent struct {
	Content string `json:"content"`
}

type xmindChildren struct {
	Attached []xmindTopic `json:"attached,omitempty"`
}

// Legacy XMind 8 (content.xml) structures.
type xmindXMLMap struct {
	XMLName xml.Name        `xml:"xmap-content"`
	Sheets  []xmindXMLSheet `xml:"sheet"`
}

type xmindXMLSheet struct {
	Title string        `xml:"title"`
	Topic xmindXMLTopic `xml:"topic"`
}

type xmindXMLTopic struct {
	ID       string           `xml:"id,attr"`
	Href     string           `xml:"href,attr"`
	Title    string           `xml:"title"`
	Notes    *xmindXMLNotes   `xml:"notes"`
	Labels   []string         `xml:"labels>label"`
	Markers  []xmindXMLMarker `xml:"marker-refs>marker-ref"`
	Children []xmindXMLTopics `xml:"children>topics"`
}

type xmindXMLNotes struct {
	Plain string `xml:"plain"`
	HTML  string `xml:"html"`
}

type xmindXMLMarker struct {
	MarkerID string `xml:"marker-id,attr"`
}

type xmindXMLTopics struct {
	Type   string          `xml:"type,attr"`
	Topics []xmindXMLTopic `xml:"topic"`
}

func stripBasicHTML(s string) string {
	var b strings.Builder
	inTag := false
	for _, r := range s {
		switch r {
		case '<':
			inTag = true
		case '>':
			inTag = false
		default:
			if !inTag {
				b.WriteRune(r)
			}
		}
	}
	return strings.TrimSpace(html.UnescapeString(b.String()))
}

func statusFromXMindMarkers(markerIDs []string) string {
	for _, m := range markerIDs {
		switch m {
		case "task-done", "symbol-check":
			return "done"
		case "task-oct", "task-quarter", "task-3oct", "task-half", "task-5oct", "task-3quar", "task-7oct":
			return "doing"
		case "task-pause":
			return "waiting"
		}
	}
	return "todo"
}

func convertXMindJSONTopic(t xmindTopic) *InteropNode {
	var markers []string
	for _, m := range t.Markers {
		markers = append(markers, m.MarkerID)
	}
	notes := ""
	if t.Notes != nil {
		if t.Notes.Plain != nil && strings.TrimSpace(t.Notes.Plain.Content) != "" {
			notes = t.Notes.Plain.Content
		} else if t.Notes.RealHTML != nil && strings.TrimSpace(t.Notes.RealHTML.Content) != "" {
			notes = stripBasicHTML(t.Notes.RealHTML.Content)
		}
	}
	node := &InteropNode{
		Key:    t.ID,
		Title:  t.Title,
		Status: statusFromXMindMarkers(markers),
		Notes:  notes,
		Link:   t.Href,
		Tags:   t.Labels,
	}
	if t.Children != nil {
		for _, child := range t.Children.Attached {
			node.Children = append(node.Children, convertXMindJSONTopic(child))
		}
	}
	return node
}

func convertXMindXMLTopic(t xmindXMLTopic) *InteropNode {
	var markers []string
	for _, m := range t.Markers {
		markers = append(markers, m.MarkerID)
	}
	notes := ""
	if t.Notes != nil {
		if strings.TrimSpace(t.Notes.Plain) != "" {
			notes = t.Notes.Plain
		} else if strings.TrimSpace(t.Notes.HTML) != "" {
			notes = stripBasicHTML(t.Notes.HTML)
		}
	}
	node := &InteropNode{
		Key:    t.ID,
		Title:  strings.TrimSpace(t.Title),
		Status: statusFromXMindMarkers(markers),
		Notes:  notes,
		Link:   t.Href,
		Tags:   t.Labels,
	}
	for _, group := range t.Children {
		if group.Type != "" && group.Type != "attached" {
			continue
		}
		for _, child := range group.Topics {
			node.Children = append(node.Children, convertXMindXMLTopic(child))
		}
	}
	return node
}

func readZipEntryLimited(f *zip.File, limit int64) ([]byte, error) {
	rc, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	data, err := io.ReadAll(io.LimitReader(rc, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, InvalidInput("XMind 文件内容过大，无法导入。")
	}
	return data, nil
}

// ParseXMind reads a .xmind ZIP archive, preferring modern content.json with
// fallback to legacy XMind 8 content.xml.
func ParseXMind(data []byte) (InteropDocument, error) {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return InteropDocument{}, InvalidInput("无法解析 XMind 文件，请确认是有效的 .xmind 压缩包。")
	}
	var jsonFile, xmlFile *zip.File
	for _, f := range zr.File {
		clean := strings.TrimPrefix(f.Name, "/")
		switch clean {
		case "content.json":
			jsonFile = f
		case "content.xml":
			xmlFile = f
		}
	}
	if jsonFile != nil {
		raw, err := readZipEntryLimited(jsonFile, maxInteropInputBytes)
		if err != nil {
			return InteropDocument{}, err
		}
		var sheets []xmindSheet
		if err := json.Unmarshal(raw, &sheets); err != nil || len(sheets) == 0 {
			return InteropDocument{}, InvalidInput("XMind content.json 格式无效。")
		}
		root := convertXMindJSONTopic(sheets[0].RootTopic)
		if len(root.Children) > 0 {
			return InteropDocument{ProjectName: root.Title, Nodes: root.Children}, nil
		}
		return InteropDocument{ProjectName: root.Title, Nodes: []*InteropNode{root}}, nil
	}
	if xmlFile != nil {
		raw, err := readZipEntryLimited(xmlFile, maxInteropInputBytes)
		if err != nil {
			return InteropDocument{}, err
		}
		var parsed xmindXMLMap
		if err := xml.Unmarshal(raw, &parsed); err != nil || len(parsed.Sheets) == 0 {
			return InteropDocument{}, InvalidInput("XMind content.xml 格式无效。")
		}
		root := convertXMindXMLTopic(parsed.Sheets[0].Topic)
		if len(root.Children) > 0 {
			return InteropDocument{ProjectName: root.Title, Nodes: root.Children}, nil
		}
		return InteropDocument{ProjectName: root.Title, Nodes: []*InteropNode{root}}, nil
	}
	return InteropDocument{}, InvalidInput("XMind 文件缺少 content.json 或 content.xml。")
}

// FormatXMind encodes an InteropDocument into a valid modern .xmind ZIP archive.
func FormatXMind(doc InteropDocument) ([]byte, error) {
	seq := 0
	nextID := func(key string) string {
		if key != "" {
			return "weave-" + key
		}
		seq++
		return "weave-node-" + strconv.Itoa(seq)
	}
	var toTopic func(*InteropNode) xmindTopic
	toTopic = func(n *InteropNode) xmindTopic {
		topic := xmindTopic{
			ID:    nextID(n.Key),
			Class: "topic",
			Title: n.Title,
			Href:  n.Link,
		}
		if len(n.Tags) > 0 {
			topic.Labels = n.Tags
		}
		switch n.Status {
		case "done":
			topic.Markers = []xmindMarker{{MarkerID: "task-done"}}
		case "doing":
			topic.Markers = []xmindMarker{{MarkerID: "task-half"}}
		case "waiting":
			topic.Markers = []xmindMarker{{MarkerID: "task-pause"}}
		}
		if strings.TrimSpace(n.Notes) != "" {
			topic.Notes = &xmindNotes{
				Plain: &xmindNoteContent{Content: n.Notes},
			}
		}
		if len(n.Children) > 0 {
			attached := make([]xmindTopic, 0, len(n.Children))
			for _, child := range n.Children {
				if child != nil {
					attached = append(attached, toTopic(child))
				}
			}
			topic.Children = &xmindChildren{Attached: attached}
		}
		return topic
	}

	rootChildren := make([]xmindTopic, 0, len(doc.Nodes))
	for _, n := range doc.Nodes {
		if n != nil {
			rootChildren = append(rootChildren, toTopic(n))
		}
	}
	projectName := sanitizeInteropProjectName(doc.ProjectName)
	sheet := xmindSheet{
		ID:    "weave-sheet-1",
		Class: "sheet",
		Title: projectName,
		RootTopic: xmindTopic{
			ID:             "weave-root",
			Class:          "topic",
			StructureClass: "org.xmind.ui.logic.right",
			Title:          projectName,
			Children:       &xmindChildren{Attached: rootChildren},
		},
	}

	contentJSON, err := json.Marshal([]xmindSheet{sheet})
	if err != nil {
		return nil, err
	}
	metadataJSON := []byte(`{"creator":{"name":"Weave","version":"2"}}`)
	manifestJSON := []byte(`{"file-entries":{"content.json":{},"metadata.json":{}}}`)

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, entry := range []struct {
		name string
		body []byte
	}{
		{"content.json", contentJSON},
		{"metadata.json", metadataJSON},
		{"manifest.json", manifestJSON},
	} {
		w, err := zw.Create(entry.name)
		if err != nil {
			_ = zw.Close()
			return nil, fmt.Errorf("create xmind entry %s: %w", entry.name, err)
		}
		if _, err := w.Write(entry.body); err != nil {
			_ = zw.Close()
			return nil, fmt.Errorf("write xmind entry %s: %w", entry.name, err)
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
