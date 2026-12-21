package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"

	"parallel/internal/workspace"
)

const maxInteropUploadBytes = 32 * 1024 * 1024

func parseExportProjectID(r *http.Request) (int64, error) {
	raw := strings.TrimSpace(r.URL.Query().Get("projectId"))
	if raw == "" {
		return 0, workspace.InvalidInput("请提供要导出的项目编号（projectId）。")
	}
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id < 1 {
		return 0, workspace.InvalidInput("项目编号（projectId）无效。")
	}
	return id, nil
}

func parseInteropImportQuery(r *http.Request) (workspace.InteropImportOptions, error) {
	var opts workspace.InteropImportOptions
	q := r.URL.Query()
	if raw := strings.TrimSpace(q.Get("projectId")); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || id < 1 {
			return opts, workspace.InvalidInput("项目编号（projectId）无效。")
		}
		opts.ProjectID = id
	}
	if raw := strings.TrimSpace(q.Get("parentId")); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || id < 1 {
			return opts, workspace.InvalidInput("上级任务编号（parentId）无效。")
		}
		opts.ParentID = id
	}
	opts.ProjectName = strings.TrimSpace(q.Get("projectName"))
	return opts, nil
}

func readTextOrJSONInteropBody(w http.ResponseWriter, r *http.Request) (content string, opts workspace.InteropImportOptions, ok bool) {
	_ = http.NewResponseController(w).SetReadDeadline(time.Time{})
	opts, err := parseInteropImportQuery(r)
	if err != nil {
		result(w, 0, nil, err)
		return "", opts, false
	}
	media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if media == "application/json" {
		var payload struct {
			Content     string `json:"content"`
			ProjectID   int64  `json:"projectId,omitempty"`
			ProjectName string `json:"projectName,omitempty"`
			ParentID    int64  `json:"parentId,omitempty"`
		}
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxInteropUploadBytes))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&payload); err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				writeError(w, http.StatusRequestEntityTooLarge, "导入文件过大。")
				return "", opts, false
			}
			writeError(w, http.StatusBadRequest, "提交的数据格式不正确。")
			return "", opts, false
		}
		if payload.ProjectID > 0 {
			opts.ProjectID = payload.ProjectID
		}
		if payload.ParentID > 0 {
			opts.ParentID = payload.ParentID
		}
		if strings.TrimSpace(payload.ProjectName) != "" {
			opts.ProjectName = strings.TrimSpace(payload.ProjectName)
		}
		return payload.Content, opts, true
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxInteropUploadBytes))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "导入文件过大。")
		} else {
			writeError(w, http.StatusBadRequest, "导入文件读取失败，请重试。")
		}
		return "", opts, false
	}
	return string(raw), opts, true
}

func (a *routes) finishInteropImport(w http.ResponseWriter, r *http.Request, doc workspace.InteropDocument, opts workspace.InteropImportOptions) {
	_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
	res, err := a.store.ImportInteropDocument(r.Context(), doc, opts)
	if err == nil {
		a.updates.publishImport(res.Revision)
	}
	result(w, http.StatusCreated, res, err)
}

func (a *routes) importMarkdown(w http.ResponseWriter, r *http.Request) {
	content, opts, ok := readTextOrJSONInteropBody(w, r)
	if !ok {
		return
	}
	doc, err := workspace.ParseMarkdown(content)
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	a.finishInteropImport(w, r, doc, opts)
}

func (a *routes) exportMarkdown(w http.ResponseWriter, r *http.Request) {
	_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
	projectID, err := parseExportProjectID(r)
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	doc, err := a.store.ExportProjectTree(r.Context(), projectID)
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	out := workspace.FormatMarkdown(doc)
	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.Header().Set("Content-Length", strconv.Itoa(len(out)))
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="weave-project-%d.md"`, projectID))
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, out)
}

func (a *routes) importXMind(w http.ResponseWriter, r *http.Request) {
	_ = http.NewResponseController(w).SetReadDeadline(time.Time{})
	opts, err := parseInteropImportQuery(r)
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxInteropUploadBytes))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "XMind 文件过大。")
		} else {
			writeError(w, http.StatusBadRequest, "XMind 文件传输未完成，请重试。")
		}
		return
	}
	doc, err := workspace.ParseXMind(raw)
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	a.finishInteropImport(w, r, doc, opts)
}

func (a *routes) exportXMind(w http.ResponseWriter, r *http.Request) {
	_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
	projectID, err := parseExportProjectID(r)
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	doc, err := a.store.ExportProjectTree(r.Context(), projectID)
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	archive, err := workspace.FormatXMind(doc)
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	w.Header().Set("Content-Type", "application/vnd.xmind.workbook")
	w.Header().Set("Content-Length", strconv.Itoa(len(archive)))
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="weave-project-%d.xmind"`, projectID))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(archive)
}

func (a *routes) importOPML(w http.ResponseWriter, r *http.Request) {
	content, opts, ok := readTextOrJSONInteropBody(w, r)
	if !ok {
		return
	}
	doc, err := workspace.ParseOPML([]byte(content))
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	a.finishInteropImport(w, r, doc, opts)
}

func (a *routes) exportOPML(w http.ResponseWriter, r *http.Request) {
	_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
	projectID, err := parseExportProjectID(r)
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	doc, err := a.store.ExportProjectTree(r.Context(), projectID)
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	xmlBytes, err := workspace.FormatOPML(doc)
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	w.Header().Set("Content-Type", "text/x-opml; charset=utf-8")
	w.Header().Set("Content-Length", strconv.Itoa(len(xmlBytes)))
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="weave-project-%d.opml"`, projectID))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(xmlBytes)
}

func (a *routes) importMermaid(w http.ResponseWriter, r *http.Request) {
	content, opts, ok := readTextOrJSONInteropBody(w, r)
	if !ok {
		return
	}
	doc, err := workspace.ParseMermaid(content)
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	a.finishInteropImport(w, r, doc, opts)
}

func (a *routes) exportMermaid(w http.ResponseWriter, r *http.Request) {
	_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
	projectID, err := parseExportProjectID(r)
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	doc, err := a.store.ExportProjectTree(r.Context(), projectID)
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	out, err := workspace.FormatMermaid(doc, r.URL.Query().Get("format"))
	if err != nil {
		result(w, 0, nil, err)
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Content-Length", strconv.Itoa(len(out)))
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="weave-project-%d.mmd"`, projectID))
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, out)
}
