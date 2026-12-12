<div align="center">

<img src="./web/public/brand.svg" alt="Weave" width="88" />

# Weave

**把手头的事连成一张图。**

一款克制、键盘优先、本地优先的桌面任务导图与执行工作台。

[主要功能](#主要功能) · [安装使用](#安装使用) · [接入 Agent / MCP](./docs/agent.md) · [本地开发](#本地开发) · [English](./README.md) · [MIT](./LICENSE)

</div>

Weave 用导图整理手头的事——无论是随手记一条待办，还是把旅行、搬家、学习计划与软件研发里程碑拆成清晰分支，都能在同一张画布上理顺结构与先后顺序。应用由内嵌 Go 本地服务、SQLite 事务数据库与轻量 Vue/TypeScript 界面驱动，同一份本地数据同步呈现为任务导图、依赖图、末端任务与状态看板，无需账号、零遥测，5,000 项任务下仍保持 60 FPS 流畅交互。

<table align="center">
  <tr>
    <td colspan="3" align="center">
      <a href="./site/dist/assets/outline.png"><img src="./site/dist/assets/outline.png" alt="Weave 任务导图" width="760" /></a>
    </td>
  </tr>
  <tr>
    <td align="center" width="33%">
      <a href="./site/dist/assets/overview.png"><img src="./site/dist/assets/overview.png" alt="依赖图与全局总览" width="245" /></a><br />
      <sub>依赖图与全局总览</sub>
    </td>
    <td align="center" width="33%">
      <a href="./site/dist/assets/status.png"><img src="./site/dist/assets/status.png" alt="状态看板" width="245" /></a><br />
      <sub>状态看板</sub>
    </td>
    <td align="center" width="33%">
      <a href="./site/dist/assets/details.png"><img src="./site/dist/assets/details.png" alt="任务详情与附件" width="245" /></a><br />
      <sub>任务详情与图片附件</sub>
    </td>
  </tr>
</table>

## 主要功能

| 功能 | 说明 |
| --- | --- |
| 四视图实时同步 | **任务导图**、**依赖图**（前置/后续关系）、**末端任务**（`L`）与**状态看板**共享同一份 SQLite 工作区数据，各自记住滚动位置与缩放比例，支持随时聚焦单条分支（`F`）。 |
| Typora 风格与键盘优先 | 纸面感亮色与低眩光石墨暗色双主题；支持画布就地编辑（`F2` / 双击）、快速新增同级与子级（`Enter` / `Tab`）、多行粘贴批量建卡、多选分支拖拽以及跨窗口草稿恢复。 |
| 完整中英文双语界面 | 在设置中即时切换 **简体中文** 与 **English**，无需重载页面；非默认语言包按需懒加载，保持冷启动核心 JS `< 65 KiB` gzip。 |
| 本地优先与可靠恢复 | 内嵌 Go 服务与 SQLite 事务仅监听回环地址；支持完整 `.parallel` 工作区备份与副本导入、JSON 导出、持久化回收站以及任务历史版本回溯。 |
| 图片附件与画廊预览 | 支持拖拽、粘贴截图或选择上传 PNG、JPEG、WebP 与 GIF（每项任务最多 8 张，单张最大 10 MB / 2,500 万像素），内置键盘翻阅预览与会话级撤销/重做。 |
| 可选本机 MCP 接入 AI Agent | 按单个项目粒度授权本地 stdio MCP（默认只读，按需开启写入），适配 Codex、Claude 等客户端，所有修改均留存任务历史版本以便一键恢复。 |
| 跨平台原生桌面端 | 原生封装 **macOS**（AppKit 通用二进制）、**Windows**（WebView2 x64/ARM64）与 **Linux / Debian**（GTK 3 / WebKitGTK 4.1 x64/ARM64），5,000 任务下维持 60 FPS。 |

## 安装使用

从 [GitHub Releases](https://github.com/Bistutu/weave/releases) 下载对应平台的预构建安装包：

- **macOS（macOS 14+ 通用版，含 Apple Silicon 与 Intel）**：解压后将 `Weave.app` 拖入「应用程序」并打开。首次启动会打开可编辑的范例工作区；关闭窗口或按 `⌘Q` 会一并停止本地服务。数据保存在 `~/Library/Application Support/Parallel/`（正式库 `workspace.db`，演示库 `demo-v2.db`，回环端口 `47633` / `47634`）。
- **Windows（x64 / ARM64）**：在「设置 → 系统 → 关于」查看系统架构，解压对应绿色包（保持 `Weave.exe` 与 `parallel-core.exe` 在同一目录）后运行 `Weave.exe`。数据位于 `%APPDATA%\Parallel\`。如缺少运行库，请安装 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。
- **Linux / Debian 12（x64 / ARM64）**：下载对应架构的 `.deb` 安装包，执行 `sudo apt install ./weave_*.deb` 安装后即可从应用菜单启动 **Weave**。

如需从源码自行构建，请查看[本地开发](#本地开发)。

## 常用快捷键

| 快捷键 | 说明 |
| --- | --- |
| `⌘N` / `Ctrl+N` | 快速新建任务（默认归入收集箱、当前项目或聚焦分支） |
| `Enter` / `Shift+Enter` | 在下方 / 上方添加同级主题 |
| `Tab` / `Shift+Tab` | 添加子主题 / 提升一级 |
| `F2` 或双击卡片 | 在画布上就地编辑标题 |
| `⌘Enter` / `Ctrl+Enter` | 提交任务表单（批量新建时单按回车换行） |
| `D` | 标记完成或重新打开任务 |
| `↑` `↓` / `←` `→` | 上下选择同级、左选父级、右选子级 |
| `Option / Alt + 方向键` | 调整同级顺序（`↑` `↓`）或提升 / 缩进层级（`←` `→`） |
| `空格` | 展开或折叠分支 |
| `F` / `L` / `M` | 聚焦当前分支 / 切换末端任务视图 / 打开小地图 |
| `⌘C` / `⌘V` (`Ctrl+C` / `Ctrl+V`) | 将分支复制为 Markdown / 将清单粘贴到当前选中位置 |
| `⌘Z` / `⇧⌘Z` (`Ctrl+Z` / `Ctrl+Y`) | 撤销 / 重做新建、移动、编辑、删除及图片操作 |
| `⌘F` 或 `⌘K` (`Ctrl+F` / `Ctrl+K`) | 搜索工作区（自动保留命中卡片的上级路径） |
| `⌘,` / `Ctrl+,` · `?` | 打开设置 · 打开快捷键速查 |
| `Esc` | 关闭浮层、取消编辑或退出分支聚焦 |

## 接入 AI Agent（MCP）

Weave 内置可选的本机 stdio MCP 服务，让 AI Agent 在严格权限边界内读取项目结构或协助生成任务计划：

1. 在 **设置 → Agent** 中选择单个项目并开启 MCP（默认**只读**；仅在需要写入时开启「允许创建和修改」）。
2. 复制生成的本机配置（Codex 使用 TOML，其他客户端可使用 `mcpServers` JSON）添加到你的客户端。
3. 点击复制接入提示词，连同需求发送给 Agent。Agent 的每次修改都会写入任务**历史**，随时可对比或回滚。

详细工具说明（`parallel_list_projects`、`parallel_list_tasks`、`parallel_get_task`、`parallel_create_plan`、`parallel_update_task`）、请求示例与配套技能，见 [Agent 接入指南](./docs/agent.md) 及内置的 [Weave 计划 Skill](./.agents/skills/parallel-planning/SKILL.md)。

## 本地开发

### 环境要求

- **Go 1.23+**（桌面端启动器与跨平台打包建议使用 Go 1.26+ / 1.27）
- **C 编译器**（用于编译 CGO SQLite）
- **Node.js 22.12+**（或 24+；Apple Silicon 请使用原生 arm64 Node）

### 本地构建与启动

```bash
npm ci
npm run build
go build -trimpath -ldflags '-s -w' -o .parallel .
./.parallel -demo -open
```

正式使用请省略 `-demo`；使用 `-empty` 初始化空白工作区，`-db <路径>` 指定数据库文件，`-port 0` 分配临时回环端口。

### 测试与校验

```bash
npm run test:unit                                # TypeScript 单元测试
npm run test:coverage                            # TypeScript 单测行覆盖率
node tools/build-frontend.mjs --check-startup    # 检查冷启动 JS < 65 KiB gzip 预算
go test -race ./...                              # Go 单元、SQLite、接口与竞态检查
npm run test:e2e                                 # Playwright 端到端回归测试
```

### 桌面端打包（macOS）

在 macOS 上打包通用版应用需要 Xcode、Python 3 与 `rsvg-convert`：

```bash
# 打包正式版与演示版 macOS 通用安装包
python3 tools/package-macos-apps.py --build /path/to/output-dir

# 打包独立的 Weave Preview.app（隔离数据目录与回环端口 47635）
python3 tools/package-macos-apps.py --build --preview /path/to/preview-output-dir
```

更多文档：[产品规格](./PRODUCT.md) · [架构说明](./docs/architecture.md) · [界面规范](./docs/ui-style.md) · [组件样例](./ui-kit/index.html) · [桌面验收说明](./docs/desktop-qa.md)

## 参与贡献

欢迎通过 [GitHub Issues](https://github.com/Bistutu/weave/issues) 提交缺陷报告与功能建议，或直接发起 Pull Request 改进代码、文档与翻译。提交前请先阅读[贡献指南](./CONTRIBUTING.md)与[行为准则](./CODE_OF_CONDUCT.md)。

## 隐私与安全

- **100% 本地优先**：所有任务、备注、版本历史、回收站与图片附件均保存在你的本机 SQLite 数据库中。
- **零遥测**：无需注册账号，不收集使用统计，核心应用不发起任何外部网络请求。
- **仅监听回环地址**：内嵌 Go 后端严格绑定 `127.0.0.1` 并采用会话凭证鉴权；MCP Agent 接入默认关闭、限定单项目范围，关闭开关或退出应用时凭证立即失效。

如发现安全漏洞，请勿公开披露，请通过 [GitHub Security Advisories](https://github.com/Bistutu/weave/security/advisories/new) 私密报告，详见[安全策略](./SECURITY.md)。

## 开源许可

Weave 基于 [MIT License](./LICENSE) 开源发布。
