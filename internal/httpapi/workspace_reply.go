package httpapi

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
)

const (
	maxWorkspaceReplyBytes = 64 * 1024 * 1024
	minGzipResponseBytes   = 512
)

var responseGzipPool = sync.Pool{
	New: func() any {
		w, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
		return w
	},
}

func compressResponseGzip(raw []byte) []byte {
	if len(raw) < minGzipResponseBytes {
		return nil
	}
	var buf bytes.Buffer
	buf.Grow(len(raw) / 4)
	w := responseGzipPool.Get().(*gzip.Writer)
	w.Reset(&buf)
	_, werr := w.Write(raw)
	cerr := w.Close()
	w.Reset(io.Discard)
	responseGzipPool.Put(w)
	if werr != nil || cerr != nil || buf.Len() >= len(raw) {
		return nil
	}
	return slices.Clip(buf.Bytes())
}

func acceptsGzip(r *http.Request) bool {
	for _, hdr := range r.Header.Values("Accept-Encoding") {
		if hdr == "" {
			continue
		}
		for rest := hdr; ; {
			var part string
			if idx := strings.IndexByte(rest, ','); idx >= 0 {
				part, rest = rest[:idx], rest[idx+1:]
			} else {
				part, rest = rest, ""
			}
			tok := strings.TrimSpace(part)
			name := tok
			qZero := false
			if semi := strings.IndexByte(tok, ';'); semi >= 0 {
				name = strings.TrimSpace(tok[:semi])
				params := strings.ToLower(tok[semi+1:])
				for _, p := range strings.Split(params, ";") {
					p = strings.TrimSpace(p)
					if val, ok := strings.CutPrefix(p, "q="); ok {
						if q, err := strconv.ParseFloat(strings.TrimSpace(val), 64); err == nil && q <= 0 {
							qZero = true
						}
					}
				}
			}
			if strings.EqualFold(name, "gzip") && !qZero {
				return true
			}
			if rest == "" {
				break
			}
		}
	}
	return false
}

func formatGzipETag(rawETag string) string {
	if len(rawETag) >= 2 && rawETag[0] == '"' && rawETag[len(rawETag)-1] == '"' {
		return rawETag[:len(rawETag)-1] + `-gzip"`
	}
	return rawETag + "-gzip"
}

func etagMatchesValues(headers []string, etag string, allowWildcard bool) bool {
	if etag == "" {
		return false
	}
	for _, header := range headers {
		if header == "" {
			continue
		}
		for rest := header; ; {
			var part string
			if idx := strings.IndexByte(rest, ','); idx >= 0 {
				part, rest = rest[:idx], rest[idx+1:]
			} else {
				part, rest = rest, ""
			}
			cand := strings.TrimSpace(part)
			if (allowWildcard && cand == "*") || cand == etag || strings.TrimPrefix(cand, "W/") == etag {
				return true
			}
			if rest == "" {
				break
			}
		}
	}
	return false
}

func writeCachedJSONResponse(w http.ResponseWriter, r *http.Request, rawETag string, rawBody []byte, getGzip func() []byte) {
	w.Header().Set("Vary", "Accept-Encoding")
	ifNoneMatch := r.Header.Values("If-None-Match")
	var gzBody []byte
	if acceptsGzip(r) && getGzip != nil {
		gzBody = getGzip()
	}
	if len(gzBody) > 0 {
		etag := formatGzipETag(rawETag)
		w.Header().Set("ETag", etag)
		if etagMatchesValues(ifNoneMatch, etag, true) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Content-Length", strconv.Itoa(len(gzBody)))
		if r.Method == http.MethodHead {
			w.WriteHeader(http.StatusOK)
			return
		}
		if _, err := w.Write(gzBody); err != nil {
			log.Printf("send response: %v", err)
		}
		return
	}
	w.Header().Set("ETag", rawETag)
	if etagMatchesValues(ifNoneMatch, rawETag, true) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Length", strconv.Itoa(len(rawBody)))
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return
	}
	if _, err := w.Write(rawBody); err != nil {
		log.Printf("send response: %v", err)
	}
}

// A reply is immutable after publication, including its encoded body.
type workspaceReply struct {
	revision int64
	etag     string
	body     []byte

	gzipOnce sync.Once
	gzipBody []byte
}

func (r *workspaceReply) compressedBody() []byte {
	if r == nil || len(r.body) < minGzipResponseBytes {
		return nil
	}
	r.gzipOnce.Do(func() {
		r.gzipBody = compressResponseGzip(r.body)
	})
	return r.gzipBody
}

func etagMatches(header, etag string) bool {
	if header == "" || etag == "" {
		return false
	}
	return etagMatchesValues([]string{header}, etag, true)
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
	writeCachedJSONResponse(w, r, etag, cached.body, cached.compressedBody)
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
