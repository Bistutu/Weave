package httpapi

import (
	"bytes"
	"encoding/json"
	"log"
	"net/http"
	"strconv"
)

const maxWorkspaceReplyBytes = 2 * 1024 * 1024

// A reply is immutable after publication, including its encoded body.
type workspaceReply struct {
	revision int64
	body     []byte
}

func (a *routes) workspace(w http.ResponseWriter, r *http.Request) {
	clientRevision, parseErr := strconv.ParseInt(r.URL.Query().Get("knownRevision"), 10, 64)
	conditional := parseErr == nil && clientRevision >= 0
	known := make([]int64, 0, 2)
	if conditional {
		known = append(known, clientRevision)
	}
	cached := a.cachedWorkspace.Load()
	if cached != nil && cached.body != nil {
		known = append(known, cached.revision)
	}

	// Check both revisions inside the snapshot's read transaction. A cache hit only reads the revision.
	data, changed, err := a.store.SnapshotIfChanged(r.Context(), known...)
	if err != nil {
		result(w, http.StatusOK, nil, err)
		return
	}
	if conditional && data.Revision == clientRevision {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if changed {
		var encoded bytes.Buffer
		encoded.Grow(len(data.Tasks)*160 + 256)
		if err := json.NewEncoder(&encoded).Encode(data); err != nil {
			result(w, http.StatusOK, nil, err)
			return
		}
		cached = &workspaceReply{revision: data.Revision, body: encoded.Bytes()}
		a.rememberWorkspaceReply(cached)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if _, err := w.Write(cached.body); err != nil {
		log.Printf("send response: %v", err)
	}
}

func (a *routes) rememberWorkspaceReply(reply *workspaceReply) {
	if cap(reply.body) > maxWorkspaceReplyBytes {
		// Release the older body while still recording which revision has been seen.
		reply = &workspaceReply{revision: reply.revision}
	}
	for current := a.cachedWorkspace.Load(); current == nil || current.revision < reply.revision; current = a.cachedWorkspace.Load() {
		if a.cachedWorkspace.CompareAndSwap(current, reply) {
			return
		}
	}
}
