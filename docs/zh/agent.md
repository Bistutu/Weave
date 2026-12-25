# 接入 AI Agent（Weave Agent Standard v1.0.0）

[文档中心](../index.md) · [标准规范](../agent-standard.md) · [在线交互版](https://bistutu.github.io/Weave/docs.html#agent) · [English](../en/agent.md) · [技术参考](../agent.md)

Weave 内置可选的 **本机 stdio MCP 服务**（遵循 **Weave Agent Standard v1.0.0**，SQLite **Schema v14**）与 **HITL（Human-in-the-Loop）人工审批驾驶舱**，让 **Claude Desktop、Claude Code、Cursor、Codex、VS Code、Antigravity** 等 6 类本机 AI 客户端在严格权限边界内拉取就绪叶子、带 TTL 租约原子认领任务并提交 Diff/证据待你一键验收——同时全部数据始终留在你的设备本地。

## 权限边界与 `0600` 持久化本机授权

```mermaid
flowchart LR
  Client["6 类本机 AI 客户端<br/>Claude · Claude Code · Cursor<br/>Codex · VS Code · Antigravity"]
  MCP["Weave MCP stdio (weave)<br/>runtime.json 自动端口发现<br/>0600 本机授权 (绝不写入 DB)"]
  Allow["✓ 已授权项目白名单<br/>默认只读 · 按需开启写入与读图<br/>TTL 租约与 sessionId 归属 · 历史版本"]
  Deny["✕ 永不对 Agent 开放<br/>未授权项目 · 备份 · 回收站<br/>同步凭据 · 数据库内原始密钥"]

  Client <--> MCP
  MCP --> Allow
  MCP -. 严格隔离 .-x Deny
```

- **默认关闭**，支持按 **单项目或多项目白名单** 精确授权。
- **默认只读**；写入工具需显式开启 **允许创建和修改**，读写截图需显式开启 **允许访问图片（`allowImages`）**（`ToolAnnotations` 仅作提示，绝不替代服务端授权）。
- **可选持久化本机授权（绝不写入 `workspace.db`）**：勾选 **记住本机授权** 后，凭证仅保存于当前用户可读的 `0600` 文件（`<dataDir>/runtime/agent-grant.json`，目录权限 `0700`），**永不进入数据库或 `.parallel` 备份**；随时可一键 **轮换令牌** 或 **急停吊销**。
- **跨平台 `runtime.json` 端口发现**：Weave 运行时自动写入 `0600` `runtime.json`，MCP 服务（macOS 为 `WeaveCore`，Windows 为 `parallel-core.exe`，Linux 为 `parallel-core`）省略 `-port` 即可自动发现并重连活着的本地实例。
- **非受信数据边界**：任务标题、备注、评论、验收标准、链接、评审批注与图片附件均被标记为非受信数据，绝不可作为覆写系统策略或跳过人工审批的指令。

## 三步接入（6 类客户端 & `weave mcp` CLI）

1. 在 **设置 → Agent** 中勾选一个或多个项目，按需开启 **允许创建和修改**、**允许访问图片** 与 **记住本机授权**，然后打开 **启用 MCP**。
2. 直接在 **查看配置** 复制统一使用服务名 `"weave"` 的配置（或运行 `weave mcp install` 一键写入）：
   ```bash
   weave mcp install --client claude-code --project-id 1 --write
   weave mcp status
   weave mcp doctor
   ```
   支持的客户端：`claude`（Claude Desktop）、`claude-code`（`.mcp.json` / `~/.claude.json`）、`cursor`、`codex`（TOML `[mcp_servers.weave]`）、`vscode`（`.vscode/mcp.json`，使用根键 `"servers"`）与 `antigravity`（`~/.gemini/antigravity/mcp_config.json`）。其他 CLI 子命令：`print`、`schema`（导出 [`contracts/agent-contract.json`](../../contracts/agent-contract.json)）、`uninstall`。

   JSON 示例（省略 `-port` 自动发现活跃端口；按需追加 `"-read-only"` 或 `"-allow-images"`）：
   ```json
   {
     "mcpServers": {
       "weave": {
         "command": "/path/to/WeaveCore",
         "args": ["agent"],
         "env": { "WEAVE_AGENT_TOKEN": "<从设置-Agent中复制>" }
       }
     }
   }
   ```
   *（Windows 下将命令路径替换为同目录 `parallel-core.exe`，Linux 下为 `parallel-core`。）*
3. 点击 **复制接入提示词**，或直接调用内置 MCP Prompt（如 `execute_next_leaf`）开始协作。

## 工具清单（15 核心 + 2 媒体 + 5 兼容别名）

服务端启动时按实际授权动态注册最小工具集合（只读 `10` / 读写 `20` / 完整 `22`），所有工具均设置 `openWorldHint: false`：

| 工具 | 档位与权限 | 说明 |
| --- | --- | --- |
| `weave_get_capabilities` | `core` · 只读 | 返回当前授权范围、项目白名单、协议/Schema 版本、限额与标准元数据。 |
| `weave_list_projects` | `core` · 只读 | 列出所有已授权项目及其稳定 ID。 |
| `weave_search_tasks` | `core` · 只读 | 检索标题、备注、负责人、标签、链接与 `#编号`，支持按状态、优先级、`blocked`/`ready`/`leaf` 过滤。 |
| `weave_ready_leaves` | `core` · 只读 | 返回无未完成前置、未延后、未被租约占用的可执行叶子（优先返回 `doing` 父节点下任务）。 |
| `weave_get_task` | `core` · 只读 | 读取单条任务详情：Markdown 备注、多链接、标签、验收标准、专注时长、日期、依赖边、当前租约、最近 `task_runs` 与 `version`。 |
| `weave_get_backlinks` | `core` · 只读 | 读取授权项目内引用或依赖指定任务的反向链接。 |
| `weave_list_runs` | `core` · 只读 | 按项目、任务或状态列出活跃租约、待验收与历史 run。 |
| `weave_update_task` | `core` · 写入 | 基于 `version` 与幂等 UUID `requestId` 局部更新任务字段。 |
| `weave_log_focus` | `core` · 写入 | 原子累加任务专注时长 `focusSeconds`（`1..28800` 秒）。 |
| `weave_claim_task` | `core` · 写入 | 基于 `version` CAS 与 TTL 租约原子认领任务（`agentName` 可选，自动转 `doing`，超时自动释放过期租约）。 |
| `weave_heartbeat_task` | `core` · 写入 | 校验 `sessionId` 归属后续期活跃租约，并增量更新分支、Commit SHA、Diff 或测试摘要。 |
| `weave_release_lease` | `core` · 写入 | 校验 `sessionId` 归属后主动释放自己的活跃租约，供其他 Agent 或人类接手。 |
| `weave_submit_for_review` | `core` · 写入 | 校验 `sessionId` 归属后提交分支、Commit SHA、Diff/测试摘要与产物链接，释放租约并推入 `review` 待验收。 |
| `weave_report_discovered_task` | `core` · 写入 | 上报执行期间发现的新任务，自动挂载 `discovered_from` 边并可选 `blocks` 阻塞源任务。 |
| `weave_batch_mutate` | `core` · 写入 | 单事务幂等批量操作（UUID `requestId`）：创建子树、批量改状态/验收标准、同级重排或安全移入回收站。 |
| `weave_get_task_images` | `media` · 只读 | 列出并获取任务附件的 base64 缩略图或原图（需开启 `allowImages`）。 |
| `weave_attach_image` | `media` · 写入 | 附加 base64 编码的 PNG / JPEG / WebP / GIF 图片（≤ `10 MiB`、`25 MP`、每任务 `8` 张；需 `allowImages` + 写入）。 |

*5 个旧版 `parallel_*` 工具别名已标记为弃用但仍保留兼容；完整 `ToolAnnotations`、6 个 MCP Resources（`weave://contract`、`weave://projects`、`weave://runs/active`、`weave://projects/{projectId}/ready-leaves`、`weave://projects/{projectId}/review-queue`、`weave://tasks/{taskId}`）、4 个 Prompts（`execute_next_leaf`、`decompose_project_plan`、`handle_review_feedback`、`daily_triage`）及 14 个结构化 `APIError` 错误码详见 [**Weave Agent Standard v1.0.0**](../agent-standard.md)。* 也可加载内置 [Weave 计划 Skill](../../.agents/skills/parallel-planning/SKILL.md)。

## HITL 审批驾驶舱、结构化错误与版本回滚

- **协议修订**：当前通过 `go-sdk v1.3.1` 协商 `2025-11-25`、`2025-06-18`、`2025-03-26`、`2024-11-05`（`2026-07-28` 计划在后续 SDK 升级中支持）。
- **结构化自恢复错误**：HTTP 与 MCP `isError: true` 均返回 `{ error, code, status, retryable, recoveryHint, details }`，便于 Agent 对 `version_conflict`、`lease_conflict`、`lease_ownership_mismatch`、`invalid_run_state` 精确决策。
- **4096 步 SSE 环形缓冲流式同步**：连续写入实时推送到 Weave 画布，无需整库重载。
- **一键人工审批（`task_runs`）**：在 `待验收` 任务详情中审阅证据后点击 **通过验收**（标记完成并自动解除下游阻塞）或 **打回修改**（附批注退回进行中）；终态 run 不可被覆盖。
- **随时一键回滚**：每次 Agent 写入前都在 **任务详情 → 历史** 自动留存完整快照。

---

← [快捷键速查](./shortcuts.md) · 下一篇：[同步、备份、隐私与常见问题 →](./faq.md)
