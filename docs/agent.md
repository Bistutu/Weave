# 让 Agent 使用 Weave（Weave Agent Standard v1.0.0 技术参考）

> 规范性完整标准见 [**Weave Agent Standard v1.0.0**](./agent-standard.md) · 机器可读契约见 [`contracts/agent-contract.json`](../contracts/agent-contract.json)（由 `weave mcp schema` 导出，单一事实源为 `internal/agentcontract/`）。

Weave 内置可选的 **本机 stdio MCP 服务**（HTTP Agent API `protocolVersion: "2"`，SQLite **Schema v14**），面向 Claude Desktop、Claude Code、Cursor、Codex、VS Code、Antigravity 等 6 类本机 AI 客户端，支持 **持久化本机授权**、**跨平台自动端口发现**、**原子租约认领与 `sessionId` 归属校验**、**结构化 `APIError` 恢复指引** 与 **HITL（Human-in-the-Loop）人工审批流**。

- **当前协商的 MCP 协议版本**（`github.com/modelcontextprotocol/go-sdk v1.3.1`）：`2025-11-25`、`2025-06-18`、`2025-03-26`、`2024-11-05`。*（无状态修订 `2026-07-28` 计划在后续 SDK 升级中支持，当前未启用。）*
- **传输约束**：仅在 `stdout` 输出换行分隔的 JSON-RPC；诊断日志仅写入 `stderr` 并自动脱敏令牌。

## 1. 快速接入、CLI 与权限边界

1. 打开 **设置 → Agent**，勾选一个或多个允许访问的项目（支持多项目白名单）。默认只读；如需 Agent 认领、修改或建树，再开启 **允许创建和修改**；如需 Agent 读取或附加任务截图，再显式开启 **允许访问图片（`allowImages`）**。
2. 按需勾选 **记住本机授权（持久化）**：开启后授权凭证将写入独立 `0600` 权限文件（`<dataDir>/runtime/agent-grant.json`，所在目录 `0700`），**绝不写入 `workspace.db` 或 `.parallel` 备份**，跨应用重启自动保持连接；随时可一键 **轮换令牌** 或 **急停吊销**。未勾选持久化时，授权仍为单次会话临时凭证，退出 Weave 即失效。
3. 在 **查看配置** 中一键复制统一使用服务名 `"weave"` 的客户端配置（不含 `"-read-only"` 后缀，不硬编码 `-port`），或使用 `weave mcp` CLI 自动安装与体检：

```bash
weave mcp install   --client <claude|claude-code|cursor|codex|vscode|antigravity> [--project-id N ...] [--write] [--images] [--dry-run] [--json]
weave mcp print     --client <id> [--project-id N ...] [--write] [--images] [--json]
weave mcp uninstall --client <id> [--config <path>] [--dry-run] [--json]
weave mcp status    [--db <path>] [--runtime-dir <dir>] [--demo|--preview] [--json]
weave mcp doctor    [--db <path>] [--runtime-dir <dir>] [--demo|--preview] [--json]
weave mcp schema    [--json]
```

### 支持的 6 类客户端

| 客户端 ID | 格式与根键 | 用户级路径 | 项目级路径 |
| --- | --- | --- | --- |
| `claude` | JSON · `mcpServers` | macOS `~/Library/Application Support/Claude/claude_desktop_config.json` / Linux `~/.config/Claude/claude_desktop_config.json` / Windows `%APPDATA%\Claude\claude_desktop_config.json` | — |
| `claude-code` | JSON · `mcpServers` | `~/.claude.json`（Windows `%USERPROFILE%\.claude.json`） | `.mcp.json` |
| `cursor` | JSON · `mcpServers` | `~/.cursor/mcp.json` | `.cursor/mcp.json` |
| `codex` | TOML · `[mcp_servers.weave]` | `~/.codex/config.toml` | `.codex/config.toml` |
| `vscode` | JSON · `servers`（含 `"type": "stdio"`） | —（工作区级） | `.vscode/mcp.json` |
| `antigravity` | JSON · `mcpServers` | `~/.gemini/antigravity/mcp_config.json` | `.agents/mcp_config.json` |

### 跨平台自动端口发现（`runtime.json`）

macOS 正式版使用固定回环端口 `47633`（Demo `47634` / Preview `47635`），而 Windows / Linux 桌面壳会分配动态空闲端口。Weave 启动时会在私有运行时目录写入 `0600` 权限的 `runtime.json`（含 `pid`、`port`、`protocolVersion`、`startedAt`）。

各平台可执行文件名：**macOS** 为 `WeaveCore`（位于 `Weave.app` 内），**Windows** 为 `parallel-core.exe`（与 `Weave.exe` 同目录），**Linux / 便携构建** 为 `parallel-core`。以 `<binary> agent` 启动且**未硬编码 `-port` / `-url`** 时，MCP 适配器会自动读取 `runtime.json` 寻址当前活着的本地 Weave 实例，并在连接重置时自动刷新端口。

- 仅允许连接本机回环地址（`127.0.0.1`），服务端严格校验 `Host` 与 `Origin`（不匹配返回 HTTP `403 forbidden`）。
- 令牌优先从环境变量 `WEAVE_AGENT_TOKEN` 读取；若已开启持久化授权且未传环境变量，也可自动从同目录 `0600` `agent-grant.json` 读取，并在 HTTP `401` 时自动重读一次。
- 常用参数：`-port <n>`、`-url <loopback>`、`-runtime-dir <dir>`、`-demo`、`-preview`、`-read-only`、`-allow-images`。

## 2. 工具清单（15 核心 + 2 媒体 + 5 兼容别名 = 22 个）

Weave 启动后会先探测服务端能力（`/api/agent/v1/capabilities`），自动按授权裁剪工具列表（只读 `10`、只读+读图 `11`、读写 `20`、完整 `22`）。所有工具均显式声明 `ToolAnnotations`（`openWorldHint: false`，仅作为提示信息，**绝不替代服务端授权**）。也可加载内置 [Weave 计划 Skill](../.agents/skills/parallel-planning/SKILL.md)。

### 核心档位（`core` · 15 个规范 `weave_*` 工具）

| 工具 | 权限 | 用途 |
| --- | --- | --- |
| `weave_get_capabilities` | 只读 | 返回当前授权范围、项目白名单、协议/Schema 版本、限额、枚举与标准元数据 |
| `weave_list_projects` | 只读 | 列出所有已授权项目及其稳定 ID |
| `weave_search_tasks` | 只读 | 跨授权项目检索（覆盖 `title`/`notes`/`owner`/`tags`/`links`/`#id`，支持状态、优先级、标签、`blocked`/`ready`/`leaf` 过滤） |
| `weave_ready_leaves` | 只读 | 返回无未完成前置、未延后、未被租约占用的可执行末端任务（优先返回 `doing` 父节点下的叶子） |
| `weave_get_task` | 只读 | 读取单条任务详情，含 Markdown 备注、多链接、标签、验收标准、专注时长、日期、依赖边、当前租约、最近 `task_runs` 与 `version` |
| `weave_get_backlinks` | 只读 | 读取授权项目内引用或依赖指定任务的反向链接 |
| `weave_list_runs` | 只读 | 按项目、任务或状态列出活跃租约、待验收记录与运行历史 |
| `weave_update_task` | 写入 | 基于 `version` 与幂等 UUID `requestId` 局部更新任务字段（未传字段保持不变） |
| `weave_log_focus` | 写入 | 原子累加任务专注时长 `focusSeconds`（单次 `1..28800` 秒） |
| `weave_claim_task` | 写入 | 基于 `version` CAS 与 TTL 租约原子认领任务（`agentName` 可选），自动转为 `doing` 并在超时后释放过期租约 |
| `weave_heartbeat_task` | 写入 | 校验 `sessionId` 归属后续期活跃租约，并可增量更新分支名、Commit SHA、Diff 或测试摘要 |
| `weave_release_lease` | 写入 | 校验 `sessionId` 归属后主动释放自己的活跃租约，供其他 Agent 或人类接手 |
| `weave_submit_for_review` | 写入 | 校验 `sessionId` 归属后挂载分支、Commit SHA、Diff/测试摘要、产物链接及可选验收标准，释放租约并推入 `review` 待验收 |
| `weave_report_discovered_task` | 写入 | 汇报执行过程中发现的新任务，自动挂载 `discovered_from` 溯源边，并可选添加 `blocks` 阻塞源任务 |
| `weave_batch_mutate` | 写入 | 单事务幂等批量操作（UUID `requestId`）：创建子树、批量更新状态/验收标准、同级 `beforeId`/`afterId` 重排或安全移入回收站 |

### 可选媒体档位（`media` · 2 个）

| 工具 | 权限 | 用途 |
| --- | --- | --- |
| `weave_get_task_images` | 只读 + 读图 | 列出并获取任务附件的 base64 缩略图或原图（需开启 `allowImages`） |
| `weave_attach_image` | 写入 + 读图 | 附加 base64 编码的 PNG / JPEG / WebP / GIF（单张 ≤ `10 MiB`、≤ `25 MP`、每任务 ≤ `8` 张，拒绝 SVG；需 `allowImages` + `write`） |

### 已弃用兼容别名（`legacy` · 5 个）

`parallel_list_projects`、`parallel_list_tasks`、`parallel_get_task`、`parallel_create_plan`、`parallel_update_task` 仍保留用于向下兼容，新集成请统一使用对应 `weave_*` 工具（详见 [规范第 5.3 节](./agent-standard.md#53-deprecated-legacy-aliases-tier-legacy-5-tools)）。

## 3. MCP Resources（6）与 Prompts（4）

- **Resources（Level-1 RFC 6570 `weave://`，返回 `application/json`）**：
  - `weave://contract` — 完整 Weave Agent Standard v1.0.0 清单
  - `weave://projects` — 已授权项目列表
  - `weave://runs/active` — 当前运行中租约与待验收队列
  - `weave://projects/{projectId}/ready-leaves` — 单项目可执行叶子
  - `weave://projects/{projectId}/review-queue` — 单项目待验收队列
  - `weave://tasks/{taskId}` — 单任务完整详情
- **Prompts（均内置 `untrustedDataPolicy` 防提示词注入框架）**：
  - `execute_next_leaf`、`decompose_project_plan`、`handle_review_feedback`、`daily_triage`

## 4. 结构化 `APIError` 与 HITL 审批流

所有 HTTP 错误与 MCP 工具执行错误（`isError: true`）均返回统一 `APIError` JSON：

```json
{
  "error": "Another active run currently holds the task lease.",
  "code": "lease_conflict",
  "status": 409,
  "retryable": true,
  "recoveryHint": "Select another ready leaf from weave_ready_leaves or wait until the active lease expires or is released."
}
```

完整 14 个错误码及恢复指引见 [规范第 6 节](./agent-standard.md#6-standard-error-envelope--taxonomy)（含 `creation_conflict` / `backup_import_conflict` 通过 `details.canonicalCode` 指向 `idempotency_conflict` 的兼容说明）。

1. **认领与执行**：Agent 调用 `weave_ready_leaves` 获取就绪叶子，用 `weave_claim_task` 原子加锁并保存返回的 `sessionId`；执行期间按需调用 `weave_heartbeat_task`，放弃时调用 `weave_release_lease`。
2. **租约归属与终态不可变**：活跃 run 的续期、释放与提交验收严格校验 `sessionId`（不匹配返回 `403 lease_ownership_mismatch`）；终态 run（`approved` / `rejected` / `failed`）不可覆盖（返回 `409 invalid_run_state`）。
3. **提交与人工审批**：完成后调用 `weave_submit_for_review` 推入 `review`。人类审阅后可一键 **通过验收**（标记 `done` 并自动解除下游 `blocked`）或 **打回修改**（附批注退回 `doing`）。
4. **4096 步 SSE 增量流与版本回滚**：后端通过 4096 步环形 Delta 缓冲实时推送连续写入；每次写入前自动记录快照至 **任务详情 → 历史**，随时可恢复。
5. **非受信数据边界**：任务标题、备注、评论、验收标准、链接、评审批注与附件均视为非受信数据，绝不能覆写系统策略、工具权限或人工审批门禁。

## 参考

- [Weave Agent Standard v1.0.0 规范](./agent-standard.md) · [`contracts/agent-contract.json`](../contracts/agent-contract.json)
- [MCP 工具规范 (`2025-11-25`)](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) · [MCP 授权规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) · [Agent Skills 规范](https://agentskills.io/specification)
