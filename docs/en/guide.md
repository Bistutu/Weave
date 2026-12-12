# User Guide

[Docs Hub](../index.md) · [简体中文](../zh/guide.md)

## Getting Started

Download prebuilt packages from [GitHub Releases](https://github.com/Bistutu/weave/releases):

- **macOS (14+ Universal)**: Unzip and drag `Weave.app` into `/Applications`. Closing the window or pressing `⌘Q` stops the local service cleanly.
- **Windows (x64 / ARM64)**: Check your architecture in **Settings → System → About**, unzip keeping `Weave.exe` and `parallel-core.exe` in the same folder, and run `Weave.exe`. Requires [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/).
- **Linux / Debian 12 (x64 / ARM64)**: Install with `sudo apt install ./weave_*.deb` and launch **Weave** from your app menu.

First launch opens an editable sample workspace. Open **Settings** (`⌘,` / `Ctrl+,`) to switch **English / 简体中文** live, pick **System / Light / Dark** theme, configure **Canvas** background & font size (`13–18 px`), or adjust **Motion** (`Expressive`, `Quiet`, `Reduced`).

| Profile | Database | Desktop Port | macOS / Windows / Linux Path |
| --- | --- | --- | --- |
| **Weave** | `workspace.db` | `47633` | `~/Library/Application Support/Parallel/` · `%APPDATA%\Parallel\` · `~/.config/Parallel/` |
| **Weave Demo** | `demo-v2.db` | `47634` | Same directory (`demo-v2.db`) |
| **Weave Preview** | `workspace.db` | `47635` | `Weave Preview/` directory |

*(Direct CLI runs default to loopback port `47631`; pass `-port 0` for a free port, `-demo` for demo data, `-empty` for a blank workspace, or `-db <path>` for a custom file.)*

---

## Views & Canvas

Every task lives in one SQLite workspace and stays in sync across four views:

- **Task Map**: Spatial mind map with projects, progress counts, blue leaf cues, status/priority/emoji markers, and parent completion inheritance.
- **Dependency Graph**: Inspect upstream prerequisites and downstream follow-ups via right-click or `Shift+F10`; unfinished prerequisites mark tasks **Blocked** automatically.
- **Terminal Leaves (`L`)**: Flatten actionable leaf tasks in the current scope onto one grid, grouped by project; press `L` or `Esc` to return.
- **Kanban Board**: Track tasks across `To Do`, `In Progress`, `Waiting`, `In Review`, and `Done` with drag-and-drop and arrow/`Home`/`End` navigation.

### Canvas Controls

- **Focus Branch (`F`)**: Isolate any branch; search and filters scope inside it, and completed items fold into a summary card.
- **Search (`⌘F` / `⌘K` or `Ctrl+F` / `Ctrl+K`)**: Match titles, owners, emoji markers, priorities, or task IDs (`#123`) while preserving ancestor paths.
- **Zoom & Minimap**: `⌘+` / `⌘-` (`Ctrl+` / `Ctrl-`), `⌘0` (fit), `⌘1` (`100%`), `⌘/Ctrl + Scroll` (or macOS trackpad pinch), and `M` for Minimap.
- **Card Width**: Drag any card's right edge to resize all cards uniformly; double-click to reset.

---

## Keyboard Shortcuts & Editing

Press `?` anytime for the in-app shortcut guide.

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| New task (Inbox / active scope) | `⌘N` | `Ctrl+N` |
| Add sibling below / above | `Enter` / `⇧Enter` | `Enter` / `Shift+Enter` |
| Add child / Outdent | `Tab` / `⇧Tab` | `Tab` / `Shift+Tab` |
| Reorder / Outdent / Indent | `⌥ + Arrows` | `Alt + Arrows` |
| Edit title inline | `F2` / `⌘Enter` / double-click | `F2` / `Ctrl+Enter` / double-click |
| Mark done or reopen | `D` | `D` |
| Priority (`1–4`, `0` clear) / Markers | `1–4`, `0` / `E` | `1–4`, `0` / `E` |
| Expand / collapse · Focus · Leaves · Minimap | `Space` · `F` · `L` · `M` | `Space` · `F` · `L` · `M` |
| Multi-select | `⌘+Click` or `⇧Space` | `Ctrl+Click` or `Shift+Space` |
| Copy Markdown / Paste list (up to 200) | `⌘C` / `⌘V` | `Ctrl+C` / `Ctrl+V` |
| Undo / Redo | `⌘Z` / `⇧⌘Z` | `Ctrl+Z` / `Ctrl+Y` |
| Topic menu · Settings · Dismiss | `⇧F10` · `⌘,` · `Esc` | `Shift+F10` · `Ctrl+,` · `Esc` |

- **Batch creation & paste**: Paste multi-line checklists or Weave JSON (up to **200 items** per batch); undo reverts the whole batch in one step.
- **Drag-and-drop**: Drop onto a card's center to nest as child, or top/bottom edge to insert as sibling; hover over folded branches to expand, drag to edges to scroll, press `Esc` to cancel.
- **Unified Undo & Drafts**: One session undo stack covers creation, moves, edits, deletes, and images (retaining up to **64** recent deletions/undone creations, **256** tasks, and **128 MiB** images). Local form drafts recover per window, and optimistic `version` checks protect cross-window edits.

---

## Images & Version History

- **Task Inspector**: Store status, priority, emoji markers, owner, source link, long-form notes, and dependencies.
- **Images**: Drag-and-drop, paste screenshots, or click **Add Image** — supports **PNG, JPEG, WebP, GIF** (up to **8 images/task**, **10 MB** and **25 MP** each), stored directly in SQLite with `320 px` thumbnails, keyboard gallery preview (`←` / `→`), and session undo/redo.
- **Version History**: Every task edit (yours or an AI agent's) saves a snapshot under **Task Details → History**. Restore full versions or choose **Restore content only** when original placement or links no longer exist.

---

Next: [AI Agents & MCP →](./agent.md) · [Backup, Privacy & FAQ →](./faq.md)
