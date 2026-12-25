# Weave 的架构

三个桌面平台共用同一套任务规则、数据和界面。宿主负责窗口、全局速记与 `weave://` 系统集成，Go 服务负责访问工作区、检索、开放格式互通、Weave Agent Standard v1.0.0（MCP）与无服务器同步，Vue 3 与 Canvas 2D 混合渲染层负责呈现与交互。

```mermaid
flowchart LR
  A["原生桌面外壳<br/>macOS AppKit · Windows WebView2 · Linux WebKitGTK<br/>全局速记 (⇧⌘N) · weave:// 深链"]
  B["Vue 3 + 混合 DOM / Canvas 2D LOD<br/>八大视图 · 异步按需拆包 (<65 KiB 启动)"]
  C["回环 HTTP + 4096 步 SSE 环形缓冲<br/>(127.0.0.1)"]
  D["Go 核心引擎<br/>事务 · FTS5 CJK 检索 · 开放格式 · Op-Log 同步 · MCP (v1.0.0)"]
  E[("SQLite WAL 双连接池<br/>workspace.db (schema v14)")]
  F["独立 0600 运行时目录 (禁入 DB)<br/>runtime.json · agent-grant.json · sync-config.json"]
  A <--> B
  B <--> C
  C <--> D
  D <--> E
  D <--> F
```

## 变更从哪一层进入

| 变更 | 入口 | 负责的内容 |
| --- | --- | --- |
| 视图与导航 | `web/src/workspaceViews.ts`、`web/src/model.ts` | 注册 8 大视图标识（`mind` / `outline` / `map` / `leaves` / `board` / `timeline` / `today` / `review`）、显示名称与路由校验 |
| 命令面板与全局速记 | `web/src/CommandPalette.vue`、`web/src/commandPalette.ts`、`internal/httpapi/sync.go`、`desktop/internal/deeplink/` | 异步加载 `⌘K` 命令面板（LRU 最近命令、切视图、跳任务、改状态、建项目）；`⇧⌘N` 全局速记调用 `POST /api/v1/capture`；`weave://task/<id>`、`weave://project/<id>`、`weave://capture?...` 经由桌面外壳注入启动参数 |
| 独立设置窗口 | `web/settings.html`、`web/src/settings-main.ts`、`internal/httpapi/http.go` | 桌面宿主通过 `/?window=settings` 打开单独页面，与主窗口共用声明式设置分区（通用、画布、动效、数据与同步、回收站、Agent、快捷键）和偏好存储 |
| 新建任务与项目模板 | `web/src/taskCreation.ts`、`web/src/TaskEditor.vue`、`web/src/projectTemplates.ts` | 解析当前项目与分支，按需加载单项与批量表单（守住表单 + 草稿 `< 6 KiB` gzip），并支持从内置项目模板（版本发布清单、AI Agent 功能规格、出行计划）一键建树 |
| 任务详情与富备注 | `web/src/TaskInspector.vue`、`web/src/markdownNotes.ts`、`web/src/taskRuns.ts` | 按需展开右侧详情，支持轻量 Markdown 渲染与可交互 `- [ ]` 子清单、多参考链接数组、截止/延后/重复日期、结构化标签，以及 HITL `task_runs` 审阅与一键通过/打回 |
| 任务草稿 | `web/src/taskDraftStorage.ts`、`web/src/taskDraftRecord.ts`、`web/src/draftStorage.ts`、`web/src/useTaskDraft.ts` | 有检查点时并行加载解码与恢复模块。草稿按表单分开保存，通过浏览器锁保护正打开的草稿 |
| 导图标题编辑 | `web/src/InlineTopicForm.vue`、`web/src/inlineDraft.ts`、`web/src/inlineWrites.ts` | 原位输入支持 `Shift+Enter` 拆入备注，首次提交按需加载写入模块，连续编辑复用当前画布草稿锁 |
| Flextree、Dagre 与多布局 | `web/src/outline.ts`、`web/src/flextree.ts`、`web/src/dagreLayout.ts`、`web/src/useCanvasLayout.ts` | 洁净室实现 `O(n)` Flextree 紧凑变高树（紧凑居中 / 顶对齐），自底向上汇总父卡片 `done/total` 微进度；依赖图（`map`）以异步 Chunk 加载四阶段 Sugiyama/Dagre 自动分层降交叉；双向导图与组织架构图按需懒加载 |
| 混合 DOM / Canvas 2D LOD 渲染 | `web/src/MindMap.vue`、`web/src/useMindCamera.ts`、`web/src/canvasCards.ts`、`web/src/canvasLod.ts`、`web/src/canvasInkOverlay.ts` | `zoom >= 0.55` 渲染虚拟化 DOM 卡片与保留位图/叠加层 Canvas 连线；`zoom < 0.55` 切换至 `canvasLod.ts` Canvas 2D 色块 LOD 模式，支持 25% 缩放全览 5,000 任务稳守 60 FPS；动态 DPR 监听与空闲暂停 rAF |
| 大纲、看板与每日视图 | `web/src/OutlineView.vue`、`web/src/TaskBoard.vue`、`web/src/DailyFocusView.vue`、`web/src/dailyViews.ts` | 线性大纲同步视图（与导图/看板共享统一撤销栈）；看板支持隐藏空列与同列拖拽排序；时间轴、今日焦点与本周回顾同步反映同一工作区状态 |
| 分支折叠、框选与克隆 | `web/src/useCanvasFolds.ts`、`web/src/foldViewport.ts`、`web/src/canvasMarquee.ts`、`web/src/branchClone.ts`、`web/src/spatialNavigation.ts` | `foldViewport.ts` 适配 Flextree 变高布局逐帧锚点补偿；支持画布框选多选、分支克隆（`⌘/Ctrl+D`）与空间方向键导航 |
| FTS5 CJK 混合检索与筛选 DSL | `internal/workspace/store.go`、`internal/workspace/task_query.go`、`internal/workspace/filter.go` | 编译启用 `-tags sqlite_fts5`：`< 3` 字走归一化 `LIKE`/`instr()`，`>= 3` 字走外部内容表 FTS5 `trigram`（`tasks_fts`），覆盖 `title`、`notes`、`owner`、`tags`、`markers`、`links` 与 `#id`；支持相对时间与阻塞状态筛选 DSL 与 Saved Views |
| Weave Agent Standard v1.0.0 与 HITL 审批流 | `internal/agentcontract/`、`internal/agent/server.go`、`internal/agent/install.go`、`internal/httpapi/agent.go`、`internal/runtimeinfo/runtime.go`、`internal/workspace/task_runs.go` | 单一事实源导出 `contracts/agent-contract.json`（`weave mcp schema`）；本机 `0600` 持久化授权（`runtime/agent-grant.json`，**绝不写入 `workspace.db`**）与跨平台 `runtime.json` 端口发现；提供 **15 个 `core` `weave_*` 工具** + 2 个可选 `media` 工具 + 5 个旧版 `parallel_*` 兼容别名（共 22 个，含显式 `ToolAnnotations` 与统一 `APIError`）、**6 个 Resources**、**4 个 Prompts** 及 **6 类客户端 CLI**；`task_runs` 与 `dependencies.kind`（`blocks` / `waits_for` / `discovered_from`）支撑原子 TTL 租约、`sessionId` 归属校验与一键通过解锁下游 |
| 4096 步 SSE 环形缓冲 | `internal/httpapi/workspace_updates.go`、`web/src/useWorkspaceSync.ts` | 服务端维护 4096 步增量 Delta 环形缓冲，客户端断线重连携带 `Last-Event-ID` / `?sinceRevision=` 按序增量补齐，消除 Agent 高频连写时的整库重载 |
| 开放格式互通与可视化导出 | `internal/workspace/interop*.go`、`internal/httpapi/interop.go`、`web/src/WorkspaceInteropDialog.vue`、`web/src/canvasExport.ts` | Go 标准库零前端增量实现 Markdown / XMind（`.xmind`）/ OPML / Mermaid 双向导入导出；前端按需导出高清 SVG、PNG 与自包含静态只读 HTML 路线图 |
| 无服务器本地优先同步引擎 | `internal/sync/`、`internal/workspace/fracindex.go`、`internal/workspace/oplog.go`、`internal/httpapi/sync.go` | Schema v14 Base-62 分数索引（`sort_key`，单次重排仅改 1 行）+ `op_log` + 20 节点向量时钟 + 实体级 LWW/Delete-Wins + SHA-256 图片去重；统一 `FileAdapter` 支持本地目录（iCloud / Syncthing / Dropbox）、WebDAV、S3（可选 AES-256-GCM 端到端加密）与 Git 友好 JSONL 投影；同步配置与口令仅存于 `0600` `runtime/sync-config.json` |
| SQLite WAL 双连接池与存储治理 | `internal/workspace/store.go`、`internal/workspace/backup.go`、`internal/workspace/trash.go` | 写库（`MaxOpenConns(1)` + `_txlock=immediate`）与只读池（`mode=ro`）显式分离，优雅退出时执行 `PRAGMA wal_checkpoint(TRUNCATE)`；提供 `DELETE /api/v1/trash`（清空回收站 + `VACUUM`）、版本历史裁剪、项目归档与 `O_CREATE\|O_EXCL` `0600` 本地定时快照；`backup.go` 显式剥离 `tasks_fts`、`op_log`、`sync_state` 等本机影子表 |
| 主题与多语言 | `web/src/ui-tokens.css`、`web/src/useThemePreference.ts`、`web/src/locale.ts`、`web/src/localeEn.ts` | 亮色/暗色双主题语义变量与 4 阶圆角体系（与 `site/dist/assets/ui-tokens.css` 字节级同步），Canvas 2D 连线/LOD/小地图实时重绘，英文词典按需懒加载 |
| 平台启动与打包 | `tools/macos-launcher.m`、`desktop/cmd/parallel/`、`desktop/internal/session/`、`tools/package-*.py` | macOS 原生菜单随 `locale` 动态切换、Win/Linux Wails 暗色防闪屏、`weave://` 注册与全局速记、三端产物架构校验与许可证归属生成 |

## 核心架构契约

1. **双冷启动预算**：主入口打包体量严守 `< 65 KiB` gzip，任务表单与草稿恢复严守 `< 6 KiB` gzip。所有重视图（Dagre、命令面板、大纲、今日/周报、双向/组织图、Markdown 渲染器、导入导出与同步设置）均为异步按需 Chunk，解析与同步重计算尽量下沉至 Go 后端（前端 0 字节增量）。
2. **本机凭证与数据库严格隔离**：MCP 持久化授权（`agent-grant.json`）、同步凭据/加密口令（`sync-config.json`）及端口发现文件（`runtime.json`）全部独立存放于 `0700` 运行时目录下的 `0600` 文件中，**永不写入 `workspace.db` 或 `.parallel` 备份**，从根本上杜绝备份分享或同步流转导致的凭证泄露。
3. **严禁裸同步活跃 `.db`**：多端同步一律经由 `sort_key` + `op_log` + 20 节点向量时钟在 `FileAdapter` 上交换加密/明文增量块或 JSONL 文件，绝不直接将运行中的 SQLite 文件交由网盘同步。
4. **事务一致与优雅退出**：所有任务修改、版本历史、回收站与 `op_log` 追加均在同一 SQLite 事务内提交；桌面服务退出时先停止新连接与 SSE 流，给予在途请求最多 5 秒完成落盘，并执行 `PRAGMA wal_checkpoint(TRUNCATE)` 确保只读检验与单文件拷贝安全完整。

## 回归验收

- 纯数据与算法逻辑由 TypeScript 单测（100% 覆盖率 `npm run test:coverage`）与 Go `-tags sqlite_fts5 -race` 覆盖。
- 卡片动作、八大视图、混合 LOD、HITL 审批、画布与键盘交互由 Playwright 亮/暗双主题回归测试验收；官网与在线文档由 `tools/check-site.mjs` 与 `tests/site-docs.spec.ts` 守门。详见 [桌面验收说明](desktop-qa.md)。
