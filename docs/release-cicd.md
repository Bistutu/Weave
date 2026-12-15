# Release, Website Publishing & CI/CD Pipeline

Weave uses three GitHub Actions workflows to verify every pull request, automatically publish the official website and bilingual documentation to GitHub Pages, and build, verify, and publish desktop releases across all five targets.

## Workflow Architecture

| Workflow | File | Triggers | Purpose |
| --- | --- | --- | --- |
| **CI** | [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) | Push to `main`, PRs, manual dispatch | Frontend typecheck + build + 65 KiB gzip startup budget + TS coverage, static website integrity & Playwright smoke tests, 3-OS Go race + coverage tests, and 5-target desktop packaging smoke builds |
| **Pages** | [`.github/workflows/pages.yml`](../.github/workflows/pages.yml) | Push to `main` (website/docs/tokens paths), manual dispatch | Verifies `site/dist` integrity, runs Playwright Chromium smoke tests on the staged bundle, writes `.nojekyll` + optional `CNAME`, and deploys to GitHub Pages |
| **Release** | [`.github/workflows/release.yml`](../.github/workflows/release.yml) | Tag push (`v*`), manual dispatch (dry-run by default) | Version/tag validation, 5-target release packaging (with Debian 12 glibc floor), binary/notice/checksum verification, manifest generation, and GitHub Release publication |

### Release Targets & Runners

| Target | Runner / Environment | Packaging Script | Output Asset |
| --- | --- | --- | --- |
| macOS 14+ Universal (`arm64` + `x86_64`) | `macos-15` + `librsvg` (`rsvg-convert`) | `tools/package-macos-apps.py --build` | `weave-<ver>-<build>-macos-universal-app.zip` |
| Windows x64 (`amd64`) | `ubuntu-24.04` + Zig `0.15.1` (SHA-256 pinned) | `tools/package-portable.py windows amd64` | `weave-<ver>-<build>-windows-amd64-preview.zip` |
| Windows ARM64 (`arm64`) | `ubuntu-24.04` + Zig `0.15.1` (SHA-256 pinned) | `tools/package-portable.py windows arm64` | `weave-<ver>-<build>-windows-arm64-preview.zip` |
| Linux Debian 12+ x64 (`amd64`) | `ubuntu-24.04` in `debian:12` container | `tools/package-portable.py linux amd64` | `weave_<ver>-<build>_amd64.deb` |
| Linux Debian 12+ ARM64 (`arm64`) | `ubuntu-24.04-arm` in `debian:12` container | `tools/package-portable.py linux arm64` | `weave_<ver>-<build>_arm64.deb` |

> **Why `debian:12` for Linux releases?** Building inside `debian:12` (Bookworm) links against `glibc 2.36`, `libwebkit2gtk-4.1`, and `libsqlite3 >= 3.40.1`, so the generated `.deb` packages install cleanly on Debian 12+, Ubuntu 24.04+, and newer distributions.

---

## Continuous Integration (`ci.yml`)

Every push to `main` and every pull request runs with least-privilege `permissions: contents: read` (and automatically cancels superseded PR runs via `concurrency`):

1. **`frontend`** (`ubuntu-24.04`):
   - `npm ci`, `npx vue-tsc --noEmit`
   - `node tools/build-frontend.mjs` + `node tools/build-frontend.mjs --check-startup` (enforces the **< 65 KiB** startup gzip budget)
   - `npm run test:coverage` (runs all TypeScript unit tests with Node V8 line/branch/function coverage and writes the summary to the GitHub Job Summary)
   - `node tools/check-site.mjs --require-pages-files` (verifies `site/dist` integrity, `ui-tokens.css` & `brand.svg` byte-for-byte sync, relative links/images, JS syntax, `.nojekyll`, `404.html`, and release download markers)
   - `python3 -B -m py_compile tools/*.py` and `python3 -B tests/package-notices.test.py`
   - Uploads `web/dist/` artifact for the Go test matrix.
2. **`site-smoke`** (`ubuntu-24.04`, runs in parallel):
   - Stages `site/dist` into a clean temp directory (`node tools/check-site.mjs --require-pages-files --stage ...`)
   - Caches Playwright Chromium and runs `tests/site-docs.spec.ts --workers=1 --retries=0` against the exact staged bundle (verifies landing page, docs portal, EN/ZH toggle, Light/Dark theme, live canvas demo, search, and mobile layout).
3. **`go-test`** (`ubuntu-24.04`, `macos-15`, `windows-2025`):
   - Runs `go vet ./...` and `go test -race -cover -count=1 ./...` on the root Go module (`CGO_ENABLED=1`) plus `desktop/` (`-tags gtk3` on Linux).
   - On macOS, also compiles and runs `tests/macos-menu.test.m` and `tests/portable-packaging.test.py`.
4. **`build-macos`**, **`build-windows`** (`amd64`, `arm64`), **`build-linux`** (`amd64`, `arm64`):
   - Verifies full desktop packaging on every PR and uploads 7-day preview artifacts.

---

## Official Website & Docs Publishing (`pages.yml`)

The official website (`site/dist/index.html`), bilingual docs portal (`site/dist/docs.html`), and interactive previews live in `site/dist/` as a self-contained static bundle using strictly relative paths so the exact same artifact works at both a GitHub Pages subpath (`https://<owner>.github.io/<repo>/`) and a custom root domain (`https://weave.example.com/`).

### 1. One-Time GitHub Pages Setup

In your GitHub repository:

1. Open **Settings** → **Pages**.
2. Under **Build and deployment** → **Source**, select **GitHub Actions** (do *not* choose "Deploy from a branch").
3. Ensure the `github-pages` environment (**Settings** → **Environments** → **github-pages**) allows deployments from the `main` branch.
4. Push a change under `site/**` or `docs/**` to `main`, or trigger the workflow manually from **Actions** → **Deploy Website & Docs (GitHub Pages)** → **Run workflow**.

### 2. How the Pages Workflow Works

`pages.yml` uses a two-job pipeline (`permissions: contents: read`, `pages: write`, `id-token: write`; `concurrency: group: pages`, `cancel-in-progress: false` so an in-flight deployment is never interrupted):

1. **`build`**:
   - Runs `node tools/check-site.mjs --require-pages-files --stage _site`.
   - Verifies required pages (`index.html`, `docs.html`, `404.html`, `.nojekyll`), byte-identical sync between `web/src/ui-tokens.css` ↔ `site/dist/assets/ui-tokens.css` and `web/public/brand.svg` ↔ `site/dist/assets/brand.svg`, zero broken local links/images, zero root-absolute `/...` paths, valid JS syntax, and intact `<!-- release-downloads:start/end -->` markers.
   - Stages a clean `_site/` artifact (stripping `.DS_Store` / temporary folders, guaranteeing `.nojekyll`, and writing `_site/CNAME` if a custom domain is configured).
   - Runs `tests/site-docs.spec.ts` in headless Chromium against `_site/` before publishing (can be skipped on emergency manual runs via `skip_browser_smoke=true`).
   - Uploads `_site/` via `actions/configure-pages@v5` + `actions/upload-pages-artifact@v3`.
2. **`deploy`** (`needs: build`, `environment: github-pages`):
   - Deploys the verified artifact via `actions/deploy-pages@v4` and publishes the live landing & docs URLs to the Job Summary.

### 3. Configuring a Custom Domain (CNAME)

You do **not** need to commit a hardcoded `CNAME` file to git:

1. Point your DNS records to GitHub Pages:
   - Subdomain (e.g. `weave.example.com`): create a `CNAME` record pointing to `<owner>.github.io`.
   - Apex domain (e.g. `example.com`): create `A` / `AAAA` records per [GitHub Pages custom domain DNS docs](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site).
2. In GitHub, open **Settings** → **Secrets and variables** → **Actions** → **Variables** and add a repository variable:
   - Name: `SITE_CNAME`
   - Value: your bare hostname (for example `weave.example.com`, with no `https://` or trailing `/`)
3. Re-run **Deploy Website & Docs (GitHub Pages)** (or pass `custom_domain` on manual `workflow_dispatch`). `tools/check-site.mjs` validates the hostname and writes `_site/CNAME` automatically.
4. Once DNS propagates, enable **Enforce HTTPS** in **Settings** → **Pages**.

### 4. Local Website Verification & Subpath Preview

Developers and CI run the exact same checker (`tools/check-site.mjs`):

```bash
# Run full static integrity & asset-sync check
npm run site:check

# Start local preview at http://127.0.0.1:4173/
npm run site:preview

# Simulate GitHub Pages project subpath hosting at http://127.0.0.1:4173/weave/
node tools/check-site.mjs --serve --port 4173 --base /weave

# Test staging into a temporary directory (with optional CNAME)
node tools/check-site.mjs --require-pages-files --stage /tmp/weave-pages --cname weave.example.com

# Run Playwright website & docs smoke tests locally
npx playwright test tests/site-docs.spec.ts --workers=1 --retries=0
```

---

## Desktop Release Pipeline (`release.yml`)

### Pipeline Stages

1. **`prepare`**: Syntax-checks `tools/*.py`, validates `package.json` (`version` as `major.minor.patch` and `macosBuildVersion` as a positive integer), and verifies any tag matches `v<version>` (`v0.8.0`, `v0.8.0-40`, or `v0.8.0-rc.1`). Tags containing `-alpha`, `-beta`, `-rc`, or `-preview` are automatically marked as pre-releases.
2. **Parallel packaging**: `package-macos` (also runs `vue-tsc`, `test:coverage`, `check-site.mjs`, `package-notices.test.py`, `portable-packaging.test.py`, and `--check-startup`), `package-windows` (`amd64` / `arm64`), and `package-linux` (`amd64` / `arm64` inside `debian:12`) each build from source, run binary checks, embed third-party notices, and emit per-file `.sha256` receipts.
3. **`publish`** (`permissions: contents: write`):
   - Downloads all 5 platform artifacts and asserts the exact 5 expected package files + 5 `.sha256` receipts are present.
   - Verifies every `.sha256` receipt against the computed SHA-256 hash.
   - Runs structural binary & archive checks from `tools/stage-site-release.py` (`check_mac`, `check_windows`, `check_linux`): Mach-O Universal slices (`arm64` + `x86_64`) and `Info.plist` versions, PE headers/subsystems, `.deb` control metadata and ELF architectures, embedded `package.json` bytes inside every core binary, and non-empty embedded third-party notices (`THIRD_PARTY_NOTICES.txt` / Debian `copyright`).
   - Writes unified `SHA256SUMS.txt` (re-verified with `sha256sum --check`) and `release-manifest.json`, and always uploads the verified `weave-release-<ver>-<build>` workflow artifact (14-day retention).
   - When triggered by a `v*` tag push (or manual dispatch with `publish_release=true`), creates the GitHub Release via `gh release create` with download/install instructions + auto-generated changelog, or updates assets idempotently via `gh release upload --clobber`.

### Running a Dry-Run Release Build

Before tagging a release, verify the entire 5-target pipeline (including Debian 12 containers and binary/notice/checksum verification) without creating a public GitHub Release:

- **GitHub UI**: **Actions** → **Release** → **Run workflow** → leave `publish_release` unchecked (`false`).
- **GitHub CLI**:
  ```bash
  gh workflow run release.yml --ref main -f publish_release=false
  ```

Inspect the attached `weave-release-<ver>-<build>` workflow artifact to review all 5 packages, `SHA256SUMS.txt`, and `release-manifest.json`.

### Cutting a Production Release

1. **Bump versions in `package.json`**:
   - Update `"version"` (e.g. `"0.8.0"`) and increment `"macosBuildVersion"` (e.g. `"40"`).
2. **Run local sanity checks**:
   ```bash
   npm ci
   npm run build
   node tools/build-frontend.mjs --check-startup
   npm run test:coverage
   npm run site:check
   go vet ./... && go test -race -cover ./...
   python3 -B -m py_compile tools/*.py
   python3 -B tests/package-notices.test.py
   python3 -B tests/portable-packaging.test.py
   ```
3. **Merge to `main`** via pull request and confirm all **CI** jobs pass.
4. **Create and push the release tag**:
   ```bash
   git checkout main && git pull --ff-only
   git tag -a v0.8.0 -m "Weave v0.8.0"
   git push origin v0.8.0
   ```
   For a pre-release, tag `v0.8.0-rc.1` (auto-detected as `prerelease: true`).
5. **Verify the live GitHub Release**:
   - Watch the **Release** workflow run (`gh run watch`).
   - Confirm all 7 assets are attached on GitHub Releases: 5 platform packages, `SHA256SUMS.txt`, and `release-manifest.json`.

Manual release trigger from an existing commit:

```bash
gh workflow run release.yml --ref main \
  -f publish_release=true \
  -f prerelease=false \
  -f tag_name=v0.8.0
```

### Verifying Downloaded Packages

```bash
# macOS
shasum -a 256 -c SHA256SUMS.txt --ignore-missing

# Linux
sha256sum -c SHA256SUMS.txt --ignore-missing

# Windows (PowerShell)
Get-FileHash .\weave-0.8.0-40-windows-amd64-preview.zip -Algorithm SHA256
```

---

## Troubleshooting CI, Pages & Releases

| Symptom | Likely Cause | Fix |
| --- | --- | --- |
| `Asset drift: site/dist/assets/ui-tokens.css is not byte-identical to web/src/ui-tokens.css` | App design tokens updated without syncing website copy | Run `cp web/src/ui-tokens.css site/dist/assets/ui-tokens.css` (and `cp web/public/brand.svg site/dist/assets/brand.svg` if the logo changed), then verify with `npm run site:check`. |
| `uses a root-absolute path which breaks GitHub Pages /<repo>/ subpaths` | An HTML/CSS link starts with `/assets/...` or `/docs.html` | Change it to a relative path (`assets/...`, `./docs.html`, `./index.html`). Test locally with `node tools/check-site.mjs --serve --base /weave`. |
| `首屏入口脚本的 gzip 体积须小于 66560 字节` | Startup JS bundle exceeded the 65 KiB gzip budget | Run `node tools/build-frontend.mjs --check-startup`, inspect newly imported modules, and lazy-load secondary dialogs/panels or locale packs via dynamic `import()`. |
| `Pages deploy fails with 404 / environment protection error` | GitHub Pages is not set to **GitHub Actions** or `github-pages` environment blocks the branch | Set **Settings → Pages → Source** to **GitHub Actions** and allow `main` in **Settings → Environments → github-pages**. |
| `Invalid CNAME domain` in `pages.yml` | `SITE_CNAME` variable includes `https://`, a path, or whitespace | Set `SITE_CNAME` to a bare hostname only (e.g. `weave.example.com`). |
| `Tag 'vX.Y.Z' does not match package.json version` in `release.yml` | Git tag does not match `"version"` in `package.json` | Update `"version"` and `"macosBuildVersion"` in `package.json` on `main` before tagging. |
| `Release artifact set mismatch` in `publish` | One platform packaging job failed or produced an unexpected filename | Check the failing `package-*` job log; ensure `package.json` version/build matches across all jobs. |
