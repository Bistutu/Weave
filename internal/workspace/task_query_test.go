package workspace

import (
	"context"
	"errors"
	"path/filepath"
	"reflect"
	"testing"
)

func TestAgentPagesKeepFiltersDependenciesAndStableIDs(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "page.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	first, err := s.CreatePlan(ctx, PlanInput{
		ProjectName: "A",
		RequestID:   "ce933ec2-0119-48b0-829c-5c563e1a5684",
		Items: []PlanItem{
			{Key: "root", Title: "Preparing"},
			{Key: "stage", Title: "ÉTAPE", Parent: "root", DependsOnKeys: []string{"root"}, Notes: "full detail only"},
			{Key: "done", Title: "Archive", Parent: "root", Owner: "Étape", Status: "done"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.CreatePlan(ctx, PlanInput{
		ProjectName: "B", RequestID: "44ff2be4-12c2-4579-9963-51a2ecce303a",
		Items: []PlanItem{{Key: "another", Title: "Autre étape"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	projects, err := s.ListProjects(ctx)
	if err != nil || projects.Revision != second.Revision ||
		!reflect.DeepEqual(projects.Projects, []Project{first.Projects[0], second.Projects[0]}) {
		t.Fatalf("projects: %+v, %v", projects, err)
	}

	query := TaskQuery{ProjectID: first.Projects[0].ID, Text: " étape ", Limit: 1}
	page, err := s.ListTasks(ctx, query)
	stage := first.Tasks[1]
	stage.Notes = ""
	if err != nil || page.Revision != second.Revision || page.NextAfter != stage.ID ||
		!reflect.DeepEqual(page.Tasks, []Task{stage}) {
		t.Fatalf("first task page: %+v, %v", page, err)
	}
	query.AfterID, query.Status = page.NextAfter, "done"
	lastPage, err := s.ListTasks(ctx, query)
	if err != nil || lastPage.NextAfter != 0 || !reflect.DeepEqual(lastPage.Tasks, []Task{first.Tasks[2]}) {
		t.Fatalf("last task page: %+v, %v", lastPage, err)
	}
	query.AfterID = first.Tasks[2].ID
	empty, err := s.ListTasks(ctx, query)
	if err != nil || empty.Tasks == nil || len(empty.Tasks) != 0 {
		t.Fatalf("empty page: %+v, %v", empty, err)
	}
	query.ProjectID = second.Projects[0].ID + 1
	if _, err := s.ListTasks(ctx, query); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing project: %v", err)
	}
	for _, bad := range []TaskQuery{{Limit: 201}, {Limit: 1, AfterID: -1}, {Limit: 1, Status: "blocked"}} {
		if _, err := s.ListTasks(ctx, bad); err == nil {
			t.Fatalf("invalid query accepted: %+v", bad)
		}
	}
}
