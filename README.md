<div align="center">

<img src="./web/public/brand.svg" alt="Weave" width="88" />

# Weave

**Weave your work into one clear map.**

A calm, keyboard-first, local-first desktop workspace for mind mapping, dependency tracking, and task execution.

[Features](#features) · [Installation](#installation) · [Agent / MCP](./docs/agent.md) · [Development](#local-development) · [简体中文](./README_zh.md) · [MIT](./LICENSE)

</div>

Weave turns personal plans, travel itineraries, study notes, and multi-step engineering milestones into one clear, navigable visual map. Built on an embedded Go server and local SQLite storage with a fast Vue/TypeScript interface, Weave projects a single source of truth across a Task Mind Map, Dependency Graph, Terminal Leaves view, and Kanban Status Board — with zero accounts, zero telemetry, and 60 FPS canvas performance even on 5,000-task workspaces.

<table align="center">
  <tr>
    <td colspan="3" align="center">
      <a href="./site/dist/assets/outline.png"><img src="./site/dist/assets/outline.png" alt="Weave Task Mind Map" width="760" /></a>
    </td>
  </tr>
  <tr>
    <td align="center" width="33%">
      <a href="./site/dist/assets/overview.png"><img src="./site/dist/assets/overview.png" alt="Dependency Graph and Overview" width="245" /></a><br />
      <sub>Dependency Graph &amp; Overview</sub>
    </td>
    <td align="center" width="33%">
      <a href="./site/dist/assets/status.png"><img src="./site/dist/assets/status.png" alt="Kanban Status Board" width="245" /></a><br />
      <sub>Kanban Status Board</sub>
    </td>
    <td align="center" width="33%">
      <a href="./site/dist/assets/details.png"><img src="./site/dist/assets/details.png" alt="Task Inspector and Notes" width="245" /></a><br />
      <sub>Task Inspector &amp; Attachments</sub>
    </td>
  </tr>
</table>

## Features

| Feature | Description |
| --- | --- |
| Four synchronized views | Switch seamlessly between **Task Map** (mind map), **Dependency Graph** (upstream/downstream links), **Terminal Leaves** (`L`), and **Kanban Status Board** — all backed by one SQLite workspace with independent scroll/zoom memory and branch focusing (`F`). |
| Keyboard-first Typora UX | Paper-calm light theme and low-glare graphite dark theme, inline canvas editing (`F2` / double-click), rapid sibling/child creation (`Enter` / `Tab`), multi-line batch paste, multi-branch selection & drag-and-drop, and multi-window draft recovery. |
| Full English & Chinese UI | Switch live between **English** and **简体中文** in Settings without reloading; non-default locale catalogs are lazy-loaded to preserve `< 65 KiB` gzip cold startup JS. |
| Local-first storage & recovery | Embedded Go backend + transactional SQLite on loopback only; full `.parallel` workspace backup & copy import, JSON export, persistent Trash, and per-task Version History restore. |
| Rich image attachments | Drag-and-drop, paste screenshots, or upload PNG, JPEG, WebP, and GIF images (up to 8 per task, 10 MB / 25 MP each) with keyboard-navigable gallery preview and session undo/redo. |
| Opt-in MCP server for AI agents | Scoped per-project local stdio MCP integration (read-only by default, opt-in write access) for Codex, Claude, and compatible MCP clients, with full version history for safe rollback. |
| Cross-platform native desktop | Native wrappers for **macOS** (AppKit universal binary), **Windows** (WebView2 x64/ARM64), and **Linux / Debian** (GTK 3 / WebKitGTK 4.1 x64/ARM64), tuned for 60 FPS on 5,000 tasks. |

## Installation

Download prebuilt desktop packages from [GitHub Releases](https://github.com/Bistutu/weave/releases):

- **macOS (14+ Universal — Apple Silicon & Intel)**: Unzip the macOS universal archive, drag `Weave.app` into `Applications`, and launch. A first run opens an editable sample workspace. Closing the window or pressing `⌘Q` stops the local service cleanly. Data is stored in `~/Library/Application Support/Parallel/` (`workspace.db` and `demo-v2.db`, loopback ports `47633` / `47634`).
- **Windows (x64 & ARM64)**: Check your system architecture under **Settings → System → About**, unzip the matching portable archive keeping `Weave.exe` and `parallel-core.exe` in the same folder, and run `Weave.exe`. Data is stored in `%APPDATA%\Parallel\`. Requires [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).
- **Linux / Debian 12 (x64 & ARM64)**: Download the `.deb` package for your architecture, install it with `sudo apt install ./weave_*.deb`, and launch **Weave** from your application menu.

Prefer building directly from source? See [Local Development](#local-development).

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `⌘N` / `Ctrl+N` | Create a new task (defaults to Inbox, active project, or focused branch) |
| `Enter` / `Shift+Enter` | Add sibling task below / above |
| `Tab` / `Shift+Tab` | Add child task / outdent one level |
| `F2` or double-click | Edit task title inline on the canvas |
| `⌘Enter` / `Ctrl+Enter` | Submit task form (`Enter` inserts a newline when batch-creating) |
| `D` | Mark selected task done or reopen |
| `↑` `↓` / `←` `→` | Navigate siblings (`↑` `↓`), parent (`←`), and children (`→`) |
| `Option / Alt + Arrows` | Reorder siblings (`↑` `↓`) or outdent / indent (`←` `→`) |
| `Space` | Expand or collapse branch |
| `F` / `L` / `M` | Focus current branch / Toggle Terminal Leaves view / Toggle Minimap |
| `⌘C` / `⌘V` (`Ctrl+C` / `Ctrl+V`) | Copy branch as Markdown / Paste task list into selection |
| `⌘Z` / `⇧⌘Z` (`Ctrl+Z` / `Ctrl+Y`) | Undo / Redo across creation, moves, edits, deletes, and images |
| `⌘F` or `⌘K` (`Ctrl+F` / `Ctrl+K`) | Search workspace while preserving matching ancestor paths |
| `⌘,` / `Ctrl+,` · `?` | Open Settings · Open keyboard shortcut guide |
| `Esc` | Dismiss overlay, cancel edit, or exit focused branch |

## Connect AI Agents (MCP)

Weave includes an optional, local-only stdio MCP server so AI coding and planning agents can read your project structure or propose structured task trees under strict boundaries:

1. Open **Settings → Agent**, pick a single project, and enable MCP (**read-only** by default; toggle **Allow creating and editing** only when you want the agent to write).
2. Copy the generated configuration (TOML for Codex or `mcpServers` JSON for other MCP clients) into your local client.
3. Copy the onboarding prompt and send it alongside your task request. Every agent edit records a snapshot in the task's **History** for one-click inspection or rollback.

See the [Agent & MCP Guide](./docs/agent.md) for available tools (`parallel_list_projects`, `parallel_list_tasks`, `parallel_get_task`, `parallel_create_plan`, `parallel_update_task`), payload examples, and the bundled [Weave Planning Skill](./.agents/skills/parallel-planning/SKILL.md).

## Local Development

### Prerequisites

- **Go 1.23+** (Go 1.26+ / 1.27 recommended for desktop launchers and cross-compilation)
- A **C compiler** (required by CGO SQLite)
- **Node.js 22.12+** (or 24+; use native arm64 Node on Apple Silicon)

### Build and Run Locally

```bash
npm ci
npm run build
go build -trimpath -ldflags '-s -w' -o .parallel .
./.parallel -demo -open
```

Omit `-demo` to open your main workspace. Pass `-empty` to start with a blank database, `-db <path>` to target a custom SQLite file, or `-port 0` to bind an ephemeral loopback port.

### Tests and Checks

```bash
npm run test:unit                                # TypeScript unit tests
npm run test:coverage                            # TypeScript unit line coverage
node tools/build-frontend.mjs --check-startup    # Verify < 65 KiB gzip startup JS budget
go test -race ./...                              # Go unit, SQLite, API, and race tests
npm run test:e2e                                 # Playwright end-to-end suite
```

### Desktop Packaging (macOS)

Packaging the macOS universal app bundle requires Xcode, Python 3, and `rsvg-convert`:

```bash
# Production & demo macOS universal apps
python3 tools/package-macos-apps.py --build /path/to/output-dir

# Isolated Weave Preview.app (separate data directory and loopback port 47635)
python3 tools/package-macos-apps.py --build --preview /path/to/preview-output-dir
```

Further documentation: [Product Specification](./PRODUCT.md) · [Architecture](./docs/architecture.md) · [UI Style Guide](./docs/ui-style.md) · [UI Kit](./ui-kit/index.html) · [Desktop QA](./docs/desktop-qa.md)

## Contributing

Bug reports, feature proposals, translations, and pull requests are welcome via [GitHub Issues](https://github.com/Bistutu/weave/issues). Please read [CONTRIBUTING.md](./CONTRIBUTING.md) and our [Code of Conduct](./CODE_OF_CONDUCT.md) before opening a pull request.

## Privacy & Security

- **100% local-first**: Tasks, notes, version history, trash, and image attachments remain on your device inside a single SQLite database.
- **Zero telemetry**: Weave requires no accounts, makes no outbound analytics or cloud sync calls, and never transmits workspace content to external servers.
- **Loopback-only backend**: The embedded Go server binds strictly to `127.0.0.1` with per-session tokens. Optional MCP Agent access is disabled by default, scoped to one project at a time, and invalidated immediately when turned off or when Weave exits.

To report a security vulnerability privately, please use [GitHub Security Advisories](https://github.com/Bistutu/weave/security/advisories/new) and follow [SECURITY.md](./SECURITY.md).

## License

Weave is open-source software licensed under the [MIT License](./LICENSE).
