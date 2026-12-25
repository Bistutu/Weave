package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"testing/fstest"

	"parallel/internal/workspace"
)

func setupHTTPBenchHandler(b *testing.B, taskCount int) (*Handler, int64) {
	b.Helper()
	ctx := context.Background()
	s, err := workspace.Open(ctx, filepath.Join(b.TempDir(), "http-bench.db"))
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { _ = s.Close() })
	pCh, err := s.SaveProject(ctx, 0, workspace.ProjectInput{Name: "HTTP Bench", Color: "blue"})
	if err != nil {
		b.Fatal(err)
	}
	projID := pCh.Projects[0].ID
	for created := 0; created < taskCount; {
		n := min(100, taskCount-created)
		titles := make([]string, n)
		for i := range titles {
			titles[i] = fmt.Sprintf("Task %04d · HTTP payload serialization benchmark", created+i+1)
		}
		if _, err := s.CreateTasks(ctx, workspace.TaskBatch{
			Titles: titles,
			TaskFields: workspace.TaskFields{
				ProjectID: projID,
				Status:    "todo",
				Priority:  "medium",
				Tags:      []string{"backend", "api"},
				Notes:     "Sample notes for JSON and gzip caching measurement.",
			},
		}); err != nil {
			b.Fatal(err)
		}
		created += n
	}
	h := New(s, fstest.MapFS{}, "127.0.0.1:47631", AgentConnection{}, testUISession)
	b.Cleanup(h.Close)
	return h, projID
}

func BenchmarkHTTPWorkspaceReply2000(b *testing.B) {
	h, _ := setupHTTPBenchHandler(b, 2000)

	// Warm initial snapshot cache.
	warm := request(h, http.MethodGet, "/api/workspace", "", "")
	if warm.Code != http.StatusOK {
		b.Fatalf("warm /api/workspace: %d", warm.Code)
	}

	b.Run("raw_cached", func(b *testing.B) {
		b.ReportAllocs()
		var lastBytes int
		for i := 0; i < b.N; i++ {
			r := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:47631/api/workspace", nil)
			r.Header.Set(UISessionHeader, testUISession.requestKey)
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			if w.Code != http.StatusOK {
				b.Fatalf("status=%d", w.Code)
			}
			lastBytes = w.Body.Len()
		}
		b.ReportMetric(float64(lastBytes), "wire_B")
	})

	b.Run("gzip_cached", func(b *testing.B) {
		b.ReportAllocs()
		var lastBytes int
		for i := 0; i < b.N; i++ {
			r := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:47631/api/workspace", nil)
			r.Header.Set(UISessionHeader, testUISession.requestKey)
			r.Header.Set("Accept-Encoding", "gzip")
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			if w.Code != http.StatusOK {
				b.Fatalf("status=%d", w.Code)
			}
			lastBytes = w.Body.Len()
		}
		b.ReportMetric(float64(lastBytes), "wire_B")
	})
}

func BenchmarkHTTPProjectSnapshot2000(b *testing.B) {
	h, projID := setupHTTPBenchHandler(b, 2000)
	path := fmt.Sprintf("/api/v1/projects/%d/snapshot", projID)
	warm := request(h, http.MethodGet, path, "", "")
	if warm.Code != http.StatusOK {
		b.Fatalf("warm %s: %d", path, warm.Code)
	}

	b.Run("raw_cached", func(b *testing.B) {
		b.ReportAllocs()
		var lastBytes int
		for i := 0; i < b.N; i++ {
			r := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:47631"+path, nil)
			r.Header.Set(UISessionHeader, testUISession.requestKey)
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			if w.Code != http.StatusOK {
				b.Fatalf("status=%d", w.Code)
			}
			lastBytes = w.Body.Len()
		}
		b.ReportMetric(float64(lastBytes), "wire_B")
	})

	b.Run("gzip_cached", func(b *testing.B) {
		b.ReportAllocs()
		var lastBytes int
		for i := 0; i < b.N; i++ {
			r := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:47631"+path, nil)
			r.Header.Set(UISessionHeader, testUISession.requestKey)
			r.Header.Set("Accept-Encoding", "gzip")
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			if w.Code != http.StatusOK {
				b.Fatalf("status=%d", w.Code)
			}
			lastBytes = w.Body.Len()
		}
		b.ReportMetric(float64(lastBytes), "wire_B")
	})
}
