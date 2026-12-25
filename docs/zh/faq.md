# 同步、备份、隐私与常见问题

[文档中心](../index.md) · [在线交互版](https://bistutu.github.io/Weave/docs.html#faq) · [English](../en/faq.md)

## 本地优先架构与数据流

```mermaid
flowchart LR
  UI["桌面界面<br/>Vue 3 + 混合 Canvas 2D LOD"] <--> Core["本地 Go 核心 (127.0.0.1)<br/>4096 步 SSE · FTS5 · 开放格式"]
  Core <--> DB[("SQLite WAL 双连接池<br/>workspace.db (schema v14)")]
  Core <--> Sync["无服务器 Op-Log 同步<br/>本地目录 · WebDAV · S3 (AES-256-GCM)<br/>Git 友好 JSONL"]
  DB --> Snap[".parallel 完整快照 (VACUUM INTO)<br/>Markdown · XMind · OPML · Mermaid · HTML"]
```

## 无服务器本地优先多端同步（BYO Storage）

> **重要提示**：切勿直接将运行中的 `workspace.db` 放进 iCloud Drive、Dropbox 或 Syncthing 目录——网盘裸同步活跃 SQLite 数据库会导致损坏。Weave 通过专用的 Op-Log 增量同步引擎安全解决跨设备同步。

- **底层机制**：Schema v14 采用 **Base-62 分数索引（`sort_key`）**（单次同级重排仅改 1 行）、追加式 **`op_log`**、**20 节点向量时钟**、实体级 **LWW / Delete-Wins** 冲突合并与 **SHA-256 图片去重**。
- **自带存储后端（设置 → 数据与同步）**：
  - **本地同步目录（LocalDir）**：指向任意由 **iCloud Drive**、**Syncthing** 或 **Dropbox** 同步的文件夹即可。
  - **WebDAV**：直连 Nextcloud、OwnCloud 或任意标准 WebDAV 服务。
  - **S3 兼容对象存储**：支持 AWS S3、Cloudflare R2、MinIO、Backblaze B2 等。
  - **可选 AES-256-GCM 端到端加密**：同步载荷在离开本机前加密。所有同步凭据与加密口令仅保存在 `0600` `runtime/sync-config.json` 中，**永不写入 `workspace.db` 或 `.parallel` 备份**。
- **Git 友好 JSONL 同步**：支持导出与导入确定性 JSONL 投影文件（`POST /api/v1/sync/jsonl/export` 与 `/import`），方便纳入 Git 仓库追踪干净的文本 Diff。

## 备份、开放格式与安全恢复

- **`.parallel` 完整备份（设置 → 数据）**：通过 SQLite `VACUUM INTO` 导出独立快照，包含项目、任务、备注、日期、标签、依赖与原图（自动剥离本机索引与同步表 `tasks_fts`、`op_log`、`sync_state`）。**导入副本**先校验图片再原子并入，永不覆盖现有项目。
- **本地定时自动快照**：自动以 `O_CREATE|O_EXCL` 与 `0600` 权限落盘本地快照，便于按时间点回溯。
- **开放格式与可视化导出**：Go 后端双向导入导出 **Markdown**、**XMind（`.xmind`）**、**OPML**、**Mermaid** 与 JSON；支持导出高清 **SVG**、**PNG** 及自包含**静态只读 HTML 路线图**。
- **持久化回收站与空间治理（设置 → 回收站）**：删除的分支（含原图）与项目在重启后仍可恢复或 **恢复到收集箱**；随时可点击 **清空回收站**（`DELETE /api/v1/trash` + `VACUUM`）释放大原图空间，并支持项目归档与历史版本上限裁剪。
- **SQLite 单文件迁移**：彻底退出 Weave（<kbd>⌘</kbd>+<kbd>Q</kbd> / 关闭应用）等待 WAL 自动 `TRUNCATE` 检查点完成后，直接复制 `workspace.db` 即可完整备份含回收站与历史版本在内的全部数据。

## 隐私与安全

- **100% 本地优先、零遥测**：无强制账号、无统计上报、无隐藏云端请求；仅在你显式启用 WebDAV 或 S3 同步时才访问你配置的存储地址。
- **严格回环与凭证隔离**：内嵌 Go 服务仅绑定 `127.0.0.1`；MCP 授权（`agent-grant.json`）、同步密钥（`sync-config.json`）与 `runtime.json` 全部存放于独立 `0600` 文件中，绝不污染数据库。
- 安全漏洞请按 [SECURITY.md](../../.github/SECURITY.md) 私密上报。

## 常见问题

| 问题 | 解决办法 |
| --- | --- |
| **macOS 提示无法打开或来自未识别的开发者** | 先将 `Weave.app` 拖入「应用程序」，右键选择 **打开** 并确认（或在 **系统设置 → 隐私与安全性** 中允许）。需要 **macOS 14+**。 |
| **Windows 无法启动或提示缺少 WebView2** | 请完整解压压缩包并保持 `Weave.exe` 与 `parallel-core.exe` 在同一目录，核对 **x64 / ARM64** 架构，并安装 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。 |
| **Debian 12 安装提示缺少依赖库** | 请使用 `sudo apt update && sudo apt install ./weave_*.deb`（而非裸 `dpkg -i`）自动补齐 GTK 3、WebKitGTK 4.1 与 SQLite 3.40.1+。 |
| **可以把 `workspace.db` 直接放进 iCloud Drive 或 Dropbox 同步吗？** | 不可以——裸同步活跃 SQLite 数据库会导致损坏。请在 **设置 → 数据与同步** 选择「本地目录」，指向 iCloud Drive / Syncthing / Dropbox 中的同步文件夹，由 Weave 通过安全的 Op-Log 增量交换数据。 |
| **端口 `47633`（或 `47634` / `47635`）被占用** | 先彻底退出已运行的 Weave 实例（<kbd>⌘</kbd>+<kbd>Q</kbd>）；命令行直接运行时可传入 `-port 0` 自动分配空闲端口。 |
| **从旧版本（`0.1`–`0.8`）升级** | 首次启动自动迁移数据库至 schema v14，完整保留任务、图片、依赖与顺序；大版本升级前建议先导出 `.parallel` 备份。 |
| **Windows / Linux 重启 Weave 后 MCP 客户端断连** | 在 **设置 → Agent** 开启 **记住本机授权**，并在客户端配置中移除硬编码的 `-port` 参数，让 `parallel-core agent` 自动从 `runtime.json` 发现当前活跃端口。 |

自动化发布与 GitHub Pages 官网部署说明请见 [CI/CD 与发版流水线](../release-cicd.md)。更多问题欢迎前往 [GitHub Issues](https://github.com/Bistutu/Weave/issues)。

---

← [接入 AI Agent（Weave Agent Standard v1.0.0）](./agent.md) · [文档中心](../index.md)
