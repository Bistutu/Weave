package httpapi

import (
	"bytes"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"parallel/internal/workspace"
)

func TestTaskImageRoutes(t *testing.T) {
	h := handler(t)
	const origin = "http://127.0.0.1:47631"
	call := func(method, path, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		w := request(h, method, path, origin, body)
		if w.Code != status {
			t.Fatalf("%s %s: %d want %d: %s", method, path, w.Code, status, w.Body.String())
		}
		return w
	}
	call("POST", "/api/projects", `{"name":"项目","color":"blue"}`, http.StatusCreated)
	call("POST", "/api/tasks", `{"projectId":1,"titles":["前置","后续"],"status":"todo"}`, http.StatusCreated)
	path := "/api/tasks/1/images"
	name := "对照截图.png"
	var pngData bytes.Buffer
	if err := png.Encode(&pngData, image.NewNRGBA(image.Rect(0, 0, 420, 100))); err != nil {
		t.Fatal(err)
	}
	post := func(data []byte, originHeader string, status int) {
		t.Helper()
		r := httptest.NewRequest("POST", origin+path+"?name="+url.QueryEscape(name), bytes.NewReader(data))
		r.Header.Set("Content-Type", "application/octet-stream")
		r.Header.Set("Origin", originHeader)
		r.Header.Set(UISessionHeader, testUISession.requestKey)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("upload: %d want %d: %s", w.Code, status, w.Body.String())
		}
	}
	post(pngData.Bytes(), "https://example.com", http.StatusForbidden)
	post([]byte("<svg></svg>"), origin, http.StatusUnprocessableEntity)
	post(make([]byte, workspace.MaxImageBytes+1), origin, http.StatusRequestEntityTooLarge)
	post(pngData.Bytes(), origin, http.StatusCreated)
	detail := call("GET", "/api/tasks/1", "", http.StatusOK)
	if !strings.Contains(detail.Body.String(), `"images":[{"id":1,"name":"对照截图.png"}]`) {
		t.Fatalf("task images missing: %s", detail.Body.String())
	}
	if w := call("GET", "/api/workspace", "", http.StatusOK); strings.Contains(w.Body.String(), `"images"`) {
		t.Fatalf("workspace snapshot contains image metadata: %s", w.Body.String())
	}
	original := call("GET", path+"/1?download=1", "", http.StatusOK)
	if original.Header().Get("Content-Type") != "image/png" || original.Header().Get("Cross-Origin-Resource-Policy") != "same-origin" ||
		!strings.HasPrefix(original.Header().Get("Content-Disposition"), "attachment;") || !bytes.Equal(original.Body.Bytes(), pngData.Bytes()) {
		t.Fatalf("download response: %+v", original.Header())
	}
	preview := call("GET", path+"/1?preview=1", "", http.StatusOK)
	if size, err := png.DecodeConfig(preview.Body); err != nil || size.Width != 320 {
		t.Fatalf("preview response: %+v %v", size, err)
	}
	call("GET", "/api/tasks/2/images/1", "", http.StatusNotFound)
	call("DELETE", "/api/tasks/2/images/1", "", http.StatusNotFound)
	call("DELETE", path+"/1", "", http.StatusOK)
	call("GET", path+"/1", "", http.StatusNotFound)
}
