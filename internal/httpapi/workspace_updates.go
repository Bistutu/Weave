package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"parallel/internal/workspace"
)

const (
	maxWorkspaceChangeBytes = 64 * 1024
	workspaceUpdateRingSize = 4096
)

type workspaceChangeNotice struct {
	Revision int64              `json:"revision"`
	Changes  []workspace.Change `json:"changes"`
}

type workspaceUpdateEntry struct {
	revision int64
	change   *workspace.Change
	once     sync.Once
	data     []byte
}

func (e *workspaceUpdateEntry) encodedData() []byte {
	if e == nil {
		return nil
	}
	e.once.Do(func() {
		if e.change == nil {
			return
		}
		notice, err := json.Marshal(workspaceChangeNotice{
			Revision: e.change.Revision,
			Changes:  []workspace.Change{*e.change},
		})
		if err == nil && len(notice) <= maxWorkspaceChangeBytes {
			e.data = notice
		}
		e.change = nil
	})
	return e.data
}

// workspaceUpdates retains a 4096-step ring buffer of recent deltas so fast Agent
// writes and reconnecting clients (?sinceRevision= / Last-Event-ID) can replay
// missed changes incrementally without forcing full workspace reloads.
// Payloads are serialized lazily once on first subscriber read/replay.
type workspaceUpdates struct {
	mu          sync.Mutex
	revision    int64
	imported    int64
	evictedUpTo int64
	ring        [workspaceUpdateRingSize]*workspaceUpdateEntry
	head        int
	count       int
	changed     chan struct{}
	stopped     <-chan struct{}
}

func (u *workspaceUpdates) notify() {
	close(u.changed)
	u.changed = make(chan struct{})
}

func (u *workspaceUpdates) appendEntryLocked(entry *workspaceUpdateEntry) {
	if u.count == workspaceUpdateRingSize {
		evicted := u.ring[u.head]
		if evicted != nil && evicted.revision > u.evictedUpTo {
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

func (u *workspaceUpdates) latestEntryLocked() *workspaceUpdateEntry {
	if u.count == 0 {
		return nil
	}
	idx := (u.head + u.count - 1) % workspaceUpdateRingSize
	return u.ring[idx]
}

func (u *workspaceUpdates) replayAfterLocked(since int64) (entries []*workspaceUpdateEntry, complete bool) {
	if u.evictedUpTo > since {
		return nil, false
	}
	if u.count == 0 {
		return nil, true
	}
	// Entries are strictly ordered by revision in the ring; locate first entry > since in O(log N).
	start := sort.Search(u.count, func(i int) bool {
		return u.ring[(u.head+i)%workspaceUpdateRingSize].revision > since
	})
	if start >= u.count {
		return nil, true
	}
	entries = make([]*workspaceUpdateEntry, 0, u.count-start)
	for i := start; i < u.count; i++ {
		entries = append(entries, u.ring[(u.head+i)%workspaceUpdateRingSize])
	}
	return entries, true
}

func (u *workspaceUpdates) publish(change workspace.Change) {
	var entry *workspaceUpdateEntry
	if !change.Replayed && (!change.Reload || len(change.TaskPositions) > 0) {
		cp := change
		entry = &workspaceUpdateEntry{revision: change.Revision, change: &cp}
	} else {
		entry = &workspaceUpdateEntry{revision: change.Revision}
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	if change.Revision > u.revision {
		u.revision = change.Revision
		u.appendEntryLocked(entry)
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
		u.appendEntryLocked(&workspaceUpdateEntry{revision: revision})
	}
	u.notify()
}

func appendRevisionEvent(buf *bytes.Buffer, id int64, includeID bool, data []byte) {
	if includeID {
		buf.WriteString("id: ")
		buf.Write(strconv.AppendInt(buf.AvailableBuffer(), id, 10))
		buf.WriteString("\ndata: ")
	} else {
		buf.WriteString("data: ")
	}
	buf.Write(data)
	buf.WriteString("\n\n")
}

func writeSSEBuffer(w http.ResponseWriter, control *http.ResponseController, buf *bytes.Buffer) error {
	_ = control.SetWriteDeadline(time.Now().Add(5 * time.Second))
	if _, err := w.Write(buf.Bytes()); err != nil {
		return err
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
	headersSent := false
	if hasCursor {
		last = cursor
		lastImport = cursor
		initialSync = false
	}

	var out bytes.Buffer
	var numBuf [24]byte
	for {
		u.mu.Lock()
		revision, imported, changed := u.revision, u.imported, u.changed
		latestEntry := u.latestEntryLocked()
		var pending []*workspaceUpdateEntry
		replayOK := false
		if withChanges && !initialSync && revision > last {
			pending, replayOK = u.replayAfterLocked(last)
		}
		u.mu.Unlock()

		out.Reset()
		if withChanges && imported > lastImport {
			notice := strconv.AppendInt([]byte(`{"importedRevision":`), imported, 10)
			appendRevisionEvent(&out, imported, includeID, append(notice, '}'))
			lastImport = imported
			last = max(last, imported)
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
				appendRevisionEvent(&out, revision, includeID, strconv.AppendInt(numBuf[:0], revision, 10))
				last = revision
			} else if initialSync {
				payload := latestEntry.encodedData()
				if len(payload) == 0 {
					payload = strconv.AppendInt(numBuf[:0], revision, 10)
				}
				appendRevisionEvent(&out, revision, includeID, payload)
				last = revision
			} else if replayOK && len(pending) > 0 {
				for _, entry := range pending {
					payload := entry.encodedData()
					if len(payload) == 0 {
						payload = strconv.AppendInt(numBuf[:0], entry.revision, 10)
					}
					appendRevisionEvent(&out, entry.revision, includeID, payload)
					last = entry.revision
				}
			} else {
				// Ring buffer overflowed (>4096 missed revisions): signal full snapshot reload.
				appendRevisionEvent(&out, revision, includeID, strconv.AppendInt(numBuf[:0], revision, 10))
				last = revision
			}
		}
		initialSync = false

		if out.Len() > 0 {
			if err := writeSSEBuffer(w, control, &out); err != nil {
				return
			}
			headersSent = true
		} else if !headersSent {
			// Flush response headers immediately so EventSource.onopen fires on quiet workspaces.
			_ = control.SetWriteDeadline(time.Now().Add(5 * time.Second))
			w.WriteHeader(http.StatusOK)
			if err := control.Flush(); err != nil {
				return
			}
			headersSent = true
		}

		select {
		case <-r.Context().Done():
			return
		case <-u.stopped:
			return
		case <-changed:
		}
	}
}
