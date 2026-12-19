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
	"time"
)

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
	baseURL     *url.URL
	username    string
	password    string
	bearerToken string
	client      *http.Client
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
		client = &http.Client{Timeout: 30 * time.Second}
	}
	return &WebDAVAdapter{
		baseURL:     u,
		username:    opts.Username,
		password:    opts.Password,
		bearerToken: strings.TrimSpace(opts.BearerToken),
		client:      client,
	}, nil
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
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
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
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	switch resp.StatusCode {
	case http.StatusCreated, http.StatusOK, http.StatusNoContent, http.StatusMethodNotAllowed:
		return nil
	default:
		return fmt.Errorf("webdav MKCOL %s: status %d", target, resp.StatusCode)
	}
}

// EnsureDir checks relPath with PROPFIND and creates missing directories with MKCOL.
func (a *WebDAVAdapter) EnsureDir(ctx context.Context, relPath string) error {
	if relPath == "" || relPath == "." {
		target, err := a.targetURL("")
		if err != nil {
			return err
		}
		exists, err := a.dirExists(ctx, target)
		if err != nil || exists {
			return err
		}
		return a.mkcol(ctx, target)
	}
	cleaned, err := cleanRelativePath(relPath)
	if err != nil {
		return err
	}
	parts := strings.Split(cleaned, "/")
	cur := ""
	for _, seg := range parts {
		if cur == "" {
			cur = seg
		} else {
			cur = cur + "/" + seg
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
		return nil, ErrNotFound
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("webdav GET %s: status %d", target, resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, 32*1024*1024))
}

// WriteFile uploads relPath via HTTP PUT, ensuring parent collections exist.
func (a *WebDAVAdapter) WriteFile(ctx context.Context, relPath string, data []byte) error {
	cleaned, err := cleanRelativePath(relPath)
	if err != nil {
		return err
	}
	if dir := path.Dir(cleaned); dir != "." && dir != "" {
		if err := a.EnsureDir(ctx, dir); err != nil {
			return err
		}
	}
	target, err := a.targetURL(cleaned)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, target, bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/octet-stream")
	a.applyAuth(req)
	resp, err := a.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("webdav PUT %s: status %d", target, resp.StatusCode)
	}
	return nil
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
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode == http.StatusNotFound || (resp.StatusCode >= 200 && resp.StatusCode < 300) {
		return nil
	}
	return fmt.Errorf("webdav DELETE %s: status %d", target, resp.StatusCode)
}
