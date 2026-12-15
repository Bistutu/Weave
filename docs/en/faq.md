# Backup, Privacy & FAQ

[Docs Hub](../index.md) · [Interactive Online Guide](https://bistutu.github.io/Weave/docs.html#faq) · [简体中文](../zh/faq.md)

## Local-First Architecture

```mermaid
flowchart LR
  UI["Desktop UI<br/>Vue 3 + Canvas 2D"] <--> Core["Local Go Core<br/>127.0.0.1 Loopback"]
  Core <--> DB[("SQLite workspace.db<br/>Tasks · Images · Trash · History")]
  DB --> Snap[".parallel Snapshot<br/>(VACUUM INTO)"]
  DB --> Json["JSON Export"]
```

## Backup & Recovery

- **`.parallel` full backups (`Settings → Data`)**: Creates a self-contained SQLite snapshot (`VACUUM INTO`) including projects, tasks, notes, dependencies, and original images. **Import Copy** validates images and adds projects atomically without overwriting existing ones (duplicate names receive a **Copy** suffix); interrupted imports recover cleanly via stored receipts.
- **JSON export (`Settings → Data`)**: Exports readable projects, tasks, notes, links, and dependencies (without image binaries).
- **Persistent Trash (`Settings → Trash`)**: Deleted branches (with images) and projects survive restarts. If a branch's original parent or project was deleted, choose **Restore to Inbox**.
- **Single-file SQLite portability**: Quit Weave completely (<kbd>⌘</kbd>+<kbd>Q</kbd> / close app) and copy `workspace.db` to back up everything, including Trash and Version History.

## Privacy & Security

- **100% local-first & zero telemetry**: No accounts, no cloud sync, no analytics, and no outbound requests from the core app.
- **Loopback-only backend**: Binds strictly to `127.0.0.1` with per-session tokens and graceful 5-second transactional shutdown.
- Report vulnerabilities privately via [SECURITY.md](../../.github/SECURITY.md).

## FAQ

| Question | Solution |
| --- | --- |
| **macOS says the app cannot be opened or is from an unidentified developer** | Drag `Weave.app` to `/Applications`, right-click it, choose **Open**, and confirm (or allow under **System Settings → Privacy & Security**). Requires **macOS 14+**. |
| **Windows fails to launch or mentions WebView2** | Extract the full ZIP so `Weave.exe` and `parallel-core.exe` stay in the same folder, match **x64** vs **ARM64**, and install [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). |
| **Debian 12 reports missing libraries** | Install with `sudo apt update && sudo apt install ./weave_*.deb` (not bare `dpkg -i`) so GTK 3, WebKitGTK 4.1, and SQLite 3.40.1+ resolve automatically. |
| **Port `47633` (or `47634` / `47635`) is already in use** | Quit any other running Weave instance (<kbd>⌘</kbd>+<kbd>Q</kbd>). When running the CLI binary directly, pass `-port 0` to pick any free loopback port. |
| **Upgrading from `0.1` or `0.4`** | Migrations run automatically on first launch while preserving tasks, dependencies, and ordering. Exporting a `.parallel` backup beforehand is recommended. |
| **MCP client says token is invalid or cannot connect** | Keep Weave open, verify `-port` matches your running profile (`47633` / `47634` / `47635`), and re-copy the config from **Settings → Agent** after toggling permissions or restarting Weave. |

For GitHub Actions CI/CD and Pages deployment details, see [Release & CI/CD Pipeline](../release-cicd.md). Need more help? Open an issue at [GitHub Issues](https://github.com/Bistutu/Weave/issues).

---

← [AI Agents & MCP](./agent.md) · [Docs Hub](../index.md)
