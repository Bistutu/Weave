package httpapi

import (
	"encoding/json"
	"net/http"
	"reflect"
	"testing"

	"parallel/internal/workspace"
)

func TestPatchTaskMarksEndpoint(t *testing.T) {
	h := handler(t)
	origin := "http://127.0.0.1:47631"

	projRec := request(h, http.MethodPost, "/api/projects", origin, `{"name":"标记测试","color":"blue"}`)
	if projRec.Code != http.StatusCreated {
		t.Fatalf("create project: %d %s", projRec.Code, projRec.Body.String())
	}

	taskRec := request(h, http.MethodPost, "/api/tasks", origin,
		`{"projectId":1,"status":"todo","titles":["检查反馈"],"priority":"medium","markers":["💡"]}`)
	if taskRec.Code != http.StatusCreated {
		t.Fatalf("create task: %d %s", taskRec.Code, taskRec.Body.String())
	}
	var created workspace.Change
	if err := json.Unmarshal(taskRec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.Tasks[0].Priority != "medium" || !reflect.DeepEqual(created.Tasks[0].Markers, []string{"💡"}) {
		t.Fatalf("unexpected created task: %+v", created.Tasks[0])
	}

	marksRec := request(h, http.MethodPatch, "/api/tasks/1/marks", origin,
		`{"priority":"urgent","markers":["🔥","👍"],"version":1,"requestId":"44444444-4444-4444-8444-444444444444"}`)
	if marksRec.Code != http.StatusOK {
		t.Fatalf("patch marks: %d %s", marksRec.Code, marksRec.Body.String())
	}
	var updated workspace.Change
	if err := json.Unmarshal(marksRec.Body.Bytes(), &updated); err != nil {
		t.Fatal(err)
	}
	if updated.Tasks[0].Priority != "urgent" || !reflect.DeepEqual(updated.Tasks[0].Markers, []string{"🔥", "👍"}) {
		t.Fatalf("unexpected updated task: %+v", updated.Tasks[0])
	}

	badRec := request(h, http.MethodPatch, "/api/tasks/1/marks", origin, `{"priority":"nope","version":2}`)
	if badRec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422, got %d %s", badRec.Code, badRec.Body.String())
	}
}
