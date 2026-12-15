# 使用指南

[文档中心](../index.md) · [在线交互文档](https://bistutu.github.io/Weave/docs.html) · [快捷键速查](./shortcuts.md) · [English](../en/guide.md)

## 5 分钟快速开始

从 [GitHub Releases](https://github.com/Bistutu/Weave/releases) 下载对应平台安装包，无需账号，打开即用：

- **macOS（macOS 14+ 通用版）**：解压后将 `Weave.app` 拖入「应用程序」并打开。关闭窗口或按 <kbd>⌘</kbd>+<kbd>Q</kbd> 会优雅停止本地服务。
- **Windows（x64 / ARM64）**：在 **设置 → 系统 → 关于** 确认架构，完整解压并保持 `Weave.exe` 与 `parallel-core.exe` 在同一目录后运行 `Weave.exe`（需 [Edge WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)）。
- **Linux / Debian 12（x64 / ARM64）**：执行 `sudo apt update && sudo apt install ./weave_*.deb`，安装后从应用菜单启动 **Weave**。

首次启动会打开可编辑范例工作区。按 <kbd>⌘</kbd>+<kbd>,</kbd> / <kbd>Ctrl</kbd>+<kbd>,</kbd> 打开 **设置**，可免重载切换 **简体中文 / English**、设置 **跟随系统 / 浅色 / 深色** 主题、调节画布背景与字号（`13–18 px`）或切换动效档位（`细腻`、`简洁`、`减少动效`）。

<div align="center">
  <img src="../../site/dist/assets/overview.png" alt="Weave 桌面工作台总览" width="760" />
</div>

### 多配置与本地数据目录

| 运行配置 | 数据库文件 | 桌面端端口 | macOS / Windows / Linux 路径 |
| --- | --- | --- | --- |
| **Weave（正式版）** | `workspace.db` | `47633` | `~/Library/Application Support/Parallel/` · `%APPDATA%\Parallel\` · `~/.config/Parallel/` |
| **Weave Demo** | `demo-v2.db` | `47634` | 同目录（`demo-v2.db`） |
| **Weave Preview** | `workspace.db` | `47635` | 独立 `Weave Preview/` 目录 |

> 命令行直接运行默认监听 `127.0.0.1:47631`，支持 `-port 0`（自动空闲端口）、`-demo`（演示数据）、`-empty`（空白工作区）、`-db <路径>`（自定义文件）。

---

## 核心概念与四视图联动

所有任务保存在同一份本地 SQLite 工作区中，并在四种视图间实时同步：

- **左侧栏入口**：集中收纳 **任务导图**、**末端任务（<kbd>L</kbd>）**、**状态看板** 与项目列表（悬停项目行显示 `⋯` 菜单），底部常驻 **设置（<kbd>⌘</kbd>+<kbd>,</kbd>）** 与 **快捷键（<kbd>?</kbd>）** 入口。
- **任务导图**：按树状分支拆解项目，显示进度计数、蓝色末端提示、状态/重要等级/表情标记（点击卡片表情徽标安全打开标记浮层，不误删）与父任务完成继承；悬停或选中卡片显示清晰的 `⋯` 菜单与详情入口。
- **依赖图**：右键任务或按 <kbd>⇧</kbd>+<kbd>F10</kbd> 查看前置与后续任务；存在未完成前置时自动标记为 **受阻**。
- **末端任务（<kbd>L</kbd>）**：从侧栏直达或按 <kbd>L</kbd> 将当前范围内所有无子任务的叶节点平铺到一层集中推进，按 <kbd>L</kbd> 或 <kbd>Esc</kbd> 返回原导图。
- **状态看板**：按 `待开始`、`进行中`、`等待中`、`待验收`、`受阻`、`已完成` 分列管理，支持拖拽、空列提示以及聚焦卡片按 <kbd>D</kbd> 完成或 <kbd>Delete</kbd>/<kbd>Backspace</kbd> 删除。

<div align="center">
  <img src="../../site/dist/assets/status.png" alt="Weave 同步状态看板" width="760" />
</div>

---

## 画布交互与高效编辑

- **拖拽热区**：拖到卡片**中央**变为子主题；拖到卡片**上下边缘**插为同级；悬停折叠分支自动展开，拖至边缘自动滚屏，按 <kbd>Esc</kbd> 取消。
- **聚焦分支（<kbd>F</kbd>）**：隔离单条分支，搜索与筛选自动限定在该分支内，已完成项自动折叠进旁侧汇总卡。
- **全局搜索与筛选标签（<kbd>⌘</kbd>+<kbd>K</kbd> / <kbd>Ctrl</kbd>+<kbd>K</kbd>）**：顶部搜索栏实时显示命中数量，状态筛选涵盖「等待中」并在激活时以可一键关闭的筛选标签展示。
- **右下角缩放与小地图控件**：右下角常驻克制的缩放与小地图 HUD（`[−] [100% ▾] [+] | [小地图]`），同时支持 <kbd>⌘</kbd>+<kbd>+</kbd>/<kbd>-</kbd>、<kbd>⌘</kbd>+<kbd>0</kbd>（适应画布）、<kbd>⌘</kbd>+<kbd>1</kbd>（100%）、滚轮/捏合缩放与 <kbd>M</kbd> 键。
- **统一卡片宽度**：拖动任意卡片右边缘实时调整全局宽度（`128–388 px`），双击边缘恢复默认。
- **一键建卡、批量粘贴与 5 秒撤销**：新建表单提供一键直达字段标签（`+ 备注`、`+ 等级与表情`、`+ 来源链接`、`+ 前置任务`），并支持粘贴最多 **200 项**清单；统一撤销提示保留 **5 秒**（会话内保留 **64 次**删除/撤销新建、**256 项任务**与 **128 MiB** 图片）。

完整快捷键表请查看 **[快捷键速查](./shortcuts.md)**（或在应用内直接按 <kbd>?</kbd>）。

---

## 详情、图片附件与历史版本

<div align="center">
  <img src="../../site/dist/assets/details.png" alt="Weave 任务导图与右侧详情面板" width="760" />
</div>

- **任务详情（快捷键 <kbd>I</kbd>）**：按需在右侧展开，支持点击标题就地编辑、精简快捷表情栏（可展开完整目录），并通过顶部 `⋯` 菜单快速访问 **版本历史** 与 **删除任务…**。
- **本地图片附件**：支持拖拽、直接粘贴截图或点击添加图片，兼容 **PNG、JPEG、WebP、GIF**（每任务最多 **8 张**，单张上限 **10 MB / 2,500 万像素**），原图与 `320 px` 缩略图直接存入 SQLite，内置 <kbd>←</kbd> / <kbd>→</kbd> 画廊预览与原图下载。
- **任务历史版本**：每次手动或 AI Agent 修改都会自动写入 **任务详情 → 历史**，可随时对比并一键恢复；原位置失效时支持 **仅恢复内容**。

---

下一篇：[快捷键速查 →](./shortcuts.md) · [接入 AI Agent（MCP）→](./agent.md) · [备份、隐私与常见问题 →](./faq.md)
