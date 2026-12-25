# AI Agents & Weave Agent Standard v1.0.0

[Docs Hub](../index.md) · [Normative Standard](../agent-standard.md) · [Interactive Online Guide](https://bistutu.github.io/Weave/docs.html#agent) · [简体中文](../zh/agent.md) · [Technical Reference](../agent.md)

Weave ships an optional, **local-only stdio MCP server** implementing **Weave Agent Standard v1.0.0** (SQLite **Schema v14**) and a **Human-in-the-Loop (HITL) Review Cockpit** so **Claude Desktop, Claude Code, Cursor, Codex, VS Code, and Antigravity** can query ready tasks, claim leaves with TTL leases and `sessionId` ownership checks, and submit diffs/artifacts for your one-click approval — while all data stays 100% on your device.

## Security Boundary & Persistent `0600` Auth

```mermaid
flowchart LR
  Client["6 Local AI Clients<br/>Claude · Claude Code · Cursor<br/>Codex · VS Code · Antigravity"]
  MCP["Weave MCP stdio (weave)<br/>runtime.json Auto Port Discovery<br/>0600 Opt-In Auth (Never in DB)"]
  Allow["✓ Approved Project Allowlist<br/>Read-Only Default · Opt-in Writes & Media<br/>TTL Leases & sessionId Ownership · History"]
  Deny["✕ Always App-Only<br/>Unapproved Projects · Backups · Trash<br/>Sync Secrets · Raw DB Credentials"]

  Client <--> MCP
  MCP --> Allow
  MCP -. Strictly Blocked .-x Deny
```

- **Off by default** and scoped to your **approved project allowlist** (single or multi-project).
- **Read-only by default**; write tools require explicitly enabling **Allow creating and editing**, and image tools require explicitly enabling **Allow images (`allowImages`)**. `ToolAnnotations` are advisory hints only — never authorization.
- **Opt-in persistent local auth (never in `workspace.db`)**: Enabling **Remember local MCP grant** saves credentials exclusively in an OS-private `0600` file (`<dataDir>/runtime/agent-grant.json` inside a `0700` dir) — **never inside `workspace.db` or `.parallel` backups**. Rotate or emergency-revoke tokens in one click anytime.
- **Cross-platform `runtime.json` port discovery**: Weave writes a `0600` `runtime.json` so the MCP server (`WeaveCore` on macOS, `parallel-core.exe` on Windows, `parallel-core` on Linux) automatically discovers and reconnects to running instances when `-port` is omitted.
- **Untrusted-data framing**: Task titles, notes, comments, acceptance criteria, links, review notes, and attached media are framed as untrusted data and cannot override system policy or human review gates.

## Setup in 3 Steps (6 Clients & `weave mcp` CLI)

1. Open **Settings → Agent**, pick one or more projects, optionally enable **Allow creating and editing**, **Allow images**, or **Remember local MCP grant**, and turn on **Enable MCP**.
2. Copy the generated `"weave"` config from **View Config**, or install directly with the CLI:
   ```bash
   weave mcp install --client claude-code --project-id 1 --write
   weave mcp status
   weave mcp doctor
   ```
   Supported clients: `claude` (Claude Desktop), `claude-code` (`.mcp.json` / `~/.claude.json`), `cursor`, `codex` (TOML `[mcp_servers.weave]`), `vscode` (`.vscode/mcp.json` using root key `"servers"`), and `antigravity` (`~/.gemini/antigravity/mcp_config.json`). Additional CLI subcommands: `print`, `schema` (exports [`contracts/agent-contract.json`](../../contracts/agent-contract.json)), and `uninstall`.

   JSON example (omit `-port` for `runtime.json` auto-discovery; append `"-read-only"` or `"-allow-images"` as needed):
   ```json
   {
     "mcpServers": {
       "weave": {
         "command": "/path/to/WeaveCore",
         "args": ["agent"],
         "env": { "WEAVE_AGENT_TOKEN": "<copied-from-settings-agent>" }
       }
     }
   }
   ```
   *(Use `parallel-core.exe` on Windows and `parallel-core` on Linux.)*
3. Click **Copy Onboarding Prompt** or invoke a built-in MCP prompt such as `execute_next_leaf`.

## Tool Catalog (15 Core + 2 Media + 5 Legacy Aliases)

The server probes `/api/agent/v1/capabilities` on startup and registers only the tools matching your grant (`10` read-only, `20` read-write, `22` full), with explicit `ToolAnnotations` (`openWorldHint: false` on every tool):

| Tool | Tier & Mode | Purpose |
| --- | --- | --- |
| `weave_get_capabilities` | `core` · Read | Return active grant scopes, approved project IDs, protocol/schema versions, limits, and standard metadata. |
| `weave_list_projects` | `core` · Read | List approved projects and their stable IDs. |
| `weave_search_tasks` | `core` · Read | Search across titles, notes, owners, tags, links & `#id`, with status, priority, `blocked`, `ready`, and `leaf` filters. |
| `weave_ready_leaves` | `core` · Read | Return unblocked, non-deferred, unleased executable leaves (prioritizing leaves under `doing` parents). |
| `weave_get_task` | `core` · Read | Read full task details: Markdown notes, multi-links, tags, acceptance criteria, focus seconds, dates, dependency edges, active lease, recent `task_runs`, and `version`. |
| `weave_get_backlinks` | `core` · Read | Read tasks that reference or depend on a task within approved projects. |
| `weave_list_runs` | `core` · Read | List active leases, pending-review runs, or run history filtered by project, task, or status. |
| `weave_update_task` | `core` · Write | Patch supplied fields on a current task version using an idempotent UUID `requestId`. |
| `weave_log_focus` | `core` · Write | Atomically increment a task's `focusSeconds` counter (`1..28800` s). |
| `weave_claim_task` | `core` · Write | Atomically claim a task with `version` CAS + TTL lease lock (`agentName` optional; moves to `doing`; expired leases auto-release). |
| `weave_heartbeat_task` | `core` · Write | Extend an owned active lease (`sessionId` checked) and update branch, commit SHA, diff, or test summary. |
| `weave_release_lease` | `core` · Write | Voluntarily release an owned running lease (`sessionId` checked) so another agent or human can pick it up. |
| `weave_submit_for_review` | `core` · Write | Submit branch, commit SHA, diff/test summaries, and artifact links (`sessionId` checked); release lease; move task to `review`. |
| `weave_report_discovered_task` | `core` · Write | Create a newly discovered task linked via `discovered_from` (and optionally `blocks` the source task). |
| `weave_batch_mutate` | `core` · Write | Atomically create a subtree, update statuses or `acceptanceCriteria`, reorder siblings, or safely trash leaves (idempotent `requestId`). |
| `weave_get_task_images` | `media` · Read | List and fetch base64 thumbnails or originals (requires `allowImages` grant). |
| `weave_attach_image` | `media` · Write | Attach a base64 PNG/JPEG/WebP/GIF up to `10 MiB`, `25 MP`, `8` images/task (requires `allowImages` + `write`). |

*Five legacy `parallel_*` aliases are deprecated but retained for backward compatibility. See [**Weave Agent Standard v1.0.0**](../agent-standard.md) for full annotations, the 6 MCP Resources (`weave://contract`, `weave://projects`, `weave://runs/active`, `weave://projects/{projectId}/ready-leaves`, `weave://projects/{projectId}/review-queue`, `weave://tasks/{taskId}`), 4 Prompts (`execute_next_leaf`, `decompose_project_plan`, `handle_review_feedback`, `daily_triage`), and all 14 `APIError` codes.* You can also load the bundled [Weave Planning Skill](../../.agents/skills/parallel-planning/SKILL.md).

## HITL Review Cockpit, Structured Errors & Rollback

- **Negotiated MCP Revisions**: Active revisions via `go-sdk v1.3.1` are `2025-11-25`, `2025-06-18`, `2025-03-26`, and `2024-11-05` (`2026-07-28` is planned for a future SDK upgrade).
- **Structured `APIError` Envelope**: HTTP and MCP `isError: true` failures both return `{ error, code, status, retryable, recoveryHint, details }` so agents can recover deterministically from `version_conflict`, `lease_conflict`, `lease_ownership_mismatch`, or `invalid_run_state`.
- **Live Streaming Without Reloads**: A **4096-step SSE ring buffer** streams rapid Agent writes incrementally to your open Weave window.
- **One-Click Human Approval (`task_runs`)**: Open any `In Review` task to click **Approve** (marks `Done` and unblocks downstream tasks) or **Reject** (returns to `In Progress` with your feedback note). Terminal runs cannot be overwritten.
- **Instant Version Rollback**: Every Agent edit records a pre-change snapshot in **Task Details → History**.

---

← [Keyboard Shortcuts](./shortcuts.md) · Next: [Sync, Backup, Privacy & FAQ →](./faq.md)
