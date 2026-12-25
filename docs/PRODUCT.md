# Weave Product Specification (`PRODUCT.md`)

> **Weave — 把手头的事连成一张图**
> A calm, fast, keyboard-first, local-first visual task workspace and AI Agent review cockpit for turning projects, personal plans, and multi-step work into one clear map.

---

## 1. Product Positioning & Core Philosophy

Weave sits at the intersection of **structured visual task planning**, **daily personal execution**, and **Human-in-the-Loop (HITL) AI Agent orchestration**. Unlike crowded trackers or heavy block-note PKMs, Weave treats the canvas as clean drafting paper:

1. **Content Owns the Viewport**: Edge-to-edge canvas with collapsible/pinnable navigation, decluttered default `To Do` cards, parent `done/total` progress rollups, and an on-demand Markdown task inspector. No persistent banners, marketing upsells, or chatbot sidebars.
2. **One Model, Eight Synced Lenses**: Every task lives in a single WAL-backed local SQLite source of truth (`internal/workspace/`, schema v14) and projects live across **Task Map** (`任务导图`, with Flextree compact alignment plus Two-Sided & Org-Chart layouts), **Dependency Graph** (`依赖图`, Sugiyama layered DAG), **Terminal Leaves** (`末端任务`), **Kanban Board** (`看板`), **Outline View** (`大纲`), **Timeline** (`时间轴`), **Today Focus** (`今日焦点`), and **Weekly Review** (`本周回顾`).
3. **Calm, High-Density Readability**: Inspired by **Readwise Reader** (reading ergonomics, generous breathing room, muted surfaces), **Linear** (crisp hairlines, restrained palette, keyboard velocity, `⌘K` command palette), **Raycast** (zero-latency overlays, Quick Capture), and **Apple HIG** (native window chrome, predictable focus restoration, subtle tactile motion).
4. **Local-First, Interoperable & Agent-Ready**: Runs natively on macOS, Windows, and Linux with an embedded Go core (`127.0.0.1`), CJK hybrid FTS5 full-text search, bidirectional open formats (Markdown / XMind / OPML / Mermaid), serverless Op-Log multi-device sync (LocalDir / WebDAV / S3 with optional AES-256-GCM E2EE + Git JSONL), and an opt-in **Weave Agent Standard v1.0.0 HITL Review Cockpit** — while maintaining `< 65 KiB` gzip cold startup JS and locked **60 FPS** on **5,000-task** workspaces (including **25% overview zoom** via Hybrid `< 0.55` Canvas 2D LOD).

---

## 2. Target Users & Core Jobs-to-be-Done

| Persona | Core Workflow | What Weave Optimizes |
| :--- | :--- | :--- |
| **Individual Maker / Indie Developer** | Organize trips, product releases, research plans, and daily execution across one calm workspace. | Zero-friction capture (`⇧⌘N` Quick Capture, `weave://` deep links, `Enter`/`Tab` inline creation, 200-item paste, `⌘K` palette), Today Focus & Weekly Review, Markdown checklists, dates/recurrence/tags, and serverless BYO sync. |
| **AI-Assisted Software Engineer** | Break down engineering milestones on the map, define acceptance criteria, let coding agents (Claude Desktop / Claude Code / Cursor / Codex / VS Code / Antigravity) claim ready leaves via **Weave Agent Standard v1.0.0**, and approve diffs in one cockpit. | Persistent `0600` local auth (never stored in `workspace.db`), `runtime.json` auto port discovery, **15 core `weave_*` tools** (+ 2 media + 5 deprecated aliases, explicit `ToolAnnotations`, structured `APIError`), **6 MCP Resources**, **4 Prompts**, `sessionId` lease ownership, `task_runs` one-click Approve/Reject unlocking downstream tasks, 4096-step SSE streaming, and full version rollback. |
| **Long-Session Visual Planner** | Spend hours pruning, reorganizing, and exporting large maps in daylight or low-light environments. | Paper-calm light theme + low-glare graphite dark theme, Flextree compact alignment, `< 0.55` Canvas 2D LOD for 25% overview at 60 FPS, SVG/PNG/static HTML roadmap export, and open-format import/export. |

---

## 3. Competitive Design Benchmark (Synthesized, Never Copied)

| Reference Product | Principle Adopted for Weave | Deliberate Divergence (Weave Identity) |
| :--- | :--- | :--- |
| **Linear** | Crisp 1 px hairlines, restrained monochrome base with purposeful semantic accents, `⌘K` keyboard-first velocity, zero decorative bloat. | Weave softens stark contrast into warmer paper/graphite tones and pairs speed with spatial hierarchy & local-first ownership. |
| **Readwise Reader** | Reading-first typography, calm low-glare light & dark canvases, uncluttered inspector prose, content before chrome. | Weave combines reading ergonomics with two-dimensional tree/DAG visualization, direct drag-and-drop, and live execution state. |
| **Raycast** | Instantaneous overlays, compact focused dialogs, Quick Capture (`⇧⌘N`), explicit `<kbd>` hints, clear focus rings. | Overlays stay anchored to workspace context and restore focus cleanly to the originating card or trigger. |
| **Apple HIG** | Native desktop rhythm, two-column preference pane, system theme & `prefers-reduced-motion` respect, clear hierarchy. | Cross-platform parity across macOS, Windows, and Linux via one shared semantic CSS token contract (`ui-tokens.css`). |

---

## 4. Product Non-Goals & Anti-Patterns

- **No Full-Blown PKM / Block Editor / PDF Reader**: Keep notes lightweight Markdown with inline `- [ ]` checklists and external links (`weave://` deep links connect external tools).
- **No Built-in Terminal or Agent Process Manager**: Weave is the declarative task truth source and HITL visual review cockpit — it does not spawn or host coding-agent terminals or Git worktrees.
- **No Cloud Account Wall or Heavy Multi-Tenant SaaS**: Core desktop remains MIT-licensed, zero-account, and `127.0.0.1` local-first; multi-device sync uses user-owned storage (BYO LocalDir / WebDAV / S3 / Git JSONL).
- **No Chatbot Sidebar or Card-in-Card Nesting**: Flat, breathable surfaces with disciplined radii (`4 / 6 / 8 / 14 px`), no decorative gradients, and no noisy AI chat popups inside the canvas.
- **No Performance or Budget Regression**: Never compromise `< 65 KiB` startup JS, `< 6 KiB` task form + draft recovery, or 60 FPS canvas responsiveness for heavy frontend dependencies.

---

## 5. Quality & Engineering Invariants

- **Cold Startup Budget**: Primary JS bundle strictly `< 65 KiB` gzip (`66,560 B`); task form + draft recovery `< 6 KiB` gzip (`6,144 B`). Heavy views (`Dagre` dependency graph, `⌘K` palette, `OutlineView`, `DailyFocusView`, Two-Sided/Org-Chart layouts, Markdown renderer, settings/sync/interop dialogs) load asynchronously on demand.
- **Frame Pacing**: 60 FPS (`p95 < 34 ms`, `< 10 ms` renderer CPU/frame) panning 5,000 tasks and 4,000 dependency edges, including `25%` zoom via `< 0.55` Canvas 2D LOD.
- **Security & Backup Invariants**: Auth grants (`agent-grant.json`), sync secrets (`sync-config.json`), and `runtime.json` live exclusively in `0600` files inside a `0700` runtime directory — **never inside `workspace.db` or `.parallel` backups**. Every local index/sync table (`tasks_fts`, `op_log`, `sync_state`) is explicitly excluded from portable `.parallel` backups in `backup.go`.
- **Test Discipline**: 100% TypeScript unit line coverage (`npm run test:coverage`), Go `-tags sqlite_fts5 -race` verification, Playwright light/dark visual & functional regression, and cross-platform packaging checks.
