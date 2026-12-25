# Release, Website Publishing & CI/CD Pipeline

Weave uses five GitHub Actions workflows plus `.github/release.yml` to verify every pull request, run cross-platform native desktop QA, publish the official website and bilingual documentation to GitHub Pages, cut versioned releases in one click, and verify, attest, and publish desktop releases across all five targets.

## Workflow Architecture

| Workflow | File | Triggers | Purpose |
| --- | --- | --- | --- |
| **CI** | [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) | Push to `main`, PRs, manual dispatch | Frontend typecheck + build + 65 KiB startup budget + TS coverage + site/contract checks + Python packaging/QA tests, 3-OS Go race tests (incl. Linux `libsqlite3,sqlite_fts5` & `TestManifestDrift`), 2-shard Playwright App E2E + CLI/MCP stdio simulation, and 5-target desktop packaging reusing prebuilt `web-dist` |
| **Pages** | [`.github/workflows/pages.yml`](../.github/workflows/pages.yml) | Push to `main` (website/docs/tokens paths), manual dispatch | Verifies `site/dist` integrity & contract manifest, runs Playwright Chromium smoke tests on the staged bundle, writes `.nojekyll` + optional `CNAME`, and deploys to GitHub Pages |
| **Cut Release** | [`.github/workflows/cut-release.yml`](../.github/workflows/cut-release.yml) | Manual dispatch (`bump`: `patch` / `minor` / `major` / `explicit`) | One-click automated release cutter using `tools/prepare-release.py`: validates clean baseline, bumps `package.json` (`version` + `macosBuildVersion`), syncs `contracts/agent-contract.json`, commits & tags `vX.Y.Z` (or opens a release PR if `main` is protected), and dispatches `release.yml` automatically |
| **Release** | [`.github/workflows/release.yml`](../.github/workflows/release.yml) | Tag push (`v*`), manual dispatch (dry-run by default) | Version/tag validation, mandatory `verify` test gate (Go race/FTS5/`libsqlite3`, `TestManifestDrift`, desktop Go, TS coverage, site/Python tests, CLI/MCP simulation, Playwright smoke), 5-target packaging reusing verified `web-dist`, optional macOS signing/notarization, `smoke-packages` binary/`.deb` verification, SLSA build provenance attestation, and idempotent GitHub Release publish with categorized notes (`.github/release.yml`) |
| **Desktop QA** | [`.github/workflows/desktop-qa.yml`](../.github/workflows/desktop-qa.yml) | Manual dispatch, weekly schedule, `v*` tag push | Native desktop shell smoke verification on Windows WebView2 (`tools/verify-windows.ps1`) and Linux Xvfb + WebKitGTK (`tools/verify-linux.sh`) |

### Release Targets & Runners

| Target | Runner / Environment | Packaging Script | Output Asset |
| --- | --- | --- | --- |
| macOS 14+ Universal (`arm64` + `x86_64`) | `macos-15` + `librsvg` (`rsvg-convert`) | `tools/package-macos-apps.py --build --skip-frontend-build` | `weave-<ver>-<build>-macos-universal-app.zip` |
| Windows x64 (`amd64`) | `ubuntu-24.04` + Zig `0.15.1` (SHA-256 pinned) | `tools/package-portable.py windows amd64 --skip-frontend-build` | `weave-<ver>-<build>-windows-amd64-preview.zip` |
| Windows ARM64 (`arm64`) | `ubuntu-24.04` + Zig `0.15.1` (SHA-256 pinned) | `tools/package-portable.py windows arm64 --skip-frontend-build` | `weave-<ver>-<build>-windows-arm64-preview.zip` |
| Linux Debian 12+ x64 (`amd64`) | `ubuntu-24.04` in `debian:12` container | `tools/package-portable.py linux amd64 --skip-frontend-build` | `weave_<ver>-<build>_amd64.deb` |
| Linux Debian 12+ ARM64 (`arm64`) | `ubuntu-24.04-arm` in `debian:12` container | `tools/package-portable.py linux arm64 --skip-frontend-build` | `weave_<ver>-<build>_arm64.deb` |

> **Why `debian:12` for Linux releases?** Building inside `debian:12` (Bookworm) links against `glibc 2.36`, `libwebkit2gtk-4.1`, and `libsqlite3 >= 3.40.1`, so the generated `.deb` packages install cleanly on Debian 12+, Ubuntu 24.04+, and newer distributions. Each `.deb` also installs `/usr/bin/weave -> /usr/lib/parallel-workspace/parallel-core` so `weave mcp install/status/doctor` works immediately on `$PATH`, and registers `MimeType=x-scheme-handler/weave;` with `Exec=... %u` in the desktop entry.

---

## Continuous Integration (`ci.yml`)

Every push to `main` and every pull request runs with least-privilege `permissions: contents: read` (and cancels superseded PR runs via `concurrency`):

1. **`frontend`** (`ubuntu-24.04`):
   - `npm ci`, `npx vue-tsc --noEmit`
   - `node tools/build-frontend.mjs` + `node tools/build-frontend.mjs --check-startup` (enforces the **< 65 KiB** startup gzip budget)
   - `npm run test:coverage` (Node V8 line/branch/function coverage written to the Job Summary)
   - `node tools/check-site.mjs --require-pages-files` (verifies `site/dist` integrity, `ui-tokens.css` & `brand.svg` byte-sync, relative links/images, JS syntax, `.nojekyll`, `404.html`, release download markers, stale `Schema v13`/`256-step SSE` guards, and `contracts/agent-contract.json` invariants)
   - `python3 -B -m py_compile tools/*.py tests/*.py`
   - `python3 -B tests/package-notices.test.py`, `python3 -B tests/portable-packaging.test.py`, and `python3 -B tests/verify-qa.test.py`
   - Uploads `web-dist` (`web/dist/`) and `vue-license` (`node_modules/vue/LICENSE`) so all downstream build jobs skip redundant `npm ci` + `npm run build` while still verifying embedded frontend bytes via `tools/verified_frontend.py`.
2. **`site-smoke`** (`ubuntu-24.04`, runs in parallel):
   - Stages `site/dist` (`node tools/check-site.mjs --require-pages-files --stage ...`) and runs `tests/site-docs.spec.ts` in headless Chromium.
3. **`go-test`** (`ubuntu-24.04`, `macos-15`, `windows-2025`):
   - Runs `go test -count=1 -v -run TestManifestDrift ./internal/agent`.
   - Runs `go vet` + `go test -race -cover -count=1 ./...` across default and `sqlite_fts5` build tags on all 3 OSes, plus **`libsqlite3,sqlite_fts5`** on Linux to match the exact Linux production SQLite build.
   - Runs `desktop/` Go vet & race tests (`-tags gtk3` on Linux, including `parallel-winres` PE round-trip tests).
   - On macOS, compiles and runs `tests/macos-menu.test.m` and `tests/portable-packaging.test.py`.
4. **`app-e2e`** (`ubuntu-24.04`, 2 shards):
   - Builds `.parallel` (`-tags sqlite_fts5`), runs full-stack CLI + HTTP `/api/health` + `0600` `runtime.json` + `mcp doctor` + live stdio MCP JSON-RPC simulation via `tools/verify-local.py --stage simulate`, and executes all 20 functional/regression app Playwright specs (`PARALLEL_CAPTURE_ONLY=1`).
5. **`build-macos`**, **`build-windows`** (`amd64`, `arm64`), **`build-linux`** (`amd64`, `arm64`):
   - Reuse the `web-dist` and `vue-license` artifacts with `PARALLEL_PREBUILT_WEB_DIST=1` and `--skip-frontend-build` (verifying embedded assets in every compiled core binary), and upload 7-day preview artifacts.

---

## Official Website & Docs Publishing (`pages.yml`)

The official website (`site/dist/index.html`), bilingual docs portal (`site/dist/docs.html`), and interactive previews live in `site/dist/` as a self-contained static bundle using strictly relative paths so the exact same artifact works at both a GitHub Pages subpath (`https://<owner>.github.io/<repo>/`) and a custom root domain (`https://weave.example.com/`).

### Live Release Download Hydration

You do **not** need to redeploy GitHub Pages after every desktop release. `site/dist/site.js` fetches `https://api.github.com/repos/Bistutu/Weave/releases/latest` at runtime (cached for 15 minutes in `localStorage` with a direct GitHub Releases fallback), automatically recommends the visitor's OS & CPU architecture (macOS Universal, Windows x64/ARM64, Linux `.deb` amd64/arm64), displays the live tag & file sizes, and links `SHA256SUMS.txt`.

### 1. One-Time GitHub Pages Setup

1. Open **Settings** → **Pages**.
2. Under **Build and deployment** → **Source**, select **GitHub Actions**.
3. Ensure the `github-pages` environment (**Settings** → **Environments** → **github-pages**) allows deployments from `main`.
4. Push a change under `site/**` or `docs/**` to `main`, or trigger **Deploy Website & Docs (GitHub Pages)** manually.

### 2. Configuring a Custom Domain (CNAME)

1. Point DNS (`CNAME` for subdomain or `A`/`AAAA` for apex) to GitHub Pages.
2. Add repository variable `SITE_CNAME` under **Settings** → **Secrets and variables** → **Actions** → **Variables** with the bare hostname (e.g. `weave.example.com`).
3. Re-run **Deploy Website & Docs (GitHub Pages)** (or pass `custom_domain` on dispatch). `tools/check-site.mjs` validates the hostname and writes `_site/CNAME`.

### 3. Local Website Verification & Subpath Preview

```bash
# Run full static integrity, asset-sync & contract manifest check
npm run site:check

# Start local preview at http://127.0.0.1:4173/
npm run site:preview

# Simulate GitHub Pages project subpath hosting at http://127.0.0.1:4173/weave/
node tools/check-site.mjs --serve --port 4173 --base /weave

# Run Playwright website & docs smoke tests locally
npx playwright test tests/site-docs.spec.ts --workers=1 --retries=0
```

---

## Automated Release Pipeline (`cut-release.yml` & `release.yml`)

### Option A: One-Click Automated Release (`cut-release.yml`)

Run **Actions** → **Cut Release** → **Run workflow** (or use `gh workflow run`):

```bash
# 1. Dry-run preview (default: dry_run=true — inspects next version, build, and tag safely)
gh workflow run cut-release.yml --ref main -f bump=patch -f dry_run=true

# 2. Cut & publish a patch release (bumps package.json + contracts/agent-contract.json,
#    commits, pushes annotated tag vX.Y.Z, and automatically triggers release.yml)
gh workflow run cut-release.yml --ref main -f bump=patch -f dry_run=false -f push_tag=true

# 3. Cut a minor pre-release (e.g. v1.1.0-rc.1)
gh workflow run cut-release.yml --ref main \
  -f bump=minor -f prerelease=true -f prerelease_suffix=rc.1 -f dry_run=false

# 4. Cut an explicit version via Release PR (for branch-protected main)
gh workflow run cut-release.yml --ref main \
  -f bump=explicit -f explicit_version=1.2.0 -f dry_run=false -f create_pr=true
```

> **Branch protection & workflow chaining**: If direct push to `main` is blocked by branch protection, `cut-release.yml` automatically falls back to creating `release/<tag>` and opening a Pull Request with ready-to-run tag commands. When pushing directly with `GITHUB_TOKEN`, it explicitly dispatches `release.yml` on the new tag ref (`gh workflow run release.yml --ref <tag> -f publish_release=true`) so GitHub's token recursion guard never blocks release publication.

### Option B: Local Release Preparation (`tools/prepare-release.py`)

```bash
# Preview the bump locally
python3 tools/prepare-release.py --bump patch --dry-run

# Apply bump, sync contracts/agent-contract.json, validate, commit, and create annotated tag
python3 tools/prepare-release.py --bump patch --commit --create-tag

# Push main and the tag to trigger release.yml
git push origin main v1.0.1
```

### Release Pipeline Stages (`release.yml`)

1. **`prepare`**: Syntax-checks `tools/*.py` & `tests/*.py`, validates `package.json` (`version` as `major.minor.patch` and `macosBuildVersion` as a positive integer), and verifies any tag matches `v<version>` (`v1.0.0`, `v1.0.0-42`, or `v1.0.0-rc.1`). Tags containing `-alpha`, `-beta`, `-rc`, or `-preview` are automatically marked as pre-releases.
2. **`verify` (Mandatory Pre-Release Gate)**:
   - Runs `vue-tsc`, `build-frontend`, 65 KiB startup budget check, `npm run test:coverage`, `check-site.mjs --require-pages-files`, all 3 Python test suites (`package-notices`, `portable-packaging`, `verify-qa`).
   - Runs `TestManifestDrift`, `go vet` + `go test -race -cover` across default, `sqlite_fts5`, and `libsqlite3,sqlite_fts5`, plus `desktop/` Go tests (`-tags gtk3`).
   - Builds `.parallel`, runs full-stack CLI/HTTP/MCP stdio simulation (`tools/verify-local.py --stage simulate`), and runs Playwright app + site smoke specs.
   - Uploads verified `web-dist` and `vue-license` artifacts for all 5 platform packagers.
3. **Parallel packaging** (`needs: [prepare, verify]`):
   - `package-macos` (runs `tests/macos-menu.test.m`, builds Universal `.app` archive reusing `web-dist`, runs optional Developer ID signing & Apple notarization when `APPLE_DEVELOPER_ID_CERT_P12` + `APPLE_DEVELOPER_ID_IDENTITY` secrets exist, and smoke-tests the packaged `WeaveCore` binary).
   - `package-windows` (`amd64` / `arm64`, reusing `web-dist` with Zig `0.15.1` and `parallel-winres` icon/version verification).
   - `package-linux` (`amd64` / `arm64` inside `debian:12`, reusing `web-dist`, installing `/usr/bin/weave` CLI symlink and `weave://` `.desktop` handler).
4. **`smoke-packages`**:
   - Verifies Linux `.deb` contents with `dpkg-deb -I` / `dpkg-deb -c` (`/usr/bin/weave` symlink, `.desktop` `%u` & `MimeType`, binaries, copyright notice) and runs `tools/verify-local.py --stage simulate` directly against the extracted Linux `parallel-core` binary!
5. **`publish`** (`permissions: contents: write, id-token: write, attestations: write`):
   - Asserts all 5 packages + 5 `.sha256` receipts, verifies binary architecture/metadata/embedded notices via `tools/stage-site-release.py`, generates `SHA256SUMS.txt` and `release-manifest.json`, and uploads `weave-release-<ver>-<build>` (14-day retention).
   - Publishes SLSA build provenance attestations via `actions/attest-build-provenance@v2`.
   - Creates or idempotently updates the GitHub Release (`gh release upload --clobber` + `gh release edit --title --notes-file --prerelease=...` on re-runs) with categorized changelog sections configured in [`.github/release.yml`](../.github/release.yml).

### Optional macOS Developer ID Signing & Notarization Secrets

By default, macOS releases are cleanly ad-hoc signed. To enable Developer ID signing and notarization automatically on release runs, add these repository secrets:

| Secret | Required For |
| --- | --- |
| `APPLE_DEVELOPER_ID_CERT_P12` | Base64-encoded Developer ID Application `.p12` certificate |
| `APPLE_DEVELOPER_ID_CERT_PASSWORD` | Password for the `.p12` file |
| `APPLE_DEVELOPER_ID_IDENTITY` | Signing identity name (e.g. `Developer ID Application: ...`) |
| `APPLE_NOTARY_APPLE_ID` | Apple ID email for `xcrun notarytool` (optional) |
| `APPLE_NOTARY_PASSWORD` | App-specific password for notarization (optional) |
| `APPLE_NOTARY_TEAM_ID` | 10-character Apple Developer Team ID (optional) |

### Running a Dry-Run Release Build

```bash
gh workflow run release.yml --ref main -f publish_release=false
```

Manual release trigger from an existing commit:

```bash
gh workflow run release.yml --ref main \
  -f publish_release=true \
  -f prerelease=false \
  -f tag_name=v1.0.1
```

### Local Full-Stack Verification (`tools/verify-local.py`)

Run the unified cross-platform local verification suite (Linux & macOS) before pushing or cutting a release:

```bash
# Full local suite: static -> go (race/FTS5/libsqlite3) -> frontend -> python -> binary/MCP simulation -> Playwright smoke
python3 tools/verify-local.py

# Fast inner-loop check (skips redundant default Go tag)
python3 tools/verify-local.py --quick

# Run specific stages only
python3 tools/verify-local.py --stage static --stage python --stage simulate
```

### Verifying Downloaded Packages

```bash
# macOS
shasum -a 256 -c SHA256SUMS.txt --ignore-missing

# Linux
sha256sum -c SHA256SUMS.txt --ignore-missing

# Windows (PowerShell)
Get-FileHash .\weave-1.0.0-42-windows-amd64-preview.zip -Algorithm SHA256

# Optional: verify GitHub SLSA build provenance attestation
gh attestation verify ./weave_1.0.0-42_amd64.deb --repo Bistutu/Weave
```

---

## Troubleshooting CI, Pages & Releases

| Symptom | Likely Cause | Fix |
| --- | --- | --- |
| `Asset drift: site/dist/assets/ui-tokens.css is not byte-identical to web/src/ui-tokens.css` | App design tokens updated without syncing website copy | Run `cp web/src/ui-tokens.css site/dist/assets/ui-tokens.css` (and `cp web/public/brand.svg site/dist/assets/brand.svg` if the logo changed), then verify with `npm run site:check`. |
| `contracts/agent-contract.json drifted from agentcontract.BuildManifest` | `internal/agentcontract/` edited without regenerating manifest | Run `go run . mcp schema > contracts/agent-contract.json` and re-run `go test -count=1 ./internal/agentcontract/... ./internal/agent/...`. |
| `uses a root-absolute path which breaks GitHub Pages /<repo>/ subpaths` | An HTML/CSS link starts with `/assets/...` or `/docs.html` | Change it to a relative path (`assets/...`, `./docs.html`, `./index.html`). Test locally with `node tools/check-site.mjs --serve --base /weave`. |
| `首屏入口脚本的 gzip 体积须小于 66560 字节` | Startup JS bundle exceeded the 65 KiB gzip budget | Run `node tools/build-frontend.mjs --check-startup`, inspect newly imported modules, and lazy-load secondary dialogs/panels or locale packs via dynamic `import()`. |
| `Pages deploy fails with 404 / environment protection error` | GitHub Pages is not set to **GitHub Actions** or `github-pages` environment blocks the branch | Set **Settings → Pages → Source** to **GitHub Actions** and allow `main` in **Settings → Environments → github-pages**. |
| `Invalid CNAME domain` in `pages.yml` | `SITE_CNAME` variable includes `https://`, a path, or whitespace | Set `SITE_CNAME` to a bare hostname only (e.g. `weave.example.com`). |
| `Tag 'vX.Y.Z' does not match package.json version` in `release.yml` | Git tag does not match `"version"` in `package.json` | Use `cut-release.yml` or `tools/prepare-release.py` to bump `package.json` cleanly before tagging. |
| `Release artifact set mismatch` in `publish` | One platform packaging job failed or produced an unexpected filename | Check the failing `package-*` job log; ensure `package.json` version/build matches across all jobs. |
