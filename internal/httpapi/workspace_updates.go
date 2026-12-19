package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"parallel/internal/workspace"
)

const (
	maxWorkspaceChangeBytes = 64 * 1024
	workspaceUpdateRingSize = 256
)

type workspaceChangeNotice struct {
	Revision int64              `json:"revision"`
	Changes  []workspace.Change `json:"changes"`
}

type workspaceUpdateEntry struct {
	revision int64
	data     []byte
}

// workspaceUpdates retains a 256-step ring buffer of recent deltas so fast Agent
// writes and reconnecting clients (?sinceRevision= / Last-Event-ID) can replay
// missed changes incrementally without forcing full workspace reloads.
type workspaceUpdates struct {
	mu          sync.Mutex
	revision    int64
	imported    int64
	evictedUpTo int64
	ring        [workspaceUpdateRingSize]workspaceUpdateEntry
	head        int
	count       int
	changed     chan struct{}
	stopped     <-chan struct{}
}

func (u *workspaceUpdates) notify() {
	close(u.changed)
	u.changed = make(chan struct{})
}

func (u *workspaceUpdates) appendEntryLocked(entry workspaceUpdateEntry) {
	if u.count == workspaceUpdateRingSize {
		evicted := u.ring[u.head]
		if evicted.revision > u.evictedUpTo {
			u.evictedUpTo = evicted.revision
		}
		u.ring[u.head] = entry
		u.head = (u.head + 1) % workspaceUpdateRingSize
		return
	}
	idx := (u.head + u.count) % workspaceUpdateRingSize
	u.ring[idx] = entry
	u.count++
}

func (u *workspaceUpdates) latestDataLocked() []byte {
	if u.count == 0 {
		return nil
	}
	idx := (u.head + u.count - 1) % workspaceUpdateRingSize
	return u.ring[idx].data
}

func (u *workspaceUpdates) replayAfterLocked(since int64) (entries []workspaceUpdateEntry, complete bool) {
	if u.evictedUpTo > since {
		return nil, false
	}
	if u.count == 0 {
		return nil, true
	}
	for i := 0; i < u.count; i++ {
		entry := u.ring[(u.head+i)%workspaceUpdateRingSize]
		if entry.revision > since {
			entries = append(entries, entry)
		}
	}
	return entries, true
}

func (u *workspaceUpdates) publish(change workspace.Change) {
	var data []byte
	if !change.Replayed && !change.Reload {
		notice, err := json.Marshal(workspaceChangeNotice{Revision: change.Revision, Changes: []workspace.Change{change}})
		if err == nil && len(notice) <= maxWorkspaceChangeBytes {
			data = notice
		}
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	if change.Revision > u.revision {
		u.revision = change.Revision
		u.appendEntryLocked(workspaceUpdateEntry{revision: change.Revision, data: data})
		u.notify()
	}
}

func (u *workspaceUpdates) publishImport(revision int64) {
	u.mu.Lock()
	defer u.mu.Unlock()
	if revision <= u.imported {
		return
	}
	u.imported = revision
	if revision > u.revision {
		u.revision = revision
		u.appendEntryLocked(workspaceUpdateEntry{revision: revision, data: nil})
	}
	u.notify()
}

func writeRevisionEvent(w http.ResponseWriter, control *http.ResponseController, id int64, includeID bool, data []byte) error {
	_ = control.SetWriteDeadline(time.Now().Add(5 * time.Second))
	if includeID {
		if _, err := fmt.Fprintf(w, "id: %d\ndata: %s\n\n", id, data); err != nil {
			return err
		}
	} else {
		if _, err := fmt.Fprintf(w, "data: %s\n\n", data); err != nil {
			return err
		}
	}
	return control.Flush()
}

func parseStreamCursor(r *http.Request) (cursor int64, hasCursor bool) {
	raw := strings.TrimSpace(r.URL.Query().Get("sinceRevision"))
	if raw == "" {
		raw = strings.TrimSpace(r.Header.Get("Last-Event-ID"))
	}
	if raw == "" {
		return -1, false
	}
	parsed, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || parsed < 0 {
		return -1, false
	}
	return parsed, true
}

func (u *workspaceUpdates) stream(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	control := http.NewResponseController(w)
	withChanges := r.URL.Query().Get("changes") == "1"
	cursor, hasCursor := parseStreamCursor(r)
	includeID := hasCursor || r.URL.Query().Get("ids") == "1"

	last, lastImport := int64(-1), int64(0)
	initialSync := true
	if hasCursor {
		last = cursor
		lastImport = cursor
		initialSync = false
	}

	for {
		u.mu.Lock()
		revision, imported, changed := u.revision, u.imported, u.changed
		latestData := u.latestDataLocked()
		var pending []workspaceUpdateEntry
		replayOK := false
		if withChanges && !initialSync && revision > last {
			pending, replayOK = u.replayAfterLocked(last)
		}
		u.mu.Unlock()

		if withChanges && imported > lastImport {
			notice := strconv.AppendInt([]byte(`{"importedRevision":`), imported, 10)
			if err := writeRevisionEvent(w, control, imported, includeID, append(notice, '}')); err != nil {
				return
			}
			lastImport = imported
			last = max(last, imported)
			// Re-slice pending after import boundary so we only emit deltas strictly newer than imported.
			if len(pending) > 0 {
				filtered := pending[:0]
				for _, entry := range pending {
					if entry.revision > last {
						filtered = append(filtered, entry)
					}
				}
				pending = filtered
			}
		}

		if revision > last {
			if !withChanges {
				if err := writeRevisionEvent(w, control, revision, includeID, strconv.AppendInt(nil, revision, 10)); err != nil {
					return
				}
				last = revision
			} else if initialSync {
				payload := latestData
				if len(payload) == 0 {
					payload = strconv.AppendInt(nil, revision, 10)
				}
				if err := writeRevisionEvent(w, control, revision, includeID, payload); err != nil {
					return
				}
				last = revision
			} else if replayOK && len(pending) > 0 {
				for _, entry := range pending {
					payload := entry.data
					if len(payload) == 0 {
						payload = strconv.AppendInt(nil, entry.revision, 10)
					}
					if err := writeRevisionEvent(w, control, entry.revision, includeID, payload); err != nil {
						return
					}
					last = entry.revision
				}
			} else {
				// Ring buffer overflowed (>256 missed revisions): signal full snapshot reload.
				if err := writeRevisionEvent(w, control, revision, includeID, strconv.AppendInt(nil, revision, 10)); err != nil {
					return
				}
				last = revision
			}
		}
		initialSync = false

		select {
		case <-r.Context().Done():
			return
		case <-u.stopped:
			return
		case <-changed:
		}
	}
}
