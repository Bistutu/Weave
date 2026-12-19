package workspace

import (
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"strings"
	"testing"
)

// build500NodeProject creates a 500-node multi-level project (10 top-level pillars,
// 50 modules, 440 leaf/sub-leaf tasks up to 7 levels deep) plus typed dependency edges.
func build500NodeProject(t *testing.T, s *Store) (int64, int) {
	t.Helper()
	ctx := context.Background()
	p := project(t, s, "Large Scale 500 Plan")
	doc := InteropDocument{ProjectName: p.Name}
	total := 0
	var allKeys []string

	for i := 0; i < 10; i++ {
		total++
		pillarKey := fmt.Sprintf("p%d", i)
		pillar := &InteropNode{
			Key:    pillarKey,
			Title:  fmt.Sprintf("Pillar %d", i+1),
			Status: "doing",
			Notes:  fmt.Sprintf("Overview note for pillar %d", i+1),
		}
		allKeys = append(allKeys, pillarKey)
		for j := 0; j < 5; j++ {
			total++
			modKey := fmt.Sprintf("p%d_m%d", i, j)
			mod := &InteropNode{
				Key:    modKey,
				Title:  fmt.Sprintf("Module %d.%d", i+1, j+1),
				Status: "todo",
			}
			allKeys = append(allKeys, modKey)
			// 8 children under each module -> 10 * 5 * 8 = 400; plus 40 deeper children on j==0 -> 10 + 50 + 400 + 40 = 500!
			for k := 0; k < 8; k++ {
				total++
				leafKey := fmt.Sprintf("p%d_m%d_t%d", i, j, k)
				status := "todo"
				if k%3 == 0 {
					status = "done"
				}
				leaf := &InteropNode{
					Key:    leafKey,
					Title:  fmt.Sprintf("Task %d.%d.%d", i+1, j+1, k+1),
					Status: status,
					Notes:  fmt.Sprintf("Acceptance criteria %d-%d-%d", i+1, j+1, k+1),
				}
				if k == 0 {
					leaf.Link = "https://example.com/task"
					leaf.Tags = []string{"interop", "scale"}
				}
				allKeys = append(allKeys, leafKey)
				if j == 0 && k < 4 {
					// Add deep chain to test >6 heading levels in Markdown too.
					total++
					subKey := fmt.Sprintf("p%d_deep_%d", i, k)
					sub := &InteropNode{
						Key:    subKey,
						Title:  fmt.Sprintf("Deep Leaf %d.%d", i+1, k+1),
						Status: "todo",
					}
					allKeys = append(allKeys, subKey)
					leaf.Children = append(leaf.Children, sub)
				}
				mod.Children = append(mod.Children, leaf)
			}
			pillar.Children = append(pillar.Children, mod)
		}
		doc.Nodes = append(doc.Nodes, pillar)
	}
	if total != 500 {
		t.Fatalf("test fixture built %d nodes, want 500", total)
	}
	// Add 10 blocking edges and 5 discovered_from edges.
	for i := 0; i < 10; i++ {
		doc.Edges = append(doc.Edges, InteropEdge{
			FromKey: fmt.Sprintf("p%d_m0_t0", i),
			ToKey:   fmt.Sprintf("p%d_m0_t1", i),
			Kind:    DepKindBlocks,
		})
	}
	for i := 0; i < 5; i++ {
		doc.Edges = append(doc.Edges, InteropEdge{
			FromKey: fmt.Sprintf("p%d_m1_t0", i),
			ToKey:   fmt.Sprintf("p%d_m1_t1", i),
			Kind:    DepKindDiscoveredFrom,
		})
	}

	res, err := s.ImportInteropDocument(ctx, doc, InteropImportOptions{ProjectID: p.ID})
	if err != nil || res.TaskCount != 500 || res.EdgeCount != 15 {
		t.Fatalf("seed 500-node project failed: %+v (%v)", res, err)
	}
	return p.ID, total
}

func flattenNodeSignatures(nodes []*InteropNode, depth int, out *[]string) {
	for _, n := range nodes {
		*out = append(*out, fmt.Sprintf("%d:%s", depth, n.Title))
		flattenNodeSignatures(n.Children, depth+1, out)
	}
}

func TestOpenFormats500NodeRoundTripFidelity(t *testing.T) {
	ctx := context.Background()
	s := backupStore(t)
	projectID, wantCount := build500NodeProject(t, s)

	origDoc, err := s.ExportProjectTree(ctx, projectID)
	if err != nil {
		t.Fatal(err)
	}
	var origSig []string
	flattenNodeSignatures(origDoc.Nodes, 0, &origSig)
	if len(origSig) != wantCount {
		t.Fatalf("exported %d nodes, want %d", len(origSig), wantCount)
	}

	t.Run("Markdown_500_RoundTrip", func(t *testing.T) {
		md := FormatMarkdown(origDoc)
		parsed, err := ParseMarkdown(md)
		if err != nil {
			t.Fatalf("ParseMarkdown: %v", err)
		}
		imp, err := s.ImportInteropDocument(ctx, parsed, InteropImportOptions{})
		if err != nil {
			t.Fatalf("import markdown: %v", err)
		}
		if imp.TaskCount != wantCount {
			t.Fatalf("markdown round-trip count = %d, want %d", imp.TaskCount, wantCount)
		}
		reExport, err := s.ExportProjectTree(ctx, imp.Project.ID)
		if err != nil {
			t.Fatal(err)
		}
		var gotSig []string
		flattenNodeSignatures(reExport.Nodes, 0, &gotSig)
		if strings.Join(gotSig, "\n") != strings.Join(origSig, "\n") {
			t.Fatalf("markdown hierarchy mismatch: got %d nodes vs %d", len(gotSig), len(origSig))
		}
		// Spot-check checkbox status and notes preservation.
		if reExport.Nodes[0].Children[0].Children[0].Status != "done" ||
			!strings.Contains(reExport.Nodes[0].Children[0].Children[0].Notes, "Acceptance criteria 1-1-1") {
			t.Fatalf("markdown status/notes lost: %+v", reExport.Nodes[0].Children[0].Children[0])
		}
	})

	t.Run("XMind_500_RoundTrip", func(t *testing.T) {
		archive, err := FormatXMind(origDoc)
		if err != nil {
			t.Fatalf("FormatXMind: %v", err)
		}
		parsed, err := ParseXMind(archive)
		if err != nil {
			t.Fatalf("ParseXMind: %v", err)
		}
		imp, err := s.ImportInteropDocument(ctx, parsed, InteropImportOptions{})
		if err != nil {
			t.Fatalf("import xmind: %v", err)
		}
		if imp.TaskCount != wantCount {
			t.Fatalf("xmind round-trip count = %d, want %d", imp.TaskCount, wantCount)
		}
		reExport, err := s.ExportProjectTree(ctx, imp.Project.ID)
		if err != nil {
			t.Fatal(err)
		}
		var gotSig []string
		flattenNodeSignatures(reExport.Nodes, 0, &gotSig)
		if strings.Join(gotSig, "\n") != strings.Join(origSig, "\n") {
			t.Fatalf("xmind hierarchy mismatch")
		}
		firstLeaf := reExport.Nodes[0].Children[0].Children[0]
		if firstLeaf.Status != "done" || firstLeaf.Link != "https://example.com/task" || len(firstLeaf.Tags) != 2 {
			t.Fatalf("xmind metadata lost: %+v", firstLeaf)
		}
	})

	t.Run("OPML_500_RoundTrip", func(t *testing.T) {
		xmlBytes, err := FormatOPML(origDoc)
		if err != nil {
			t.Fatalf("FormatOPML: %v", err)
		}
		parsed, err := ParseOPML(xmlBytes)
		if err != nil {
			t.Fatalf("ParseOPML: %v", err)
		}
		imp, err := s.ImportInteropDocument(ctx, parsed, InteropImportOptions{})
		if err != nil {
			t.Fatalf("import opml: %v", err)
		}
		if imp.TaskCount != wantCount {
			t.Fatalf("opml round-trip count = %d, want %d", imp.TaskCount, wantCount)
		}
		reExport, err := s.ExportProjectTree(ctx, imp.Project.ID)
		if err != nil {
			t.Fatal(err)
		}
		var gotSig []string
		flattenNodeSignatures(reExport.Nodes, 0, &gotSig)
		if strings.Join(gotSig, "\n") != strings.Join(origSig, "\n") {
			t.Fatalf("opml hierarchy mismatch")
		}
	})

	t.Run("Mermaid_Mindmap_500_RoundTrip", func(t *testing.T) {
		mmd, err := FormatMermaid(origDoc, "mindmap")
		if err != nil {
			t.Fatalf("FormatMermaid mindmap: %v", err)
		}
		parsed, err := ParseMermaid(mmd)
		if err != nil {
			t.Fatalf("ParseMermaid mindmap: %v", err)
		}
		imp, err := s.ImportInteropDocument(ctx, parsed, InteropImportOptions{})
		if err != nil {
			t.Fatalf("import mermaid mindmap: %v", err)
		}
		if imp.TaskCount != wantCount {
			t.Fatalf("mermaid mindmap round-trip count = %d, want %d", imp.TaskCount, wantCount)
		}
		reExport, err := s.ExportProjectTree(ctx, imp.Project.ID)
		if err != nil {
			t.Fatal(err)
		}
		var gotSig []string
		flattenNodeSignatures(reExport.Nodes, 0, &gotSig)
		if strings.Join(gotSig, "\n") != strings.Join(origSig, "\n") {
			t.Fatalf("mermaid mindmap hierarchy mismatch")
		}
	})

	t.Run("Mermaid_Flowchart_500_AndEdges_RoundTrip", func(t *testing.T) {
		mmd, err := FormatMermaid(origDoc, "flowchart")
		if err != nil {
			t.Fatalf("FormatMermaid flowchart: %v", err)
		}
		if !strings.Contains(mmd, "-. blocks .->") || !strings.Contains(mmd, "-. discovered_from .->") {
			t.Fatalf("flowchart missing typed dependency edges")
		}
		parsed, err := ParseMermaid(mmd)
		if err != nil {
			t.Fatalf("ParseMermaid flowchart: %v", err)
		}
		imp, err := s.ImportInteropDocument(ctx, parsed, InteropImportOptions{})
		if err != nil {
			t.Fatalf("import mermaid flowchart: %v", err)
		}
		if imp.TaskCount != wantCount || imp.EdgeCount != 15 {
			t.Fatalf("mermaid flowchart round-trip tasks=%d (want %d) edges=%d (want 15)", imp.TaskCount, wantCount, imp.EdgeCount)
		}
		reExport, err := s.ExportProjectTree(ctx, imp.Project.ID)
		if err != nil {
			t.Fatal(err)
		}
		var gotSig []string
		flattenNodeSignatures(reExport.Nodes, 0, &gotSig)
		if strings.Join(gotSig, "\n") != strings.Join(origSig, "\n") {
			t.Fatalf("mermaid flowchart hierarchy mismatch")
		}
	})
}

func TestParseXMindLegacyContentXMLFallback(t *testing.T) {
	legacyXML := `<?xml version="1.0" encoding="UTF-8"?>
<xmap-content version="2.0">
  <sheet id="s1">
    <topic id="r1">
      <title>Legacy XMind 8 Map</title>
      <children>
        <topics type="attached">
          <topic id="t1" xlink:href="https://example.com/doc">
            <title>Design</title>
            <notes><plain>Legacy plain note</plain></notes>
            <labels><label>v1</label></labels>
            <marker-refs><marker-ref marker-id="task-done"/></marker-refs>
            <children>
              <topics type="attached">
                <topic id="t2"><title>Subtask</title></topic>
              </topics>
            </children>
          </topic>
        </topics>
      </children>
    </topic>
  </sheet>
</xmap-content>`

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, err := zw.Create("content.xml")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write([]byte(legacyXML)); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}

	doc, err := ParseXMind(buf.Bytes())
	if err != nil {
		t.Fatalf("ParseXMind legacy XML: %v", err)
	}
	if doc.ProjectName != "Legacy XMind 8 Map" || len(doc.Nodes) != 1 ||
		doc.Nodes[0].Title != "Design" || doc.Nodes[0].Status != "done" ||
		doc.Nodes[0].Notes != "Legacy plain note" || len(doc.Nodes[0].Children) != 1 ||
		doc.Nodes[0].Children[0].Title != "Subtask" {
		t.Fatalf("unexpected legacy XMind parse result: %+v", doc)
	}
}
