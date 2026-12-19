# 让 Agent 使用 Weave（MCP v2 技术参考）

Weave 内置可选的 **本机 stdio MCP v2 服务**，面向 Claude Code、Codex、Cursor、Claude Desktop 等本机 AI 客户端，支持 **持久化本机授权**、**跨平台自动端口发现**、**原子租约认领** 与 **HITL（Human-in-the-Loop）人工审批流**。

## 1. 快速接入与权限边界

1. 打开 **设置 → Agent**，勾选一个或多个允许访问的项目（支持多项目白名单）。默认只读；如需 Agent 认领、修改或建树，再开启 **允许创建和修改**；如需 Agent 读取或附加任务截图，再显式开启 **允许访问图片（`allowImages`）**。
2. 按需勾选 **记住本机授权（持久化）**：开启后授权凭证将写入独立 `0600` 权限文件（`<dataDir>/runtime/agent-grant.json`，所在目录 `0700`），**绝不写入 `workspace.db` 或 `.parallel` 备份**，跨应用重启自动保持连接；随时可一键 **轮换令牌** 或 **急停吊销**。未勾选持久化时，授权仍为单次会话临时凭证，退出 Weave 即失效。
3. 在 **查看配置** 中一键复制适配 Claude Code / Claude Desktop / Cursor 的 `mcpServers` JSON 或适配 Codex 的 TOML，也可点击 **复制接入提示词** 连同任务背景交给 Agent。

### 跨平台自动端口发现（`runtime.json`）

macOS 正式版使用固定回环端口 `47633`（Demo `47634` / Preview `47635`），而 Windows / Linux 桌面壳会分配动态空闲端口。Weave 启动时会在私有运行时目录写入 `0600` 权限的 `runtime.json`（含 `pid`、`port`、`protocolVersion`、`startedAt`）。

当客户端以 `parallel-core agent` 启动且**未硬编码 `-port` / `-url`** 时，MCP 适配器会自动读取 `runtime.json` 寻址当前活着的本地 Weave 实例，并在连接重置时自动刷新端口，三端重启零配置重连。

- 仅允许连接本机回环地址（`127.0.0.1` / `localhost` / `::1`）。
- 令牌优先从环境变量 `WEAVE_AGENT_TOKEN` 读取；若已开启持久化授权且未传环境变量，也可自动从同目录 `0600` `agent-grant.json` 读取。
- 常用命令行参数：`-port <n>`、`-url <loopback>`、`-runtime-dir <dir>`、`-demo`、`-preview`、`-read-only`、`-allow-images`。

## 2. MCP v2 工具清单（分层注册，控制 Token 开销）

Weave 启动后会先探测服务端能力（`/api/agent/v1/capabilities`），自动按授权裁剪工具列表。也可加载内置 [Weave 计划 Skill](../.agents/skills/parallel-planning/SKILL.md)。

### 核心档位（`core` · 9 个高密度正交工具）

| 工具 | 权限 | 用途 |
| --- | --- | --- |
| `weave_list_projects` | 只读 | 列出所有已授权项目及其稳定 ID |
| `weave_search_tasks` | 只读 | 跨授权项目全文检索（覆盖 `title`/`notes`/`owner`/`tags`/`links`/`#id`，支持按状态、优先级、标签、`blocked`/`ready`/`leaf` 过滤） |
| `weave_ready_leaves` | 只读 | 返回无未完成前置、未延后、未被租约占用的可执行末端任务（优先返回 `doing` 父节点下的叶子） |
| `weave_get_task` | 只读 | 读取单条任务详情，含 Markdown 备注、多链接、标签、日期、依赖边、当前租约、最近 `task_runs` 与 `version` |
| `weave_claim_task` | 写入 | 基于 `version` CAS 与 TTL 租约原子认领任务（防多 Agent 撞车），自动转为 `doing` 并在超时后释放过期租约 |
| `weave_heartbeat_task` | 写入 | 续期活跃任务租约，并可增量更新分支名、Commit SHA、Diff 或测试摘要 |
| `weave_submit_for_review` | 写入 | 挂载分支、Commit SHA、Diff/测试摘要与产物链接，释放租约、写入历史版本并将任务推入 `review` 待验收 |
| `weave_report_discovered_task` | 写入 | 汇报执行过程中发现的新任务，自动挂载 `discovered_from` 溯源边，并可选添加 `blocks` 阻塞源任务 |
| `weave_batch_mutate` | 写入 | 单事务幂等批量操作（UUID `requestId`）：创建子树、批量更新状态、同级 `beforeId`/`afterId` 重排或安全移入回收站 |

### 可选媒体档位（`media` · 仅当授权启用 `allowImages` 时注册）

| 工具 | 权限 | 用途 |
| --- | --- | --- |
| `weave_get_task_images` | 只读 + 读图 | 列出并获取任务附件的 base64 缩略图或原图 |
| `weave_attach_image` | 写入 + 读图 | 为任务附加 base64 编码的 PNG / JPEG / WebP / GIF（单张最大 10 MB） |

### 旧版兼容别名（`legacy` · 保留向下兼容）

`parallel_list_projects`、`parallel_list_tasks`、`parallel_get_task`、`parallel_create_plan`、`parallel_update_task` 仍作为兼容别名保留。

## 3. HITL 人工审批流与实时同步

1. **认领与执行**：Agent 调用 `weave_ready_leaves` 获取就绪叶子，用 `weave_claim_task` 原子加锁并在执行期间按需调用 `weave_heartbeat_task`；画布卡片会以克制的运行态圆点提示活跃 Agent。
2. **提交验收**：完成后调用 `weave_submit_for_review`，提交分支、Commit、Diff 与测试摘要，任务进入 `review` 状态并生成 `task_runs` 记录。
3. **一键审批**：人类在 Weave 任务详情面板审阅改动摘要与证据后：
   - 点击 **通过验收**：将任务标记为 `done`，并**自动解除所有下游 `blocked` 任务**；
   - 点击 **打回修改**：附带批注退回 `doing`，供 Agent 下一轮继续修正。
4. **256 步 SSE 增量流与版本回滚**：后端通过 256 步环形 Delta 缓冲实时同步 Agent 连续写入，前端平滑增量更新而无需整库重载。每次写入前均自动记录快照至 **任务详情 → 历史**，随时可一键恢复或选择 **仅恢复内容**。

### 幂等批量建树示例（`weave_batch_mutate` / `parallel_create_plan`）

```json
{
  "requestId": "183b8009-78b6-4627-b52b-cfe11c83cc72",
  "items": [
    { "key": "prep", "title": "出发准备" },
    { "key": "route", "parent": "prep", "title": "确认两天路线" },
    { "key": "stay", "parent": "prep", "title": "订好住宿" },
    { "key": "packing", "parent": "prep", "title": "核对行李", "dependsOnKeys": ["route", "stay"] }
  ]
}
```

同一 `requestId` 和内容可以安全重试，整批写入在单个 SQLite 事务中原子完成。

## 参考

- [MCP 工具规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) · [MCP 授权规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)
- [Codex MCP 配置指南](https://learn.chatgpt.com/docs/extend/mcp?surface=cli#configure-with-configtoml) · [Agent Skills 规范](https://agentskills.io/specification)
