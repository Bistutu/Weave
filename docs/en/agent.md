# AI Agents & MCP v2

[Docs Hub](../index.md) · [Interactive Online Guide](https://bistutu.github.io/Weave/docs.html#agent) · [简体中文](../zh/agent.md) · [Technical Reference](../agent.md)

Weave ships an optional, **local-only stdio MCP v2 server** and **Human-in-the-Loop (HITL) Review Cockpit** so AI coding clients (Claude Code, Codex, Cursor, Claude Desktop) can query ready tasks, claim leaves with TTL leases, and submit diffs/artifacts for your one-click approval — while all data stays 100% on your device.

## Security Boundary & Persistent `0600` Auth

```mermaid
flowchart LR
  Client["Local AI Client<br/>Claude Code · Codex · Cursor"]
  MCP["parallel-core agent (MCP v2)<br/>runtime.json Auto Port Discovery<br/>0600 Opt-In Auth (Never in DB)"]
  Allow["✓ Approved Project Allowlist<br/>Read-Only Default · Opt-in Writes & Media<br/>TTL Leases · task_runs HITL Review · History"]
  Deny["✕ Always App-Only<br/>Unapproved Projects · Backups · Trash<br/>Sync Secrets · Raw DB Credentials"]

  Client <--> MCP
  MCP --> Allow
  MCP -. Strictly Blocked .-x Deny
```

- **Off by default** and scoped to your **approved project allowlist** (single or multi-project).
- **Read-only by default**; write tools require explicitly enabling **Allow creating and editing**, and image tools require explicitly enabling **Allow images (`allowImages`)**.
- **Opt-in persistent local auth (never in `workspace.db`)**: Enabling **Remember local MCP grant** saves credentials exclusively in an OS-private `0600` file (`<dataDir>/runtime/agent-grant.json` inside a `0700` dir) — **never inside `workspace.db` or `.parallel` backups**. Rotate or emergency-revoke tokens in one click anytime.
- **Cross-platform `runtime.json` port discovery**: Weave writes a `0600` `runtime.json` (`pid`, `port`, `protocolVersion`, `startedAt`) so `parallel-core agent` automatically discovers and reconnects to running macOS, Windows, and Linux instances even when desktop shells use dynamic ports.

## Setup in 3 Steps

1. Open **Settings → Agent**, pick one or more projects, optionally enable **Allow creating and editing**, **Allow images**, or **Remember local MCP grant**, and turn on **Enable MCP**.
2. Expand **View Config** and copy the generated snippet for Claude Code / Claude Desktop / Cursor (`mcpServers` JSON) or Codex (`TOML`):
   ```json
   {
     "mcpServers": {
       "weave": {
         "command": "/path/to/parallel-core",
         "args": ["agent"],
         "env": { "WEAVE_AGENT_TOKEN": "<copied-from-settings-agent>" }
       }
     }
   }
   ```
   *(Omitting `-port` lets `parallel-core agent` auto-discover the live port from `runtime.json` across restarts. Pass `-read-only` to enforce read-only client-side, or `-demo` / `-preview` for isolated profiles.)*
3. Click **Copy Onboarding Prompt** and send it with your task brief.

## MCP v2 Tools (`core` + optional `media`)

The MCP v2 server probes `/api/agent/v1/capabilities` on startup and registers only the tools matching your grant to keep agent context lean:

| Tool | Tier & Mode | Purpose |
| --- | --- | --- |
| `weave_list_projects` | `core` · Read | List approved projects and their stable IDs. |
| `weave_search_tasks` | `core` · Read | Full-text search across titles, notes, owners, tags, links & `#id`, with status, priority, `blocked`, `ready`, and `leaf` filters. |
| `weave_ready_leaves` | `core` · Read | Return unblocked, non-deferred, unleased executable leaves (prioritizing leaves under `doing` parents). |
| `weave_get_task` | `core` · Read | Read full task details: Markdown notes, multi-links, tags, dates, dependency edges, active lease, recent `task_runs`, and `version`. |
| `weave_claim_task` | `core` · Write | Atomically claim a task with `version` CAS + TTL lease lock (moves to `doing`; expired leases auto-release). |
| `weave_heartbeat_task` | `core` · Write | Extend an active lease and update branch, commit SHA, diff, or test summary. |
| `weave_submit_for_review` | `core` · Write | Attach branch, commit SHA, diff/test summaries, and artifact links; release lease; move task to `review`. |
| `weave_report_discovered_task` | `core` · Write | Create a newly discovered task linked via `discovered_from` (and optionally `blocks` the source task). |
| `weave_batch_mutate` | `core` · Write | Atomically create a subtree, update statuses, reorder siblings (`beforeId`/`afterId`), or safely trash leaves (idempotent `requestId`). |
| `weave_get_task_images` | `media` · Read | List and fetch base64 thumbnails or originals (requires `allowImages` grant). |
| `weave_attach_image` | `media` · Write | Attach a base64 PNG/JPEG/WebP/GIF up to 10 MB (requires `allowImages` grant). |

*Legacy aliases (`parallel_list_projects`, `parallel_list_tasks`, `parallel_get_task`, `parallel_create_plan`, `parallel_update_task`) remain available for backward compatibility.* You can also load the bundled [Weave Planning Skill](../../.agents/skills/parallel-planning/SKILL.md).

## HITL Review Cockpit, 256-Step SSE & Rollback

- **Live Streaming Without Reloads**: A **256-step SSE ring buffer** streams rapid Agent writes incrementally to your open Weave window (`Last-Event-ID` / `?sinceRevision=`). Active claimed tasks show a calm running indicator on the canvas.
- **One-Click Human Approval (`task_runs`)**: Open any `In Review` task to inspect the Agent's branch, commit, diff/test summary, and artifacts, then click **Approve** (marks `Done` and automatically unblocks downstream tasks) or **Reject** (returns to `In Progress` with your feedback note).
- **Instant Version Rollback**: Every Agent edit records a pre-change snapshot in **Task Details → History** for one-click inspection or rollback.

---

← [Keyboard Shortcuts](./shortcuts.md) · Next: [Sync, Backup, Privacy & FAQ →](./faq.md)
