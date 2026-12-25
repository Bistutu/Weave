package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	weavesync "parallel/internal/sync"
	"parallel/internal/workspace"
)

type syncStateController struct {
	mu            sync.Mutex
	memCfg        *weavesync.Config
	syncBusy      sync.Mutex
	rawSig        [sha256.Size]byte
	hasRawAdapter bool
	rawAdapter    weavesync.FileAdapter
	encPassphrase string
	encAdapter    *weavesync.EncryptedAdapter
}

func syncRawConfigSignature(cfg weavesync.Config) [sha256.Size]byte {
	pathStyle := true
	if cfg.S3PathStyle != nil {
		pathStyle = *cfg.S3PathStyle
	}
	h := sha256.New()
	writePart := func(s string) {
		_, _ = h.Write([]byte(s))
		_, _ = h.Write([]byte{0})
	}
	writePart(cfg.Provider)
	writePart(cfg.LocalDir)
	writePart(cfg.WebDAVURL)
	writePart(cfg.WebDAVUsername)
	writePart(cfg.WebDAVPassword)
	writePart(cfg.WebDAVToken)
	writePart(cfg.S3Endpoint)
	writePart(cfg.S3Region)
	writePart(cfg.S3Bucket)
	writePart(cfg.S3Prefix)
	writePart(cfg.S3AccessKey)
	writePart(cfg.S3SecretKey)
	if pathStyle {
		writePart("1")
	} else {
		writePart("0")
	}
	var sum [sha256.Size]byte
	h.Sum(sum[:0])
	return sum
}

func (c *syncStateController) buildAdapter(cfg weavesync.Config) (weavesync.FileAdapter, error) {
	sig := syncRawConfigSignature(cfg)

	c.mu.Lock()
	var rawAdapter weavesync.FileAdapter
	rawChanged := false
	if c.hasRawAdapter && c.rawSig == sig && c.rawAdapter != nil {
		rawAdapter = c.rawAdapter
	}
	c.mu.Unlock()

	if rawAdapter == nil {
		rawCfg := cfg
		rawCfg.Encrypted = false
		rawCfg.Passphrase = ""
		built, err := weavesync.NewAdapterFromConfig(rawCfg)
		if err != nil {
			return nil, err
		}
		rawAdapter = built
		rawChanged = true
		c.mu.Lock()
		c.rawSig = sig
		c.rawAdapter = rawAdapter
		c.hasRawAdapter = true
		c.mu.Unlock()
	}

	if !cfg.Encrypted {
		c.mu.Lock()
		c.encPassphrase = ""
		c.encAdapter = nil
		c.mu.Unlock()
		return rawAdapter, nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.encAdapter != nil && c.encPassphrase == cfg.Passphrase {
		if rawChanged || c.encAdapter.Inner() != rawAdapter {
			c.encAdapter.SwapInner(rawAdapter)
		}
		return c.encAdapter, nil
	}
	enc, err := weavesync.NewEncryptedAdapter(rawAdapter, cfg.Passphrase)
	if err != nil {
		return nil, err
	}
	c.encPassphrase = cfg.Passphrase
	c.encAdapter = enc
	return enc, nil
}

func (c *syncStateController) invalidateEncCache() {
	c.mu.Lock()
	c.rawSig = [sha256.Size]byte{}
	c.hasRawAdapter = false
	c.rawAdapter = nil
	c.encPassphrase = ""
	c.encAdapter = nil
	c.mu.Unlock()
}

func (c *syncStateController) loadConfig(store *workspace.Store) (*weavesync.Config, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if store.DBPath() == "" {
		if c.memCfg == nil {
			return nil, nil
		}
		cp := *c.memCfg
		return &cp, nil
	}
	cfg, ok, err := weavesync.LoadConfig(store.DBPath())
	if err != nil || !ok {
		return nil, err
	}
	return &cfg, nil
}

func (c *syncStateController) saveConfig(store *workspace.Store, cfg weavesync.Config) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	nextSig := syncRawConfigSignature(cfg)
	if !c.hasRawAdapter || c.rawSig != nextSig {
		c.rawSig = [sha256.Size]byte{}
		c.hasRawAdapter = false
		c.rawAdapter = nil
	}
	if !cfg.Encrypted || c.encPassphrase != cfg.Passphrase {
		c.encPassphrase = ""
		c.encAdapter = nil
	}
	if store.DBPath() == "" {
		cp := cfg
		c.memCfg = &cp
		return nil
	}
	_, err := weavesync.SaveConfig(store.DBPath(), cfg)
	return err
}

func (c *syncStateController) deleteConfig(store *workspace.Store) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.memCfg = nil
	c.rawSig = [sha256.Size]byte{}
	c.hasRawAdapter = false
	c.rawAdapter = nil
	c.encPassphrase = ""
	c.encAdapter = nil
	if store.DBPath() == "" {
		return nil
	}
	return weavesync.DeleteConfig(store.DBPath())
}

func (a *routes) syncStatus(w http.ResponseWriter, r *http.Request) {
	cfg, err := a.syncState.loadConfig(a.store)
	if err != nil {
		result(w, http.StatusOK, nil, err)
		return
	}
	status, err := weavesync.ReadStatus(r.Context(), a.store, cfg)
	result(w, http.StatusOK, status, err)
}

func (a *routes) putSyncConfig(w http.ResponseWriter, r *http.Request) {
	var cfg weavesync.Config
	if !decode(w, r, &cfg) {
		return
	}
	existing, err := a.syncState.loadConfig(a.store)
	if err != nil {
		result(w, http.StatusOK, nil, err)
		return
	}
	if err := cfg.NormalizeAndValidate(existing); err != nil {
		result(w, http.StatusOK, nil, err)
		return
	}
	if err := a.syncState.saveConfig(a.store, cfg); err != nil {
		result(w, http.StatusOK, nil, err)
		return
	}
	status, err := weavesync.ReadStatus(r.Context(), a.store, &cfg)
	result(w, http.StatusOK, status, err)
}

func (a *routes) deleteSyncConfig(w http.ResponseWriter, r *http.Request) {
	if err := a.syncState.deleteConfig(a.store); err != nil {
		result(w, http.StatusOK, nil, err)
		return
	}
	status, err := weavesync.ReadStatus(r.Context(), a.store, nil)
	result(w, http.StatusOK, status, err)
}

type syncNowResponse struct {
	OK     bool                 `json:"ok"`
	Result weavesync.SyncResult `json:"result"`
	Status weavesync.Status     `json:"status"`
}

func (a *routes) syncNow(w http.ResponseWriter, r *http.Request) {
	a.syncState.syncBusy.Lock()
	defer a.syncState.syncBusy.Unlock()
	// Remote sync requests allow up to 30s per call; clear the 20s JSON write deadline.
	_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})

	cfg, err := a.syncState.loadConfig(a.store)
	if err != nil {
		result(w, http.StatusOK, nil, err)
		return
	}
	if cfg == nil {
		result(w, http.StatusOK, nil, workspace.InvalidInput("请先配置同步目标，再执行同步。"))
		return
	}
	if !cfg.Enabled {
		result(w, http.StatusOK, nil, workspace.InvalidInput("同步当前已关闭，请先启用同步配置。"))
		return
	}
	adapter, err := a.syncState.buildAdapter(*cfg)
	if err != nil {
		_ = a.store.SetSyncState(r.Context(), "last_sync_error", err.Error())
		result(w, http.StatusOK, nil, err)
		return
	}
	engine, err := weavesync.NewEngine(a.store, adapter)
	if err != nil {
		_ = a.store.SetSyncState(r.Context(), "last_sync_error", err.Error())
		result(w, http.StatusOK, nil, err)
		return
	}
	res, status, err := engine.SyncAndStatus(r.Context(), cfg)
	if err != nil {
		_ = a.store.SetSyncState(context.WithoutCancel(r.Context()), "last_sync_error", err.Error())
		writeError(w, http.StatusBadGateway, "同步失败："+err.Error())
		return
	}
	if res.AppliedProjects > 0 || res.AppliedTasks > 0 || res.DeletedTasks > 0 || res.DownloadedBlobs > 0 {
		a.updates.publishImport(res.Revision)
	}
	writeJSON(w, http.StatusOK, syncNowResponse{OK: true, Result: res, Status: status})
}

type jsonlExportRequest struct {
	Directory string `json:"directory,omitempty"`
}

func (a *routes) exportSyncJSONL(w http.ResponseWriter, r *http.Request) {
	var req jsonlExportRequest
	if r.Body != nil && r.ContentLength != 0 {
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64*1024))
		if err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				writeError(w, http.StatusRequestEntityTooLarge, "提交的数据过大。")
				return
			}
			writeError(w, http.StatusBadRequest, "提交的数据格式不正确。")
			return
		}
		if trimmed := bytes.TrimSpace(body); len(trimmed) > 0 {
			dec := json.NewDecoder(bytes.NewReader(trimmed))
			dec.DisallowUnknownFields()
			if err := dec.Decode(&req); err != nil {
				writeError(w, http.StatusBadRequest, "提交的数据格式不正确。")
				return
			}
		}
	}
	out, err := weavesync.ExportJSONL(r.Context(), a.store, req.Directory)
	result(w, http.StatusOK, out, err)
}

func (a *routes) importSyncJSONL(w http.ResponseWriter, r *http.Request) {
	var input weavesync.JSONLImportInput
	if !decodeLargeJSON(w, r, &input, 8*1024*1024) {
		return
	}
	out, err := weavesync.ImportJSONL(r.Context(), a.store, input)
	if err == nil && out.Projects > 0 {
		a.updates.publishImport(out.Revision)
	}
	result(w, http.StatusOK, out, err)
}

func decodeLargeJSON(w http.ResponseWriter, r *http.Request, value any, limit int64) bool {
	if r.Header.Get("Content-Type") == "" || !strings.HasPrefix(strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type"))), "application/json") {
		writeError(w, http.StatusUnsupportedMediaType, "请提交 JSON 数据。")
		return false
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(value); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "提交的数据过大。")
			return false
		}
		writeError(w, http.StatusBadRequest, "提交的数据格式不正确。")
		return false
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		writeError(w, http.StatusBadRequest, "请一次提交一份 JSON 数据。")
		return false
	}
	return true
}

func (a *routes) quickCapture(w http.ResponseWriter, r *http.Request) {
	var input workspace.QuickCaptureInput
	if !decode(w, r, &input) {
		return
	}
	res, change, err := a.store.QuickCapture(r.Context(), input)
	if err == nil {
		a.updates.publish(change)
	}
	result(w, http.StatusCreated, res, err)
}
