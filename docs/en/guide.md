# User Guide

[Docs Hub](../index.md) · [Interactive Online Docs](https://bistutu.github.io/Weave/docs.html) · [Keyboard Shortcuts](./shortcuts.md) · [简体中文](../zh/guide.md)

## 5-Minute Quick Start

Download prebuilt packages from [GitHub Releases](https://github.com/Bistutu/Weave/releases) — no account required:

- **macOS (14+ Universal)**: Unzip and drag `Weave.app` into `/Applications`. Closing the window or pressing <kbd>⌘</kbd>+<kbd>Q</kbd> shuts down the local core cleanly.
- **Windows (x64 / ARM64)**: Verify your architecture in **Settings → System → About**, extract keeping `Weave.exe` beside `parallel-core.exe`, and run `Weave.exe` (requires [Edge WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)).
- **Linux / Debian 12 (x64 / ARM64)**: Run `sudo apt update && sudo apt install ./weave_*.deb` and launch **Weave** from your application menu.

First launch opens an editable sample workspace. Press <kbd>⌘</kbd>+<kbd>,</kbd> / <kbd>Ctrl</kbd>+<kbd>,</kbd> to open **Settings** — switch **English / 简体中文** live, choose **System / Light / Dark** theme, tune canvas background & font size (`13–18 px`), or switch motion presets (`Expressive`, `Quiet`, `Reduced`).

<div align="center">
  <img src="../../site/dist/assets/overview.png" alt="Weave Desktop Workspace Overview" width="760" />
</div>

### Profiles & Local Data Paths

| Profile | Database | Desktop Port | macOS / Windows / Linux Path |
| --- | --- | --- | --- |
| **Weave** | `workspace.db` | `47633` | `~/Library/Application Support/Parallel/` · `%APPDATA%\Parallel\` · `~/.config/Parallel/` |
| **Weave Demo** | `demo-v2.db` | `47634` | Same directory (`demo-v2.db`) |
| **Weave Preview** | `workspace.db` | `47635` | Isolated `Weave Preview/` directory |

> Direct CLI runs default to `127.0.0.1:47631`. Flags: `-port 0` (auto free port), `-demo` (sample workspace), `-empty` (blank workspace), `-db <path>` (custom file).

---

## Core Concepts & Four Synced Views

Every task lives in one local SQLite workspace and stays in sync across four live views:

- **Left Sidebar**: Houses **Task Map**, **Terminal Leaves (<kbd>L</kbd>)**, **Kanban Board**, and your projects (with hover `⋯` actions), plus footer **Settings (<kbd>⌘</kbd>+<kbd>,</kbd>)** and **Shortcuts (<kbd>?</kbd>)** triggers.
- **Task Map**: Spatial mind map with progress counters, blue leaf cues, status/priority/emoji marks (clicking an emoji chip safely opens the marker popover), and visible `⋯` + inspect buttons on hover/selected cards.
- **Dependency Graph**: Right-click or press <kbd>⇧</kbd>+<kbd>F10</kbd> to trace upstream prerequisites and downstream follow-ups; unfinished prerequisites automatically mark tasks **Blocked**.
- **Terminal Leaves (<kbd>L</kbd>)**: Jump from the sidebar or press <kbd>L</kbd> to flatten actionable leaf nodes in the current scope onto one focused grid; press <kbd>L</kbd> or <kbd>Esc</kbd> to return.
- **Kanban Board**: Manage work across `To Do`, `In Progress`, `Waiting`, `In Review`, `Blocked`, and `Done` with drag-and-drop, empty-column cues, and <kbd>D</kbd> (done) / <kbd>Delete</kbd> (remove) shortcuts on focused cards.

<div align="center">
  <img src="../../site/dist/assets/status.png" alt="Weave Synced Kanban Status Board" width="760" />
</div>

---

## Canvas Flow & Fast Editing

- **Drag Drop-Zones**: Drop onto a card’s **center** to nest as a child, or onto its **top/bottom edge** to insert as a sibling; hovering a folded branch auto-expands it, dragging near edges auto-scrolls, and <kbd>Esc</kbd> cancels.
- **Focus Branch (<kbd>F</kbd>)**: Isolate one branch so search and filters stay scoped inside it while completed items fold into a tidy summary pill.
- **Global Search & Active Filter Chips (<kbd>⌘</kbd>+<kbd>K</kbd> / <kbd>Ctrl</kbd>+<kbd>K</kbd>)**: Live match counters in the top search bar, `Waiting` status filtering, and 1-click dismissible active-filter chips.
- **Persistent Zoom & Minimap HUD**: Quiet bottom-right HUD (`[−] [100% ▾] [+] | [Minimap]`) paired with <kbd>⌘</kbd>+<kbd>+</kbd>/<kbd>-</kbd>, <kbd>⌘</kbd>+<kbd>0</kbd> (fit), <kbd>⌘</kbd>+<kbd>1</kbd> (100%), scroll/pinch zoom, and <kbd>M</kbd>.
- **Uniform Card Width**: Drag any card’s right edge to resize all cards uniformly (`128–388 px`); double-click to reset.
- **1-Click Task Fields, Batch Paste & 5s Undo**: Task Editor provides 1-click direct field chips (`+ Note`, `+ Priority & Emoji`, `+ Source URL`, `+ Prerequisites`) and multi-line batch paste (up to **200 items**). Undo toasts stay visible for **5 seconds** across creates, moves, edits, deletes, and images (**64** destructive ops, **256** tasks, **128 MiB** images).

See the full **[Keyboard Shortcuts Cheat Sheet](./shortcuts.md)** (or press <kbd>?</kbd> anytime inside Weave).

---

## Details, Images & Version History

<div align="center">
  <img src="../../site/dist/assets/details.png" alt="Weave Task Map with Right-Hand Inspector" width="760" />
</div>

- **Task Inspector (shortcut <kbd>I</kbd>)**: Opens on demand beside the canvas with inline title editing, a compact quick-emoji bar (plus expandable catalog), and a header `⋯` menu for **Version History** and **Delete Task**.
- **Local Image Attachments**: Drag, paste screenshots, or upload **PNG, JPEG, WebP, or GIF** (up to **8 per task**, **10 MB / 25 MP** each), stored directly in SQLite with `320 px` thumbnails, keyboard gallery preview (<kbd>←</kbd> / <kbd>→</kbd>), and original download.
- **Version History**: Every manual or AI Agent edit writes a pre-change snapshot under **Task Details → History**. Restore full versions in one click, or pick **Restore content only** when original placement no longer exists.

---

Next: [Keyboard Shortcuts →](./shortcuts.md) · [AI Agents & MCP →](./agent.md) · [Backup, Privacy & FAQ →](./faq.md)
