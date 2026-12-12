<div align="center">

<img src="./web/public/brand.svg" alt="Weave" width="80" />

# Weave

**Weave your work into one clear map.**

A calm, keyboard-first, local-first desktop workspace for mind mapping and task execution.

[Website](https://bistutu.github.io/weave/) · [Docs](https://bistutu.github.io/weave/docs.html) · [Download](#installation) · [Agent / MCP](./docs/en/agent.md) · [简体中文](./docs/README_zh.md) · [MIT](./LICENSE)

</div>

Weave turns everyday todos, travel plans, and multi-step projects into one clear visual map. Built with an embedded Go server, local SQLite storage, and a lightweight Vue/TypeScript interface, it projects a single local workspace across mind map, dependency graph, terminal leaves, and Kanban board — with zero accounts, zero telemetry, and smooth 60 FPS performance even on 5,000 tasks.

<table align="center"><tr><td>
<a href="./site/dist/assets/outline.png"><img src="./site/dist/assets/outline.png" alt="Weave Task Mind Map" width="640" /></a>
</td></tr></table>

## Features

| Feature | Description |
| --- | --- |
| Synchronized views | Switch effortlessly between **Task Map**, **Dependency Graph**, **Terminal Leaves**, and **Kanban Board** over one local SQLite workspace. |
| Keyboard UX & bilingual UI | Typora-calm light/dark themes, inline canvas editing, batch paste, drag-and-drop, and live **English / 简体中文** switching. |
| Local-first SQLite & recovery | Loopback-only storage with zero telemetry, `.parallel` backups, JSON export, persistent Trash, and per-task Version History. |
| Image attachments | Drag, paste, or upload PNG, JPEG, WebP, and GIF images (up to 8 per task, 10 MB / 25 MP) with gallery preview and undo. |
| Opt-in MCP agent | Scoped per-project local stdio MCP server (read-only by default, opt-in writes) for Codex, Claude, and other MCP clients. |

See the [User Guide](./docs/en/guide.md) and [FAQ](./docs/en/faq.md) for shortcuts, backup workflows, and troubleshooting.

## Installation

Download prebuilt packages from [GitHub Releases](https://github.com/Bistutu/weave/releases):

- **macOS (14+ Universal)**: Unzip and drag `Weave.app` to `Applications`.
- **Windows (x64 / ARM64)**: Unzip the portable archive keeping `Weave.exe` and `parallel-core.exe` together, then run `Weave.exe` (requires [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)).
- **Linux / Debian 12 (x64 / ARM64)**: Install the `.deb` package via `sudo apt install ./weave_*.deb`.

## Local development

Requires Go 1.23+, a C compiler, and Node.js 22.12+.

```bash
npm ci
npm run build
go build -trimpath -ldflags '-s -w' -o .parallel .
./.parallel -demo -open
```

[Docs Hub](./docs/index.md) · [Architecture](./docs/architecture.md) · [Contributing](./.github/CONTRIBUTING.md) · [Security](./.github/SECURITY.md)

## License

Released under the [MIT License](./LICENSE).
