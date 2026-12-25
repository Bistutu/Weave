# 使用指南

[文档中心](../index.md) · [在线交互文档](https://bistutu.github.io/Weave/docs.html) · [快捷键速查](./shortcuts.md) · [English](../en/guide.md)

## 5 分钟快速开始

从 [GitHub Releases](https://github.com/Bistutu/Weave/releases) 下载对应平台安装包，无需账号，打开即用：

- **macOS（macOS 14+ 通用版）**：解压后将 `Weave.app` 拖入「应用程序」并打开。原生菜单自动跟随界面语言切换，关闭或按 <kbd>⌘</kbd>+<kbd>Q</kbd> 会优雅执行 SQLite WAL 落盘。
- **Windows（x64 / ARM64）**：在 **设置 → 系统 → 关于** 确认架构，完整解压并保持 `Weave.exe` 与 `parallel-core.exe` 在同一目录后运行 `Weave.exe`（需 [Edge WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)）。
- **Linux / Debian 12（x64 / ARM64）**：执行 `sudo apt update && sudo apt install ./weave_*.deb`，安装后从应用菜单启动 **Weave**。

首次启动会打开可编辑范例工作区。按 <kbd>⌘</kbd>+<kbd>,</kbd> / <kbd>Ctrl</kbd>+<kbd>,</kbd> 打开 **设置**，可免重载切换 **简体中文 / English**、设置 **跟随系统 / 浅色 / 深色** 主题、调节导图布局、卡片默认宽度（紧凑 `204 px` / 宽松 `236 px`）与字号（`13–18 px`），或切换动效档位（`细腻`、`简洁`、`减少动效`）。

<div align="center">
  <img src="../../site/dist/assets/overview.png" alt="Weave 桌面工作台总览" width="760" />
</div>

### 多配置、端口与 `weave://` 深链

| 运行配置 | 数据库文件 | 默认端口 | macOS / Windows / Linux 路径 |
| --- | --- | --- | --- |
| **Weave（正式版）** | `workspace.db` | `47633`（或通过 `runtime.json` 自动发现） | `~/Library/Application Support/Parallel/` · `%APPDATA%\Parallel\` · `~/.config/Parallel/` |
| **Weave Demo** | `demo-v2.db` | `47634` | 同目录（`demo-v2.db`） |
| **Weave Preview** | `workspace.db` | `47635` | 独立 `Weave Preview/` 目录 |

- **全局速记（`⇧⌘N` / `Ctrl+Shift+N`）**：不打断当前心流，一键记录任务、备注、截止日期、标签与优先级到指定项目。
- **`weave://` 系统深链**：支持从外部笔记或脚本直达指定任务或速记窗口：`weave://task/<id>`、`weave://project/<id>`、`weave://capture?title=...&notes=...&projectId=...&dueAt=...&tags=...&priority=...`。
- **命令行参数**：命令行直接运行默认监听 `127.0.0.1:47631`，支持 `-port 0`（自动空闲端口）、`-demo`、`-empty`、`-db <路径>`。

---

## 七大同步视图与多布局

所有任务保存在同一份 WAL 本地 SQLite 工作区中，并在 **七种视图** 间实时同步：

- **任务导图**：搭载 **Flextree** 紧凑变高树布局（支持**紧凑居中** / **顶对齐**），并按需懒加载 **双向导图** 与 **组织架构图**。默认 `待开始` 卡片保持纸面安静（标题旁显示语义圆圈，悬停/选中展开状态选单），活跃状态（`进行中 / 等待中 / 待验收 / 受阻 / 已完成`）常驻颜色+图标+文字徽标；父卡片自动汇总子孙任务的 `已完成/总数` 进度与 `2 px` 底部微进度条。
- **依赖图（<kbd>G</kbd>）**：接入 **Sugiyama / Dagre** 四阶段自动分层防交叉排版，直观呈现 `blocks` 与 `discovered_from` 依赖边，高亮上下游链路，未完成前置自动标记下游为 **受阻**。
- **末端任务（<kbd>L</kbd>）**：将当前范围内所有无子任务的叶节点平铺到一层集中推进，按 <kbd>L</kbd> 或 <kbd>Esc</kbd> 返回原导图。
- **状态看板**：按 `待开始`、`进行中`、`等待中`、`待验收`、`受阻`、`已完成` 分列管理，支持拖拽流转、**隐藏空列**、**同列拖拽排序**，以及对聚焦卡片按 <kbd>D</kbd> 完成或 <kbd>Delete</kbd>/<kbd>Backspace</kbd> 删除。
- **大纲视图**：清爽的线性缩进列表，与任务导图实时同步并共享统一撤销栈。
- **今日焦点**：由 Saved Views 与 Filter DSL 驱动的每日智能视图，聚合已逾期、今日到期、无阻塞可执行叶子与待验收（`In Review`）任务。
- **本周回顾**：汇整本周已完成事项、等待/停滞分支、近期截止任务与各项目整体推进度。

<div align="center">
  <img src="../../site/dist/assets/status.png" alt="Weave 同步状态看板" width="760" />
</div>

---

## 画布交互、全文检索与高效编辑

- **混合 `< 0.55` Canvas 2D LOD（25% 缩放稳定 60 FPS）**：`zoom >= 0.55` 渲染清晰可读的虚拟化 DOM 卡片；缩放低于 `0.55` 时自动切换至 Canvas 2D 色块 LOD 模式，即使 **5,000 项任务** 也可在 **25% 全局缩放**（`⌘0` 适应画布）下保持 60 FPS 流畅平移。
- **全局命令面板（<kbd>⌘</kbd>+<kbd>K</kbd> / <kbd>Ctrl</kbd>+<kbd>K</kbd>）**：模糊跳转任意任务、一键切换 7 大视图、更改状态、聚焦分支、新建项目或快速复用最近 3 条命令。
- **CJK 混合 FTS5 全文检索（<kbd>⌘</kbd>+<kbd>F</kbd> / <kbd>Ctrl</kbd>+<kbd>F</kbd>）**：全文检索标题、**Markdown 备注**、负责人、标签、表情标记、链接与 `#编号`（`< 3` 字走归一化匹配，`>= 3` 字走 SQLite FTS5 `trigram`），激活的筛选条件显示为可一键关闭的筛选标签。
- **拖拽热区、框选多选与分支克隆**：拖到卡片**中央**建子主题，拖到**上下边缘**插为同级；悬停末端卡片右边缘显示克制的 `+` 快捷加子任务按钮；在空白画布拖拉框选多张卡片；按 <kbd>⌘</kbd>+<kbd>D</kbd> / <kbd>Ctrl</kbd>+<kbd>D</kbd> 克隆分支；使用方向键跨多根空间导航。
- **聚焦分支（<kbd>F</kbd>）与统一调宽**：隔离单条分支并自动收拢已完成项汇总卡；拖动任意卡片右边缘实时调整全局宽度（`128–388 px`，默认紧凑 `204 px` / 宽松 `236 px`，双击恢复默认）。
- **行内拆分备注、批量粘贴与统一撤销**：就地编辑标题时按 `Shift+Enter` 将后半段拆入备注；支持单次粘贴最多 **200 项**清单；统一撤销栈横跨导图、大纲、看板、删除与图片附件。

完整快捷键表请查看 **[快捷键速查](./shortcuts.md)**（或在应用内直接按 <kbd>?</kbd>）。

---

## Markdown 详情、日期、图片附件与项目模板

<div align="center">
  <img src="../../site/dist/assets/details.png" alt="Weave 任务导图与右侧详情面板" width="760" />
</div>

- **Markdown 备注与子清单（详情 <kbd>I</kbd>）**：支持轻量 Markdown 渲染与可直接勾选的 `- [ ]` 行内子清单，支持挂载**多条参考链接**、设置**截止/延后日期与重复规则**，以及添加结构化**标签**。
- **HITL Agent 审批面板**：当外部 AI Agent 通过 Weave Agent Standard v1.0.0（MCP）提交成果至 `待验收` 时，详情面板清晰展示分支、Commit SHA、Diff/测试摘要与产物链接，支持一键 **通过验收（自动解锁下游受阻任务）** 或 **打回修改并附批注**。
- **本地图片附件**：支持拖拽、直接粘贴截图或点击添加 **PNG、JPEG、WebP、GIF**（每任务最多 **8 张**，单张 **10 MB / 2,500 万像素**），原图与 `320 px` 缩略图直存 SQLite，支持 <kbd>←</kbd> / <kbd>→</kbd> 翻页与下载原图。
- **任务历史版本**：每次手动或 AI Agent 修改都会自动写入 **任务详情 → 历史**，支持一键恢复完整版本或 **仅恢复内容**。
- **内置模板与开放格式互通**：新建项目可选 **空白项目**、**版本发布清单**、**AI Agent 功能规格**、**出行/活动计划**；Go 后端原生支持 **Markdown**、**XMind（`.xmind`）**、**OPML**、**Mermaid** 双向导入导出，以及高清 **SVG / PNG** 与单文件**静态只读 HTML 路线图**导出。

---

下一篇：[快捷键速查 →](./shortcuts.md) · [接入 AI Agent（Agent Standard v1.0.0）→](./agent.md) · [同步、备份、隐私与常见问题 →](./faq.md)
