package httpapi

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"os"
	"sync"
	"time"

	"parallel/internal/workspace"
)

type preparedBackup struct {
	token  string
	path   string
	name   string
	expiry *time.Timer
}

type backupFiles struct {
	operation sync.Mutex
	mu        sync.Mutex
	active    *preparedBackup
	closed    bool
}

func (files *backupFiles) clear() {
	if files.active != nil {
		files.active.expiry.Stop()
		_ = os.Remove(files.active.path)
		files.active = nil
	}
}

func (files *backupFiles) close() {
	files.mu.Lock()
	defer files.mu.Unlock()
	files.closed = true
	files.clear()
}

func (files *backupFiles) publish(backup *preparedBackup) bool {
	files.mu.Lock()
	defer files.mu.Unlock()
	if files.closed {
		return false
	}
	files.clear()
	files.active = backup
	backup.expiry = time.AfterFunc(5*time.Minute, func() {
		files.mu.Lock()
		defer files.mu.Unlock()
		if files.active == backup {
			files.clear()
		}
	})
	return true
}

func (a *routes) beginBackupOperation(w http.ResponseWriter) bool {
	if !a.backups.operation.TryLock() {
		writeError(w, http.StatusConflict, "已有备份操作正在进行，请稍后再试。")
		return false
	}
	// Workspace files can take longer than the small JSON requests.
	_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
	return true
}

func (a *routes) prepareBackup(w http.ResponseWriter, r *http.Request) {
	if !a.beginBackupOperation(w) {
		return
	}
	defer a.backups.operation.Unlock()
	file, err := os.CreateTemp("", "parallel-backup-*.parallel")
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	path := file.Name()
	ready := false
	defer func() {
		if !ready {
			_ = os.Remove(path)
		}
	}()
	if err := file.Close(); err != nil {
		result(w, 0, nil, err)
		return
	}
	if err := a.store.SaveBackup(r.Context(), path); err != nil {
		result(w, 0, nil, err)
		return
	}
	var token [16]byte
	if _, err := rand.Read(token[:]); err != nil {
		result(w, 0, nil, err)
		return
	}
	if r.Context().Err() != nil {
		return
	}
	backup := &preparedBackup{token: hex.EncodeToString(token[:]), path: path,
		name: "weave-" + time.Now().Format("2006-01-02-1504") + ".parallel"}
	ready = a.backups.publish(backup)
	if !ready {
		writeError(w, http.StatusServiceUnavailable, "应用正在关闭，请重新打开后保存备份。")
		return
	}
	writeJSON(w, http.StatusCreated, struct {
		URL string `json:"url"`
	}{"/api/backup/" + backup.token})
}

func (a *routes) downloadBackup(w http.ResponseWriter, r *http.Request) {
	files := &a.backups
	files.mu.Lock()
	backup := files.active
	if backup == nil || backup.token != r.PathValue("token") {
		files.mu.Unlock()
		writeError(w, http.StatusNotFound, "备份已过期，请重新生成。")
		return
	}
	file, err := os.Open(backup.path)
	files.mu.Unlock()
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	defer func() {
		_ = file.Close()
		files.mu.Lock()
		defer files.mu.Unlock()
		if files.active != backup {
			// Windows may retain the file until the last reader closes it.
			_ = os.Remove(backup.path)
		}
	}()
	_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	w.Header().Set("Content-Disposition", `attachment; filename="`+backup.name+`"`)
	http.ServeContent(w, r, backup.name, time.Time{}, file)
}

func (a *routes) importBackup(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Content-Type") != "application/octet-stream" {
		writeError(w, http.StatusUnsupportedMediaType, "请选择 Weave 生成的备份文件。")
		return
	}
	attempt := workspace.BackupImportRequest{ID: r.PathValue("id")}
	if attempt.ID != "" {
		if err := workspace.ValidateBackupImportID(attempt.ID); err != nil {
			result(w, 0, nil, err)
			return
		}
	}
	if !a.beginBackupOperation(w) {
		return
	}
	defer a.backups.operation.Unlock()
	_ = http.NewResponseController(w).SetReadDeadline(time.Time{})
	var header [workspace.BackupHeaderSize]byte
	if _, err := io.ReadFull(r.Body, header[:]); err != nil || !workspace.HasBackupHeader(header[:]) {
		result(w, 0, nil, workspace.ErrInvalidBackup)
		return
	}
	file, err := os.CreateTemp("", "parallel-restore-*.parallel")
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	defer os.Remove(file.Name())
	hasher := sha256.New()
	destination := io.Writer(file)
	if attempt.ID != "" {
		destination = io.MultiWriter(file, hasher)
	}
	_, readErr := io.Copy(destination, io.MultiReader(bytes.NewReader(header[:]), r.Body))
	err = file.Close()
	if readErr != nil {
		writeError(w, http.StatusBadRequest, "备份文件传输未完成，请重新选择。")
		return
	}
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	copy(attempt.Fingerprint[:], hasher.Sum(nil))
	imported, err := a.store.ImportBackupWithReceipt(r.Context(), file.Name(), attempt)
	if err == nil && imported.Projects > 0 {
		a.updates.publishImport(imported.Revision)
	}
	result(w, http.StatusCreated, imported, err)
}

func (a *routes) backupImportReceipt(w http.ResponseWriter, r *http.Request) {
	receipt, found, err := a.store.BackupImportReceipt(r.Context(), r.PathValue("id"))
	if err == nil && !found {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	result(w, http.StatusOK, receipt, err)
}

func (a *routes) createLocalSnapshot(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Retain int `json:"retain,omitempty"`
	}
	if r.ContentLength != 0 || r.Header.Get("Content-Type") != "" {
		if !decode(w, r, &input) {
			return
		}
	}
	if !a.beginBackupOperation(w) {
		return
	}
	defer a.backups.operation.Unlock()
	snapshot, err := a.store.CreateLocalSnapshot(r.Context(), input.Retain)
	result(w, http.StatusCreated, snapshot, err)
}

func (a *routes) listLocalSnapshots(w http.ResponseWriter, r *http.Request) {
	snapshots, err := a.store.ListLocalSnapshots(r.Context())
	result(w, http.StatusOK, struct {
		Snapshots []workspace.LocalSnapshotInfo `json:"snapshots"`
	}{Snapshots: snapshots}, err)
}
