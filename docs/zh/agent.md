# 接入 AI Agent（MCP）

[文档中心](../index.md) · [在线交互版](https://bistutu.github.io/Weave/docs.html#agent) · [English](../en/agent.md) · [技术参考](../agent.md)

Weave 内置可选的**本机 stdio MCP 服务**，让 Codex、Claude Desktop、Cursor 等本机 AI 客户端在严格权限边界内读取或更新单个授权项目，同时全部数据始终留在你的设备本地。

## 权限边界一览

```mermaid
flowchart LR
  Client["本机 AI 客户端<br/>Codex / Claude / Cursor"]
  MCP["parallel-core agent<br/>stdio MCP + 临时 WEAVE_AGENT_TOKEN"]
  Allow["✓ 单个已授权项目<br/>默认只读 · 按需开启写入<br/>写入前自动保存历史版本"]
  Deny["✕ 永不开放给 Agent<br/>其他项目 · 原图附件 · 备份 · 回收站"]

  Client <--> MCP
  MCP --> Allow
  MCP -. 严格隔离 .-x Deny
```

- **默认关闭**，且每次仅授权**单个项目**。
- **默认只读**；仅在手动勾选 **允许创建和修改** 后才暴露写入工具。
- 每次开启生成临时 `WEAVE_AGENT_TOKEN`，关闭 MCP、删除项目或退出 Weave 时**立即失效**。
- 图片附件、备份、回收站、历史版本及其他项目永不暴露给 MCP。

## 三步接入

1. 在 **设置 → Agent** 中选择一个项目，按需开启 **允许创建和修改**，再打开 **启用 MCP**（连接期间保持 Weave 运行）。
2. 展开 **查看配置**，将生成的 TOML（Codex）或 `mcpServers` JSON（Claude Desktop / Cursor）添加到本机客户端：
   ```json
   {
     "mcpServers": {
       "weave": {
         "command": "/path/to/parallel-core",
         "args": ["agent", "-port", "47633", "-read-only"],
         "env": { "WEAVE_AGENT_TOKEN": "<从设置-Agent中复制>" }
       }
     }
   }
   ```
   *（开启写入模式时不含 `"-read-only"`；端口分别为正式版 `47633`、演示版 `47634`、预览版 `47635`。）*
3. 点击 **复制接入提示词**，连同你的需求发送给 Agent。

更换项目或读写权限时，请先关闭 MCP，调整后再重新开启并复制新配置。

## 可用工具

| 工具 | 权限 | 说明 |
| --- | --- | --- |
| `parallel_list_projects` | 只读 / 读写 | 查询已授权项目及其稳定 ID。 |
| `parallel_list_tasks` | 只读 / 读写 | 分页查询任务（`nextAfterId`），含层级、前置依赖与 `version`。 |
| `parallel_get_task` | 只读 / 读写 | 读取单条任务的备注、来源链接、依赖与 `version`。 |
| `parallel_create_plan` | 仅读写 | 单事务原子创建计划树与前置关系（通过 UUID `requestId` 保证幂等）。 |
| `parallel_update_task` | 仅读写 | 基于最新 `version` 更新指定字段（`""` 清除文本，`[]` 清除前置关系）。 |

也可在支持的客户端中加载内置的 [Weave 计划 Skill](../../.agents/skills/parallel-planning/SKILL.md)。

## 实时同步与一键回滚

Agent 提交的修改会实时同步到当前打开的 Weave 窗口，并在 **任务详情 → 历史** 中自动保存修改前版本，随时可一键回滚。

---

← [快捷键速查](./shortcuts.md) · 下一篇：[备份、隐私与常见问题 →](./faq.md)
