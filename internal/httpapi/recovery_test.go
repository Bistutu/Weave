package httpapi

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"parallel/internal/workspace"
)

func TestUISessionValidationAndFragment(t *testing.T) {
	generated, err := NewUISession("")
	if err != nil {
		t.Fatalf("random session: %v", err)
	}
	fragment := generated.Fragment()
	if !strings.HasPrefix(fragment, "#weave-session=") || len(fragment) != len("#weave-session=")+2*tokenLength {
		t.Fatalf("unexpected fragment: %q", fragment)
	}
	if _, err := NewUISession("short"); err == nil {
		t.Fatal("expected error for short UI session")
	}
	if _, err := NewUISession(strings.Repeat("z", 2*tokenLength)); err == nil {
		t.Fatal("expected error for non-hex UI session")
	}
	if _, err := NewUISession(strings.Repeat("a", 2*tokenLength)); err == nil {
		t.Fatal("expected error for identical request and resource keys")
	}
}

func TestProjectOrderArchiveTrashRestoreAndAgentRevocation(t *testing.T) {
	h := handler(t)
	origin := "http://127.0.0.1:47631"

	createProject := func(name, color string) workspace.Project {
		t.Helper()
		w := request(h, http.MethodPost, "/api/projects", origin, `{"name":"`+name+`","color":"`+color+`"}`)
		if w.Code != http.StatusCreated {
			t.Fatalf("create project %s: %d %s", name, w.Code, w.Body.String())
		}
		var change workspace.Change
		if err := json.Unmarshal(w.Body.Bytes(), &change); err != nil || len(change.Projects) != 1 {
			t.Fatalf("decode project: %v %s", err, w.Body.String())
		}
		return change.Projects[0]
	}

	p1 := createProject("旅行", "blue")
	p2 := createProject("搬家", "green")

	// Reorder projects via HTTP API.
	orderBody := `{"before":[` + strconv.FormatInt(p1.ID, 10) + `,` + strconv.FormatInt(p2.ID, 10) +
		`],"order":[` + strconv.FormatInt(p2.ID, 10) + `,` + strconv.FormatInt(p1.ID, 10) + `]}`
	if w := request(h, http.MethodPatch, "/api/projects/order", origin, orderBody); w.Code != http.StatusOK {
		t.Fatalf("reorder projects: %d %s", w.Code, w.Body.String())
	}

	// Grant Agent access to p1, then archive p1 and confirm the Agent token is immediately revoked.
	grantBody := `{"enabled":true,"projectId":` + strconv.FormatInt(p1.ID, 10) + `,"allowWrite":false}`
	grantRes := request(h, http.MethodPut, "/api/agent/v1/access", origin, grantBody)
	if grantRes.Code != http.StatusOK {
		t.Fatalf("grant agent: %d %s", grantRes.Code, grantRes.Body.String())
	}
	var granted struct{ Token string }
	if err := json.Unmarshal(grantRes.Body.Bytes(), &granted); err != nil || granted.Token == "" {
		t.Fatalf("decode grant: %v %s", err, grantRes.Body.String())
	}

	archiveBody := `{"version":` + strconv.Itoa(p1.Version) + `,"taskCount":0}`
	if w := request(h, http.MethodPost, "/api/projects/"+strconv.FormatInt(p1.ID, 10)+"/trash", origin, archiveBody); w.Code != http.StatusOK {
		t.Fatalf("archive project: %d %s", w.Code, w.Body.String())
	}
	if w := requestWithKeys(h, http.MethodGet, "/api/agent/v1/projects", "", "", "", granted.Token); w.Code != http.StatusForbidden {
		t.Fatalf("expected archived project to revoke agent grant, got %d %s", w.Code, w.Body.String())
	}

	// Inspect trash with valid and invalid cursors, then restore the archived project.
	if w := request(h, http.MethodGet, "/api/trash?before=0", "", ""); w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for invalid trash cursor, got %d %s", w.Code, w.Body.String())
	}
	trashRes := request(h, http.MethodGet, "/api/trash", "", "")
	if trashRes.Code != http.StatusOK || !strings.Contains(trashRes.Body.String(), "旅行") {
		t.Fatalf("trash list: %d %s", trashRes.Code, trashRes.Body.String())
	}
	if w := request(h, http.MethodGet, "/api/trash?before=99999", "", ""); w.Code != http.StatusOK {
		t.Fatalf("trash list with cursor: %d %s", w.Code, w.Body.String())
	}
	restoreBody := `{"version":` + strconv.Itoa(p1.Version+1) + `}`
	if w := request(h, http.MethodPost, "/api/trash/projects/"+strconv.FormatInt(p1.ID, 10)+"/restore", origin, restoreBody); w.Code != http.StatusOK {
		t.Fatalf("restore trashed project: %d %s", w.Code, w.Body.String())
	}
}

func TestTaskVersionValidationAndImageReplayEndpoints(t *testing.T) {
	h := handler(t)
	origin := "http://127.0.0.1:47631"

	projRes := request(h, http.MethodPost, "/api/projects", origin, `{"name":"图库","color":"violet"}`)
	if projRes.Code != http.StatusCreated {
		t.Fatalf("create project: %d %s", projRes.Code, projRes.Body.String())
	}
	var projChange workspace.Change
	_ = json.Unmarshal(projRes.Body.Bytes(), &projChange)
	projectID := projChange.Projects[0].ID

	taskRes := request(h, http.MethodPost, "/api/tasks", origin,
		`{"projectId":`+strconv.FormatInt(projectID, 10)+`,"titles":["附图任务"],"status":"todo"}`)
	if taskRes.Code != http.StatusCreated {
		t.Fatalf("create task: %d %s", taskRes.Code, taskRes.Body.String())
	}
	var taskChange workspace.Change
	_ = json.Unmarshal(taskRes.Body.Bytes(), &taskChange)
	taskID := taskChange.Tasks[0].ID
	taskBase := "/api/tasks/" + strconv.FormatInt(taskID, 10)

	// Invalid version path parameter returns 422.
	if w := request(h, http.MethodPost, taskBase+"/versions/0/restore", origin, `{"version":1}`); w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("invalid version restore: %d %s", w.Code, w.Body.String())
	}
	// Invalid image path ID returns 404.
	if w := request(h, http.MethodGet, taskBase+"/images/abc", "", ""); w.Code != http.StatusNotFound {
		t.Fatalf("invalid image id GET: %d %s", w.Code, w.Body.String())
	}
	if w := request(h, http.MethodDelete, taskBase+"/images/0", origin, ""); w.Code != http.StatusNotFound {
		t.Fatalf("invalid image id DELETE: %d %s", w.Code, w.Body.String())
	}

	// Upload a tiny valid PNG image, then replay detach & reattach via PATCH /api/tasks/{id}/images.
	var buf bytes.Buffer
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	img.Set(0, 0, color.RGBA{R: 50, G: 80, B: 120, A: 255})
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	uploadReq := httptest.NewRequest(http.MethodPost, origin+taskBase+"/images?name=sample.png", &buf)
	uploadReq.Header.Set("Origin", origin)
	uploadReq.Header.Set("Content-Type", "application/octet-stream")
	uploadReq.Header.Set(UISessionHeader, testUISession.requestKey)
	uploadReq.Header.Set("X-Parallel-Client-Id", "11111111-1111-1111-1111-111111111111")
	uploadReq.Header.Set("X-Parallel-Request-Id", "22222222-2222-2222-2222-222222222222")
	uploadRes := httptest.NewRecorder()
	h.ServeHTTP(uploadRes, uploadReq)
	if uploadRes.Code != http.StatusCreated {
		t.Fatalf("upload image: %d %s", uploadRes.Code, uploadRes.Body.String())
	}
	var imgChange workspace.Change
	_ = json.Unmarshal(uploadRes.Body.Bytes(), &imgChange)
	if imgChange.ImageChange == nil || len(imgChange.ImageChange.ImageIDs) != 1 {
		t.Fatalf("unexpected image upload response: %s", uploadRes.Body.String())
	}
	imageID := imgChange.ImageChange.ImageIDs[0]

	detachBody := `{"clientId":"11111111-1111-1111-1111-111111111111","requestId":"33333333-3333-3333-3333-333333333333","imageIds":[` +
		strconv.FormatInt(imageID, 10) + `],"attach":false}`
	if w := request(h, http.MethodPatch, taskBase+"/images", origin, detachBody); w.Code != http.StatusOK {
		t.Fatalf("replay detach image: %d %s", w.Code, w.Body.String())
	}
	reattachBody := `{"clientId":"11111111-1111-1111-1111-111111111111","requestId":"44444444-4444-4444-4444-444444444444","imageIds":[` +
		strconv.FormatInt(imageID, 10) + `],"attach":true}`
	if w := request(h, http.MethodPatch, taskBase+"/images", origin, reattachBody); w.Code != http.StatusOK {
		t.Fatalf("replay attach image: %d %s", w.Code, w.Body.String())
	}
}
