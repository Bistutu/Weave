package workspace

import (
	"bytes"
	"encoding/xml"
	"strings"
)

type opmlDocument struct {
	XMLName xml.Name      `xml:"opml"`
	Version string        `xml:"version,attr"`
	Head    opmlHead      `xml:"head"`
	Body    opmlBody      `xml:"body"`
}

type opmlHead struct {
	Title string `xml:"title,omitempty"`
}

type opmlBody struct {
	Outlines []opmlOutline `xml:"outline"`
}

type opmlOutline struct {
	Text     string        `xml:"text,attr"`
	Title    string        `xml:"title,attr,omitempty"`
	Note     string        `xml:"_note,attr,omitempty"`
	AltNote  string        `xml:"note,attr,omitempty"`
	Status   string        `xml:"_status,attr,omitempty"`
	AltStat  string        `xml:"status,attr,omitempty"`
	Complete string        `xml:"_complete,attr,omitempty"`
	URL      string        `xml:"url,attr,omitempty"`
	HTMLURL  string        `xml:"htmlUrl,attr,omitempty"`
	Tags     string        `xml:"_tags,attr,omitempty"`
	Children []opmlOutline `xml:"outline,omitempty"`
}

func convertOPMLOutline(o opmlOutline) *InteropNode {
	title := strings.TrimSpace(o.Text)
	if title == "" {
		title = strings.TrimSpace(o.Title)
	}
	note := o.Note
	if note == "" {
		note = o.AltNote
	}
	status := strings.ToLower(strings.TrimSpace(o.Status))
	if status == "" {
		status = strings.ToLower(strings.TrimSpace(o.AltStat))
	}
	if status == "" && strings.EqualFold(strings.TrimSpace(o.Complete), "true") {
		status = "done"
	}
	if validateStatus(status) != nil {
		status = "todo"
	}
	link := strings.TrimSpace(o.URL)
	if link == "" {
		link = strings.TrimSpace(o.HTMLURL)
	}
	var tags []string
	if strings.TrimSpace(o.Tags) != "" {
		for _, part := range strings.Split(o.Tags, ",") {
			if t := strings.TrimSpace(part); t != "" {
				tags = append(tags, t)
			}
		}
	}
	node := &InteropNode{
		Title:  title,
		Status: status,
		Notes:  note,
		Link:   link,
		Tags:   tags,
	}
	for _, child := range o.Children {
		node.Children = append(node.Children, convertOPMLOutline(child))
	}
	return node
}

// ParseOPML parses an OPML 1.0/2.0 XML document into an InteropDocument.
func ParseOPML(data []byte) (InteropDocument, error) {
	data = bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF})
	var doc opmlDocument
	if err := xml.Unmarshal(data, &doc); err != nil {
		return InteropDocument{}, InvalidInput("无法解析 OPML 文件，请确认 XML 格式正确。")
	}
	nodes := make([]*InteropNode, 0, len(doc.Body.Outlines))
	for _, o := range doc.Body.Outlines {
		nodes = append(nodes, convertOPMLOutline(o))
	}
	return InteropDocument{
		ProjectName: strings.TrimSpace(doc.Head.Title),
		Nodes:       nodes,
	}, nil
}

// FormatOPML serializes an InteropDocument as valid OPML 2.0 XML.
func FormatOPML(doc InteropDocument) ([]byte, error) {
	var toOutline func(*InteropNode) opmlOutline
	toOutline = func(n *InteropNode) opmlOutline {
		o := opmlOutline{
			Text: n.Title,
			Note: n.Notes,
			URL:  n.Link,
		}
		if n.Status != "" && n.Status != "todo" {
			o.Status = n.Status
		}
		if n.Status == "done" {
			o.Complete = "true"
		}
		if len(n.Tags) > 0 {
			o.Tags = strings.Join(n.Tags, ",")
		}
		if len(n.Children) > 0 {
			o.Children = make([]opmlOutline, 0, len(n.Children))
			for _, child := range n.Children {
				if child != nil {
					o.Children = append(o.Children, toOutline(child))
				}
			}
		}
		return o
	}
	outlines := make([]opmlOutline, 0, len(doc.Nodes))
	for _, n := range doc.Nodes {
		if n != nil {
			outlines = append(outlines, toOutline(n))
		}
	}
	opml := opmlDocument{
		Version: "2.0",
		Head:    opmlHead{Title: sanitizeInteropProjectName(doc.ProjectName)},
		Body:    opmlBody{Outlines: outlines},
	}
	body, err := xml.MarshalIndent(opml, "", "  ")
	if err != nil {
		return nil, err
	}
	var out bytes.Buffer
	out.WriteString(xml.Header)
	out.Write(body)
	out.WriteByte('\n')
	return out.Bytes(), nil
}
