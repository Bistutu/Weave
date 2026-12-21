# Weave Documentation

[Website & Live Demo](https://bistutu.github.io/Weave/) · [Online Docs (Interactive)](https://bistutu.github.io/Weave/docs.html) · [README (EN)](../README.md) · [简体中文 README](./README_zh.md)

> **Tip**: Visit the **[Online Docs Portal](https://bistutu.github.io/Weave/docs.html)** for interactive synced-view demos, visual drop-zone guides, OS-switchable keyboard keycaps, instant `/` search, and light/dark themes.

## English Guides

| Guide | Overview |
| --- | --- |
| [User Guide](./en/guide.md) | 5-minute install, 8 synced views, Flextree & multi-layouts, `⌘K` palette, FTS5 search, Markdown notes, Quick Capture, open formats & templates. |
| [Keyboard Shortcuts](./en/shortcuts.md) | Printable & scannable cheat sheet for macOS, Windows, and Linux (including `⌘K`, `⌘F`, `⇧⌘N`, `G`, `L`, `⌘D`). |
| [AI Agents & Agent Standard v1.0.0](./en/agent.md) | Persistent `0600` local auth, `runtime.json` port discovery, 15 core `weave_*` tools, 6 resources, 4 prompts, 6 clients, HITL Review Cockpit & rollback. |
| [Sync, Backup, Privacy & FAQ](./en/faq.md) | Serverless Op-Log sync (LocalDir / WebDAV / S3 + AES-256-GCM E2EE + Git JSONL), `.parallel` snapshots, Trash, WAL SQLite & troubleshooting. |

## 中文指南

| 文档 | 内容 |
| --- | --- |
| [使用指南](./zh/guide.md) | 5 分钟安装、八视图联动、Flextree 与多布局、`⌘K` 命令面板、FTS5 检索、Markdown 备注、全局速记、开放格式与项目模板。 |
| [快捷键速查](./zh/shortcuts.md) | 按场景分组的 macOS 与 Windows / Linux 快捷键速查表（含 `⌘K`、`⌘F`、`⇧⌘N`、`G`、`L`、`⌘D`）。 |
| [接入 AI Agent（Agent Standard v1.0.0）](./zh/agent.md) | `0600` 持久化本机授权、`runtime.json` 端口发现、15 个核心 `weave_*` 工具、6 Resources、4 Prompts、6 类客户端、HITL 审批台与版本回滚。 |
| [同步、备份、隐私与常见问题](./zh/faq.md) | 无服务器 Op-Log 多端同步（本地目录 / WebDAV / S3 + AES-256-GCM 加密 + Git JSONL）、`.parallel` 快照、回收站、WAL SQLite 与排障。 |

## Engineering, Design & Operations

- [Weave Agent Standard v1.0.0](./agent-standard.md) · [Contract Manifest (`agent-contract.json`)](../contracts/agent-contract.json) · [Agent Technical Reference](./agent.md)
- [Product Specification](./PRODUCT.md) · [Design System](./DESIGN.md) · [UI Style Guide](./ui-style.md)
- [Architecture](./architecture.md) · [Desktop QA](./desktop-qa.md) · [Release & CI/CD Pipeline](./release-cicd.md)
- [Contributing](../.github/CONTRIBUTING.md) · [Security Policy](../.github/SECURITY.md)
