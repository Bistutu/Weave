package sync

import (
	"encoding/json"
	"math/bits"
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

type projectMetaPayload struct {
	UID string `json:"uid"`
}

type projectPayload struct {
	UID      string `json:"uid"`
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	Color    string `json:"color"`
	Archived bool   `json:"archived"`
	Position int64  `json:"position"`
}

type taskMetaPayload struct {
	UID       string `json:"uid"`
	ParentUID string `json:"parentUid"`
}

type taskPayload struct {
	UID                string                          `json:"uid"`
	ID                 int64                           `json:"id"`
	ProjectUID         string                          `json:"projectUid"`
	ParentUID          string                          `json:"parentUid"`
	SortKey            string                          `json:"sortKey"`
	Position           int64                           `json:"position"`
	Title              string                          `json:"title"`
	Status             string                          `json:"status"`
	Priority           string                          `json:"priority"`
	Markers            []string                        `json:"markers"`
	Owner              string                          `json:"owner"`
	Notes              string                          `json:"notes"`
	Link               string                          `json:"link"`
	Links              []workspace.TaskLink            `json:"links"`
	Tags               []string                        `json:"tags"`
	AcceptanceCriteria []workspace.AcceptanceCriterion `json:"acceptanceCriteria"`
	FocusSeconds       int64                           `json:"focusSeconds"`
	CreatedAt          string                          `json:"createdAt"`
	UpdatedAt          string                          `json:"updatedAt"`
	CompletedAt        string                          `json:"completedAt"`
	DueAt              string                          `json:"dueAt"`
	DeferUntil         string                          `json:"deferUntil"`
	RecurrenceRule     string                          `json:"recurrenceRule"`
	Dependencies       []workspace.DepSyncRef          `json:"dependencies"`
	Images             []workspace.ImageSyncRef        `json:"images"`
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

func vclockSumChecked(vc VectorClock) (sum uint64, overflow bool) {
	for _, v := range vc {
		var carry uint64
		sum, carry = bits.Add64(sum, v, 0)
		if carry != 0 {
			return 0, true
		}
	}
	return sum, false
}

func compareOpOrderWithSums(a OpRecord, sa uint64, b OpRecord, sb uint64) int {
	if a.CreatedAt != b.CreatedAt {
		return strings.Compare(a.CreatedAt, b.CreatedAt)
	}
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

func compareCausalTopoWithSums(a OpRecord, sa uint64, b OpRecord, sb uint64) int {
	if sa != sb {
		if sa < sb {
			return -1
		}
		return 1
	}
	return compareOpOrderWithSums(a, sa, b, sb)
}

type keyedOp struct {
	op       OpRecord
	sum      uint64
	overflow bool
}

// resolveEntityFrontier applies Vector Clock causal domination, Delete-Wins
// conflict guard, and deterministic entity-level LWW tie-breaking.
func resolveEntityFrontier(ops []OpRecord) (winner OpRecord, hadConflict bool, deleteWon bool) {
	if len(ops) == 1 {
		w := ops[0]
		return w, false, w.Action == "delete"
	}

	keyed := make([]keyedOp, len(ops))
	anyOverflow := false
	for i, op := range ops {
		sum, ov := vclockSumChecked(op.VClock)
		if ov {
			anyOverflow = true
		}
		keyed[i] = keyedOp{op: op, sum: sum, overflow: ov}
	}

	var frontier []OpRecord
	if !anyOverflow {
		// Sort descending by (sum, CreatedAt, ClientID, OpID). Since b.VClock > a.VClock
		// implies b.sum > a.sum strictly (no uint64 overflow), an op can only be dominated
		// by ops that appear before it in this order (or equal-sum ties with higher order).
		slices.SortFunc(keyed, func(a, b keyedOp) int {
			return compareCausalTopoWithSums(b.op, b.sum, a.op, a.sum)
		})
		frontierKeyed := make([]keyedOp, 0, min(len(keyed), 4))
		for _, cand := range keyed {
			dominated := false
			for _, f := range frontierKeyed {
				if f.sum < cand.sum {
					break
				}
				cmp := f.op.VClock.Compare(cand.op.VClock)
				if cmp == ClockGreaterThan {
					dominated = true
					break
				}
				if cmp == ClockEqual && compareOpOrderWithSums(cand.op, cand.sum, f.op, f.sum) < 0 {
					dominated = true
					break
				}
			}
			if !dominated {
				frontierKeyed = append(frontierKeyed, cand)
			}
		}
		frontier = make([]OpRecord, len(frontierKeyed))
		for i, f := range frontierKeyed {
			frontier[i] = f.op
		}
	} else {
		// Overflow fallback: exact pairwise maximal-element check.
		frontier = make([]OpRecord, 0, len(ops))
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
// partial order (A.VClock < B.VClock).
//
// When no VectorClock sum overflows uint64, A.VClock < B.VClock strictly implies
// A.VClock.Sum() < B.VClock.Sum(). Because Kahn's algorithm with min-tiebreak key
// (Sum, CreatedAt, ClientID, OpID) always pops the minimum ready element, the global
// minimum unpopped op necessarily has inDegree == 0. Sorting directly by that key is
// bit-exact equivalent to Kahn's algorithm in O(M log M) time and O(M) scratch memory.
func topologicalCausalSort(ops []OpRecord) []OpRecord {
	n := len(ops)
	if n <= 1 {
		return slices.Clone(ops)
	}
	keyed := make([]keyedOp, n)
	for i, op := range ops {
		sum, ov := vclockSumChecked(op.VClock)
		if ov {
			return topologicalCausalSortKahn(ops)
		}
		keyed[i] = keyedOp{op: op, sum: sum}
	}
	slices.SortFunc(keyed, func(a, b keyedOp) int {
		return compareCausalTopoWithSums(a.op, a.sum, b.op, b.sum)
	})
	out := make([]OpRecord, n)
	for i, k := range keyed {
		out[i] = k.op
	}
	return out
}

// topologicalCausalSortKahn is the O(M^2) reference Kahn implementation kept for
// uint64-sum overflow safety and equivalence testing.
func topologicalCausalSortKahn(ops []OpRecord) []OpRecord {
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

type visitTracker struct {
	seen map[string]int
	gen  int
}

func newVisitTracker() *visitTracker {
	return &visitTracker{seen: make(map[string]int)}
}

func (vt *visitTracker) next() int {
	vt.gen++
	if vt.gen == 0 {
		clear(vt.seen)
		vt.gen = 1
	}
	return vt.gen
}

func isTreeAncestor(parents map[string]string, candidateAncestor, node string, vt *visitTracker) bool {
	if candidateAncestor == "" || node == "" || node == TreeParentDeleted {
		return false
	}
	gen := vt.next()
	cur := node
	for cur != "" && cur != TreeParentDeleted {
		if cur == candidateAncestor {
			return true
		}
		if vt.seen[cur] == gen {
			return true
		}
		vt.seen[cur] = gen
		cur = parents[cur]
	}
	return false
}

func isInDeletedTrash(parents map[string]string, node string, vt *visitTracker) bool {
	gen := vt.next()
	cur := node
	for cur != "" {
		if cur == TreeParentDeleted {
			return true
		}
		if vt.seen[cur] == gen {
			return false
		}
		vt.seen[cur] = gen
		cur = parents[cur]
	}
	return false
}

type parsedTaskOp struct {
	op        OpRecord
	uid       string
	parentUID string
	sum       uint64
	overflow  bool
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
	allTaskOps := make([]parsedTaskOp, 0, len(dedupMap))
	anyTaskOverflow := false

	// Decode only lightweight metadata ({UID} / {UID, ParentUID}) across all ops.
	for _, op := range dedupMap {
		switch op.EntityType {
		case "project":
			var pm projectMetaPayload
			if err := json.Unmarshal(op.Payload, &pm); err != nil || pm.UID == "" {
				continue
			}
			projOps[pm.UID] = append(projOps[pm.UID], op)
		case "task":
			var tm taskMetaPayload
			if err := json.Unmarshal(op.Payload, &tm); err != nil || tm.UID == "" {
				continue
			}
			taskOpsByUID[tm.UID] = append(taskOpsByUID[tm.UID], op)
			sum, ov := vclockSumChecked(op.VClock)
			if ov {
				anyTaskOverflow = true
			}
			allTaskOps = append(allTaskOps, parsedTaskOp{
				op:        op,
				uid:       tm.UID,
				parentUID: tm.ParentUID,
				sum:       sum,
				overflow:  ov,
			})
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
	// over the causal linear extension of all task operations (reusing parsed UID/ParentUID).
	if len(allTaskOps) > 1 {
		if !anyTaskOverflow {
			slices.SortFunc(allTaskOps, func(a, b parsedTaskOp) int {
				return compareCausalTopoWithSums(a.op, a.sum, b.op, b.sum)
			})
		} else {
			rawOps := make([]OpRecord, len(allTaskOps))
			metaByOpID := make(map[string]taskMetaPayload, len(allTaskOps))
			for i, pt := range allTaskOps {
				rawOps[i] = pt.op
				metaByOpID[pt.op.OpID] = taskMetaPayload{UID: pt.uid, ParentUID: pt.parentUID}
			}
			ordered := topologicalCausalSortKahn(rawOps)
			for i, op := range ordered {
				m := metaByOpID[op.OpID]
				allTaskOps[i] = parsedTaskOp{op: op, uid: m.UID, parentUID: m.ParentUID}
			}
		}
	}

	vt := newVisitTracker()
	treeParents := make(map[string]string, len(taskOpsByUID))
	for _, pt := range allTaskOps {
		if pt.op.Action == "delete" || pt.parentUID == TreeParentDeleted {
			treeParents[pt.uid] = TreeParentDeleted
			continue
		}
		targetParent := pt.parentUID
		if targetParent == "" {
			treeParents[pt.uid] = ""
			continue
		}
		if targetParent == pt.uid || isTreeAncestor(treeParents, pt.uid, targetParent, vt) {
			// Cycle prevented deterministically (e.g. concurrent A->B and B->A)!
			summary.CyclesPrevented++
			continue
		}
		treeParents[pt.uid] = targetParent
	}

	// 3. Resolve task entity fields (LWW + Delete-Wins) and decode full payload ONLY for winners.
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
			UID:                uid,
			ProjectUID:         t.ProjectUID,
			ParentUID:          treeParents[uid],
			SortKey:            t.SortKey,
			Position:           t.Position,
			Title:              t.Title,
			Status:             t.Status,
			Priority:           t.Priority,
			Markers:            t.Markers,
			Owner:              t.Owner,
			Notes:              t.Notes,
			Link:               t.Link,
			Links:              t.Links,
			Tags:               t.Tags,
			AcceptanceCriteria: t.AcceptanceCriteria,
			FocusSeconds:       t.FocusSeconds,
			CreatedAt:          t.CreatedAt,
			UpdatedAt:          t.UpdatedAt,
			CompletedAt:        t.CompletedAt,
			DueAt:              t.DueAt,
			DeferUntil:         t.DeferUntil,
			RecurrenceRule:     t.RecurrenceRule,
			Dependencies:       t.Dependencies,
			Deleted:            deleted,
		}
		if !deleted && len(t.Images) > 0 {
			summary.TaskImagesByUID[uid] = t.Images
		}
	}

	// 4. Apply TreeParentDeleted unified trash propagation and project consistency.
	for _, uid := range taskUIDs {
		st := resolvedTasks[uid]
		if st.Deleted || isInDeletedTrash(treeParents, uid, vt) || !activeProjectUIDs[st.ProjectUID] {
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

	summary.Tasks = make([]workspace.SyncedTask, 0, len(taskUIDs))
	for _, uid := range taskUIDs {
		summary.Tasks = append(summary.Tasks, resolvedTasks[uid])
	}
	return summary
}
