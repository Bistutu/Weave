package sync

import (
	"encoding/json"
	"slices"
	"strings"

	"parallel/internal/workspace"
)

// TreeParentDeleted unifies trash/deletion as a virtual sink parent node
// (aligned with Loro's TreeParentId::Deleted model).
const TreeParentDeleted = "__DELETED__"

// OpRecord is the canonical sync operation exchanged across peers.
type OpRecord struct {
	OpID       string          `json:"opId"`
	ClientID   string          `json:"clientId"`
	EntityType string          `json:"entityType"`
	EntityID   int64           `json:"entityId"`
	Action     string          `json:"action"`
	Payload    json.RawMessage `json:"payload"`
	VClock     VectorClock     `json:"vclock"`
	CreatedAt  string          `json:"createdAt"`
}

type projectPayload struct {
	UID      string `json:"uid"`
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	Color    string `json:"color"`
	Archived bool   `json:"archived"`
	Position int64  `json:"position"`
}

type taskPayload struct {
	UID            string                   `json:"uid"`
	ID             int64                    `json:"id"`
	ProjectUID     string                   `json:"projectUid"`
	ParentUID      string                   `json:"parentUid"`
	SortKey        string                   `json:"sortKey"`
	Position       int64                    `json:"position"`
	Title          string                   `json:"title"`
	Status         string                   `json:"status"`
	Priority       string                   `json:"priority"`
	Markers        []string                 `json:"markers"`
	Owner          string                   `json:"owner"`
	Notes          string                   `json:"notes"`
	Link           string                   `json:"link"`
	Links              []workspace.TaskLink            `json:"links"`
	Tags               []string                        `json:"tags"`
	AcceptanceCriteria []workspace.AcceptanceCriterion `json:"acceptanceCriteria"`
	FocusSeconds       int64                           `json:"focusSeconds"`
	CreatedAt          string                          `json:"createdAt"`
	UpdatedAt      string                   `json:"updatedAt"`
	CompletedAt    string                   `json:"completedAt"`
	DueAt          string                   `json:"dueAt"`
	DeferUntil     string                   `json:"deferUntil"`
	RecurrenceRule string                   `json:"recurrenceRule"`
	Dependencies   []workspace.DepSyncRef   `json:"dependencies"`
	Images         []workspace.ImageSyncRef `json:"images"`
}

// ResolutionSummary holds the deterministically converged workspace state and stats.
type ResolutionSummary struct {
	Projects          []workspace.SyncedProject
	Tasks             []workspace.SyncedTask
	TaskImagesByUID   map[string][]workspace.ImageSyncRef
	ResolvedConflicts int
	CyclesPrevented   int
	MergedClock       VectorClock
}

func compareOpOrder(a, b OpRecord) int {
	if a.CreatedAt != b.CreatedAt {
		return strings.Compare(a.CreatedAt, b.CreatedAt)
	}
	sa, sb := a.VClock.Sum(), b.VClock.Sum()
	if sa != sb {
		if sa < sb {
			return -1
		}
		return 1
	}
	if a.ClientID != b.ClientID {
		return strings.Compare(a.ClientID, b.ClientID)
	}
	return strings.Compare(a.OpID, b.OpID)
}

func compareCausalTopoTieBreak(a, b OpRecord) int {
	sa, sb := a.VClock.Sum(), b.VClock.Sum()
	if sa != sb {
		if sa < sb {
			return -1
		}
		return 1
	}
	return compareOpOrder(a, b)
}

// resolveEntityFrontier applies Vector Clock causal domination, Delete-Wins
// conflict guard, and deterministic entity-level LWW tie-breaking.
func resolveEntityFrontier(ops []OpRecord) (winner OpRecord, hadConflict bool, deleteWon bool) {
	if len(ops) == 1 {
		w := ops[0]
		return w, false, w.Action == "delete"
	}
	// Keep only maximal (undominated) ops under VectorClock.Compare.
	frontier := make([]OpRecord, 0, len(ops))
	for i, a := range ops {
		dominated := false
		for j, b := range ops {
			if i == j {
				continue
			}
			cmp := b.VClock.Compare(a.VClock)
			if cmp == ClockGreaterThan {
				dominated = true
				break
			}
			if cmp == ClockEqual && compareOpOrder(a, b) < 0 {
				dominated = true
				break
			}
		}
		if !dominated {
			frontier = append(frontier, a)
		}
	}
	if len(frontier) == 0 {
		frontier = ops
	}
	if len(frontier) > 1 {
		hadConflict = true
	}

	// Delete-Wins guard: if any undominated frontier op is a delete, delete wins
	// (a causally newer restore would have dominated the delete out of the frontier).
	var deletes []OpRecord
	for _, op := range frontier {
		if op.Action == "delete" {
			deletes = append(deletes, op)
		}
	}
	if len(deletes) > 0 {
		slices.SortFunc(deletes, compareOpOrder)
		return deletes[len(deletes)-1], hadConflict, true
	}

	// Entity-level LWW with deterministic tie-breaking.
	slices.SortFunc(frontier, compareOpOrder)
	return frontier[len(frontier)-1], hadConflict, false
}

// topologicalCausalSort produces a deterministic linear extension of the causal
// partial order (A.VClock < B.VClock) using Kahn's algorithm with deterministic
// tie-breaking so every device replays tree moves in the exact same order.
func topologicalCausalSort(ops []OpRecord) []OpRecord {
	n := len(ops)
	if n <= 1 {
		return slices.Clone(ops)
	}
	inDegree := make([]int, n)
	adj := make([][]int, n)
	for i := 0; i < n; i++ {
		for j := i + 1; j < n; j++ {
			switch ops[i].VClock.Compare(ops[j].VClock) {
			case ClockLessThan:
				adj[i] = append(adj[i], j)
				inDegree[j]++
			case ClockGreaterThan:
				adj[j] = append(adj[j], i)
				inDegree[i]++
			}
		}
	}
	ready := make([]int, 0, n)
	for i := 0; i < n; i++ {
		if inDegree[i] == 0 {
			ready = append(ready, i)
		}
	}
	sortReady := func() {
		slices.SortFunc(ready, func(a, b int) int {
			return compareCausalTopoTieBreak(ops[a], ops[b])
		})
	}
	sortReady()

	out := make([]OpRecord, 0, n)
	for len(ready) > 0 {
		idx := ready[0]
		ready = ready[1:]
		out = append(out, ops[idx])
		added := false
		for _, nxt := range adj[idx] {
			inDegree[nxt]--
			if inDegree[nxt] == 0 {
				ready = append(ready, nxt)
				added = true
			}
		}
		if added {
			sortReady()
		}
	}
	if len(out) < n {
		// Defensive fallback if clocks were malformed/cyclic.
		seen := make(map[string]bool, len(out))
		for _, op := range out {
			seen[op.OpID] = true
		}
		var rest []OpRecord
		for _, op := range ops {
			if !seen[op.OpID] {
				rest = append(rest, op)
			}
		}
		slices.SortFunc(rest, compareCausalTopoTieBreak)
		out = append(out, rest...)
	}
	return out
}

func isTreeAncestor(parents map[string]string, candidateAncestor, node string) bool {
	if candidateAncestor == "" || node == "" || node == TreeParentDeleted {
		return false
	}
	visited := make(map[string]bool)
	cur := node
	for cur != "" && cur != TreeParentDeleted {
		if cur == candidateAncestor {
			return true
		}
		if visited[cur] {
			return true
		}
		visited[cur] = true
		cur = parents[cur]
	}
	return false
}

func isInDeletedTrash(parents map[string]string, node string) bool {
	visited := make(map[string]bool)
	cur := node
	for cur != "" {
		if cur == TreeParentDeleted {
			return true
		}
		if visited[cur] {
			return false
		}
		visited[cur] = true
		cur = parents[cur]
	}
	return false
}

// ResolveWorkspaceOps deterministically converges the merged union of local and
// remote operations into a cycle-free, conflict-resolved workspace state.
func ResolveWorkspaceOps(allOps []OpRecord, preserveClientIDs ...string) ResolutionSummary {
	summary := ResolutionSummary{
		TaskImagesByUID: make(map[string][]workspace.ImageSyncRef),
		MergedClock:     make(VectorClock),
	}

	// Deduplicate by OpID and merge vector clocks.
	dedupMap := make(map[string]OpRecord, len(allOps))
	for _, op := range allOps {
		if op.OpID == "" {
			continue
		}
		if _, exists := dedupMap[op.OpID]; !exists {
			dedupMap[op.OpID] = op
		}
		summary.MergedClock = summary.MergedClock.Merge(op.VClock)
	}
	summary.MergedClock = summary.MergedClock.Prune(preserveClientIDs...)

	projOps := make(map[string][]OpRecord)
	taskOpsByUID := make(map[string][]OpRecord)
	allTaskOps := make([]OpRecord, 0, len(dedupMap))

	for _, op := range dedupMap {
		switch op.EntityType {
		case "project":
			var p projectPayload
			if err := json.Unmarshal(op.Payload, &p); err != nil || p.UID == "" {
				continue
			}
			projOps[p.UID] = append(projOps[p.UID], op)
		case "task":
			var t taskPayload
			if err := json.Unmarshal(op.Payload, &t); err != nil || t.UID == "" {
				continue
			}
			taskOpsByUID[t.UID] = append(taskOpsByUID[t.UID], op)
			allTaskOps = append(allTaskOps, op)
		}
	}

	// 1. Resolve projects deterministically.
	projUIDs := make([]string, 0, len(projOps))
	for uid := range projOps {
		projUIDs = append(projUIDs, uid)
	}
	slices.Sort(projUIDs)
	activeProjectUIDs := make(map[string]bool, len(projUIDs))
	for _, uid := range projUIDs {
		winner, conflict, deleted := resolveEntityFrontier(projOps[uid])
		if conflict {
			summary.ResolvedConflicts++
		}
		var p projectPayload
		_ = json.Unmarshal(winner.Payload, &p)
		sp := workspace.SyncedProject{
			UID:      uid,
			Name:     p.Name,
			Color:    p.Color,
			Archived: p.Archived,
			Position: p.Position,
			Deleted:  deleted,
		}
		if !deleted {
			activeProjectUIDs[uid] = true
		}
		summary.Projects = append(summary.Projects, sp)
	}

	// 2. Resolve cycle-free tree parents using Kleppmann/Loro deterministic replay
	// over the causal linear extension of all task operations.
	orderedTaskOps := topologicalCausalSort(allTaskOps)
	treeParents := make(map[string]string, len(taskOpsByUID))
	for _, op := range orderedTaskOps {
		var t taskPayload
		if err := json.Unmarshal(op.Payload, &t); err != nil || t.UID == "" {
			continue
		}
		if op.Action == "delete" || t.ParentUID == TreeParentDeleted {
			treeParents[t.UID] = TreeParentDeleted
			continue
		}
		targetParent := t.ParentUID
		if targetParent == "" {
			treeParents[t.UID] = ""
			continue
		}
		if targetParent == t.UID || isTreeAncestor(treeParents, t.UID, targetParent) {
			// Cycle prevented deterministically (e.g. concurrent A->B and B->A)!
			summary.CyclesPrevented++
			continue
		}
		treeParents[t.UID] = targetParent
	}

	// 3. Resolve task entity fields (LWW + Delete-Wins) and combine with cycle-free tree.
	taskUIDs := make([]string, 0, len(taskOpsByUID))
	for uid := range taskOpsByUID {
		taskUIDs = append(taskUIDs, uid)
	}
	slices.Sort(taskUIDs)

	resolvedTasks := make(map[string]workspace.SyncedTask, len(taskUIDs))
	for _, uid := range taskUIDs {
		winner, conflict, deleted := resolveEntityFrontier(taskOpsByUID[uid])
		if conflict {
			summary.ResolvedConflicts++
		}
		var t taskPayload
		_ = json.Unmarshal(winner.Payload, &t)
		if deleted || t.ParentUID == TreeParentDeleted {
			treeParents[uid] = TreeParentDeleted
		}
		resolvedTasks[uid] = workspace.SyncedTask{
			UID:            uid,
			ProjectUID:     t.ProjectUID,
			ParentUID:      treeParents[uid],
			SortKey:        t.SortKey,
			Position:       t.Position,
			Title:          t.Title,
			Status:         t.Status,
			Priority:       t.Priority,
			Markers:        t.Markers,
			Owner:          t.Owner,
			Notes:          t.Notes,
			Link:           t.Link,
			Links:              t.Links,
			Tags:               t.Tags,
			AcceptanceCriteria: t.AcceptanceCriteria,
			FocusSeconds:       t.FocusSeconds,
			CreatedAt:          t.CreatedAt,
			UpdatedAt:      t.UpdatedAt,
			CompletedAt:    t.CompletedAt,
			DueAt:          t.DueAt,
			DeferUntil:     t.DeferUntil,
			RecurrenceRule: t.RecurrenceRule,
			Dependencies:   t.Dependencies,
			Deleted:        deleted,
		}
		if !deleted && len(t.Images) > 0 {
			summary.TaskImagesByUID[uid] = t.Images
		}
	}

	// 4. Apply TreeParentDeleted unified trash propagation and project consistency.
	for _, uid := range taskUIDs {
		st := resolvedTasks[uid]
		if st.Deleted || isInDeletedTrash(treeParents, uid) || !activeProjectUIDs[st.ProjectUID] {
			st.Deleted = true
			st.ParentUID = TreeParentDeleted
			delete(summary.TaskImagesByUID, uid)
			resolvedTasks[uid] = st
			continue
		}
		if st.ParentUID != "" {
			parentTask, exists := resolvedTasks[st.ParentUID]
			if !exists || parentTask.Deleted || parentTask.ProjectUID != st.ProjectUID {
				st.ParentUID = ""
			}
		}
		resolvedTasks[uid] = st
	}

	for _, uid := range taskUIDs {
		summary.Tasks = append(summary.Tasks, resolvedTasks[uid])
	}
	return summary
}
