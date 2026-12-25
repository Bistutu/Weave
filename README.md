<div align="center">

<img src="./web/public/brand.svg" alt="Weave" width="84" />

# Weave

**Weave your work into one clear map.**

A calm, keyboard-first, local-first visual task workspace and AI Agent review cockpit.

<p>
  <a href="https://bistutu.github.io/Weave/"><img src="https://img.shields.io/badge/Website-Live_Demo-324e78?style=flat-square" alt="Website & Live Demo" /></a>
  <a href="https://bistutu.github.io/Weave/docs.html"><img src="https://img.shields.io/badge/Docs-Online_Guide-4f4890?style=flat-square" alt="Online Docs" /></a>
  <a href="https://github.com/Bistutu/Weave/releases"><img src="https://img.shields.io/badge/Platforms-macOS_%7C_Windows_%7C_Linux-28685e?style=flat-square" alt="Platforms" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-5c6870?style=flat-square" alt="MIT License" /></a>
</p>

[Website & Interactive Demo](https://bistutu.github.io/Weave/) · [Online Docs](https://bistutu.github.io/Weave/docs.html) · [Download](#installation) · [Shortcuts](./docs/en/shortcuts.md) · [AI Agents & MCP](./docs/en/agent.md) · [简体中文](./docs/README_zh.md)

</div>

---

Weave turns everyday todos, travel plans, and multi-step engineering projects into one clear visual map. Powered by an embedded Go local core, WAL single-file SQLite storage, and a lightweight Vue/TypeScript hybrid DOM + Canvas 2D renderer, it projects one local workspace live across **5 synced views** — **Task Map**, **Outline View**, **Kanban Board**, **Timeline**, and **Today Focus** (with integrated **Weekly Review**) — with zero accounts, zero telemetry, optional serverless E2EE sync, an opt-in **Weave Agent Standard v1.0.0 HITL Review Cockpit**, and locked **60 FPS** even at **5,000 tasks** and **25% overview zoom**.

<div align="center">
  <a href="./site/dist/assets/overview.png">
    <img src="./site/dist/assets/overview.png" alt="Weave Desktop Workspace Overview" width="880" />
  </a>
  <br />
  <sub><em>Five synced views on the left, calm paper canvas at the center — <a href="https://bistutu.github.io/Weave/#preview">try the interactive canvas demo in your browser →</a></em></sub>
</div>

## Product Showcase

<table>
  <tr>
    <td width="50%" align="center">
      <a href="./site/dist/assets/details.png"><img src="./site/dist/assets/details.png" alt="Task Map and Right-Hand Inspector" width="440" /></a><br />
      <strong>Task Map &amp; Markdown Inspector</strong><br />
      <sub>Flextree compact layouts, parent progress rollups, Markdown notes with checklists, dates, tags &amp; multi-links.</sub>
    </td>
    <td width="50%" align="center">
      <a href="./site/dist/assets/status.png"><img src="./site/dist/assets/status.png" alt="Synced Kanban Status Board" width="440" /></a><br />
      <strong>Synced Kanban &amp; Daily Rhythm</strong><br />
      <sub>Six calm states, hideable columns, in-column drag reorder, Today Focus &amp; Weekly Review.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <a href="./site/dist/assets/settings.png"><img src="./site/dist/assets/settings.png" alt="Two-Column Standalone Settings" width="440" /></a><br />
      <strong>Settings, Sync &amp; Agent Cockpit</strong><br />
      <sub>Dual themes, 3 motion modes, live EN/中文 switch, BYO local-first sync &amp; persistent 0600 MCP auth.</sub>
    </td>
    <td width="50%" align="center">
      <a href="./site/dist/assets/image-review-desktop.png"><img src="./site/dist/assets/image-review-desktop.png" alt="Local Multi-Image Gallery Preview" width="440" /></a><br />
      <strong>Local Images &amp; Open Formats</strong><br />
      <sub>Full-res images in SQLite plus Markdown, XMind, OPML, Mermaid, SVG/PNG &amp; static HTML roadmap export.</sub>
    </td>
  </tr>
</table>

## Highlights

| Capability | What makes Weave different |
| --- | --- |
| **5 Synced Views & Multi-Layouts** | Switch seamlessly across **Task Map** (Flextree compact centered / top-aligned, plus lazy-loaded **Two-Sided** & **Org-Chart** layouts), **Outline View**, **Kanban Board** (hide empty columns & within-column drag reorder), **Timeline**, and **Today Focus** (with integrated **Weekly Review** & Saved Views), while tracking prerequisite dependencies & blocked status directly in the Inspector. |
| **Calm Visual Flow & Hybrid LOD** | Paper-clean whitespace, decluttered default `To Do` cards, parent `done/total` progress rollups, dual Light/Dark themes, and **Hybrid `< 0.55` Canvas 2D LOD** that unlocks **25% overview zoom** at **60 FPS** for **5,000 tasks** inside a `< 65 KiB` gzip startup bundle. |
| **Keyboard Velocity, Search & Notes** | **`⌘K` Command Palette**, **`⌘F` CJK Hybrid FTS5 Full-Text Search** (including notes), **Markdown notes** with interactive `- [ ]` checklists, dates (`due` / `defer` / recurrence), tags, multi-links, marquee multi-select, branch clone (`⌘D`), **Quick Capture (`⇧⌘N`)**, and `weave://` deep links. |
| **Agent Standard v1.0.0 & HITL Review Cockpit** | Opt-in local stdio MCP with persistent **`0600` local auth** (never stored in `workspace.db`), cross-platform **`runtime.json` port discovery**, **15 `core` `weave_*` tools** (`weave_ready_leaves`, TTL-leased `weave_claim_task` / `weave_release_lease` with `sessionId` ownership checks, `weave_submit_for_review`, `weave_report_discovered_task`, `weave_list_runs`, `weave_get_backlinks`, `weave_log_focus`, `weave_get_capabilities`, `weave_batch_mutate`) + 2 `media` tools + 5 legacy aliases, **6 MCP Resources**, **4 Prompts**, structured `APIError`, **6 client CLIs**, `task_runs` one-click **Approve / Reject** unlocking downstream tasks, and a **4096-step SSE ring buffer**. |
| **Open Formats & Project Templates** | Zero-frontend-cost Go stdlib bidirectional import/export for **Markdown**, **XMind (`.xmind`)**, **OPML**, and **Mermaid**; high-DPI **SVG / PNG** and self-contained **static HTML roadmap** export; plus built-in templates (**Release Checklist**, **AI Agent Feature Spec**, **Trip Plan**). |
| **Serverless Local-First Sync & Backups** | Strictly `127.0.0.1` with zero telemetry and WAL dual SQLite pools. Sync safely across devices via **Base-62 Fractional Indexing + Op-Log + 20-peer Vector Clock** over **LocalDir** (iCloud / Syncthing / Dropbox), **WebDAV**, **S3** (optional **AES-256-GCM E2EE**), or **Git-friendly JSONL** — never syncing live `.db` files directly. Includes `.parallel` `VACUUM INTO` backups, automatic snapshots, persistent **Trash**, and **Version History**. |

## Architecture at a Glance

```mermaid
flowchart LR
  UI["Native Desktop Shell<br/>WKWebView · WebView2 · WebKitGTK<br/>Quick Capture (⇧⌘N) · weave:// Deep Links"]
  Web["Vue 3 + Hybrid DOM / Canvas 2D LOD<br/>5 Synced Views · <65 KiB Startup · 60 FPS"]
  Core["Embedded Go Core (127.0.0.1)<br/>4096-Step SSE Ring · FTS5 CJK Search<br/>Open Formats · Op-Log Sync Engine"]
  DB[("Local SQLite (WAL Dual Pool)<br/>workspace.db · tasks_fts · task_runs<br/>op_log · Images · Trash · History")]
  Sync["Serverless BYO Sync & Exports<br/>LocalDir · WebDAV · S3 (AES-256-GCM)<br/>Git JSONL · .parallel · SVG/PNG/HTML"]
  MCP["Opt-in Local MCP (Standard v1.0.0)<br/>0600 Auth & runtime.json Discovery<br/>15 Core weave_* · 6 Resources · 4 Prompts"]

  UI <--> Web
  Web <--> Core
  Core <--> DB
  Core <--> Sync
  MCP <--> Core
```

## Installation

Download prebuilt packages from **[GitHub Releases](https://github.com/Bistutu/Weave/releases)**:

| Platform | Package | Quick Install |
| --- | --- | --- |
| **macOS 14+ (Universal)** | `weave-*-macos-universal-app.zip` | Unzip and drag `Weave.app` into `/Applications`. |
| **Windows (x64 / ARM64)** | `weave-*-windows-<arch>-preview.zip` | Extract all files keeping `Weave.exe` beside `parallel-core.exe`, then run `Weave.exe` (requires [Edge WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)). |
| **Linux Debian 12+ (x64 / ARM64)** | `weave_*_<arch>.deb` | Run `sudo apt update && sudo apt install ./weave_*.deb` and launch **Weave**. |

See the **[Online Quick Start](https://bistutu.github.io/Weave/docs.html#guide)** or **[User Guide](./docs/en/guide.md)** for local data directories, CLI flags (`-port`, `-demo`, `-empty`, `-db`), `weave://` deep links, and platform troubleshooting.

## Local Development

Requires **Go 1.23+**, a **C compiler**, and **Node.js 22.12+**.

```bash
npm ci
npm run build
go build -tags sqlite_fts5 -trimpath -ldflags '-s -w' -o .parallel .
./.parallel -demo -open
```

Common verification commands:

```bash
npm run test:coverage                           # TypeScript unit tests + coverage
go vet -tags sqlite_fts5 ./... && go test -tags sqlite_fts5 ./...   # Go core, FTS5, Agent MCP & sync tests
node tools/build-frontend.mjs --check-startup   # Enforce 65 KiB gzip startup & 6 KiB form budgets
python3 tools/verify-local.py                   # Full cross-platform local verification & MCP simulation
```

## Documentation

- **Online Portal (Interactive Demos & Search)**: [bistutu.github.io/Weave/docs.html](https://bistutu.github.io/Weave/docs.html)
- **User Guides**: [Docs Hub](./docs/index.md) · [User Guide](./docs/en/guide.md) · [Keyboard Shortcuts](./docs/en/shortcuts.md) · [AI Agents & Agent Standard v1.0.0](./docs/en/agent.md) · [Sync, Backup, Privacy & FAQ](./docs/en/faq.md)
- **Engineering & Ops**: [Architecture](./docs/architecture.md) · [Product Spec](./docs/PRODUCT.md) · [Design System](./docs/DESIGN.md) · [Release & CI/CD](./docs/release-cicd.md) · [Contributing](./.github/CONTRIBUTING.md) · [Security](./.github/SECURITY.md)

## License

Released under the [MIT License](./LICENSE).
