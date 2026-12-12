# Contributing to Weave

Thank you for your interest in contributing to **Weave**! We welcome bug reports, feature ideas, documentation improvements, localization updates, and code pull requests.

Please note that this repository follows our [Code of Conduct](./CODE_OF_CONDUCT.md). By participating, you agree to uphold a welcoming, respectful environment for everyone.

## Ways to Contribute

- **Report a bug**: Open a [Bug Report](https://github.com/Bistutu/weave/issues/new?template=bug_report.yml) with clear reproduction steps and OS/app details.
- **Request a feature**: Open a [Feature Request](https://github.com/Bistutu/weave/issues/new?template=feature_request.yml) explaining the workflow or problem you want to solve.
- **Improve documentation or translations**: Fix typos, clarify guides, or refine English / Simplified Chinese copy.
- **Submit code changes**: Fix issues, improve accessibility or keyboard navigation, or add well-scoped features.

## Development Setup

### Prerequisites

- **Go 1.23+** (Go 1.26+ / 1.27 recommended for desktop launchers and cross-platform packaging)
- A **C compiler** (for CGO SQLite compilation)
- **Node.js 22.12+** (or 24+; use native arm64 Node on Apple Silicon)

### Clone, Build, and Run

```bash
git clone https://github.com/Bistutu/weave.git
cd weave
npm ci
npm run build
go build -trimpath -ldflags '-s -w' -o .parallel .
./.parallel -demo -open
```

For active frontend iteration with hot reload, run `npm run dev` alongside a local Go backend instance.

## Engineering Guardrails

Before submitting a pull request, please read [PRODUCT.md](./PRODUCT.md) and [docs/architecture.md](./docs/architecture.md) to align with Weave's core invariants:

1. **Cold Startup Bundle Budget**: Keep the primary startup JS bundle strictly under **65 KiB gzip** (`66,560 B`) and verify with `node tools/build-frontend.mjs --check-startup`. Lazy-load non-startup panels, dialogs, and non-default locale dictionaries.
2. **Calm, Uncluttered UI**: Follow the semantic tokens, spacing, and motion standards documented in [docs/ui-style.md](./docs/ui-style.md) — avoid card-in-card nesting, decorative gradients, or noisy chrome.
3. **Bilingual Parity**: Any user-facing copy added to `web/src/` should support both Simplified Chinese and English cleanly without bloating the default startup bundle.
4. **Local-First Integrity**: Never introduce outbound telemetry, analytics, or external runtime dependencies into the core app. Keep SQLite writes transactional and version-checked.
5. **Test Discipline**: Add or update unit tests for new TypeScript and Go logic, maintain high unit line coverage, and run relevant Playwright specs for UI/interaction changes.

## Verification Commands

Run the checks relevant to your change before opening a pull request:

```bash
# Type-check and build frontend assets
npm run build

# Verify startup JS gzip budget
node tools/build-frontend.mjs --check-startup

# TypeScript unit tests and line coverage
npm run test:unit
npm run test:coverage

# Go unit, API, and race detector tests
go test -race ./...

# Playwright end-to-end tests (install Chromium once with `npx playwright install chromium`)
npm run test:e2e
```

## Pull Request Process

1. Fork the repository and create a focused branch from `main` (e.g., `fix/branch-fold-focus` or `feat/keyboard-shortcut`).
2. Keep commits clean, atomic, and focused on a single concern.
3. Fill out the [Pull Request Template](./.github/PULL_REQUEST_TEMPLATE.md) clearly, including screenshots or recordings for visual changes and the exact verification commands you ran.
4. Avoid committing build artifacts, personal paths, or unrelated baseline snapshot diffs.
5. Respond constructively to review feedback — maintainers will help guide changes to merge.
