<div align="center">

<img src="../web/public/brand.svg" alt="Weave" width="84" />

# Weave

**把手头的事连成一张图。**

一款克制、键盘优先、本地优先的视觉任务工作台与 AI Agent 审批驾驶舱。

<p>
  <a href="https://bistutu.github.io/Weave/"><img src="https://img.shields.io/badge/官网-在线交互演示-324e78?style=flat-square" alt="官网与交互演示" /></a>
  <a href="https://bistutu.github.io/Weave/docs.html"><img src="https://img.shields.io/badge/文档-在线使用指南-4f4890?style=flat-square" alt="在线文档" /></a>
  <a href="https://github.com/Bistutu/Weave/releases"><img src="https://img.shields.io/badge/平台-macOS_%7C_Windows_%7C_Linux-28685e?style=flat-square" alt="支持平台" /></a>
  <a href="../LICENSE"><img src="https://img.shields.io/badge/开源许可-MIT-5c6870?style=flat-square" alt="MIT 许可" /></a>
</p>

[官网与交互画布](https://bistutu.github.io/Weave/) · [在线文档](https://bistutu.github.io/Weave/docs.html) · [下载安装](#安装) · [快捷键速查](./zh/shortcuts.md) · [接入 AI Agent / Standard v1.0.0](./zh/agent.md) · [English](../README.md)

</div>

---

Weave 用清晰的任务导图整理日常待办、出行规划与多阶段工程项目。应用由内嵌 Go 本地服务、WAL 单文件 SQLite 数据库与轻量 Vue/TypeScript 混合渲染画布驱动，将同一份本地工作区实时同步为 **八大视图** —— **任务导图**、**依赖图**、**末端任务**、**状态看板**、**大纲视图**、**时间轴**、**今日焦点** 与 **本周回顾** —— 无需账号、零遥测，支持可选无服务器端到端加密同步与 **Weave Agent Standard v1.0.0 HITL 人工审批驾驶舱**，**5,000 项任务** 与 **25% 全局缩放** 下仍稳定 **60 FPS**。

<div align="center">
  <a href="../site/dist/assets/overview.png">
    <img src="../site/dist/assets/overview.png" alt="Weave 桌面工作台总览" width="880" />
  </a>
  <br />
  <sub><em>左侧统一管理八视图与多项目，画布保留纸面留白 —— <a href="https://bistutu.github.io/Weave/#preview">在浏览器直接试玩交互画布 →</a></em></sub>
</div>

## 界面一览

<table>
  <tr>
    <td width="50%" align="center">
      <a href="../site/dist/assets/details.png"><img src="../site/dist/assets/details.png" alt="任务导图与右侧详情面板" width="440" /></a><br />
      <strong>任务导图与 Markdown 详情面板</strong><br />
      <sub>Flextree 紧凑布局、父节点进度聚合、Markdown 备注与可勾选清单、日期、标签与多链接。</sub>
    </td>
    <td width="50%" align="center">
      <a href="../site/dist/assets/status.png"><img src="../site/dist/assets/status.png" alt="同步状态看板" width="440" /></a><br />
      <strong>多状态同步看板与每日节律</strong><br />
      <sub>六种克制状态、可隐藏空列与同列拖拽排序，联动今日焦点与本周回顾。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <a href="../site/dist/assets/settings.png"><img src="../site/dist/assets/settings.png" alt="双栏独立设置窗口" width="440" /></a><br />
      <strong>设置、无服务器同步与 Agent Standard v1.0.0</strong><br />
      <sub>双主题与三档动效、双语免重载切换、本地优先加密同步与 0600 持久化 MCP 授权。</sub>
    </td>
    <td width="50%" align="center">
      <a href="../site/dist/assets/image-review-desktop.png"><img src="../site/dist/assets/image-review-desktop.png" alt="本地多图画廊预览" width="440" /></a><br />
      <strong>本地原图与开放格式互通</strong><br />
      <sub>原图直存 SQLite，并支持 Markdown、XMind、OPML、Mermaid、SVG/PNG 与静态 HTML 路线图导出。</sub>
    </td>
  </tr>
</table>

## 核心特性

| 特性 | 说明 |
| --- | --- |
| **八视图联动与多布局** | **任务导图**（Flextree 紧凑居中 / 顶对齐，以及按需加载的**双向导图**与**组织架构图**）、**依赖图**（`G`，Sugiyama 自动分层降交叉）、**末端任务**（`L`）、**状态看板**（隐藏空列与同列拖拽排序）、**大纲视图**、**时间轴**、**今日焦点** 与 **本周回顾** 共享同一份本地数据。 |
| **克制纸面与混合 LOD** | 纸面留白、低噪默认 `待开始` 卡片、父节点 `已完成/总数` 微进度条与双主题；当缩放 **`< 0.55`** 时自动切换 **Canvas 2D 混合 LOD**，支持 **25% 俯瞰全图**，5,000 任务下维持 **60 FPS**，冷启动主包严守 `< 65 KiB` gzip。 |
| **键盘速度、检索与富备注** | **`⌘K` 命令面板**、**`⌘F` CJK 混合 FTS5 全文检索**（覆盖备注与标签）、支持可勾选 `- [ ]` 子清单的 **Markdown 备注**、截止/延后/重复日期、结构化标签、多参考链接、框选多选、分支克隆（`⌘D`）、**全局速记（`⇧⌘N`）** 与 `weave://` 深链。 |
| **Agent Standard v1.0.0 与 HITL 审批驾驶舱** | 可选本机 stdio MCP 支持显式 **`0600` 持久化本机授权**（绝不写入 `workspace.db`）与跨平台 **`runtime.json` 自动端口发现**；内置 **15 个 `core` 档位 `weave_*` 工具**（含 `weave_ready_leaves`、带 TTL 租约与 `sessionId` 归属校验的 `weave_claim_task` / `weave_release_lease`、`weave_submit_for_review`、`weave_list_runs`、`weave_get_backlinks`、`weave_log_focus`、`weave_get_capabilities`、`weave_batch_mutate`）、2 个 `media` 工具与 5 个兼容别名，外加 **6 个 MCP Resources**、**4 个 Prompts**、统一 `APIError` 与 **6 类客户端 CLI**；`task_runs` 支持一键 **通过验收（自动解锁下游）/ 打回修改**，后端配备 **4096 步 SSE 环形缓冲**。 |
| **开放格式与内置模板** | Go 标准库零前端增量实现 **Markdown**、**XMind（`.xmind`）**、**OPML** 与 **Mermaid** 双向导入导出；支持高清 **SVG / PNG** 与单文件**静态只读 HTML 路线图**导出；内置 **版本发布清单**、**AI Agent 功能规格**、**出行/活动计划** 等项目模板。 |
| **无服务器多端同步与备份** | 严格监听 `127.0.0.1`、零遥测，采用 SQLite WAL 读写双连接池。基于 **Base-62 分数索引 + Op-Log + 20 节点向量时钟**，通过 **本地同步目录（iCloud / Syncthing / Dropbox）**、**WebDAV**、**S3**（可选 **AES-256-GCM 端到端加密**）或 **Git 友好 JSONL** 安全多端同步——绝不裸同步活跃 `.db`；同时保留 `.parallel` `VACUUM INTO` 备份、定时本地快照、持久化**回收站**与任务**历史版本**。 |

## 架构一览

```mermaid
flowchart LR
  UI["原生桌面外壳<br/>WKWebView · WebView2 · WebKitGTK<br/>全局速记 (⇧⌘N) · weave:// 深链"]
  Web["Vue 3 + 混合 DOM / Canvas 2D LOD<br/>八大同步视图 · <65 KiB 启动 · 60 FPS"]
  Core["内嵌 Go 本地核心 (127.0.0.1)<br/>4096 步 SSE 环形缓冲 · FTS5 CJK 检索<br/>开放格式引擎 · Op-Log 同步引擎"]
  DB[("本地 SQLite (WAL 双连接池)<br/>workspace.db · tasks_fts · task_runs<br/>op_log · 原图 · 回收站 · 历史")]
  Sync["无服务器 BYO 同步与导出<br/>本地目录 · WebDAV · S3 (AES-256-GCM)<br/>Git JSONL · .parallel · SVG/PNG/HTML"]
  MCP["可选本机 MCP (Standard v1.0.0)<br/>0600 本机授权 · runtime.json 端口发现<br/>15 核心 weave_* · 6 资源 · 4 提示词"]

  UI <--> Web
  Web <--> Core
  Core <--> DB
  Core <--> Sync
  MCP <--> Core
```

## 安装

前往 **[GitHub Releases](https://github.com/Bistutu/Weave/releases)** 下载对应平台安装包：

| 平台 | 安装包 | 安装方式 |
| --- | --- | --- |
| **macOS 14+（通用版）** | `weave-*-macos-universal-app.zip` | 解压后将 `Weave.app` 拖入「应用程序」即可使用。 |
| **Windows（x64 / ARM64）** | `weave-*-windows-<arch>-preview.zip` | 完整解压并保持 `Weave.exe` 与 `parallel-core.exe` 在同一目录，双击运行 `Weave.exe`（需 [Edge WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)）。 |
| **Linux Debian 12+（x64 / ARM64）** | `weave_*_<arch>.deb` | 执行 `sudo apt update && sudo apt install ./weave_*.deb`，安装后从应用菜单启动。 |

各平台本地数据目录、命令行参数（`-port` / `-demo` / `-empty` / `-db`）、`weave://` 深链与安装排查，请查阅 **[在线快速开始](https://bistutu.github.io/Weave/docs.html#guide)** 或 **[使用指南](./zh/guide.md)**。

## 本地开发

需要 **Go 1.23+**、**C 编译器** 与 **Node.js 22.12+**。

```bash
npm ci
npm run build
go build -tags sqlite_fts5 -trimpath -ldflags '-s -w' -o .parallel .
./.parallel -demo -open
```

常用本地校验命令：

```bash
npm run test:coverage                                               # TypeScript 单元测试与覆盖率
go vet -tags sqlite_fts5 ./... && go test -tags sqlite_fts5 ./...   # Go 核心、FTS5、Agent Standard 与同步测试
node tools/build-frontend.mjs --check-startup                       # 校验 65 KiB 主包与 6 KiB 表单预算
```

## 文档导航

- **在线文档中心（含交互演示与全文搜索）**：[bistutu.github.io/Weave/docs.html](https://bistutu.github.io/Weave/docs.html)
- **中文文档**：[文档中心](./index.md) · [使用指南](./zh/guide.md) · [快捷键速查](./zh/shortcuts.md) · [接入 AI Agent（Standard v1.0.0）](./zh/agent.md) · [同步、备份、隐私与常见问题](./zh/faq.md)
- **开发与运维**：[Weave Agent Standard v1.0.0](./agent-standard.md) · [架构说明](./architecture.md) · [产品规格](./PRODUCT.md) · [设计体系](./DESIGN.md) · [CI/CD 与发版流水线](./release-cicd.md) · [贡献指南](../.github/CONTRIBUTING.md) · [安全策略](../.github/SECURITY.md)

## 开源许可

基于 [MIT License](../LICENSE) 开源发布。
