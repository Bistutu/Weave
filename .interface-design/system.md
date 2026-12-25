# Weave Interface & Motion System

Authoritative design engineering specification for Weave (Vue 3 + CSS + Canvas 2D + Static Site). Synthesized from Emil Kowalski (`animations.dev` / `emilkowalski/skills`), Vercel Web Interface Guidelines, User Interface Wiki, Jakub Krehel (`interfaces.dev`), and Impeccable (Anti-AI-Slop).

---

## 1. Motion System (Fast, Restrained, Compositor-Only, Interruptible)

### Curves
- `--motion-ease`: `cubic-bezier(0.23, 1, 0.32, 1)` — primary strong ease-out deceleration for entrances, exits, popovers, menus, switches, press recovery. Never use `ease-in` or bare `linear` for UI elements.
- `--motion-ease-in-out`: `cubic-bezier(0.77, 0, 0.175, 1)` — on-screen repositioning (e.g. canvas node reflow, sliding thumbs).
- `--motion-ease-drawer`: `cubic-bezier(0.32, 0.72, 0, 1)` — sidebars, drawers, sheets (`Inspector`, `AgentCockpitDrawer`, floating `Sidebar`).

### Duration Scale (`ui-tokens.css`)
| Token | Expressive (default) | Quiet (`data-motion="quiet"`) | Reduced (`data-motion="reduced"` / `prefers-reduced-motion`) | Use |
| --- | --- | --- | --- | --- |
| `--micro-time` | `0.13s` (130ms) | `0.08s` | `0s` | Hover color/opacity, `:active` tactile press, icon micro-feedback |
| `--popover-enter-time` | `0.15s` (150ms) | `0.09s` | `0s` | Menus, popovers, `CommandPalette`, `QuickCapture`, search popover |
| `--popover-exit-time` | `0.10s` (100ms) | `0.07s` | `0s` | Fast, non-blocking exits for popovers/menus/command overlays |
| `--status-time` | `0.18s` (180ms) | `0.11s` | `0s` | Semantic state switches, toggles, progress bars, chevron rotations |
| `--panel-enter-time` | `0.26s` (260ms) | `0.15s` | `0s` | Modals (`EditorDialog`, `Settings`), sidebars, inspector, cockpit drawer |
| `--panel-exit-time` | `0.15s` (150ms) | `0.10s` | `0s` | Faster modal/drawer/toast exit |

### Hard Motion Rules
1. **Zero animation on high-frequency / keyboard-driven flows**:
   - Settings tab switching (`settings-pane`): `0ms` instant.
   - Keyboard selection highlight (`background-color`, `box-shadow`) on `OutlineView`, `CommandPalette`, `TimelineView`, `TopicMenu`/`ProjectMenu`, `MoveTopicDialog`, `TaskVersionDialog`, and `BoardColumn` cards: `0ms` instant (no smear behind `:focus-visible`).
2. **Compositor-only properties**:
   - Animate ONLY `transform`, `opacity`, `clip-path`, and non-layout color transitions (`background-color`, `color`, `border-color`).
   - NEVER `transition: all`. NEVER animate `width`, `height`, `max-height`, `top`, `left`, `right`, `bottom`, `margin`, `padding`, or SVG geometry `r`.
3. **Origin & Scale Discipline**:
   - Trigger-anchored popovers/menus MUST set `transform-origin` toward the anchor edge (never `center` unless it's a centered modal).
   - Entrance scales stay subtle: `0.97`–`0.985` (never `scale(0)` or `< 0.94`).
   - Tactile press (`:active:not(:disabled)`): `scale(0.97)` for compact buttons/icon-buttons/chips/emoji triggers; `scale(0.988)` for full-width rows/nav items. Always transition `transform var(--micro-time) var(--motion-ease)`.
   - All leaving transitions MUST apply `pointer-events: none` so exiting overlays never swallow clicks.
4. **Hover Media Guard**:
   - All hover transforms/lifts/reveal controls wrap inside `@media (hover: hover) and (pointer: fine)`.
   - Hover-only affordances (`.project-row-more`, `.mind-quick-add`, `.marker-add`) MUST remain visible/accessible under `@media (hover: none)`.
5. **Airtight Reduced Motion**:
   - Global `[data-motion="reduced"]` + `@media (prefers-reduced-motion: reduce)` rule in `base.css` forces exact `animation-name: none !important; animation-duration: 0s !important; transition-duration: 0s !important; scroll-behavior: auto !important;` (never `0.01ms`, preserving `getAnimations().length === 0`).

---

## 2. Surfaces, Elevation & Layered Lighting

### Elevation Ladder
| Layer | Light | Dark | Role |
| --- | --- | --- | --- |
| `--ui-paper` | `#ffffff` | `#111419` | Primary canvas ground (contract-locked for visual/theme tests) |
| `--ui-sidebar` | `#f6f7f9` | `#161a22` | Docked sidebar rail (contract-locked dark `#161a22`) |
| `--ui-surface-subtle` | `#f8f9fb` | `#151921` | Quiet secondary containers, settings cards, board columns |
| `--ui-surface-inset` | `#f3f5f8` | `#181d26` | Recessed wells, disclosures, table headers |
| `--ui-surface-raised` | `#ffffff` | `#212735` | Raised pills, keycaps, floating buttons, hover actions (NEVER `--ui-paper` inside elevated containers in dark mode!) |
| `--ui-segment-track` | `#eef1f6` | `#161a22` | Segmented control track |
| `--ui-segment-active` | `#ffffff` | `#252d3d` | Active segmented tab (always lighter/higher than track in BOTH themes!) |

### Border + Multi-Layer Shadow Discipline
- NEVER cast drop shadows with `var(--ui-ink)` (turns into white smog halos in dark mode!). Always use `--ui-shadow-*` tokens.
- Prefer translucent hairline rings (`--ui-border-subtle` / `--ui-border-default`) combined with tight contact + soft ambient shadows (`--ui-shadow-xs`, `--ui-shadow-card`, `--ui-shadow-float`, `--ui-shadow-menu`, `--ui-shadow-dialog`).
- In dark mode, elevated cards, floating pills, menus, dialogs, and primary buttons include a subtle `inset 0 1px 0 rgba(255, 255, 255, .06–.08)` top specular edge so surfaces read cleanly without harsh opaque outlines.

---

## 3. Concentric Border Radii (`outer = inner + padding`)

| Token | Value | Standard Pairing |
| --- | --- | --- |
| `--ui-radius-xs` | `4px` | Inline tags, `kbd`, due/priority pills |
| `--ui-radius-sm` | `6px` | Menu items, nav items, toolbar icon buttons, segmented buttons, small inputs |
| `--ui-radius-card` / `--ui-radius-control` | `8px` | Task cards, standard buttons, form inputs |
| `--ui-radius-menu` | `10px` | Floating toolbars (`4px` pad + `6px` btn), menus (`4px` pad + `6px` item), toasts (`4px` pad + `6px` btn) |
| `--ui-radius-lg` | `12px` | Settings cards, cockpit cards, mark popovers, overdue/callout containers (`6px` pad + `6px` inner) |
| `--ui-radius-panel` | `14px` | Board columns (`6px` pad + `8px` card), dialogs, floating sidebar (`8px` pad + `6px` item), focus pill |

---

## 4. Typography, Optical Alignment & Anti-AI-Slop

- **Font stack**: `--ui-font: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif;` (Latin system UI before CJK).
- **Monospace**: `--ui-font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;` for versions, CLI snippets, task IDs, hashes.
- **Weight discipline**: Use `400` (body), `500` (controls/nav/tabs/labels), `600` (headings/card titles/active emphasis), `700` (brand wordmark & timer clock only). Avoid arbitrary `560/620/650/680` weights under `font-synthesis: none`.
- **Tracking & Wrapping**: Negative tracking on headings (`-0.025em` on `h1`, `-0.015em` on `h2`/modal headings, `-0.02em` on timer clock). `text-wrap: balance` on headings; `text-wrap: pretty` on descriptions/empty states.
- **Tabular numerals**: `font-variant-numeric: tabular-nums` on every count, badge, progress fraction, timer, date, zoom percentage, and ID.
- **Even-pixel grid**: Standard interactive heights `24px` (compact), `28px` (toolbar/inline), `32px` (default button/select/input), `36px–44px` (`pointer: coarse`).
- **De-boxing**: Avoid card-in-card borders. Use quiet hairline-divided lists (Daily Focus, Sync metrics) and borderless hover-revealed property rows (Task Inspector).

---

## 5. Accessibility, Controls & Platform Invariants

- **CSP**: `img-src 'self'` blocks `data:image/svg+xml`. Use static `/chevron-down.svg` for `<select>` styling and pure CSS checkmarks for custom checkboxes.
- **Focus**: Visible, unobscured `:focus-visible` everywhere; never `outline: 0` without a visible ring + `outline: 2px solid transparent` forced-colors fallback; add `:focus-within` on composite search/palette input containers.
- **Touch & Mobile**: `touch-action: manipulation` on buttons/links/selects/checkboxes; `overscroll-behavior: contain` on scroll containers; `<input>`, `<select>`, `<textarea>` `>= 16px` at `@media (max-width: 760px)` (no higher-specificity overrides leaking `< 16px`).
- **Budgets & Sync**: Keep startup JS `< 65 KiB` gzip (prefer CSS-first polish). Byte-sync `web/src/ui-tokens.css` <-> `site/dist/assets/ui-tokens.css` and `web/public/brand.svg` <-> `site/dist/assets/brand.svg` (`node tools/check-site.mjs`). Mirror every dark token identically between `:root[data-theme="dark"]` and `@media (prefers-color-scheme: dark)`.
