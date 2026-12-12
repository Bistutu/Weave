package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"sync"
	"time"

	"parallel/internal/workspace"
)

const maxWorkspaceChangeBytes = 64 * 1024

type workspaceChangeNotice struct {
	Revision int64              `json:"revision"`
	Changes  []workspace.Change `json:"changes"`
}

// Only the latest delta is retained. The import boundary survives coalesced changes
// and reconnects so a workspace with a newer snapshot can still retire older undo steps.
type workspaceUpdates struct {
	mu       sync.Mutex
	revision int64
	imported int64
	data     []byte
	changed  chan struct{}
	stopped  <-chan struct{}
}

func (u *workspaceUpdates) notify() {
	close(u.changed)
	u.changed = make(chan struct{})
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
		u.data = data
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
		u.data = nil
	}
	u.notify()
}

func writeRevisionEvent(w http.ResponseWriter, control *http.ResponseController, data []byte) error {
	_ = control.SetWriteDeadline(time.Now().Add(5 * time.Second))
	if _, err := fmt.Fprintf(w, "data: %s\n\n", data); err != nil {
		return err
	}
	return control.Flush()
}

func (u *workspaceUpdates) stream(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	control := http.NewResponseController(w)
	withChanges := r.URL.Query().Get("changes") == "1"
	last, lastImport := int64(-1), int64(0)
	for {
		u.mu.Lock()
		revision, imported, data, changed := u.revision, u.imported, u.data, u.changed
		u.mu.Unlock()
		if withChanges && imported > lastImport {
			notice := strconv.AppendInt([]byte(`{"importedRevision":`), imported, 10)
			if err := writeRevisionEvent(w, control, append(notice, '}')); err != nil {
				return
			}
			lastImport = imported
			last = max(last, imported)
		}
		if revision > last {
			if !withChanges || len(data) == 0 {
				data = strconv.AppendInt(nil, revision, 10)
			}
			if err := writeRevisionEvent(w, control, data); err != nil {
				return
			}
			last = revision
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
