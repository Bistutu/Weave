# User Guide

[Docs Hub](../index.md) · [Interactive Online Docs](https://bistutu.github.io/Weave/docs.html) · [Keyboard Shortcuts](./shortcuts.md) · [简体中文](../zh/guide.md)

## 5-Minute Quick Start

Download prebuilt packages from [GitHub Releases](https://github.com/Bistutu/Weave/releases) — no account required:

- **macOS (14+ Universal)**: Unzip and drag `Weave.app` into `/Applications`. Native menus follow your chosen UI language, and closing or pressing <kbd>⌘</kbd>+<kbd>Q</kbd> checkpoints SQLite WAL cleanly.
- **Windows (x64 / ARM64)**: Verify your architecture in **Settings → System → About**, extract keeping `Weave.exe` beside `parallel-core.exe`, and run `Weave.exe` (requires [Edge WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)).
- **Linux / Debian 12 (x64 / ARM64)**: Run `sudo apt update && sudo apt install ./weave_*.deb` and launch **Weave** from your application menu.

First launch opens an editable sample workspace. Press <kbd>⌘</kbd>+<kbd>,</kbd> / <kbd>Ctrl</kbd>+<kbd>,</kbd> to open **Settings** — switch **English / 简体中文** live, choose **System / Light / Dark** theme, tune canvas layout, width (`204 px` compact / `236 px` wide) & font size (`13–18 px`), or switch motion presets (`Expressive`, `Quiet`, `Reduced`).

<div align="center">
  <img src="../../site/dist/assets/overview.png" alt="Weave Desktop Workspace Overview" width="760" />
</div>

### Profiles, Ports & `weave://` Deep Links

| Profile | Database | Default Port | macOS / Windows / Linux Path |
| --- | --- | --- | --- |
| **Weave** | `workspace.db` | `47633` (or auto via `runtime.json`) | `~/Library/Application Support/Parallel/` · `%APPDATA%\Parallel\` · `~/.config/Parallel/` |
| **Weave Demo** | `demo-v2.db` | `47634` | Same directory (`demo-v2.db`) |
| **Weave Preview** | `workspace.db` | `47635` | Isolated `Weave Preview/` directory |

- **Quick Capture (`⇧⌘N` / `Ctrl+Shift+N`)**: Capture a task, note, due date, tags, or priority into any project without leaving your flow.
- **`weave://` Deep Links**: Jump directly from external tools or notes using `weave://task/<id>`, `weave://project/<id>`, or `weave://capture?title=...&notes=...&projectId=...&dueAt=...&tags=...&priority=...`.
- **CLI Flags**: Direct binary runs default to `127.0.0.1:47631`. Flags: `-port 0` (auto free port), `-demo`, `-empty`, `-db <path>`.

---

## Seven Synced Views & Multi-Layouts

Every task lives in one WAL-backed local SQLite workspace and stays live across **seven synced views**:

- **Task Map**: Spatial mind map powered by **Flextree** compact variable-height layout (**Compact Centered** or **Top-Aligned**), plus lazy-loaded **Two-Sided** and **Org-Chart** layouts. Default `To Do` cards stay quiet with a semantic circle beside the title (hover/select reveals status menu), while active states (`In Progress`, `Waiting`, `In Review`, `Blocked`, `Done`) show color + icon + label. Parent cards automatically roll up descendant `done/total` progress with a subtle `2 px` hairline.
- **Dependency Graph (<kbd>G</kbd>)**: Automatic **Sugiyama / Dagre** layered DAG layout that minimizes edge crossings, displays `blocks` and `discovered_from` relationships, highlights upstream/downstream chains, and auto-marks tasks with unfinished prerequisites as **Blocked**.
- **Terminal Leaves (<kbd>L</kbd>)**: Flattens actionable leaf nodes in the current scope onto one focused grid; press <kbd>L</kbd> or <kbd>Esc</kbd> to return.
- **Kanban Board**: Manage work across `To Do`, `In Progress`, `Waiting`, `In Review`, `Blocked`, and `Done` with drag-and-drop, **hide empty columns**, **within-column drag reordering**, and <kbd>D</kbd> (done) / <kbd>Delete</kbd> (remove) shortcuts.
- **Outline View**: Clean, keyboard-friendly linear indented list synced live with the map and sharing the unified Undo stack.
- **Today Focus**: Daily smart view highlighting overdue tasks, items due today, unblocked ready leaves, and `In Review` approvals — backed by Saved Views & Filter DSL.
- **Weekly Review**: Calm weekly summary of completed items, waiting/stalled threads, upcoming due dates, and per-project progress.

<div align="center">
  <img src="../../site/dist/assets/status.png" alt="Weave Synced Kanban Status Board" width="760" />
</div>

---

## Canvas Flow, Search & Fast Editing

- **Hybrid `< 0.55` Canvas 2D LOD (25% Zoom at 60 FPS)**: Above `55%` zoom, Weave renders crisp virtualized DOM cards; zooming below `55%` seamlessly switches to Canvas 2D LOD color blocks so even **5,000 tasks** stay smooth at **25% overview zoom** (`⌘0` fit).
- **Command Palette (<kbd>⌘</kbd>+<kbd>K</kbd> / <kbd>Ctrl</kbd>+<kbd>K</kbd>)**: Fuzzy-jump across tasks, switch any of the 7 views, change status, focus branches, create projects, or replay your 3 most recent commands.
- **Full-Text CJK Hybrid FTS5 Search (<kbd>⌘</kbd>+<kbd>F</kbd> / <kbd>Ctrl</kbd>+<kbd>F</kbd>)**: Searches across titles, **Markdown notes**, owners, tags, emoji markers, links, and `#id` (combining normalized `< 3`-char matching with SQLite FTS5 `trigram` for `>= 3` chars). Active filters appear as 1-click dismissible chips.
- **Drag Drop-Zones, Marquee & Clone**: Drop onto a card’s **center** to nest a child, or onto its **top/bottom edge** to insert a sibling; hover a leaf’s right edge for a quick `+` child button; drag across empty canvas to marquee multi-select; press <kbd>⌘</kbd>+<kbd>D</kbd> / <kbd>Ctrl</kbd>+<kbd>D</kbd> to clone a branch; use spatial arrow keys to roam across roots.
- **Focus Branch (<kbd>F</kbd>) & Uniform Width**: Isolate one branch with auto-folded completed summaries; drag any card’s right edge to resize all cards (`128–388 px`, default `204 px` compact / `236 px` wide; double-click to reset).
- **Inline Split, Batch Paste & Unified Undo**: Press `Shift+Enter` during inline title edit to split trailing text into notes; paste up to **200 items** at once; unified undo covers edits, moves, deletes, and images across Map, Outline, and Board.

See the full **[Keyboard Shortcuts Cheat Sheet](./shortcuts.md)** (or press <kbd>?</kbd> anytime inside Weave).

---

## Markdown Details, Dates, Images & Templates

<div align="center">
  <img src="../../site/dist/assets/details.png" alt="Weave Task Map with Right-Hand Inspector" width="760" />
</div>

- **Markdown Notes & Checklists (Inspector <kbd>I</kbd>)**: Write lightweight Markdown notes with clickable `- [ ]` inline checklists, attach **multiple reference links**, set **due / defer dates & recurrence rules**, and organize with structured **tags**.
- **HITL Agent Review Panel**: When an AI Agent submits work for review via Weave Agent Standard v1.0.0 (MCP), inspect branch, commit SHA, diff/test summaries, and artifacts right in the inspector — then **Approve** (marks `Done` and automatically unlocks downstream `Blocked` tasks) or **Reject with note**.
- **Local Image Attachments**: Drag, paste screenshots, or upload **PNG, JPEG, WebP, or GIF** (up to **8 per task**, **10 MB / 25 MP** each), stored directly in SQLite with `320 px` thumbnails, keyboard gallery preview (<kbd>←</kbd> / <kbd>→</kbd>), and original download.
- **Version History**: Every manual or AI Agent edit writes a pre-change snapshot under **Task Details → History**. Restore full versions in one click, or pick **Restore content only** when original placement changed.
- **Built-in Project Templates & Open Formats**: Start new projects from **Blank**, **Release Checklist**, **AI Agent Feature Spec**, or **Trip / Event Plan**. Import & export **Markdown**, **XMind (`.xmind`)**, **OPML**, and **Mermaid** natively in the Go backend, or export **SVG**, **PNG**, and self-contained **static HTML roadmaps**.

---

Next: [Keyboard Shortcuts →](./shortcuts.md) · [AI Agents & Agent Standard v1.0.0 →](./agent.md) · [Sync, Backup, Privacy & FAQ →](./faq.md)
