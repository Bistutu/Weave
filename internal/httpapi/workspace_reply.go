package httpapi

import (
	"bytes"
	"encoding/json"
	"log"
	"net/http"
	"slices"
	"strconv"
	"strings"
)

const maxWorkspaceReplyBytes = 64 * 1024 * 1024

// A reply is immutable after publication, including its encoded body.
type workspaceReply struct {
	revision int64
	etag     string
	body     []byte
}

func etagMatches(header, etag string) bool {
	if header == "" || etag == "" {
		return false
	}
	for rest := header; ; {
		var part string
		if idx := strings.IndexByte(rest, ','); idx >= 0 {
			part, rest = rest[:idx], rest[idx+1:]
		} else {
			part, rest = rest, ""
		}
		cand := strings.TrimSpace(part)
		if cand == "*" || cand == etag || strings.TrimPrefix(cand, "W/") == etag {
			return true
		}
		if rest == "" {
			return false
		}
	}
}

func formatRevisionETag(rev int64) string {
	return `"rev-` + strconv.FormatInt(rev, 10) + `"`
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
		encoded.Grow(len(data.Tasks)*210 + 256)
		if err := json.NewEncoder(&encoded).Encode(data); err != nil {
			result(w, http.StatusOK, nil, err)
			return
		}
		body := slices.Clip(encoded.Bytes())
		cached = &workspaceReply{
			revision: data.Revision,
			etag:     formatRevisionETag(data.Revision),
			body:     body,
		}
		a.rememberWorkspaceReply(cached)
	}
	etag := cached.etag
	if etag == "" {
		etag = formatRevisionETag(cached.revision)
	}
	w.Header().Set("ETag", etag)
	if etagMatches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Length", strconv.Itoa(len(cached.body)))
	if _, err := w.Write(cached.body); err != nil {
		log.Printf("send response: %v", err)
	}
}

func (a *routes) rememberWorkspaceReply(reply *workspaceReply) {
	if len(reply.body) > maxWorkspaceReplyBytes {
		// Release the older body while still recording which revision has been seen.
		reply = &workspaceReply{revision: reply.revision, etag: reply.etag}
	}
	for current := a.cachedWorkspace.Load(); current == nil || current.revision < reply.revision; current = a.cachedWorkspace.Load() {
		if a.cachedWorkspace.CompareAndSwap(current, reply) {
			return
		}
	}
}
