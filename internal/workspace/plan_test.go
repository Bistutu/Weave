package workspace

import (
	"context"
	"errors"
	"path/filepath"
	"reflect"
	"testing"
)

func TestPlanRejectsInvalidTreesWithoutLeavingAPartialProject(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "plan.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	before, err := store.Snapshot(ctx, true)
	if err != nil {
		t.Fatal(err)
	}
	cases := map[string][]PlanItem{
		"duplicate key":            {{Key: "a", Title: "A"}, {Key: "a", Title: "duplicate"}},
		"missing parent":           {{Key: "a", Title: "A", Parent: "missing"}},
		"parent cycle":             {{Key: "a", Title: "A", Parent: "b"}, {Key: "b", Title: "B", Parent: "a"}},
		"dependency cycle":         {{Key: "a", Title: "A", DependsOnKeys: []string{"b"}}, {Key: "b", Title: "B", DependsOnKeys: []string{"a"}}},
		"missing prerequisite":     {{Key: "a", Title: "A", DependsOn: []int64{1}}},
		"unknown prerequisite key": {{Key: "a", Title: "A", DependsOnKeys: []string{"missing"}}},
	}
	for name, items := range cases {
		t.Run(name, func(t *testing.T) {
			request := PlanInput{ProjectName: "Plan", RequestID: "183b8009-78b6-4627-b52b-cfe11c83cc72", Items: items}
			if _, err := store.CreatePlan(ctx, request); err == nil {
				t.Fatal("invalid plan succeeded")
			}
			after, err := store.Snapshot(ctx, true)
			if err != nil || !reflect.DeepEqual(before, after) {
				t.Fatalf("rejected plan changed the workspace: %+v, %v", after, err)
			}
		})
	}
	plan := PlanInput{ProjectName: "Plan", RequestID: "183b8009-78b6-4627-b52b-cfe11c83cc72", Items: []PlanItem{{Key: "a", Title: "A"}}}
	created, err := store.CreatePlan(ctx, plan)
	if err != nil || created.Revision != 1 || len(created.Tasks) != 1 {
		t.Fatalf("valid plan: %+v, %v", created, err)
	}
	plan.Items[0].Title = "Different"
	if _, err := store.CreatePlan(ctx, plan); !errors.Is(err, ErrCreationConflict) {
		t.Fatalf("changed replay: %v", err)
	}
}

func TestInboxPlanAndTaskCaptureShareAProject(t *testing.T) {
	store, _ := setup(t)
	plan := PlanInput{Inbox: true, RequestID: "183b8009-78b6-4627-b52b-cfe11c83cc72", Items: []PlanItem{
		{Key: "trip", Title: "周末出游"},
		{Key: "route", Title: "确认路线", Parent: "trip", Status: "done"},
		{Key: "pack", Title: "核对行李", Parent: "trip", DependsOnKeys: []string{"route"}},
	}}
	for _, destination := range []PlanInput{{ProjectID: 1}, {ProjectName: "另一个项目"}, {ParentID: 1}} {
		bad := plan
		bad.ProjectID, bad.ProjectName, bad.ParentID = destination.ProjectID, destination.ProjectName, destination.ParentID
		_, err := store.CreatePlan(ctx, bad)
		wantInvalid(t, err)
	}
	bad := plan
	bad.Items = append([]PlanItem(nil), plan.Items...)
	bad.Items[1].DependsOnKeys = []string{"pack"}
	if _, err := store.CreatePlan(ctx, bad); err == nil {
		t.Fatal("accepted a prerequisite cycle")
	}
	before, err := store.Snapshot(ctx, false)
	if err != nil || before.Revision != 0 || len(before.Projects) != 0 || len(before.Tasks) != 0 {
		t.Fatalf("invalid plan left partial records: %+v (%v)", before, err)
	}

	created, err := store.CreatePlan(ctx, plan)
	if err != nil || created.Revision != 1 || len(created.Projects) != 1 || len(created.Tasks) != 3 {
		t.Fatalf("create plan: %+v (%v)", created, err)
	}
	project := created.Projects[0]
	root, route, packing := created.Tasks[0], created.Tasks[1], created.Tasks[2]
	if project.Name != inboxProjectName || root.ParentID != 0 || route.ParentID != root.ID ||
		packing.ParentID != root.ID || !reflect.DeepEqual(packing.DependsOn, []int64{route.ID}) {
		t.Fatalf("incorrect plan in the inbox: %+v", created)
	}
	capture, err := store.CreateTasks(ctx, TaskBatch{Inbox: true, Titles: []string{"买电池"},
		TaskFields: TaskFields{Status: "todo"}})
	if err != nil || capture.Revision != 2 || len(capture.Projects) != 0 || len(capture.Tasks) != 1 ||
		capture.Tasks[0].ProjectID != project.ID {
		t.Fatalf("capture did not reuse the plan's inbox: %+v (%v)", capture, err)
	}
	replay, err := store.CreatePlan(ctx, plan)
	if err != nil || !replay.Replayed || replay.Revision != 2 || !reflect.DeepEqual(replay.Tasks, created.Tasks) {
		t.Fatalf("replay changed the inbox plan: %+v (%v)", replay, err)
	}
}
