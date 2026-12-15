<div align="center">

<img src="./web/public/brand.svg" alt="Weave" width="84" />

# Weave

**Weave your work into one clear map.**

A calm, keyboard-first, local-first desktop workspace for mind mapping and task execution.

<p>
  <a href="https://bistutu.github.io/Weave/"><img src="https://img.shields.io/badge/Website-Live_Demo-324e78?style=flat-square" alt="Website & Live Demo" /></a>
  <a href="https://bistutu.github.io/Weave/docs.html"><img src="https://img.shields.io/badge/Docs-Online_Guide-4f4890?style=flat-square" alt="Online Docs" /></a>
  <a href="https://github.com/Bistutu/Weave/releases"><img src="https://img.shields.io/badge/Platforms-macOS_%7C_Windows_%7C_Linux-28685e?style=flat-square" alt="Platforms" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-5c6870?style=flat-square" alt="MIT License" /></a>
</p>

[Website & Interactive Demo](https://bistutu.github.io/Weave/) · [Online Docs](https://bistutu.github.io/Weave/docs.html) · [Download](#installation) · [Shortcuts](./docs/en/shortcuts.md) · [AI Agent / MCP](./docs/en/agent.md) · [简体中文](./docs/README_zh.md)

</div>

---

Weave turns everyday todos, travel plans, and multi-step engineering projects into one clear visual map. Powered by an embedded Go local core, single-file SQLite storage, and a lightweight Vue/TypeScript canvas, it projects one local workspace live across **Task Map**, **Dependency Graph**, **Terminal Leaves**, and **Kanban Board** — with zero accounts, zero telemetry, and smooth **60 FPS** interaction even at **5,000 tasks**.

<div align="center">
  <a href="./site/dist/assets/overview.png">
    <img src="./site/dist/assets/overview.png" alt="Weave Desktop Workspace Overview" width="880" />
  </a>
  <br />
  <sub><em>Four synced views on the left, calm paper canvas at the center — <a href="https://bistutu.github.io/Weave/#preview">try the interactive canvas demo in your browser →</a></em></sub>
</div>

## Product Showcase

<table>
  <tr>
    <td width="50%" align="center">
      <a href="./site/dist/assets/details.png"><img src="./site/dist/assets/details.png" alt="Task Map and Right-Hand Inspector" width="440" /></a><br />
      <strong>Task Map &amp; On-Demand Inspector</strong><br />
      <sub>Nest branches, attach notes &amp; links, inspect history beside the map.</sub>
    </td>
    <td width="50%" align="center">
      <a href="./site/dist/assets/status.png"><img src="./site/dist/assets/status.png" alt="Synced Kanban Status Board" width="440" /></a><br />
      <strong>Synced Status Board</strong><br />
      <sub>Track every item across six calm states — synced in real time.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <a href="./site/dist/assets/settings.png"><img src="./site/dist/assets/settings.png" alt="Two-Column Standalone Settings" width="440" /></a><br />
      <strong>Standalone Dual-Theme Settings</strong><br />
      <sub>Light/Dark/System, 3 motion modes, live EN/中文 switch &amp; backups.</sub>
    </td>
    <td width="50%" align="center">
      <a href="./site/dist/assets/image-review-desktop.png"><img src="./site/dist/assets/image-review-desktop.png" alt="Local Multi-Image Gallery Preview" width="440" /></a><br />
      <strong>Local Image Attachments</strong><br />
      <sub>Up to 8 full-res images per task in SQLite with keyboard gallery preview.</sub>
    </td>
  </tr>
</table>

## Highlights

| Capability | What makes Weave different |
| --- | --- |
| **Four Synced Views** | Switch effortlessly between **Task Map**, **Dependency Graph**, **Terminal Leaves (`L`)**, and **Kanban Board** over one local SQLite workspace — unfinished prerequisites automatically mark downstream items **Blocked**. |
| **Calm Visual Flow** | Paper-clean whitespace, soft six-state cards (`To Do`, `In Progress`, `Waiting`, `In Review`, `Blocked`, `Done`), dual Light/Dark themes, and three motion presets (`Expressive`, `Quiet`, `Reduced`). |
| **Keyboard-First & 60 FPS** | Build hierarchies (`Tab` / `Enter`), reorder (`Alt+Arrows`), inline-edit (`F2`), toggle inspector (`I`), focus branches (`F`), batch-paste up to **200 items**, dismiss active filters in 1 click, and undo edits/deletes/images uniformly (5s undo toast) — staying fluid at **5,000 tasks** inside a `< 65 KiB` startup bundle. |
| **Local-First & Resilient** | Strictly bound to `127.0.0.1` with zero telemetry. Includes `.parallel` SQLite `VACUUM INTO` backups (with original images), JSON export, persistent **Trash**, and per-task **Version History**. |
| **Image Attachments** | Drag, paste screenshots, or upload PNG, JPEG, WebP, and GIF (up to 8 per task, 10 MB / 25 MP each) with local `320 px` thumbnails and keyboard gallery preview. |
| **Opt-in Local MCP Agent** | Scoped per-project local stdio MCP server (**off & read-only by default**, ephemeral `WEAVE_AGENT_TOKEN`) for Codex, Claude Desktop, and Cursor — every Agent write records a restorable history snapshot. |

## Architecture at a Glance

```mermaid
flowchart LR
  UI["Native Desktop Shell<br/>WKWebView · WebView2 · WebKitGTK<br/>(Vue 3 + Canvas 2D)"]
  Core["Embedded Go Core<br/>127.0.0.1 Loopback Only<br/>Per-Launch Session Token"]
  DB[("Local SQLite<br/>workspace.db<br/>Tasks · Images · Trash · History")]
  Backup[".parallel Snapshot<br/>(SQLite VACUUM INTO)<br/>& JSON Export"]
  MCP["Opt-in Local stdio MCP<br/>1 Project · Read-Only Default<br/>Codex / Claude / Cursor"]

  UI <--> Core
  Core <--> DB
  DB --> Backup
  MCP <--> Core
```

## Installation

Download prebuilt packages from **[GitHub Releases](https://github.com/Bistutu/Weave/releases)**:

| Platform | Package | Quick Install |
| --- | --- | --- |
| **macOS 14+ (Universal)** | `weave-*-macos-universal-app.zip` | Unzip and drag `Weave.app` into `/Applications`. |
| **Windows (x64 / ARM64)** | `weave-*-windows-<arch>-preview.zip` | Extract all files keeping `Weave.exe` beside `parallel-core.exe`, then run `Weave.exe` (requires [Edge WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)). |
| **Linux Debian 12+ (x64 / ARM64)** | `weave_*_<arch>.deb` | Run `sudo apt update && sudo apt install ./weave_*.deb` and launch **Weave**. |

See the **[Online Quick Start](https://bistutu.github.io/Weave/docs.html#guide)** or **[User Guide](./docs/en/guide.md)** for local data directories, CLI flags (`-port`, `-demo`, `-empty`, `-db`), and platform troubleshooting.

## Local Development

Requires **Go 1.23+**, a **C compiler**, and **Node.js 22.12+**.

```bash
npm ci
npm run build
go build -trimpath -ldflags '-s -w' -o .parallel .
./.parallel -demo -open
```

Common verification commands:

```bash
npm run test:coverage                  # TypeScript unit tests + coverage
go vet ./... && go test ./...          # Go core & API tests
node tools/build-frontend.mjs --check-startup   # Enforce 65 KiB gzip startup budget
```

## Documentation

- **Online Portal (Interactive Demos & Search)**: [bistutu.github.io/Weave/docs.html](https://bistutu.github.io/Weave/docs.html)
- **User Guides**: [Docs Hub](./docs/index.md) · [User Guide](./docs/en/guide.md) · [Keyboard Shortcuts](./docs/en/shortcuts.md) · [AI Agents & MCP](./docs/en/agent.md) · [Backup, Privacy & FAQ](./docs/en/faq.md)
- **Engineering & Ops**: [Architecture](./docs/architecture.md) · [Design System](./docs/DESIGN.md) · [Release & CI/CD](./docs/release-cicd.md) · [Contributing](./.github/CONTRIBUTING.md) · [Security](./.github/SECURITY.md)

## License

Released under the [MIT License](./LICENSE).
