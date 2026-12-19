# Weave Design System (`DESIGN.md`)

> Synthesizing **Impeccable**, **UI UX Pro Max**, **Emil Design Engineering**, and **Web Design Guidelines** into one coherent, reusable design language for Weave (Desktop App, Standalone Settings, Official Website, and UI-Kit).

---

## 1. Design Audit & Problem Diagnosis (Before Optimization)

A full audit of Weave's styling and component layer (`web/src/*.css`, `web/src/*.vue`, `ui-kit/`, `site/dist/`) identified six structural gaps:

| # | Area | Finding Before Optimization | Impact |
| :--- | :--- | :--- | :--- |
| 1 | **Theme Completeness** | Light theme only (`<meta name="color-scheme" content="light">`); no `theme` preference (`system`/`light`/`dark`). | High eye strain during night/low-light work; fails modern desktop expectations. |
| 2 | **Hardcoded Color Leakage** | **103 hardcoded light hexes** across `mind.css` (58), `style.css` (25), `settings.css` (20) plus **14 hardcoded Canvas 2D hexes** in `useMindCamera.ts` & `CanvasOverview.vue`. | Impossible to theme consistently; subtle drift between buttons, dividers, and canvas connectors. |
| 3 | **Token Drift** | `web/src/ui-tokens.css` (55 lines) drifted from `site/dist/assets/ui-tokens.css` (44 lines). | Website and desktop app shared an incomplete token contract. |
| 4 | **Radius Fragmentation** | `mind.css` used 13 ad-hoc `border-radius` values (`2, 3, 4, 5, 6, 7, 8, ...`). | Subtle visual inconsistency across badges, pills, inline editors, and menus. |
| 5 | **Multi-Language Foundation** | Static `lang="zh-CN"` with no `locale` preference or extensible translation registry. | Blocks international/bilingual users from switching UI chrome cleanly. |
| 6 | **Component Catalog Depth** | `ui-kit/index.html` showed light-only tokens and cards without interactive theme switching or overlay/dialog examples. | Slower visual verification of cross-theme cohesion. |

---

## 2. Brand Identity & Color System

Weave's brand mark pairs **slate blue** (`--ui-brand`) and **soft violet thread** (`--ui-brand-thread`) — two interwoven paths forming clarity from complexity.

### 2.1 Semantic Surface & Ink Tokens (`web/src/ui-tokens.css`)

| Semantic Token | Light Mode (Paper Calm) | Dark Mode (Graphite Focus) | Usage |
| :--- | :--- | :--- | :--- |
| `--ui-paper` | `#ffffff` | `#111419` | Primary canvas, dialogs, inspector body |
| `--ui-surface-subtle` | `#fbfcfe` | `#151921` | Preview stages, secondary inset containers |
| `--ui-sidebar` | `#f6f7f9` | `#161a22` | Pinned & overlay workspace navigation |
| `--ui-settings-rail` | `#f6f7fa` | `#161a22` | Settings two-column navigation rail |
| `--ui-control` | `#f4f6f9` | `#1d222d` | Inputs, selects, quiet buttons, kbd chips |
| `--ui-hover` | `#edf2f8` | `#252c3a` | Interactive hover states |
| `--ui-selection` | `#e8effa` | `#22324d` | Selected nav item, selected card, active tab |
| `--ui-ink` | `#232a2e` | `#e6ebf2` | Primary headings & body copy (WCAG AAA) |
| `--ui-muted` | `#5c6870` | `#94a3b8` | Metadata, secondary labels, counters (WCAG AA ≥ 4.5:1) |
| `--ui-line` | `#e3e8e8` | `#272f3d` | Primary 1 px structural dividers & dialog borders |
| `--ui-line-subtle` | `#edf0f3` | `#1f2633` | Row separators inside settings & sidebar groups |
| `--ui-brand` | `#324e78` | `#7aa2e3` | Primary buttons, active tab text, links |
| `--ui-brand-strong` | `#283f62` | `#93b6ec` | Brand hover & wordmark emphasis |
| `--ui-on-brand` | `#ffffff` | `#0f141c` | High-contrast ink on solid brand & done badges |
| `--ui-focus` | `#738caf` | `#7aa2e3` | Keyboard `:focus-visible` outline |

### 2.2 Task Status Semantics (Muted, Scannable, Zero Neon Glare)

| Status | Light Ink / Card Surface | Dark Ink / Card Surface | Meaning |
| :--- | :--- | :--- | :--- |
| `todo` | `#606972` / `#f4f5f6` | `#98a2ad` / `#1b1e24` | Queued, neutral calm |
| `doing` | `#1d63b8` / `#e8f2fd` | `#6cb4ff` / `#142a44` | Active work in progress |
| `waiting` | `#9a6718` / `#fdf8ee` | `#e2b15c` / `#262015` | Waiting on external input |
| `review` | `#67509d` / `#f6f3fb` | `#b69ee6` / `#221c30` | Ready for verification |
| `done` | `#26744c` / `#eef8f1` | `#6ec498` / `#15261e` | Completed (green title, never strike-through) |
| `blocked` | `#b54333` / `#fdf2f0` | `#ea8679` / `#2c1b1a` | Blocked by unfinished prerequisite |

### 2.3 Canvas 2D Connector Ink (Theme-Synced)

Canvas connectors (`useMindCamera.ts` & `CanvasOverview.vue`) read CSS custom properties (`--ui-ink-hierarchy`, `--ui-ink-resolved`, `--ui-ink-pending`, and `--ui-ink-*-active`) directly from the mounted canvas element and repaint immediately whenever the active theme changes — guaranteeing zero mismatch between DOM cards and Canvas 2D curves.

---

## 3. Typography & Long-Reading Ergonomics

- **Font Stack**: `"PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif` with `font-synthesis: none` and `text-rendering: optimizeLegibility`.
- **Dark-Mode Optical Weight**: Enable `-webkit-font-smoothing: antialiased` under `[data-theme="dark"]` so light strokes on graphite backgrounds stay crisp without blooming.
- **Scale & Rhythm**:
  - Workspace Heading (`h1`): `clamp(25px, 3vw, 32px)`, weight `680`, line-height `1.24`
  - Settings / Dialog Heading (`h2`): `19–21px`, weight `660–670`
  - Card Title: user-selectable `13 / 14 / 16 / 18 px` (`--ui-text-card`, default `14px`), weight `650`, line-height `calc(var(--ui-text-card) + 4px)`
  - Inspector Notes: `13px`, line-height `1.65`, `overflow-wrap: anywhere`
  - Metadata & Status Badges: `11–12px`, weight `620`
  - Numeric Counters & Progress: `font-variant-numeric: tabular-nums` everywhere (sidebar counts, board counts, project `1 / 4 完成`, zoom `%`).

---

## 4. Geometry, Spacing & Elevation

### 4.1 Spacing Grid
Strict `4 / 8 / 12 / 16 / 24 px` rhythm across cards, inspector sections, dialogs, and settings rows.

### 4.2 Unified 4-Step Radius Scale
- `--ui-radius-xs: 4px` — `<kbd>` keys, tiny drop cues
- `--ui-radius-sm: 6px` — project glyphs, relation items, chips, compact triggers
- `--ui-radius-control: 8px` — buttons, selects, text inputs, toast, switches
- `--ui-radius-card: 8px` — mind-map nodes & board cards
- `--ui-radius-panel: 14px` — dialogs, floating menus, workspace options, inspector shell

### 4.3 Elevation Hierarchy (No Card-in-Card Nesting)
- **Level 0 (Canvas)**: Flat paper (`--ui-paper`), optional dot grid (`--ui-dot`).
- **Level 1 (Docked Chrome)**: Sidebar (`--ui-sidebar`) & Inspector (`--ui-paper`) separated by a single 1 px `--ui-line`.
- **Level 2 (Popovers / Menus / Toast)**: `--ui-paper` + 1 px `--ui-line` + `--ui-shadow-menu`.
- **Level 3 (Modal Dialogs)**: `--ui-paper` + 1 px `--ui-line` + `--ui-shadow-dialog` + `--ui-scrim`.

---

## 5. Motion Engineering (Emil Design Engineering Principles)

1. **Asymmetric Timing**: Enter slower than exit (`260ms` enter / `160ms` exit in `expressive`; `150ms` / `110ms` in `quiet`; `0s` in `reduced`) so UI feels responsive on dismissal and settled on arrival.
2. **Exponential Ease-Out**: `--motion-ease: cubic-bezier(.18, .76, .24, 1)` — fast initial acceleration, soft landing, zero toy-like bounce.
3. **Purposeful & Interruptible**: Only animate transform/opacity/background; never block keyboard focus during animation; system `prefers-reduced-motion: reduce` always takes precedence.
4. **GPU-Friendly**: All card slides, fades, and panel reveals stay on compositor properties without triggering layout thrashing.

---

## 6. Web Design Guidelines & Accessibility Checklist

- **Keyboard-First**: Every view, tablist, popover, menu, and dialog is 100% keyboard-operable (`Tab`, `Arrow`, `Home`/`End`, `Enter`, `Escape`, `Shift+F10`, `⌘/Ctrl+Z`).
- **Focus Integrity**: Visible 2 px `--ui-focus` ring on `:focus-visible`; focus always restores to the originating card or trigger when closing dialogs, menus, or inspectors.
- **Scroll Discipline**: `overscroll-behavior: contain` on all scrollable panels, modals, and canvas viewports.
- **Contrast & Status Encoding**: ≥ 4.5:1 for all text and status labels in both light and dark modes; no color-only status encoding. All five active/non-default states (`doing`, `waiting`, `review`, `blocked`, `done`) always pair color + distinct geometric icon + text label. The default neutral `todo` state uses its semantic dashed-circle checkbox button + `aria-label` beside the title and reveals the full status label & status picker on hover, focus, or selection, keeping large maps visually quiet without losing contrast or screen-reader clarity.
- **Touch & Narrow Screens**: `font-size: 16px` on mobile form inputs to prevent iOS zoom; `-webkit-tap-highlight-color: transparent`; horizontal card drag vs vertical page scroll separated cleanly.

---

## 7. Staged Optimization Roadmap (Before → After)

| Stage | Scope | Key Improvements | Verification |
| :--- | :--- | :--- | :--- |
| **Stage 1** | **Design Tokens & Theme Engine** | Dual-theme `ui-tokens.css` (synced to `site/dist/assets/ui-tokens.css`), `theme` (`system`/`light`/`dark`) & `locale` (`zh-CN`/`en`) preferences, `useThemePreference.ts`, `locale.ts`. | 100% TS unit coverage, `< 65 KiB` startup JS check. |
| **Stage 2** | **Settings Center & Workbench Overlays** | Eliminate all 20 hardcoded hexes in `settings.css`; add `外观主题` + `界面语言` controls in `WorkspaceSettings.vue` with instant cross-window sync; polish `WorkspaceOptions`, `TopicMenu`, search & toast tokens. | Playwright dark/light settings & cross-window sync tests + visual inspection. |
| **Stage 3** | **Canvas, Cards, Board, Inspector & Dialogs** | Replace all 83 hardcoded hexes across `mind.css` & `style.css`; normalize fragmented radii onto token scale; make Canvas 2D ink (`useMindCamera.ts`) and Minimap (`CanvasOverview.vue`) dynamically theme-aware. | Full Playwright visual regression (light pixel-exact + new dark-mode captures), 5,000-task 60 FPS benchmark. |
| **Stage 4** | **UI-Kit Stylebook & Official Website** | Upgrade `ui-kit/` with interactive Light/Dark toggle, token inspector, and full control catalog; ensure `site/dist/` honors dark mode cleanly. | `tests/presentation.spec.ts`, visual review of every light & dark screenshot. |
