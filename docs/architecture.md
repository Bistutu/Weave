# Weave 的架构

三个桌面平台共用同一套任务规则、数据和界面。宿主负责窗口及系统集成，Go 服务负责访问工作区，Vue 负责呈现和交互。

```mermaid
flowchart LR
  A[macOS AppKit / Windows WebView2 / Linux WebKitGTK]
  B[Vue 界面与平台桥接]
  C[回环 HTTP 接口]
  D[Go 工作区与事务]
  E[(SQLite)]
  A <--> B
  B --> C --> D --> E
```

## 变更从哪一层进入

| 变更 | 入口 | 负责的内容 |
| --- | --- | --- |
| 视图和导航 | `web/src/workspaceViews.ts`、`web/src/model.ts` | 视图标识、显示名称、链接以及设置共用的校验 |
| 独立设置窗口 | `web/settings.html`、`web/src/settings-main.ts`、`internal/httpapi/http.go` | 桌面宿主通过 `/?window=settings` 打开单独的页面。独立窗口与工作区的设置面板共用设置组件和偏好存储 |
| 新建任务 | `web/src/taskCreation.ts`、`web/src/TaskEditor.vue` | 解析当前项目和分支，按需加载单项与批量表单，提交后定位到新卡片 |
| 任务补充内容 | `web/src/TaskEditorDetails.vue`、`web/src/TaskDependencyField.vue` | 按需展开备注、链接和前置任务，管理字段选择、动画和焦点。表单统一保存字段及草稿 |
| 任务草稿 | `web/src/taskDraftStorage.ts`、`web/src/taskDraftRecord.ts`、`web/src/draftStorage.ts`、`web/src/useTaskDraft.ts` | 有检查点时并行加载解码和恢复模块。草稿按表单分开保存，通过浏览器锁保护正打开的草稿。刷新优先使用本窗口记录，提交或放弃仅清除当前草稿 |
| 导图标题编辑 | `web/src/InlineTopicForm.vue`、`web/src/inlineDraft.ts`、`web/src/inlineDraftRecord.ts`、`web/src/inlineWrites.ts` | 输入框和会话控制器共用一个按需入口。画布统一处理编辑键盘事件和写入模块的加载，首次提交时才请求写入代码。用户导航会取消等待中的恢复，草稿留待下次打开。连续编辑复用当前画布的草稿锁，切换画布或退出时释放 |
| 画布布局 | `web/src/outline.ts`、`web/src/layout.ts`、`web/src/useCanvasLayout.ts` | 从快照计算卡片位置与连线。当前项目的任务、顺序和继承完成状态相同时复用布局。依赖状态随最新快照更新。调整视口时，间距、列数上限和卡片宽度决定是否重排 |
| 画布连线 | `web/src/canvasLinks.ts`、`web/src/useMindCamera.ts` | 根据当前可见卡片和连线判断落点，双向遍历选中节点的链路，绘制圆角连线与虚线预览 |
| 分支折叠 | `web/src/useCanvasFolds.ts`、`web/src/branchFolds.ts`、`web/src/foldViewport.ts` | 入口按需加载并恢复显式折叠。布局变短时先保留操作卡片所在的可滚动范围，横向和纵向各自在回到内容范围后释放留白。选中、内联草稿和拖放预览临时展开路径。其他窗口收到存储更新后保留当前选中的子主题 |
| 已完成任务分组 | `web/src/completedGroups.ts`、`web/src/completedColumns.ts`、`web/src/columnFolds.ts` | 按同一上级生成折叠按钮与汇总卡。空行在所属项目内压缩，汇总卡接续原连线，拖放位置按仍显示的相邻卡片确定 |
| 主题操作菜单 | `web/src/MindMap.vue`、`web/src/TopicMenu.vue` | 呼出菜单时按需加载菜单及定位逻辑，加载后核对触发位置与选中项。菜单在画布可见区域内定位，并把焦点交给首个可用动作 |
| 多选分支移动 | `web/src/branchSelection.ts`、`internal/workspace/group_move.go` | 按导图原顺序提取所选分支，事务内检查版本及层级，记录各来源位置以供整组撤销 |
| 画布渲染 | `web/src/MindMap.vue`、`web/src/useMindCamera.ts`、`web/src/canvasCards.ts`、`web/src/canvasInk.ts`、`web/src/canvasDenseInk.ts`、`web/src/canvasInkOverlay.ts` | 按滚动区间挂载卡片，在同一布局中复用移出区间且状态相同的卡片元素，保留焦点和辅助技术的读取顺序。进入画布时直接绘制视口内连线。密集画布在首次滚动或缩放时请求索引，等待期间照常绘制。索引首次绘制只归并视口和缓冲区周边，后续建立并复用整图索引。静态位图只分配连线可能经过的范围。链路流动和拖放时按需加载独立的视口画层，反馈结束后释放位图。静态高亮可直接绘制在底图。超过像素上限时沿用单画层绘制 |
| 布局过渡 | `web/src/canvasMotion.ts`、`web/src/canvasMotion.vue` | 动效启用时一起加载过渡计算和退出中的卡片。以滚动变化前的屏幕位置为起点，仅为视口附近的卡片和连线生成过渡 |
| 移动目标 | `web/src/MoveTopicDialog.vue`、`web/src/moveTargets.ts` | 按工作区路径和编号搜索目标，跳过所移动的整条分支。提交时核对可见目标和开始移动时的源任务版本 |
| 画布缩放 | `web/src/canvasZoom.ts`、`web/src/useMindCamera.ts`、`web/src/canvasDenseInk.ts`、`tools/macos-launcher.m` | AppKit 传入触控板捏合，画布合并同一帧的缩放输入并保留指针锚点。连续缩放时，密集连线可以随画布变换已有位图。超出覆盖范围或缩放结束后，按当前像素密度重新绘制 |
| 拖拽落点与边缘滚动 | `web/src/MindMap.vue`、`web/src/canvasDrop.ts`、`web/src/useMindCamera.ts` | 画布统一处理落点事件，卡片可以立即接收拖放。连线命中和边缘滚动在首次拖动时加载，滚动换窗后重新核对落点 |
| 小地图 | `web/src/CanvasOverview.vue`、`web/src/overviewGeometry.ts`、`web/src/useMindCamera.ts` | 菜单指向或聚焦时预加载，也可从画布按 `M` 直接打开。按画布密度生成可逆的坐标映射和缩略图，平移时仅更新视口框 |
| 应用快捷键 | `web/src/workspaceCommands.ts` | 识别命令键与 Ctrl、跳过输入法组合键，由应用执行已注册命令 |
| 任务撤销与重做 | `web/src/taskUndo.ts`、`web/src/taskHistoryReplay.ts`、`internal/workspace/deletion.go` | 写入成功时记录撤销动作，首次撤销时加载执行代码。加载完成后检查当前动作和焦点，再按版本与回执重放。删除与恢复在事务内处理任务、依赖和原图 |
| 任务修改回执 | `web/src/taskCommands.ts`、`web/src/taskWrites.ts`、`internal/workspace/task_write_receipt.go` | 首次写入加载任务命令。状态、标题、详情和分支移动随事务保存原始结果。连接中断时按提交编号读取结果 |
| 筛选后继续处理 | `web/src/taskResultNavigation.ts`、`web/src/App.vue` | 写入完成后按完整层级找下一个可见结果，沿用当前项目、分支和筛选。焦点移到搜索等控件后由用户继续控制 |
| 搜索结果 | `web/src/outlineProjections.ts`、`web/src/App.vue`、`web/src/MindMap.vue` | 首次打开导图搜索、筛选或恢复创建草稿时加载投影模块。筛选保留命中项与上级路径。命中项和卡片数据相同时复用画布布局，首次加载期间保留画布和搜索焦点，加载后投影最新查询 |
| Agent 计划与授权 | `internal/agent`、`internal/httpapi/agent.go`、`internal/workspace/agent_project.go` | 用户每次启动后授权一个项目，服务端验证会话凭证和读写权限。写入在事务内验证项目归属。版本通知经独立的 App 接口传递 |
| App 会话 | `internal/httpapi/ui_session.go`、`web/src/uiSession.ts` | 启动器为本次运行生成凭证。应用在当前来源内保存凭证，使用请求头读取私有数据。图片、下载和版本流使用单独的资源凭证 |
| 版本与回收 | `internal/workspace/task_versions.go`、`internal/workspace/trash.go`、`internal/httpapi/recovery.go` | 单项任务修改在同一事务存入旧版本。删除的分支连同图片保存在原工作区，恢复成功后推送变更给已打开的窗口 |
| 视图范围 | `web/src/outline.ts`、`web/src/App.vue` | 搜索只沿命中卡片的上级路径收集节点，复用原有节点及已排序的子项，只排序保留部分子项的分支。范围由项目及聚焦的分支决定，末端视图仅统计真实的叶节点 |
| 任务图片 | `web/src/taskImageDrop.ts`、`web/src/taskAttachments.ts` | 识别外部文件落点。拖入、粘贴和选择文件共用上传流程，上传期间按任务归属维护进度 |
| 工作区同步 | `web/src/useWorkspaceSync.ts`、`web/src/workspaceChanges.ts` | 用已提交的变更更新同一工作区的其他窗口。连续版本按编号合入现有任务，出现缺口时向本地服务读取快照。保存内联草稿时，提交版本进入画布的同一轮更新替换草稿卡片 |
| 工作区快照 | `internal/httpapi/workspace_reply.go`、`internal/workspace/store.go` | 在 SQLite 读事务内核对客户端版本和服务内存中的快照版本。版本相同时复用已编码的响应。最多保留一份 2 MiB 的响应正文，后续读取可见其他连接提交的更新 |
| 备份和导入 | `web/src/useWorkspaceBackup.ts`、`web/src/backupImport.ts`、`internal/workspace/backup.go`、`internal/httpapi/backup.go` | 检查关系、分配新 ID，把副本、原图和导入回执一起提交。重试和重开设置可以查询原回执 |
| 工作区更新流 | `internal/httpapi/workspace_updates.go`、`web/src/useWorkspaceSync.ts` | 导入提交后直接通知工作台更新。连接恢复时重发最近的导入版本，工作台据此清理导入前的撤销记录 |
| 设置窗口 | `web/src/desktopHost.ts`、`web/src/settingsSections.ts`、`web/src/WorkspaceSettings.vue` | 调用所在平台的窗口接口，所有平台共用声明式设置分区注册表、设置页和偏好模型。工作区打开设置时加载设置样式 |
| 主题与多语言 | `web/src/ui-tokens.css`、`web/src/useThemePreference.ts`、`web/src/useMotionPreference.ts`、`web/src/locale.ts`、`web/src/localeEn.ts` | 统一提供亮色/暗色双主题语义变量与 4 阶圆角体系，通过共享 `useMediaQuery` 响应 `prefers-color-scheme`，同步 `data-theme`、`lang` 与 Canvas 2D 连线/小地图重绘；英文词典按需懒加载，默认中文启动零额外字节 |
| 平台启动 | `tools/macos-launcher.m`、`desktop/cmd/parallel/` | 创建窗口、启动本地服务、处理应用退出，`desktop/internal/session/` 管理 Windows 和 Linux 服务进程 |
| 平台打包 | `tools/build-portable.sh`、`tools/package-portable.py` | 从同一份应用代码构建，核对可执行文件架构，附上应用图标、许可证和校验和 |
| 持久化 | `internal/workspace/` | 事务、数据迁移、版本冲突、层级与依赖完整性 |

视图标识与命令由显式注册表校验。借鉴 Transformers 自动类的注册方式和 DeepSeek 推理实现里的模块边界。新增视图要提供自己的渲染组件，复用任务快照和命令。新增任务写入路径继续使用 Go 工作区的版本校验和事务。当前注册表服务于内置模块。 [Transformers Auto Classes](https://huggingface.co/docs/transformers/en/model_doc/auto#extending-the-auto-classes) · [DeepSeek-V3 推理实现](https://github.com/deepseek-ai/DeepSeek-V3/tree/main/inference)

缺少视图标识的任务链接打开任务导图。导图与看板各自记忆最后一个无筛选的项目和选中项。打开末端任务时，把来源导图的范围、选中项及筛选写入当前导航记录，由「返回导图」还原。上下游任务使用同一工作区快照，状态修改和拖动仍提交到原任务。

项目排序以 SQLite 中的项目位置为准。连续按键和拖放按操作顺序提交，每次基于上一笔确认后的列表计算位置。回包丢失时重新读取顺序，核对已提交的结果。遇到其他窗口的排序或项目增删时，冲突后的待提交动作会清除。列表更新前记录当前聚焦的项目，重排使焦点落回页面时恢复到这一项。项目回收与恢复在单个事务内保存任务层级、状态、附件和有效依赖。项目仍被其他项目引用时，解除引用后即可删除。备份按项目顺序导入副本，支持旧格式的备份。

备份使用 SQLite 生成独立快照，通过临时文件传输。导入先从备份逐张解码原图和缩略图，校验通过后用一次事务创建项目副本、复制附件并保存回执。同一导入编号配合相同文件只提交一次。用户确认后再次导入会分配新编号。备份只携带工作区数据。 [SQLite VACUUM INTO](https://www.sqlite.org/lang_vacuum.html#vacuum_with_an_into_clause)

删除分支及图片存入主数据库，最近的操作回执保存在临时表中。删除与恢复分别推进任务版本，回执按窗口、任务、版本和操作方向核对。恢复时核对原项目、父主题和前置任务，按仍存在的相邻任务定位。原位置失效时可选择恢复到收集箱。项目副本备份只携带当前任务及其附件，完整工作区数据库会保留恢复记录。

单项任务修改及整组移动使用同一提交编号约定。回执保留提交时的版本和原位置，供页面沿用正常成功路径更新卡片、焦点及撤销记录。页面按版本接收变化，已同步到较新版本时以该版本为准。服务在临时表内按数量和大小保留最近的回执。查询无结果时显示原有的失败反馈。

项目排序、新建项目以及修改项目名称和颜色共用工作区同步入口，任务撤销和重做继续沿用原有记录。项目删除和备份导入按版本清理较早的历史。首次创建撤销栈时，也会沿用此前已确认的清理版本。

图片添加和移除共用任务历史。一次选取的多张图片以已成功保存的文件组成一步撤销。撤销与重做按原 ID 在一个事务内转移原图及缩略图。临时归档有容量上限，与当前工作区的备份分开。恢复前核对图片的最近写入窗口和附加状态。图片操作保留任务本身的版本及已有任务历史。

窗口间同步按提交回执传递卡片和项目信息。导入、批量重排与版本缺口使用带已知版本的快照读取。批量图片操作传递每次提交的版本，确保窗口可以发现穿插的修改。版本连续时，正在查看同一任务的窗口只需重读这项任务的详情。

聚焦分支里的原位新建草稿按父主题定位。父主题移动到另一个项目时，草稿随分支显示，首次提交采用父主题的当前项目。同级插入位置失效时，草稿排在同一父主题的末尾。待确认的提交沿用原位置和原编号核对回执。

桌面服务退出时关闭新连接入口和长期打开的更新流。已接收的请求有最多五秒完成写入和响应。超时后停止剩余请求，SQLite 回滚尚未提交的事务。

## 回归验收

纯数据逻辑用 Go 和 TypeScript 单测覆盖。卡片动作、设置、画布和键盘交互使用本机 Mac 的 Playwright 验收，动效用实际帧验证中间态及最终状态。原生窗口验收也在本机 Mac 上运行，使用临时数据库。Windows 和 Linux 的适配以构建产物和打包规则检查为证据。 [桌面验收说明](desktop-qa.md)
