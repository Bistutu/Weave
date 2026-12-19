# 接入 AI Agent（MCP v2）

[文档中心](../index.md) · [在线交互版](https://bistutu.github.io/Weave/docs.html#agent) · [English](../en/agent.md) · [技术参考](../agent.md)

Weave 内置可选的 **本机 stdio MCP v2 服务** 与 **HITL（Human-in-the-Loop）人工审批驾驶舱**，让 Claude Code、Codex、Cursor、Claude Desktop 等本机 AI 客户端在严格权限边界内拉取就绪叶子、带 TTL 租约原子认领任务并提交 Diff/证据待你一键验收——同时全部数据始终留在你的设备本地。

## 权限边界与 `0600` 持久化本机授权

```mermaid
flowchart LR
  Client["本机 AI 客户端<br/>Claude Code · Codex · Cursor"]
  MCP["parallel-core agent (MCP v2)<br/>runtime.json 自动端口发现<br/>0600 本机授权 (绝不写入 DB)"]
  Allow["✓ 已授权项目白名单<br/>默认只读 · 按需开启写入与读图<br/>TTL 租约 · task_runs 审批 · 历史版本"]
  Deny["✕ 永不对 Agent 开放<br/>未授权项目 · 备份 · 回收站<br/>同步凭据 · 数据库内原始密钥"]

  Client <--> MCP
  MCP --> Allow
  MCP -. 严格隔离 .-x Deny
```

- **默认关闭**，支持按 **单项目或多项目白名单** 精确授权。
- **默认只读**；写入工具需显式开启 **允许创建和修改**，读写截图需显式开启 **允许访问图片（`allowImages`）**。
- **可选持久化本机授权（绝不写入 `workspace.db`）**：勾选 **记住本机授权** 后，凭证仅保存于当前用户可读的 `0600` 文件（`<dataDir>/runtime/agent-grant.json`，目录权限 `0700`），**永不进入数据库或 `.parallel` 备份**；随时可一键 **轮换令牌** 或 **急停吊销**。
- **跨平台 `runtime.json` 端口发现**：Weave 运行时自动写入 `0600` `runtime.json`（含 `pid`、`port`、`protocolVersion`），`parallel-core agent` 启动后自动发现并重连活着的 macOS / Windows / Linux 实例，彻底解决动态端口重启断连问题。

## 三步接入

1. 在 **设置 → Agent** 中勾选一个或多个项目，按需开启 **允许创建和修改**、**允许访问图片** 与 **记住本机授权**，然后打开 **启用 MCP**。
2. 展开 **查看配置**，一键复制生成的 `mcpServers` JSON（Claude Code / Claude Desktop / Cursor）或 TOML（Codex）：
   ```json
   {
     "mcpServers": {
       "weave": {
         "command": "/path/to/parallel-core",
         "args": ["agent"],
         "env": { "WEAVE_AGENT_TOKEN": "<从设置-Agent中复制>" }
       }
     }
   }
   ```
   *（省略 `-port` 时自动从 `runtime.json` 发现活跃端口，跨重启免重配；如需客户端侧强制只读可追加 `"-read-only"`，连接演示或预览工作区可传 `"-demo"` / `"-preview"`。）*
3. 点击 **复制接入提示词**，连同你的需求发送给 Agent。

## MCP v2 工具清单（`core` + 可选 `media`）

服务端启动时按实际授权动态注册最小工具集合，避免浪费 Agent 上下文 Token：

| 工具 | 档位与权限 | 说明 |
| --- | --- | --- |
| `weave_list_projects` | `core` · 只读 | 列出所有已授权项目及其稳定 ID。 |
| `weave_search_tasks` | `core` · 只读 | 全文搜索标题、备注、负责人、标签、链接与 `#编号`，支持按状态、优先级、`blocked`/`ready`/`leaf` 过滤。 |
| `weave_ready_leaves` | `core` · 只读 | 返回无未完成前置、未延后、未被租约占用的可执行叶子（优先返回 `doing` 父节点下任务）。 |
| `weave_get_task` | `core` · 只读 | 读取单条任务详情：Markdown 备注、多链接、标签、日期、依赖边、当前租约、最近 `task_runs` 与 `version`。 |
| `weave_claim_task` | `core` · 写入 | 基于 `version` CAS 与 TTL 租约原子认领任务（自动转 `doing`，超时自动释放过期租约）。 |
| `weave_heartbeat_task` | `core` · 写入 | 续期活跃租约，并增量更新分支、Commit SHA、Diff 或测试摘要。 |
| `weave_submit_for_review` | `core` · 写入 | 提交分支、Commit SHA、Diff/测试摘要与产物链接，释放租约并推入 `review` 待验收。 |
| `weave_report_discovered_task` | `core` · 写入 | 上报执行期间发现的新任务，自动挂载 `discovered_from` 边并可选 `blocks` 阻塞源任务。 |
| `weave_batch_mutate` | `core` · 写入 | 单事务幂等批量操作（UUID `requestId`）：创建子树、批量改状态、同级 `beforeId`/`afterId` 排序或安全移入回收站。 |
| `weave_get_task_images` | `media` · 只读 | 列出并获取任务附件的 base64 缩略图或原图（需开启 `allowImages`）。 |
| `weave_attach_image` | `media` · 写入 | 附加 base64 编码的 PNG / JPEG / WebP / GIF 图片，最大 10 MB（需开启 `allowImages`）。 |

*旧版 5 个 `parallel_*` 工具别名（`parallel_list_projects` / `parallel_list_tasks` / `parallel_get_task` / `parallel_create_plan` / `parallel_update_task`）保持完全兼容。* 也可加载内置 [Weave 计划 Skill](../../.agents/skills/parallel-planning/SKILL.md)。

## HITL 审批驾驶舱、256 步 SSE 与版本回滚

- **256 步 SSE 环形缓冲流式同步**：Agent 连续高速写入时通过 256 步环形 Delta 缓冲实时推送到已打开的 Weave 画布，无需整库重载；被认领的任务卡片上显示克制的运行态圆点。
- **一键人工审批（`task_runs`）**：在 `待验收` 任务详情中审阅 Agent 的分支、Commit、Diff/测试摘要与产物链接，点击 **通过验收**（标记完成并**自动解除下游受阻任务**）或 **打回修改**（附批注退回进行中）。
- **随时一键回滚**：每次 Agent 写入前都在 **任务详情 → 历史** 自动留存完整快照，随时对比并还原。

---

← [快捷键速查](./shortcuts.md) · 下一篇：[同步、备份、隐私与常见问题 →](./faq.md)
