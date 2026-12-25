# Sync, Backup, Privacy & FAQ

[Docs Hub](../index.md) · [Interactive Online Guide](https://bistutu.github.io/Weave/docs.html#faq) · [简体中文](../zh/faq.md)

## Local-First Architecture

```mermaid
flowchart LR
  UI["Desktop UI<br/>Vue 3 + Hybrid Canvas 2D LOD"] <--> Core["Local Go Core (127.0.0.1)<br/>4096-Step SSE · FTS5 · Open Formats"]
  Core <--> DB[("SQLite WAL Dual Pool<br/>workspace.db (schema v14)")]
  Core <--> Sync["Serverless Op-Log Sync<br/>LocalDir · WebDAV · S3 (AES-256-GCM)<br/>Git-Friendly JSONL"]
  DB --> Snap[".parallel Snapshot (VACUUM INTO)<br/>Markdown · XMind · OPML · Mermaid · HTML"]
```

## Serverless Local-First Multi-Device Sync

> **Important**: Never put a live `workspace.db` directly inside iCloud Drive, Dropbox, or Syncthing — concurrent raw SQLite file sync causes corruption. Weave solves multi-device sync safely with an append-only Op-Log engine.

- **How it works**: Schema v14 uses **Base-62 Fractional Indexing** (`sort_key`, so sibling reorders edit only 1 row), an append-only **`op_log`**, a **20-peer Vector Clock**, entity-level **LWW / Delete-Wins** conflict resolution, and **SHA-256 image deduplication**.
- **Bring Your Own Storage (`Settings → Data & Sync`)**:
  - **Local Directory**: Point to any folder synced by **iCloud Drive**, **Syncthing**, or **Dropbox**.
  - **WebDAV**: Sync directly to Nextcloud, OwnCloud, or any standard WebDAV endpoint.
  - **S3-Compatible Object Storage**: Sync to AWS S3, Cloudflare R2, MinIO, or Backblaze B2.
  - **Optional AES-256-GCM End-to-End Encryption**: Encrypts sync payloads before they leave your machine. All sync credentials and passphrases are stored exclusively in `0600` `runtime/sync-config.json` — **never in `workspace.db` or `.parallel` backups**.
- **Git-Friendly JSONL Sync**: Export and import deterministic JSONL snapshots (`POST /api/v1/sync/jsonl/export` & `/import`) for clean Git diffs across workstations.

## Backup, Open Formats & Recovery

- **`.parallel` full backups (`Settings → Data`)**: Creates a self-contained SQLite snapshot (`VACUUM INTO`) including projects, tasks, notes, dates, tags, dependencies, and original images (explicitly stripping machine-local `tasks_fts`, `op_log`, and `sync_state` tables). **Import Copy** validates images and merges atomically without overwriting existing projects.
- **Automatic Local Snapshots**: Periodically writes `0600` local snapshots (`O_CREATE|O_EXCL`) for effortless point-in-time recovery.
- **Open Formats & Visual Export**: Bidirectional **Markdown**, **XMind (`.xmind`)**, **OPML**, and **Mermaid** import/export, JSON export, plus **SVG**, **PNG**, and self-contained **static HTML roadmap** exports.
- **Persistent Trash & Storage Hygiene (`Settings → Trash`)**: Deleted branches (with images) and projects survive restarts and support **Restore to Inbox**. Click **Empty Trash** (`DELETE /api/v1/trash`) anytime to reclaim disk space via `VACUUM`, archive completed projects, or prune old version history.
- **Single-file SQLite portability**: Quit Weave completely (<kbd>⌘</kbd>+<kbd>Q</kbd> / close app) so WAL checkpoints (`TRUNCATE`), then copy `workspace.db` to move everything, including Trash and Version History.

## Privacy & Security

- **100% local-first & zero telemetry**: No mandatory accounts, no telemetry, no analytics. Network calls occur only if you explicitly configure WebDAV or S3 sync.
- **Strict secret isolation**: Loopback-only (`127.0.0.1`) Go backend with per-session UI tokens; MCP grants (`agent-grant.json`), sync secrets (`sync-config.json`), and `runtime.json` stay in `0600` files outside `workspace.db`.
- Report vulnerabilities privately via [SECURITY.md](../../.github/SECURITY.md).

## FAQ

| Question | Solution |
| --- | --- |
| **macOS says the app cannot be opened or is from an unidentified developer** | Drag `Weave.app` to `/Applications`, right-click it, choose **Open**, and confirm (or allow under **System Settings → Privacy & Security**). Requires **macOS 14+**. |
| **Windows fails to launch or mentions WebView2** | Extract the full ZIP so `Weave.exe` and `parallel-core.exe` stay in the same folder, match **x64** vs **ARM64**, and install [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). |
| **Debian 12 reports missing libraries** | Install with `sudo apt update && sudo apt install ./weave_*.deb` (not bare `dpkg -i`) so GTK 3, WebKitGTK 4.1, and SQLite 3.40.1+ resolve automatically. |
| **Can I sync `workspace.db` directly in iCloud Drive or Dropbox?** | No — never sync an active SQLite database directly. Instead, configure **Settings → Data & Sync → Local Directory** pointing to a folder inside iCloud Drive / Syncthing / Dropbox so Weave exchanges safe Op-Log deltas. |
| **Port `47633` (or `47634` / `47635`) is already in use** | Quit any other running Weave instance (<kbd>⌘</kbd>+<kbd>Q</kbd>). When running the CLI binary directly, pass `-port 0` to pick any free loopback port. |
| **Upgrading from older versions (`0.1`–`0.9`)** | Schema migrations up to v14 run automatically on first launch while preserving tasks, images, dependencies, and ordering. Exporting a `.parallel` backup beforehand is recommended. |
| **MCP client disconnects after restarting Weave on Windows/Linux** | Enable **Remember local MCP grant** in **Settings → Agent** and remove any hardcoded `-port` argument from your client config so `parallel-core agent` auto-discovers the active port from `runtime.json`. |

For GitHub Actions CI/CD and Pages deployment details, see [Release & CI/CD Pipeline](../release-cicd.md). Need more help? Open an issue at [GitHub Issues](https://github.com/Bistutu/Weave/issues).

---

← [AI Agents & Weave Agent Standard v1.0.0](./agent.md) · [Docs Hub](../index.md)
