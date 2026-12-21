package httpapi

import (
	"bytes"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestWorkspaceReplyETagContentLengthAndProjectSnapshotCache(t *testing.T) {
	h := handler(t)
	const origin = "http://127.0.0.1:47631"

	w1 := request(h, "POST", "/api/projects", origin, `{"name":"P1","color":"blue"}`)
	if w1.Code != http.StatusCreated {
		t.Fatalf("create P1: %d %s", w1.Code, w1.Body.String())
	}
	w2 := request(h, "POST", "/api/projects", origin, `{"name":"P2","color":"green"}`)
	if w2.Code != http.StatusCreated {
		t.Fatalf("create P2: %d %s", w2.Code, w2.Body.String())
	}

	ws := request(h, "GET", "/api/workspace", "", "")
	if ws.Code != http.StatusOK {
		t.Fatalf("GET /api/workspace: %d", ws.Code)
	}
	etag := ws.Header().Get("ETag")
	if etag == "" || ws.Header().Get("Content-Length") == "" {
		t.Fatalf("expected ETag and Content-Length headers, got %+v", ws.Header())
	}
	r304 := httptest.NewRequest("GET", "/api/workspace", nil)
	r304.Host = "127.0.0.1:47631"
	r304.Header.Set(UISessionHeader, testUISession.requestKey)
	r304.Header.Set("If-None-Match", etag)
	w304 := httptest.NewRecorder()
	h.ServeHTTP(w304, r304)
	if w304.Code != http.StatusNotModified {
		t.Fatalf("expected 304 Not Modified on matching ETag, got %d", w304.Code)
	}

	// Project snapshot cache & ETag survives edits to an unrelated project.
	ps1 := request(h, "GET", "/api/v1/projects/1/snapshot", "", "")
	if ps1.Code != http.StatusOK {
		t.Fatalf("project 1 snapshot: %d %s", ps1.Code, ps1.Body.String())
	}
	pETag := ps1.Header().Get("ETag")
	if pETag == "" || ps1.Header().Get("Content-Length") == "" {
		t.Fatalf("expected ETag and Content-Length on project snapshot, got %+v", ps1.Header())
	}
	// Mutate Project 2 only.
	if w := request(h, "POST", "/api/tasks", origin, `{"projectId":2,"titles":["Other"],"status":"todo"}`); w.Code != http.StatusCreated {
		t.Fatalf("create task in P2: %d %s", w.Code, w.Body.String())
	}
	psReq := httptest.NewRequest("GET", "/api/v1/projects/1/snapshot", nil)
	psReq.Host = "127.0.0.1:47631"
	psReq.Header.Set(UISessionHeader, testUISession.requestKey)
	psReq.Header.Set("If-None-Match", pETag)
	ps304 := httptest.NewRecorder()
	h.ServeHTTP(ps304, psReq)
	if ps304.Code != http.StatusNotModified {
		t.Fatalf("expected 304 on P1 after editing unrelated P2, got %d", ps304.Code)
	}
}

func TestTaskImageImmutableHeadersAnd304(t *testing.T) {
	h := handler(t)
	const origin = "http://127.0.0.1:47631"
	request(h, "POST", "/api/projects", origin, `{"name":"Img","color":"blue"}`)
	request(h, "POST", "/api/tasks", origin, `{"projectId":1,"titles":["Pic"],"status":"todo"}`)

	var pngBuf bytes.Buffer
	_ = png.Encode(&pngBuf, image.NewNRGBA(image.Rect(0, 0, 16, 16)))
	up := httptest.NewRequest("POST", origin+"/api/tasks/1/images?name="+url.QueryEscape("a.png"), bytes.NewReader(pngBuf.Bytes()))
	up.Header.Set("Content-Type", "application/octet-stream")
	up.Header.Set("Origin", origin)
	up.Header.Set(UISessionHeader, testUISession.requestKey)
	wUp := httptest.NewRecorder()
	h.ServeHTTP(wUp, up)
	if wUp.Code != http.StatusCreated {
		t.Fatalf("upload: %d %s", wUp.Code, wUp.Body.String())
	}

	first := request(h, "GET", "/api/tasks/1/images/1", "", "")
	if first.Code != http.StatusOK {
		t.Fatalf("first image GET: %d", first.Code)
	}
	etag := first.Header().Get("ETag")
	if etag == "" || first.Header().Get("Cache-Control") != "private, max-age=31536000, immutable" {
		t.Fatalf("unexpected image cache headers: %+v", first.Header())
	}
	r304 := httptest.NewRequest("GET", "/api/tasks/1/images/1", nil)
	r304.Host = "127.0.0.1:47631"
	r304.Header.Set(UISessionHeader, testUISession.requestKey)
	r304.Header.Set("If-None-Match", etag)
	w304 := httptest.NewRecorder()
	h.ServeHTTP(w304, r304)
	if w304.Code != http.StatusNotModified {
		t.Fatalf("expected 304 Not Modified on matching image ETag, got %d", w304.Code)
	}
}
