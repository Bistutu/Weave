<div align="center">

<img src="../web/public/brand.svg" alt="Weave" width="80" />

# Weave

**把手头的事连成一张图。**

一款克制、键盘优先、本地优先的桌面任务导图与执行工作台。

[官网](https://bistutu.github.io/weave/) · [在线文档](https://bistutu.github.io/weave/docs.html) · [下载](#安装) · [接入 Agent / MCP](./zh/agent.md) · [English](../README.md) · [MIT](../LICENSE)

</div>

Weave 用导图整理日常待办、出行规划与多阶段项目。应用由内嵌 Go 本地服务、SQLite 数据库与轻量 Vue/TypeScript 界面驱动，将同一份本地工作区实时呈现为任务导图、依赖图、末端任务与状态看板——无需账号、零遥测，5,000 项任务下仍保持 60 FPS 流畅交互。

<table align="center"><tr><td>
<a href="../site/dist/assets/outline.png"><img src="../site/dist/assets/outline.png" alt="Weave 任务导图" width="640" /></a>
</td></tr></table>

## 主要功能

| 功能 | 说明 |
| --- | --- |
| 多视图实时同步 | **任务导图**、**依赖图**、**末端任务**与**状态看板**共享同一份本地 SQLite 数据，随时无缝切换。 |
| 键盘优先与双语界面 | Typora 风格亮/暗双主题、画布就地编辑、批量粘贴、拖拽重排，以及免重载 **简体中文 / English** 切换。 |
| 本地优先与可靠恢复 | 仅监听回环地址、零遥测，支持 `.parallel` 完整备份、JSON 导出、持久化回收站与任务历史版本恢复。 |
| 图片附件 | 拖拽、粘贴截图或上传 PNG、JPEG、WebP 与 GIF（每任务最多 8 张，10 MB / 2,500 万像素），支持画廊预览与撤销。 |
| 可选本机 MCP 接入 | 按单项目粒度授权本地 stdio MCP（默认只读、按需开启写入），适配 Codex、Claude 等本机客户端。 |

快捷键、备份与常见问题请查看[使用指南](./zh/guide.md)与[常见问题](./zh/faq.md)。

## 安装

从 [GitHub Releases](https://github.com/Bistutu/weave/releases) 下载对应平台安装包：

- **macOS（macOS 14+ 通用版）**：解压后将 `Weave.app` 拖入「应用程序」即可使用。
- **Windows（x64 / ARM64）**：解压便携包，保持 `Weave.exe` 与 `parallel-core.exe` 在同一目录并运行 `Weave.exe`（需 [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)）。
- **Linux / Debian 12（x64 / ARM64）**：下载 `.deb` 包后执行 `sudo apt install ./weave_*.deb`。

## 本地开发

需要 Go 1.23+、C 编译器与 Node.js 22.12+。

```bash
npm ci
npm run build
go build -trimpath -ldflags '-s -w' -o .parallel .
./.parallel -demo -open
```

[文档中心](./index.md) · [架构说明](./architecture.md) · [贡献指南](../.github/CONTRIBUTING.md) · [安全策略](../.github/SECURITY.md)

## 开源许可

基于 [MIT License](../LICENSE) 开源发布。
