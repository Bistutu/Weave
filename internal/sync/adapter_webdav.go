package sync

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"
	"sync"
	"time"
)

const maxSyncReadBytes = 64 * 1024 * 1024

// WebDAVOptions configures a pure-stdlib WebDAV FileAdapter.
type WebDAVOptions struct {
	BaseURL     string
	Username    string
	Password    string
	BearerToken string
	Client      *http.Client
}

// WebDAVAdapter implements FileAdapter using net/http (GET/PUT/DELETE/MKCOL/PROPFIND).
type WebDAVAdapter struct {
	baseURL       *url.URL
	username      string
	password      string
	bearerToken   string
	client        *http.Client
	dirsMu        sync.Mutex
	confirmedDirs map[string]bool
}

func newSyncHTTPClient() *http.Client {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.MaxIdleConns = 32
	tr.MaxIdleConnsPerHost = 8
	tr.IdleConnTimeout = 90 * time.Second
	return &http.Client{
		Timeout:   30 * time.Second,
		Transport: tr,
	}
}

// NewWebDAVAdapter validates options and constructs a WebDAVAdapter.
func NewWebDAVAdapter(opts WebDAVOptions) (*WebDAVAdapter, error) {
	raw := strings.TrimSpace(opts.BaseURL)
	if raw == "" {
		return nil, errors.New("WebDAV URL is required")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return nil, errors.New("WebDAV URL must be a valid http or https address")
	}
	u.Path = strings.TrimRight(u.Path, "/")
	client := opts.Client
	if client == nil {
		client = newSyncHTTPClient()
	}
	return &WebDAVAdapter{
		baseURL:       u,
		username:      opts.Username,
		password:      opts.Password,
		bearerToken:   strings.TrimSpace(opts.BearerToken),
		client:        client,
		confirmedDirs: make(map[string]bool),
	}, nil
}

func (a *WebDAVAdapter) isDirConfirmed(dir string) bool {
	a.dirsMu.Lock()
	defer a.dirsMu.Unlock()
	return a.confirmedDirs[dir]
}

func (a *WebDAVAdapter) markDirConfirmed(dir string) {
	a.dirsMu.Lock()
	a.confirmedDirs[dir] = true
	a.dirsMu.Unlock()
}

func (a *WebDAVAdapter) clearDirConfirmed(dir string) {
	a.dirsMu.Lock()
	delete(a.confirmedDirs, dir)
	a.dirsMu.Unlock()
}

func (a *WebDAVAdapter) targetURL(relPath string) (string, error) {
	u := *a.baseURL
	if relPath == "" || relPath == "." {
		if u.Path == "" {
			u.Path = "/"
		}
		return u.String(), nil
	}
	cleaned, err := cleanRelativePath(relPath)
	if err != nil {
		return "", err
	}
	u.Path = path.Join(u.Path, cleaned)
	if !strings.HasPrefix(u.Path, "/") {
		u.Path = "/" + u.Path
	}
	return u.String(), nil
}

func (a *WebDAVAdapter) applyAuth(req *http.Request) {
	if a.bearerToken != "" {
		req.Header.Set("Authorization", "Bearer "+a.bearerToken)
	} else if a.username != "" || a.password != "" {
		req.SetBasicAuth(a.username, a.password)
	}
}

func drainBody(body io.ReadCloser) {
	_, _ = io.Copy(io.Discard, io.LimitReader(body, 4096))
}

func readBounded(body io.Reader, limit int64, label string) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, fmt.Errorf("%s exceeds max sync object size (%d bytes)", label, limit)
	}
	return data, nil
}

func (a *WebDAVAdapter) dirExists(ctx context.Context, target string) (bool, error) {
	req, err := http.NewRequestWithContext(ctx, "PROPFIND", target, nil)
	if err != nil {
		return false, err
	}
	req.Header.Set("Depth", "0")
	a.applyAuth(req)
	resp, err := a.client.Do(req)
	if err != nil {
		return false, err
	}
	defer resp.Body.Close()
	drainBody(resp.Body)
	switch resp.StatusCode {
	case http.StatusOK, http.StatusMultiStatus, http.StatusNoContent:
		return true, nil
	case http.StatusNotFound:
		return false, nil
	default:
		return false, fmt.Errorf("webdav PROPFIND %s: status %d", target, resp.StatusCode)
	}
}

func (a *WebDAVAdapter) mkcol(ctx context.Context, target string) error {
	req, err := http.NewRequestWithContext(ctx, "MKCOL", target, nil)
	if err != nil {
		return err
	}
	a.applyAuth(req)
	resp, err := a.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	drainBody(resp.Body)
	switch resp.StatusCode {
	case http.StatusCreated, http.StatusOK, http.StatusNoContent, http.StatusMethodNotAllowed:
		return nil
	default:
		return fmt.Errorf("webdav MKCOL %s: status %d", target, resp.StatusCode)
	}
}

// EnsureDir checks relPath with PROPFIND and creates missing directories with MKCOL,
// caching confirmed directories for this adapter session to avoid redundant RTTs.
func (a *WebDAVAdapter) EnsureDir(ctx context.Context, relPath string) error {
	if relPath == "" || relPath == "." {
		if a.isDirConfirmed(".") {
			return nil
		}
		target, err := a.targetURL("")
		if err != nil {
			return err
		}
		exists, err := a.dirExists(ctx, target)
		if err != nil {
			return err
		}
		if !exists {
			if err := a.mkcol(ctx, target); err != nil {
				return err
			}
		}
		a.markDirConfirmed(".")
		return nil
	}
	cleaned, err := cleanRelativePath(relPath)
	if err != nil {
		return err
	}
	if a.isDirConfirmed(cleaned) {
		return nil
	}
	parts := strings.Split(cleaned, "/")
	cur := ""
	for _, seg := range parts {
		if cur == "" {
			cur = seg
		} else {
			cur = cur + "/" + seg
		}
		if a.isDirConfirmed(cur) {
			continue
		}
		target, err := a.targetURL(cur)
		if err != nil {
			return err
		}
		exists, err := a.dirExists(ctx, target)
		if err != nil {
			return err
		}
		if !exists {
			if err := a.mkcol(ctx, target); err != nil {
				return err
			}
		}
		a.markDirConfirmed(cur)
	}
	return nil
}

// ReadFile fetches relPath via HTTP GET.
func (a *WebDAVAdapter) ReadFile(ctx context.Context, relPath string) ([]byte, error) {
	target, err := a.targetURL(relPath)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	a.applyAuth(req)
	resp, err := a.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		drainBody(resp.Body)
		return nil, ErrNotFound
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		drainBody(resp.Body)
		return nil, fmt.Errorf("webdav GET %s: status %d", target, resp.StatusCode)
	}
	return readBounded(resp.Body, maxSyncReadBytes, "webdav GET "+relPath)
}

func (a *WebDAVAdapter) putOnce(ctx context.Context, target string, data []byte) (int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, target, bytes.NewReader(data))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Content-Type", "application/octet-stream")
	a.applyAuth(req)
	resp, err := a.client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	drainBody(resp.Body)
	return resp.StatusCode, nil
}

// WriteFile uploads relPath via HTTP PUT, creating missing parent collections lazily
// on 404/409 so repeated writes inside an existing collection take only 1 RTT.
func (a *WebDAVAdapter) WriteFile(ctx context.Context, relPath string, data []byte) error {
	cleaned, err := cleanRelativePath(relPath)
	if err != nil {
		return err
	}
	dir := path.Dir(cleaned)
	target, err := a.targetURL(cleaned)
	if err != nil {
		return err
	}
	status, err := a.putOnce(ctx, target, data)
	if err != nil {
		return err
	}
	if status >= 200 && status < 300 {
		if dir != "." && dir != "" {
			a.markDirConfirmed(dir)
		}
		return nil
	}
	if (status == http.StatusNotFound || status == http.StatusConflict) && dir != "." && dir != "" {
		a.clearDirConfirmed(dir)
		if err := a.EnsureDir(ctx, dir); err != nil {
			return err
		}
		status, err = a.putOnce(ctx, target, data)
		if err != nil {
			return err
		}
		if status >= 200 && status < 300 {
			return nil
		}
	}
	return fmt.Errorf("webdav PUT %s: status %d", target, status)
}

// DeleteFile deletes relPath via HTTP DELETE.
func (a *WebDAVAdapter) DeleteFile(ctx context.Context, relPath string) error {
	target, err := a.targetURL(relPath)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, target, nil)
	if err != nil {
		return err
	}
	a.applyAuth(req)
	resp, err := a.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	drainBody(resp.Body)
	if resp.StatusCode == http.StatusNotFound || (resp.StatusCode >= 200 && resp.StatusCode < 300) {
		return nil
	}
	return fmt.Errorf("webdav DELETE %s: status %d", target, resp.StatusCode)
}
