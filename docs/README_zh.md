<div align="center">

<img src="../web/public/brand.svg" alt="Weave" width="84" />

# Weave

**把手头的事连成一张图。**

一款克制、键盘优先、本地优先的桌面任务导图与执行工作台。

<p>
  <a href="https://bistutu.github.io/Weave/"><img src="https://img.shields.io/badge/官网-在线交互演示-324e78?style=flat-square" alt="官网与交互演示" /></a>
  <a href="https://bistutu.github.io/Weave/docs.html"><img src="https://img.shields.io/badge/文档-在线使用指南-4f4890?style=flat-square" alt="在线文档" /></a>
  <a href="https://github.com/Bistutu/Weave/releases"><img src="https://img.shields.io/badge/平台-macOS_%7C_Windows_%7C_Linux-28685e?style=flat-square" alt="支持平台" /></a>
  <a href="../LICENSE"><img src="https://img.shields.io/badge/开源许可-MIT-5c6870?style=flat-square" alt="MIT 许可" /></a>
</p>

[官网与交互画布](https://bistutu.github.io/Weave/) · [在线文档](https://bistutu.github.io/Weave/docs.html) · [下载安装](#安装) · [快捷键速查](./zh/shortcuts.md) · [接入 AI Agent / MCP](./zh/agent.md) · [English](../README.md)

</div>

---

Weave 用清晰的任务导图整理日常待办、出行规划与多阶段项目。应用由内嵌 Go 本地服务、单文件 SQLite 数据库与轻量 Vue/TypeScript 画布驱动，将同一份本地工作区实时同步为 **任务导图**、**依赖图**、**末端任务** 与 **状态看板** —— 无需账号、零遥测，**5,000 项任务** 下仍保持 **60 FPS** 流畅交互。

<div align="center">
  <a href="../site/dist/assets/overview.png">
    <img src="../site/dist/assets/overview.png" alt="Weave 桌面工作台总览" width="880" />
  </a>
  <br />
  <sub><em>左侧统一管理四视图与多项目，画布保留纸面留白 —— <a href="https://bistutu.github.io/Weave/#preview">在浏览器直接试玩交互画布 →</a></em></sub>
</div>

## 界面一览

<table>
  <tr>
    <td width="50%" align="center">
      <a href="../site/dist/assets/details.png"><img src="../site/dist/assets/details.png" alt="任务导图与右侧详情面板" width="440" /></a><br />
      <strong>任务导图与按需详情面板</strong><br />
      <sub>分支拆解、备注、前置依赖与历史版本并排呈现。</sub>
    </td>
    <td width="50%" align="center">
      <a href="../site/dist/assets/status.png"><img src="../site/dist/assets/status.png" alt="同步状态看板" width="440" /></a><br />
      <strong>多状态实时同步看板</strong><br />
      <sub>六种克制状态卡直观追踪进度，与导图实时联动。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <a href="../site/dist/assets/settings.png"><img src="../site/dist/assets/settings.png" alt="双栏独立设置窗口" width="440" /></a><br />
      <strong>双栏设置与实时预览</strong><br />
      <sub>浅色/深色/跟随系统、三档动效、双语免重载切换与备份。</sub>
    </td>
    <td width="50%" align="center">
      <a href="../site/dist/assets/image-review-desktop.png"><img src="../site/dist/assets/image-review-desktop.png" alt="本地多图画廊预览" width="440" /></a><br />
      <strong>本地图片附件画廊</strong><br />
      <sub>每任务最多保存 8 张原图于 SQLite，支持键盘翻页与下载。</sub>
    </td>
  </tr>
</table>

## 核心特性

| 特性 | 说明 |
| --- | --- |
| **四视图实时同步** | **任务导图**、**依赖图**、**末端任务（`L`）** 与 **状态看板** 共享同一份本地 SQLite 工作区；存在未完成前置依赖时自动标记为 **受阻**。 |
| **克制纸面与双主题** | 纸面留白配合六种轻色状态卡（待开始 / 进行中 / 等待中 / 待验收 / 受阻 / 已完成），支持浅色/深色/跟随系统以及 **细腻 / 简洁 / 减少动效** 三档预设。 |
| **键盘优先 · 60 FPS** | 纯键盘完成建树（`Tab` / `Enter`）、升降级（`Option/Alt+方向键`）、就地编辑（`F2`）、详情面板（`I`）、分支聚焦（`F`）与 **200 项批量粘贴**；搭配常驻右下角缩放/小地图 HUD、一键筛选标签与 5 秒撤销提示，启动体积控制在 `< 65 KiB` gzip，5,000 任务依旧顺滑。 |
| **本地优先 · 零遥测** | 严格监听 `127.0.0.1` 回环地址，无账号、无统计上报；内置 `.parallel` SQLite `VACUUM INTO` 完整备份（含原图）、JSON 导出、持久化**回收站**与任务**历史版本**。 |
| **本地图片附件** | 支持拖拽、粘贴截图或选择上传 PNG、JPEG、WebP、GIF（每任务最多 8 张，单张 10 MB / 2,500 万像素），原图与 `320 px` 缩略图直接存入本地 SQLite。 |
| **可选本机 MCP 接入** | 按单项目粒度授权本地 stdio MCP（**默认关闭、默认只读**，临时会话 `WEAVE_AGENT_TOKEN`），适配 Codex、Claude Desktop 与 Cursor；Agent 每次写入均留存历史版本可一键回滚。 |

## 架构一览

```mermaid
flowchart LR
  UI["原生桌面外壳<br/>WKWebView · WebView2 · WebKitGTK<br/>(Vue 3 + Canvas 2D)"]
  Core["内嵌 Go 本地核心<br/>仅监听 127.0.0.1 回环<br/>每次启动独立会话凭证"]
  DB[("本地 SQLite<br/>workspace.db<br/>任务 · 原图 · 回收站 · 历史")]
  Backup[".parallel 完整快照<br/>(SQLite VACUUM INTO)<br/>与 JSON 导出"]
  MCP["可选本机 stdio MCP<br/>单项目授权 · 默认只读<br/>Codex / Claude / Cursor"]

  UI <--> Core
  Core <--> DB
  DB --> Backup
  MCP <--> Core
```

## 安装

前往 **[GitHub Releases](https://github.com/Bistutu/Weave/releases)** 下载对应平台安装包：

| 平台 | 安装包 | 安装方式 |
| --- | --- | --- |
| **macOS 14+（通用版）** | `weave-*-macos-universal-app.zip` | 解压后将 `Weave.app` 拖入「应用程序」即可使用。 |
| **Windows（x64 / ARM64）** | `weave-*-windows-<arch>-preview.zip` | 完整解压并保持 `Weave.exe` 与 `parallel-core.exe` 在同一目录，双击运行 `Weave.exe`（需 [Edge WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)）。 |
| **Linux Debian 12+（x64 / ARM64）** | `weave_*_<arch>.deb` | 执行 `sudo apt update && sudo apt install ./weave_*.deb`，安装后从应用菜单启动。 |

各平台本地数据目录、命令行参数（`-port` / `-demo` / `-empty` / `-db`）与常见安装排查，请查阅 **[在线快速开始](https://bistutu.github.io/Weave/docs.html#guide)** 或 **[使用指南](./zh/guide.md)**。

## 本地开发

需要 **Go 1.23+**、**C 编译器** 与 **Node.js 22.12+**。

```bash
npm ci
npm run build
go build -trimpath -ldflags '-s -w' -o .parallel .
./.parallel -demo -open
```

常用本地校验命令：

```bash
npm run test:coverage                           # TypeScript 单元测试与覆盖率
go vet ./... && go test ./...                   # Go 核心与接口测试
node tools/build-frontend.mjs --check-startup   # 校验 65 KiB 启动 gzip 预算
```

## 文档导航

- **在线文档中心（含交互演示与全文搜索）**：[bistutu.github.io/Weave/docs.html](https://bistutu.github.io/Weave/docs.html)
- **中文文档**：[文档中心](./index.md) · [使用指南](./zh/guide.md) · [快捷键速查](./zh/shortcuts.md) · [接入 AI Agent（MCP）](./zh/agent.md) · [备份、隐私与常见问题](./zh/faq.md)
- **开发与运维**：[架构说明](./architecture.md) · [设计体系](./DESIGN.md) · [CI/CD 与发版流水线](./release-cicd.md) · [贡献指南](../.github/CONTRIBUTING.md) · [安全策略](../.github/SECURITY.md)

## 开源许可

基于 [MIT License](../LICENSE) 开源发布。
