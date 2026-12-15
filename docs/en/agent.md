# AI Agents & MCP

[Docs Hub](../index.md) · [Interactive Online Guide](https://bistutu.github.io/Weave/docs.html#agent) · [简体中文](../zh/agent.md) · [Technical Reference](../agent.md)

Weave includes an optional, **local-only stdio MCP server** so AI clients (Codex, Claude Desktop, Cursor, etc.) can read or update a single authorized project while your workspace stays 100% on your device.

## Security Boundary

```mermaid
flowchart LR
  Client["Local AI Client<br/>Codex / Claude / Cursor"]
  MCP["parallel-core agent<br/>stdio MCP + Ephemeral WEAVE_AGENT_TOKEN"]
  Allow["✓ Single Authorized Project<br/>Read-Only Default · Opt-in Writes<br/>Auto Version History Before Edits"]
  Deny["✕ Always App-Only<br/>Other Projects · Images · Backups · Trash"]

  Client <--> MCP
  MCP --> Allow
  MCP -. Strictly Blocked .-x Deny
```

- **Off by default** and scoped to **one project at a time**.
- **Read-only by default**; write tools require explicitly enabling **Allow creating and editing**.
- Authenticated with a fresh per-activation `WEAVE_AGENT_TOKEN` that is **immediately revoked** when MCP is turned off, the project is deleted, or Weave exits.
- Images, backups, Trash, version history, and other projects are never exposed to MCP.

## Setup in 3 Steps

1. Open **Settings → Agent**, pick one project, optionally toggle **Allow creating and editing**, and turn on **Enable MCP** (keep Weave open while connected).
2. Expand **View Config** and copy the generated TOML (Codex) or `mcpServers` JSON (Claude Desktop / Cursor) into your client:
   ```json
   {
     "mcpServers": {
       "weave": {
         "command": "/path/to/parallel-core",
         "args": ["agent", "-port", "47633", "-read-only"],
         "env": { "WEAVE_AGENT_TOKEN": "<copied-from-settings-agent>" }
       }
     }
   }
   ```
   *(Omit `"-read-only"` when write mode is enabled; port is `47633` for Weave, `47634` for Demo, `47635` for Preview.)*
3. Click **Copy Onboarding Prompt** and send it with your request.

To change project or permissions, turn MCP off, update settings, turn it back on, and copy the refreshed config.

## Available Tools

| Tool | Mode | Purpose |
| --- | --- | --- |
| `parallel_list_projects` | Read / Write | Return the authorized project and its stable ID. |
| `parallel_list_tasks` | Read / Write | Paginate tasks (`nextAfterId`) with hierarchy, prerequisites, and `version`. |
| `parallel_get_task` | Read / Write | Read one task's notes, source link, dependencies, and `version`. |
| `parallel_create_plan` | Write | Atomically create a task tree with prerequisites (idempotent via UUID `requestId`). |
| `parallel_update_task` | Write | Update specified fields on a current `version` (empty string `""` clears text, `[]` clears prerequisites). |

You can also load the bundled [Weave Planning Skill](../../.agents/skills/parallel-planning/SKILL.md) into compatible agent clients.

## Live Sync & Rollback

Agent changes appear live in your open Weave window. Every agent edit records the previous snapshot in **Task Details → History** for one-click inspection or rollback.

---

← [Keyboard Shortcuts](./shortcuts.md) · Next: [Backup, Privacy & FAQ →](./faq.md)
