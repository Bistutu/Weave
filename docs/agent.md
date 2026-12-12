# 让 Agent 使用 Weave

1. 在「设置 → Agent」选择一个项目。默认只读。需要在该项目里新建或修改任务时，打开「允许创建和修改」，再启用 MCP。
2. 展开「查看配置」，把包含本次凭证的配置添加到本机客户端。Codex 使用 TOML，支持 `mcpServers` 的客户端可以使用 JSON。 [Codex MCP 配置指南](https://learn.chatgpt.com/docs/extend/mcp?surface=cli#configure-with-configtoml)
3. 点击「复制接入提示词」，连同自己的需求交给 Agent。提示词仅包含连接名和使用说明。

授权期间保持 Weave 打开。关闭 MCP、删除所选项目或退出 Weave 时，当前凭证会失效。修改授权时先关闭，再选择范围和权限，最后复制新的配置。要试用连接，可以先授权范例「周末去看海」。

Weave 通过本机 stdio MCP 连接，凭证放在客户端配置的环境变量中。服务端检查每次调用的项目和读写权限。项目内的任务标题、负责人、备注和来源链接可供查询。图片、备份、回收站、历史版本和其他项目属于 App 接口。Agent 对文件、终端和桌面的直接访问由客户端自己的权限设置决定。 [MCP 授权规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)

连接成功后，客户端会列出以下工具。也可以加载 [Weave 计划 Skill](../.agents/skills/parallel-planning/SKILL.md)，让 Agent 知道如何从描述整理成任务树。

| 工具 | 用途 |
| --- | --- |
| `parallel_list_projects` | 查已授权项目和 ID |
| `parallel_list_tasks` | 分页查任务、父节点、前置和版本 |
| `parallel_get_task` | 查一项任务的备注、来源和其他详情 |
| `parallel_create_plan` | 在已授权项目中一次创建计划分支及前置关系 |
| `parallel_update_task` | 按版本修改指定字段或完成任务 |

授权「发布」项目的写入权限后，可以说「做一个 0.8 验收计划，Mac 安装和截图复评并行，汇总依赖这两项」。保存后会出现在打开的 App 里，可以继续改标题、挪分支或点完成。

周末出游前可以同时确认路线和住宿，两项就绪后再核对行李。提交时为 `requestId` 生成一个 UUID。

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

省略 `projectId` 时自动使用已授权项目。需要在已有主题下新建时，传入同一项目中的 `parentId`。

同一提交编号和内容可以安全重试，整批写入在一个事务中完成。修改已有任务时使用最新 `version`。用空字符串清除文本字段，用空列表清除当前授权范围内的前置关系。写入返回任务 ID 和版本，详细内容可按 ID 查询。

在任务详情点「历史」查看 Agent 修改前的版本，并按需恢复。恢复会保留被替换的版本。原位置或前置关系失效时，可以选择「仅恢复内容」，取回标题、状态、负责人、备注和来源链接，保留当前任务的位置和前置关系。你在 App 里删除的任务分支会保存在「设置 → 回收站」，重启后仍可恢复。原位置失效时，可以选择恢复到收集箱。

## 参考

- Taskwarrior 通过结构化数据和命令提供可扩展的任务工作流。 [官方扩展指南](https://taskwarrior.org/docs/3rd-party/)
- Vikunja 的开源适配器展示了项目与任务的 MCP 工具，以及 Skill 怎样配合结构化命令。 [Vikunja MCP](https://github.com/eargollo/vikunja-mcp) [Vikunja CLI Skill](https://github.com/dzemskov/vikunja-cli)
- 工具发现使用 MCP 的工具列表和输入结构。Skill 使用 Agent Skills 维护的目录规范。 [MCP 工具规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) [Agent Skills 规范](https://agentskills.io/specification)
