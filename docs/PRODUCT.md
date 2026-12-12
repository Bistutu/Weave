# Weave Product Specification (`PRODUCT.md`)

> **Weave — 把手头的事连成一张图**
> A calm, fast, keyboard-first desktop workspace for turning projects, personal plans, and multi-step work into one clear visual map.

---

## 1. Product Positioning & Core Philosophy

Weave sits at the intersection of **structured mind mapping**, **dependency-aware planning**, and **calm long-form reading**. Unlike generic project trackers crowded with chrome, badges, and nested cards, Weave treats the canvas as clean drafting paper:

1. **Content Owns the Viewport**: Edge-to-edge canvas with collapsible/pinnable navigation and on-demand task inspector. No persistent banners, marketing upsells, or decorative sidebars.
2. **One Model, Multiple Lenses**: Every task lives in a single local SQLite source of truth (`internal/workspace/`) and projects seamlessly into Task Map (`任务导图`), Status Board (`看板`), Terminal Leaf Review (`末端任务`), and Dependency Graph (`依赖图`).
3. **Calm, High-Density Readability**: Inspired by **Readwise Reader** (reading ergonomics, generous breathing room, muted surfaces), **Linear** (crisp hairlines, restrained palette, keyboard velocity), **Raycast** (zero-latency overlays, focused command dialogs), and **Apple HIG** (native window chrome, predictable focus restoration, subtle tactile motion).
4. **Local-First & Agent-Ready**: Runs natively on macOS, Windows, and Linux with embedded Go server + SQLite + scoped per-project MCP Agent access, maintaining `< 65 KiB` gzip cold startup JS and locked 60 FPS on 5,000-task workspaces.

---

## 2. Target Users & Core Jobs-to-be-Done

| Persona | Core Workflow | What Weave Optimizes |
| :--- | :--- | :--- |
| **Individual Maker / Knowledge Worker** | Organize trips, moving checklists, reading/research plans, or multi-week solo projects. | Zero-friction capture (`Enter`/`Tab` inline creation, paste indented checklist, drag-and-drop reorganization, single-key `D` completion). |
| **Developer / AI-Assisted Builder** | Break down software milestones across branches, track blockers, attach screenshots/evidence, collaborate with MCP coding agents (Codex / Claude). | Scoped per-project Agent authorization, real-time cross-window SSE sync, task version history & restore, multi-image review gallery. |
| **Long-Session Planner** | Spend hours reading, pruning, and reviewing hundreds of tasks in bright daylight or late-night dark environments. | Paper-calm light theme + low-glare graphite dark theme, adjustable card width & card font size (`13–18 px`), quiet/reduced motion options. |

---

## 3. Competitive Design Benchmark (Synthesized, Never Copied)

| Reference Product | Principle Adopted for Weave | Deliberate Divergence (Weave Identity) |
| :--- | :--- | :--- |
| **Linear** | Crisp 1 px hairlines, restrained monochrome base with purposeful semantic accents, keyboard-first speed, zero decorative bloat. | Weave softens Linear's stark contrast into warmer paper/graphite tones better suited to multi-hour reading and personal + engineering use. |
| **Readwise Reader** | Reading-first typography, calm low-glare light & dark canvases, uncluttered inspector prose, content before chrome. | Weave pairs reading comfort with spatial two-dimensional hierarchy & direct-manipulation drag-and-drop. |
| **Raycast** | Instantaneous overlays, compact focused dialogs, explicit keyboard shortcut hints (`<kbd>`), clear visual focus rings. | Weave avoids floating command-launcher saturation; overlays stay anchored to workspace context and dismiss cleanly to the originating card. |
| **Apple HIG** | Native-feeling macOS/desktop rhythm, two-column preference pane, system theme & `prefers-reduced-motion` respect, clear hierarchy. | Weave maintains cross-platform parity (macOS, Windows, Linux) through a unified semantic CSS token layer rather than platform-locked widgets. |

---

## 4. Product Non-Goals & Anti-Patterns

- **No Card-in-Card Nesting**: Flat, breathable surfaces separated by whitespace or a single 1 px hairline — never stacked drop-shadow boxes inside boxes.
- **No Decorative Gradients or Glow**: Brand color (`#324e78` / `#7aa2e3`) and status tints communicate state and focus, never wallpaper decoration.
- **No Over-Rounded Pill Soup**: Consistent, disciplined radii (`4 / 6 / 8 / 12–14 px`) across every control, card, and panel.
- **No Explanatory Clutter**: Let direct manipulation, status badges, and keyboard affordances speak; omit redundant helper paragraphs and marketing copy inside the app.
- **No Performance Regression**: Never trade startup speed or 60 FPS canvas responsiveness for heavy UI frameworks or unbounded runtime dependencies.

---

## 5. Quality & Engineering Invariants

- **Cold Startup Budget**: Primary JS bundle strictly `< 65 KiB` gzip (`66,560 B`); task form + draft recovery `< 6 KiB` gzip (`6,144 B`).
- **Frame Pacing**: 60 FPS (`p95 < 34 ms`, `< 10 ms` renderer CPU/frame) panning 5,000 tasks and 4,000 dependency edges.
- **Test Discipline**: 100% TypeScript unit line coverage (`npm run test:coverage`), Go `-race` verification, Playwright visual & functional regression on macOS, and static Windows/Linux packaging verification.
