package httpapi

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"parallel/internal/agentcontract"
	"parallel/internal/workspace"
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

func TestWorkspaceAndProjectSnapshotGzipCachingVaryAnd304(t *testing.T) {
	h := handler(t)
	const origin = "http://127.0.0.1:47631"

	if w := request(h, http.MethodPost, "/api/projects", origin, `{"name":"GzipProj","color":"blue"}`); w.Code != http.StatusCreated {
		t.Fatalf("create project: %d %s", w.Code, w.Body.String())
	}
	titles := make([]string, 30)
	for i := range titles {
		titles[i] = fmt.Sprintf("Compressible task %02d for gzip verification", i+1)
	}
	batchBody, _ := json.Marshal(map[string]any{"projectId": 1, "titles": titles, "status": "todo"})
	if w := request(h, http.MethodPost, "/api/tasks", origin, string(batchBody)); w.Code != http.StatusCreated {
		t.Fatalf("create tasks: %d %s", w.Code, w.Body.String())
	}

	for _, endpoint := range []string{"/api/workspace", "/api/v1/projects/1/snapshot"} {
		t.Run(endpoint, func(t *testing.T) {
			raw := request(h, http.MethodGet, endpoint, "", "")
			if raw.Code != http.StatusOK || raw.Header().Get("Content-Encoding") != "" || raw.Header().Get("Vary") != "Accept-Encoding" {
				t.Fatalf("raw response headers: code=%d hdr=%+v", raw.Code, raw.Header())
			}
			rawETag := raw.Header().Get("ETag")

			// gzip;q=0 must NOT compress.
			qZeroReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:47631"+endpoint, nil)
			qZeroReq.Header.Set(UISessionHeader, testUISession.requestKey)
			qZeroReq.Header.Set("Accept-Encoding", "gzip;q=0")
			qZero := httptest.NewRecorder()
			h.ServeHTTP(qZero, qZeroReq)
			if qZero.Code != http.StatusOK || qZero.Header().Get("Content-Encoding") != "" || !bytes.Equal(qZero.Body.Bytes(), raw.Body.Bytes()) {
				t.Fatalf("gzip;q=0 unexpectedly compressed or mismatched: code=%d ce=%q", qZero.Code, qZero.Header().Get("Content-Encoding"))
			}

			// Accept-Encoding: gzip returns compressed payload, smaller Content-Length, and distinct -gzip ETag.
			gzReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:47631"+endpoint, nil)
			gzReq.Header.Set(UISessionHeader, testUISession.requestKey)
			gzReq.Header.Set("Accept-Encoding", "br, gzip;q=0.9")
			gz := httptest.NewRecorder()
			h.ServeHTTP(gz, gzReq)
			if gz.Code != http.StatusOK || gz.Header().Get("Content-Encoding") != "gzip" || gz.Header().Get("Vary") != "Accept-Encoding" {
				t.Fatalf("gzip response headers: code=%d hdr=%+v", gz.Code, gz.Header())
			}
			gzETag := gz.Header().Get("ETag")
			if gzETag == "" || gzETag == rawETag || !strings.Contains(gzETag, "-gzip") {
				t.Fatalf("expected distinct -gzip ETag: raw=%q gz=%q", rawETag, gzETag)
			}
			if gz.Body.Len() >= raw.Body.Len() {
				t.Fatalf("expected gzip smaller than raw: gz=%d raw=%d", gz.Body.Len(), raw.Body.Len())
			}
			gr, err := gzip.NewReader(bytes.NewReader(gz.Body.Bytes()))
			if err != nil {
				t.Fatalf("gzip.NewReader: %v", err)
			}
			inflated, err := io.ReadAll(gr)
			_ = gr.Close()
			if err != nil || !bytes.Equal(inflated, raw.Body.Bytes()) {
				t.Fatalf("gunzipped body mismatch: err=%v len=%d vs %d", err, len(inflated), raw.Body.Len())
			}

			// Matching gzip ETag returns 304 Not Modified without body.
			req304 := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:47631"+endpoint, nil)
			req304.Header.Set(UISessionHeader, testUISession.requestKey)
			req304.Header.Set("Accept-Encoding", "gzip")
			req304.Header.Set("If-None-Match", gzETag)
			w304 := httptest.NewRecorder()
			h.ServeHTTP(w304, req304)
			if w304.Code != http.StatusNotModified || w304.Body.Len() != 0 || w304.Header().Get("ETag") != gzETag || w304.Header().Get("Vary") != "Accept-Encoding" {
				t.Fatalf("gzip 304 mismatch: code=%d len=%d hdr=%+v", w304.Code, w304.Body.Len(), w304.Header())
			}
		})
	}
}

func TestSyncStateControllerReusesPersistentWebDAVAdapterAcrossSyncNow(t *testing.T) {
	var mu sync.Mutex
	files := make(map[string][]byte)
	dirs := map[string]bool{"/dav": true}
	var propfinds, mkcols, puts, gets atomic.Int64

	davSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		switch r.Method {
		case "PROPFIND":
			propfinds.Add(1)
			if dirs[r.URL.Path] {
				w.WriteHeader(http.StatusMultiStatus)
				return
			}
			w.WriteHeader(http.StatusNotFound)
		case "MKCOL":
			mkcols.Add(1)
			dirs[r.URL.Path] = true
			w.WriteHeader(http.StatusCreated)
		case http.MethodPut:
			puts.Add(1)
			body, _ := io.ReadAll(r.Body)
			files[r.URL.Path] = body
			w.WriteHeader(http.StatusCreated)
		case http.MethodGet:
			gets.Add(1)
			data, ok := files[r.URL.Path]
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(data)
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer davSrv.Close()

	h := handler(t)
	const origin = "http://127.0.0.1:47631"
	request(h, http.MethodPost, "/api/projects", origin, `{"name":"SyncProj","color":"blue"}`)
	request(h, http.MethodPost, "/api/tasks", origin, `{"projectId":1,"titles":["T1"],"status":"todo"}`)

	cfgBody, _ := json.Marshal(map[string]any{
		"enabled":   true,
		"provider":  "webdav",
		"webdavUrl": davSrv.URL + "/dav",
	})
	if w := request(h, http.MethodPut, "/api/v1/sync/config", origin, string(cfgBody)); w.Code != http.StatusOK {
		t.Fatalf("PUT sync config: %d %s", w.Code, w.Body.String())
	}
	if w := request(h, http.MethodPost, "/api/v1/sync/now", origin, `{}`); w.Code != http.StatusOK {
		t.Fatalf("first sync/now: %d %s", w.Code, w.Body.String())
	}
	// Reset counters: second no-op POST /api/v1/sync/now must reuse cached WebDAVAdapter -> 0 PROPFIND, 0 MKCOL, 0 PUT, 1 GET!
	propfinds.Store(0)
	mkcols.Store(0)
	puts.Store(0)
	gets.Store(0)
	if w := request(h, http.MethodPost, "/api/v1/sync/now", origin, `{}`); w.Code != http.StatusOK {
		t.Fatalf("second sync/now: %d %s", w.Code, w.Body.String())
	}
	if propfinds.Load() != 0 || mkcols.Load() != 0 || puts.Load() != 0 || gets.Load() != 1 {
		t.Fatalf("expected cached WebDAV adapter reuse (0/0/0/1), got propfind=%d mkcol=%d put=%d get=%d",
			propfinds.Load(), mkcols.Load(), puts.Load(), gets.Load())
	}
}

func TestAgentAndPlanWritesPublishSSEWithoutCoreUIEcho(t *testing.T) {
	h := handler(t)
	const origin = "http://127.0.0.1:47631"

	// 1. Core UI writes must NOT echo-publish onto the Agent SSE ring (tabs sync UI edits via BroadcastChannel).
	wProj := request(h, http.MethodPost, "/api/projects", origin, `{"name":"UIProj","color":"blue"}`)
	if wProj.Code != http.StatusCreated {
		t.Fatalf("create project: %d", wProj.Code)
	}
	wTask := request(h, http.MethodPost, "/api/tasks", origin, `{"projectId":1,"titles":["UI Task"],"status":"todo"}`)
	if wTask.Code != http.StatusCreated {
		t.Fatalf("create task: %d", wTask.Code)
	}
	var uiCreated workspace.Change
	_ = json.Unmarshal(wTask.Body.Bytes(), &uiCreated)
	wRename := request(h, http.MethodPatch, "/api/tasks/1/title", origin, fmt.Sprintf(`{"title":"UI Renamed","version":%d}`, uiCreated.Tasks[0].Version))
	if wRename.Code != http.StatusOK {
		t.Fatalf("rename task: %d %s", wRename.Code, wRename.Body.String())
	}
	var uiRenamed workspace.Change
	_ = json.Unmarshal(wRename.Body.Bytes(), &uiRenamed)

	// 2. Plan creation (/api/plans) and Agent API (/api/agent/v1/*) MUST publish to SSE.
	wPlan := request(h, http.MethodPost, "/api/plans", origin, `{
		"projectId": 1,
		"requestId": "11111111-2222-4333-8444-555555555555",
		"items": [{"key": "p1", "title": "Plan Item"}]
	}`)
	if wPlan.Code != http.StatusCreated {
		t.Fatalf("create plan: %d %s", wPlan.Code, wPlan.Body.String())
	}
	var planCh workspace.Change
	_ = json.Unmarshal(wPlan.Body.Bytes(), &planCh)

	// Enable write grant on project 1 and patch via /api/agent/v1/tasks/{id}.
	wGrant := request(h, http.MethodPut, "/api/agent/v1/access", origin, `{"enabled":true,"projectIds":[1],"allowWrite":true}`)
	if wGrant.Code != http.StatusOK {
		t.Fatalf("grant agent write: %d %s", wGrant.Code, wGrant.Body.String())
	}
	var grantRes struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(wGrant.Body.Bytes(), &grantRes)

	patchReq := httptest.NewRequest(http.MethodPatch, origin+fmt.Sprintf("/api/agent/v1/tasks/%d", planCh.Tasks[0].ID),
		strings.NewReader(fmt.Sprintf(`{"version":%d,"requestId":"22222222-3333-4444-8555-666666666666","status":"doing"}`, planCh.Tasks[0].Version)))
	patchReq.Host = "127.0.0.1:47631"
	patchReq.Header.Set("Origin", origin)
	patchReq.Header.Set("Authorization", "Bearer "+grantRes.Token)
	patchReq.Header.Set("Content-Type", "application/json")
	wAgentPatch := httptest.NewRecorder()
	h.ServeHTTP(wAgentPatch, patchReq)
	if wAgentPatch.Code != http.StatusOK {
		t.Fatalf("agent patch task: %d %s", wAgentPatch.Code, wAgentPatch.Body.String())
	}
	wantAgentRev := planCh.Revision + 1

	// Replay SSE from sinceRevision=0: must include planCh & wantAgentRev and must NOT contain core UI echoes.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Host = "127.0.0.1:47631"
		h.ServeHTTP(w, r)
	}))
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/api/agent/v1/revisions?changes=1&sinceRevision=0&resourceKey="+testUISession.resourceKey, nil)
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	seen := make(map[int64]bool)
	scanner := bufio.NewScanner(resp.Body)
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "data: ") {
			continue
		}
		var notice workspaceChangeNotice
		if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &notice); err == nil && notice.Revision > 0 {
			seen[notice.Revision] = true
			if seen[planCh.Revision] && seen[wantAgentRev] {
				break
			}
		}
	}
	if !seen[planCh.Revision] || !seen[wantAgentRev] {
		t.Fatalf("missing plan/agent SSE revisions: seen=%v want [%d %d]", seen, planCh.Revision, wantAgentRev)
	}
	if seen[1] || seen[uiCreated.Revision] || seen[uiRenamed.Revision] {
		t.Fatalf("core UI writes unexpectedly echoed into Agent SSE ring: seen=%v (ui=[1 %d %d])", seen, uiCreated.Revision, uiRenamed.Revision)
	}

	// Verify Reload + TaskPositions (sibling rebalance) still embeds incremental SSE delta instead of bare revision.
	u := &workspaceUpdates{changed: make(chan struct{}), stopped: make(chan struct{})}
	u.publish(workspace.Change{
		Revision:      10,
		Reload:        true,
		TaskPositions: []workspace.TaskPosition{{ID: 1, Position: 1000}},
	})
	if data := u.latestEntryLocked().encodedData(); len(data) == 0 || !strings.Contains(string(data), `"taskPositions"`) {
		t.Fatalf("expected Reload+TaskPositions to embed incremental SSE notice, got %q", string(data))
	}
}

func TestHTTPAPILimitsParityAndNegativeSecurityPaths(t *testing.T) {
	limits := agentcontract.DefaultLimits()
	if workspaceUpdateRingSize != limits.SSERingSize {
		t.Fatalf("workspaceUpdateRingSize = %d, contract SSERingSize = %d", workspaceUpdateRingSize, limits.SSERingSize)
	}

	h := handler(t)
	const origin = "http://127.0.0.1:47631"

	// 1. Host mismatch -> 403 Forbidden.
	badHost := httptest.NewRequest(http.MethodGet, "http://evil.example/api/workspace", nil)
	badHost.Header.Set(UISessionHeader, testUISession.requestKey)
	wHost := httptest.NewRecorder()
	h.ServeHTTP(wHost, badHost)
	if wHost.Code != http.StatusForbidden {
		t.Fatalf("wrong Host: got %d, want 403", wHost.Code)
	}

	// 2. Origin mismatch on POST -> 403 Forbidden.
	wOrigin := request(h, http.MethodPost, "/api/projects", "http://evil.example", `{"name":"X","color":"blue"}`)
	if wOrigin.Code != http.StatusForbidden {
		t.Fatalf("wrong Origin: got %d, want 403", wOrigin.Code)
	}

	// 3. Missing UI session header -> 401 Unauthorized.
	wNoAuth := requestWithKeys(h, http.MethodGet, "/api/workspace", "", "", "", "")
	if wNoAuth.Code != http.StatusUnauthorized {
		t.Fatalf("missing UI session key: got %d, want 401", wNoAuth.Code)
	}

	// 4. Unsupported Media Type -> 415.
	badCT := httptest.NewRequest(http.MethodPost, origin+"/api/projects", strings.NewReader(`{"name":"X","color":"blue"}`))
	badCT.Header.Set("Origin", origin)
	badCT.Header.Set(UISessionHeader, testUISession.requestKey)
	badCT.Header.Set("Content-Type", "text/plain")
	wCT := httptest.NewRecorder()
	h.ServeHTTP(wCT, badCT)
	if wCT.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("non-JSON Content-Type: got %d, want 415", wCT.Code)
	}

	// 5. Unknown JSON field & trailing garbage -> 400 Bad Request.
	if w := request(h, http.MethodPost, "/api/projects", origin, `{"name":"X","color":"blue","unknown":1}`); w.Code != http.StatusBadRequest {
		t.Fatalf("unknown JSON field: got %d, want 400", w.Code)
	}
	if w := request(h, http.MethodPost, "/api/projects", origin, `{"name":"X","color":"blue"}{"extra":1}`); w.Code != http.StatusBadRequest {
		t.Fatalf("trailing JSON object: got %d, want 400", w.Code)
	}

	// 6. Oversized JSON body (> MaxHTTPJSONBytes) -> 413 Request Entity Too Large.
	huge := `{"name":"` + strings.Repeat("a", limits.MaxHTTPJSONBytes+64) + `","color":"blue"}`
	if w := request(h, http.MethodPost, "/api/projects", origin, huge); w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized JSON payload: got %d, want 413", w.Code)
	}
}

func TestHeadCachedEndpointsAndSmallProjectSnapshotWildcardETag(t *testing.T) {
	h := handler(t)
	const origin = "http://127.0.0.1:47631"

	// Create 1 tiny project (empty -> JSON payload < 512 bytes, so not gzipped).
	if w := request(h, http.MethodPost, "/api/projects", origin, `{"name":"Tiny","color":"blue"}`); w.Code != http.StatusCreated {
		t.Fatalf("create project: %d %s", w.Code, w.Body.String())
	}

	// Small < 512 B project snapshot with Accept-Encoding: gzip + If-None-Match: * must return raw ETag (not -gzip).
	smallReq := httptest.NewRequest(http.MethodGet, origin+"/api/v1/projects/1/snapshot", nil)
	smallReq.Header.Set(UISessionHeader, testUISession.requestKey)
	smallReq.Header.Add("Accept-Encoding", "br")
	smallReq.Header.Add("Accept-Encoding", "gzip")
	smallReq.Header.Set("If-None-Match", "*")
	wSmall := httptest.NewRecorder()
	h.ServeHTTP(wSmall, smallReq)
	if wSmall.Code != http.StatusNotModified {
		t.Fatalf("small snapshot wildcard 304: got %d, want 304", wSmall.Code)
	}
	if strings.Contains(wSmall.Header().Get("ETag"), "-gzip") {
		t.Fatalf("small uncompressed project snapshot emitted -gzip ETag: %q", wSmall.Header().Get("ETag"))
	}

	// Add 25 tasks so payload > 512 B, then verify HEAD works cleanly for both raw & gzip with empty body.
	titles := make([]string, 25)
	for i := range titles {
		titles[i] = fmt.Sprintf("HEAD check task %02d", i+1)
	}
	body, _ := json.Marshal(map[string]any{"projectId": 1, "titles": titles, "status": "todo"})
	if w := request(h, http.MethodPost, "/api/tasks", origin, string(body)); w.Code != http.StatusCreated {
		t.Fatalf("create tasks: %d", w.Code)
	}
	for _, endpoint := range []string{"/api/workspace", "/api/v1/projects/1/snapshot"} {
		for _, useGzip := range []bool{false, true} {
			req := httptest.NewRequest(http.MethodHead, origin+endpoint, nil)
			req.Header.Set(UISessionHeader, testUISession.requestKey)
			if useGzip {
				req.Header.Add("Accept-Encoding", "deflate")
				req.Header.Add("Accept-Encoding", "gzip")
			}
			w := httptest.NewRecorder()
			h.ServeHTTP(w, req)
			if w.Code != http.StatusOK || w.Body.Len() != 0 || w.Header().Get("Content-Length") == "" || w.Header().Get("ETag") == "" {
				t.Fatalf("HEAD %s (gzip=%v): code=%d bodyLen=%d hdr=%+v", endpoint, useGzip, w.Code, w.Body.Len(), w.Header())
			}
			if useGzip && w.Header().Get("Content-Encoding") != "gzip" {
				t.Fatalf("HEAD %s gzip expected Content-Encoding: gzip, got %+v", endpoint, w.Header())
			}
		}
	}
}
