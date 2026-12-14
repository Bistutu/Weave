# Release & CI/CD Pipeline

Weave uses three GitHub Actions workflows to verify every pull request, build and verify installers for all five desktop targets, publish GitHub Releases, and deploy the static website.

## Workflow Architecture

| Workflow | File | Triggers | Purpose |
| --- | --- | --- | --- |
| **CI** | [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) | Push to `main`, PRs, manual dispatch | Typecheck, frontend build + gzip budget, unit tests, 3-OS Go race tests, and 5-target packaging smoke builds |
| **Release** | [`.github/workflows/release.yml`](../.github/workflows/release.yml) | Tag push (`v*`), manual dispatch | Version/tag validation, 5-target release packaging (with Debian 12 glibc floor), binary/checksum verification, manifest generation, and GitHub Release publication |
| **Pages** | [`.github/workflows/pages.yml`](../.github/workflows/pages.yml) | Push to `main`, manual dispatch | Deploys `site/dist` to GitHub Pages |

### Release Targets & Runners

| Target | Runner / Environment | Packaging Script | Output Asset |
| --- | --- | --- | --- |
| macOS 14+ Universal (`arm64` + `x86_64`) | `macos-15` + `librsvg` (`rsvg-convert`) | `tools/package-macos-apps.py --build` | `weave-<ver>-<build>-macos-universal-app.zip` |
| Windows x64 (`amd64`) | `ubuntu-24.04` + Zig `0.15.1` (SHA-256 pinned) | `tools/package-portable.py windows amd64` | `weave-<ver>-<build>-windows-amd64-preview.zip` |
| Windows ARM64 (`arm64`) | `ubuntu-24.04` + Zig `0.15.1` (SHA-256 pinned) | `tools/package-portable.py windows arm64` | `weave-<ver>-<build>-windows-arm64-preview.zip` |
| Linux Debian 12+ x64 (`amd64`) | `ubuntu-24.04` in `debian:12` container | `tools/package-portable.py linux amd64` | `weave_<ver>-<build>_amd64.deb` |
| Linux Debian 12+ ARM64 (`arm64`) | `ubuntu-24.04-arm` in `debian:12` container | `tools/package-portable.py linux arm64` | `weave_<ver>-<build>_arm64.deb` |

> **Why `debian:12` for Linux releases?** Building inside `debian:12` (Bookworm) links against `glibc 2.36`, `libwebkit2gtk-4.1`, and `libsqlite3 >= 3.40.1`, so the generated `.deb` packages install cleanly on Debian 12+, Ubuntu 24.04+, and newer distributions.

## Continuous Integration (`ci.yml`)

Every push to `main` and every pull request runs 9 jobs with `permissions: contents: read` (and cancels superseded PR runs automatically):

1. **`frontend`** (`ubuntu-24.04`): `npm ci`, `npx vue-tsc --noEmit`, `node tools/build-frontend.mjs` (enforces the 65 KiB startup gzip budget), `npm run test:unit`, `python3 -B -m py_compile tools/*.py`, and `python3 -B tests/package-notices.test.py`. Uploads `web/dist/` for the Go test matrix.
2. **`go-test`** (`ubuntu-24.04`, `macos-15`, `windows-2025`): Runs `go vet ./...` and `go test -race -count=1 ./...` on the root Go module (`CGO_ENABLED=1`) plus `desktop/` (`-tags gtk3` on Linux). On macOS, also compiles and runs `tests/macos-menu.test.m` and `tests/portable-packaging.test.py`.
3. **`build-macos`**, **`build-windows`** (`amd64`, `arm64`), **`build-linux`** (`amd64`, `arm64`): Verifies full desktop packaging on every PR and uploads 7-day preview artifacts.

## Release Verification (`release.yml`)

1. **`prepare`**: Syntax-checks `tools/*.py`, validates `package.json` (`version` as `major.minor.patch` and `macosBuildVersion` as a positive integer), and ensures any tag starts with `v<version>` (`v0.7.9`, `v0.7.9-39`, or `v0.7.9-rc.1`). Tags containing `-alpha`, `-beta`, `-rc`, or `-preview` are automatically marked as pre-releases.
2. **Parallel packaging**: `package-macos`, `package-windows` (`amd64` / `arm64`), and `package-linux` (`amd64` / `arm64`) each build from source, run binary header checks, embed `THIRD_PARTY_NOTICES.txt`, and emit a per-file `.sha256` receipt.
3. **`publish`** (`permissions: contents: write`):
   - Downloads all 5 platform artifacts and asserts the exact 5 expected package files + 5 `.sha256` receipts are present.
   - Verifies every `.sha256` receipt against the computed SHA-256 hash.
   - Runs structural binary & archive checks from `tools/stage-site-release.py` (`check_mac`, `check_windows`, `check_linux`): Mach-O Universal slices (`arm64` + `x86_64`) and `Info.plist` versions, PE headers/subsystems, `.deb` control metadata and ELF architectures, and embedded `package.json` bytes inside every core binary.
   - Writes unified `SHA256SUMS.txt` (re-checked with `sha256sum --check`) and machine-readable `release-manifest.json`, and uploads the combined `weave-release-<ver>-<build>` workflow artifact (14-day retention).
   - When triggered by a `v*` tag push (or manual dispatch with `publish_release=true`), creates the GitHub Release via `gh release create` with a download/install table + auto-generated changelog, or updates assets idempotently with `gh release upload --clobber`.

## Running a Dry-Run Release Build

Before tagging a release, you can verify the entire 5-target pipeline (including Debian 12 containers and checksum/manifest verification) without publishing a GitHub Release:

- **GitHub UI**: **Actions** → **Release** → **Run workflow** → leave `publish_release` unchecked (`false`).
- **GitHub CLI**:
  ```bash
  gh workflow run release.yml --ref main -f publish_release=false
  ```

Inspect the resulting `weave-release-<ver>-<build>` artifact attached to the workflow run to verify all 5 packages, `SHA256SUMS.txt`, and `release-manifest.json`.

## Cutting a Production Release

1. **Bump versions in `package.json`**:
   - Update `"version"` (e.g. `"0.8.0"`) and increment `"macosBuildVersion"` (e.g. `"40"`).
2. **Run local sanity checks**:
   ```bash
   npm ci
   npm run build
   npm run test:unit
   go test ./...
   python3 -B -m py_compile tools/*.py
   python3 -B tests/package-notices.test.py
   ```
3. **Merge to `main`** via pull request and confirm all 9 **CI** jobs pass.
4. **Create and push the release tag**:
   ```bash
   git checkout main && git pull --ff-only
   git tag -a v0.8.0 -m "Weave v0.8.0"
   git push origin v0.8.0
   ```
   For a pre-release, tag `v0.8.0-rc.1` (auto-detected as `prerelease: true`).
5. **Verify the live GitHub Release**:
   - Watch the **Release** workflow run (`gh run watch`).
   - Confirm all 7 assets are attached on the GitHub Releases page: 5 platform packages, `SHA256SUMS.txt`, and `release-manifest.json`.

You can also trigger a manual release from an existing commit using `workflow_dispatch`:

```bash
gh workflow run release.yml --ref main \
  -f publish_release=true \
  -f prerelease=false \
  -f tag_name=v0.8.0
```

## Verifying Downloaded Packages

```bash
# macOS
shasum -a 256 -c SHA256SUMS.txt --ignore-missing

# Linux
sha256sum -c SHA256SUMS.txt --ignore-missing

# Windows (PowerShell)
Get-FileHash .\weave-0.7.9-39-windows-amd64-preview.zip -Algorithm SHA256
```

## Reusing This Pattern in Other Desktop Repos

This pipeline is intentionally self-contained and easy to adapt to other Go/WebView/Wails/Electron/Tauri desktop projects:

1. **Least-privilege permissions**: Declare `permissions: contents: read` at the workflow root and grant `contents: write` only on the final `publish` job.
2. **Pinned toolchains**: Pin Node, Go, and cross-compiler archives (e.g. Zig with an explicit `sha256sum --check`) in top-level `env:` so builds stay reproducible.
3. **Linux glibc floor**: Build `.deb` (or AppImage) release artifacts inside a `debian:12` container on `ubuntu-24.04` (`amd64`) and `ubuntu-24.04-arm` (`arm64`) rather than directly on newer Ubuntu hosts.
4. **Windows CGO cross-compilation on Linux**: Use `zig cc -target x86_64-windows-gnu` / `aarch64-windows-gnu` on fast `ubuntu-24.04` runners for CGO components (like SQLite), while keeping pure-Go launchers (`CGO_ENABLED=0`) with embedded Windows `.syso` resources.
5. **Verify before publish**: Always run a final `publish` fan-in job that validates the exact expected asset set, per-file `.sha256` receipts, binary headers/architectures, and embedded version metadata before touching GitHub Releases, and always upload the verified bundle as a workflow artifact for dry-run inspection.
