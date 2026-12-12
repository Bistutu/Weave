# 本机 Mac 验收

单测、功能回归、截图与帧率检查、原生窗口和安装包验收全部在本机 Mac 运行。每次使用临时数据库，并将证据存放在工作区的 `workspace-data/evidence/`。

- `./tools/verify.sh <证据目录>` 执行完整验收，将各环节结果写入 `checks.tsv`。
- `./tools/verify.sh --resume <证据目录>` 续跑同一轮尚未通过的阶段和浏览器用例。
- `npm run test:experience` 快速复测卡片、拖放、键盘和设置。
- `PARALLEL_BROWSER=msedge npm run test:experience` 使用 Mac 版 Edge 复测同一套前端交互。
- `python3 tests/portable-packaging.test.py` 在 Mac 上验证打包规则，包括架构混装拒绝、Windows ZIP 校验和、Debian 归档格式、权限、菜单入口和图标路径。
- `python3 tools/verify-desktop.py <证据目录> --package <安装包.zip>` 验收签名、本地服务、原生设置与窗口交互。加上 `--package-only` 可单独核对包和本地服务。用 `--binary <二进制> --experience-only` 可单独验收原生交互，结果保存到 `native-experience.json`。
- `python3 tools/verify-desktop.py <证据目录> --package <预览包.zip> --package-only` 核对独立应用标识、签名以及启动器和服务的架构。预览包可含一种或两种 Mac 架构，正式包需要同时包含两种。包内服务使用临时数据库，检查范例、持久化和 App 会话保护。用 `--example-only` 还可验证隐藏的原生窗口首次打开时显示范例。
- `python3 tools/verify-desktop.py <证据目录> --package <预览包.zip> --restart-only` 或 `--binary <二进制> --restart-only` 用临时计划验收 AppKit 键盘删除、撤销、重做和搜索用尽后的焦点，再检查退出重开时的缩放、画布位置、已完成分组和两类草稿。删除和焦点记录保存到 `native-restart-before.json`，重开结果保存到 `native-workspace-restart.json`。

复查某项功能时，可以指定验收阶段和 Playwright 用例名称。下面的命令构建前端和内嵌服务，再运行 Agent 用例。范围和筛选写入验收记录，续跑时沿用。

```sh
./tools/verify.sh --check browser --grep 'discovers MCP tools' /path/to/agent-verification
./tools/verify.sh --resume /path/to/agent-verification
```

Agent 浏览器用例通过随机端口启动 Weave Preview，先连接只读客户端，再切换到可写授权。核对项目范围、凭证轮换、画布更新和关闭授权后的拒绝响应。设置截图遮住配置里的凭证。

默认完整验收仍包括前端类型检查。前端构建和类型检查各自记录结果，可用 `--check frontend-build` 或 `--check frontend-types` 单独复跑。

常规构建与验收共用前端构建入口。Vite 先写入同卷的临时目录，确认入口及其引用文件完整，并核对首屏脚本预算，然后替换 `web/dist`。超预算时保留上一份产物。如果进程在替换时终止，下一次构建可从暂存目录恢复上一份产物。

`node tools/build-frontend.mjs --check-startup` 读取现有 `web/dist`，报告入口和预加载脚本的 gzip 体积，合计达到 65 KiB 时返回失败。5000 任务场景检查浏览器实际加载的脚本，画布首开和首次打开通用设置合计须小于 68 KiB。该场景还检查画布与动效设置的脚本在进入相应设置页后才加载，并验证渲染和操作性能。

首页和设置回归单独记录首屏样式与打开设置时加载的样式。原生设置桥接在桌面 App 中首次打开设置时加载。首写回归用实际完成任务测量 4 KiB 的脚本预算，再验证撤销和重做。另一个用例延迟首次撤销的脚本请求，期间在同一张卡片上提交新操作，确认旧请求完成后不会改动新操作。

双窗口用例让接收窗口的同步校验脚本加载失败，检查窗口只按已知版本请求一次工作区，并保留当前的编辑草稿和焦点。

验收使用同一 Mac 工作锁串行执行，Go、TypeScript 和 Playwright 各用一个 worker。每个阶段启动前检查内存压力和已知的构建或测试进程，并在执行中继续检查。按 Ctrl+C、超时或资源状态改变会停止当前验收，日志保留本阶段进程组、临时目录和清理结果。需要与其他本机验收入口共享工作锁时，可给各入口使用相同的路径。Weave 通过 `PARALLEL_MAC_LOCK` 接收该路径。

`checks.tsv` 链接到每次执行的阶段日志。浏览器清单、用例结果、截图和 HTML 报告保存在 `attempts/` 下。首次运行构建的服务二进制保存在证据目录内。续跑会核对源码、工具环境和构建产物的摘要，复用清理已确认的通过记录。源码、截图基线或产物更新后，用新的证据目录重新验收。指定已有内容的目录开始新一轮时，工具会打印实际使用的子目录，续跑使用该路径。

`coverage-scope.json` 记录 TypeScript 单测报告覆盖到的文件、其余前端源文件和 Go 各源码包的语句覆盖率。Go 报告合并同包测试和 Agent 等跨包测试的执行记录，并列出已覆盖语句数与语句总数。

要检查 Chromium 界面回归覆盖到的 Vue 和 TypeScript 行，可复用一次已通过验收的内嵌服务。报表工具需要 Node.js 22.15 或更新版本。

```bash
./tools/verify.sh --browser-coverage /path/to/verification
./tools/verify.sh --resume /path/to/verification
# 单独测量匹配的用例
python3 tools/verify-browser-coverage.py /path/to/ui-coverage --binary /path/to/verification/parallel
```

完整验收开启 `--browser-coverage` 后，界面回归同时收集覆盖数据。续跑会保留已通过的用例及对应的采集文件，只有记录缺失或发生变化的用例需要补测。`coverage-scope.json` 中的 `browserSource` 指向合并报告。分开运行单个用例时，可给 `verify-browser-coverage.py` 加上 `--grep`。

采集在导航、重载和关闭窗口前保留执行记录。脚本将独立生成的源码映射与被测服务、浏览器实际加载的脚本逐个核对。仅由编译器虚拟模块生成的辅助脚本也校验内容摘要，缺少源码映射时在 `scope.json` 单独注明。`source-coverage/index.html` 可查看各文件未执行的行，`lcov.info` 可用于编辑器。未打开的懒加载组件保留在统计中。

覆盖率运行复用同一工作锁。报表依赖安装在本轮临时目录，源码映射和报告保存在证据目录。首次需要访问 npm，准备好缓存后可以加 `--offline`。CSS、官网和原生窗口有各自的验收记录。 [Playwright 覆盖率接口](https://playwright.dev/docs/api/class-coverage)

浏览器用例结束时先关闭该用例的浏览器上下文，再以 SIGTERM 正常退出工作区服务。用例的 `server-lifecycle.json` 记录服务 PID、临时数据库目录、信号、退出码和清理结果。退出超时的用例保留诊断并报告失败。

Go 退出回归用 `100 Continue` 确认本地服务已接收任务请求，分别触发服务退出信号链路和宿主关闭输入管道。在更新流断开后发完任务数据，检查响应及重新打开 SQLite 后的任务。超时用例确认不完整的写入被断开，工作区仍为空。

5000 项任务的性能用例记录空白页、空闲画布与滚动的实际帧间隔，用 Chromium 的 `threadTicks` 度量渲染线程实际运行的时间，并检查滚动期间的卡片挂载上限和连线重绘次数。连线回归同时检查连续滚动、折返与远距离跳转后的像素位置。性能用例也核对第二个窗口收到连续状态更新时的响应体积。 [DevTools Performance](https://github.com/ChromeDevTools/devtools-protocol/blob/master/pdl/domains/Performance.pdl)

依赖图的 `canvas-pacing.json` 和任务导图的 `outline-pacing.json` 在帧采样结束时保存原始间隔与线程耗时。后续的快捷键、设置或多窗口步骤中断时，仍可复查这部分结果。对照同一轮空白页、空闲画布和交互的帧间隔，有助于区分测试环境的帧节奏和操作期间的延迟。滚动和缩放的验收线为 P95 小于 34 毫秒。

`blank-frame-pacing.json` 在录入测试数据前保存空白页的帧间隔。`outline-search.json` 记录 5,000 项任务中连续按编号搜索的结果。首次查询计到筛选卡片出现，包含筛选模块的按需加载。后续查询分别记录输入到界面更新和等待下一帧的耗时，并检查命中卡片和输入焦点。

`mind-metrics.json` 同时记录缩放和 40 次连续录入的渲染线程 CPU 时间、布局与样式耗时。缩放阶段还记录布局与样式更新次数，以及连线位图重绘次数和像素面积。录入阶段记录视口定位调用。保存到卡片出现的等待时间和焦点恢复时间保存在 `continuous-entry.json`。设置 `PARALLEL_PROFILE_TRACE=1` 可保存 Chromium 在缩放和录入期间的 JavaScript 采样。

小地图耗时记录整个菜单操作和从点击小地图到绘制完成、焦点进入导航框的时间。拖拽回归覆盖鼠标拖到远端和单次拖拽事件触发边缘滚动，检查移出视口后停止以及取消时保留原任务关系。

画布末端折叠同时验收实时动效，以及模拟一次 216 ms 帧间隔时的卡片位置。实时用例对照空闲与折叠中的帧间隔，并检查每一帧的选中卡片偏移小于 1 px。保留逐帧坐标和前后截图。另用右下角折叠验证平移后横向和纵向的留白各自收起。 [Playwright 时钟](https://playwright.dev/docs/api/class-clock)

密集连线用例记录悬停、拖动和连续缩放期间的底图重绘。缩放用例逐帧抽样箭头位置，验证操作结束后的清晰重绘和后续滚动缓存。拖动用例检查滚动后提示点的位置，以及取消拖动后动效位图的释放。

原生验收通过 AppKit 菜单将合成的快捷键送到测试窗口，后台运行时也能演练窗口自己的键盘操作。安装包启动失败时，验收仍会采集独立的原生窗口结果，并将启动检查标记为失败。

原生粘贴可用 `python3 tools/verify-desktop.py <证据目录> --binary <已构建程序> --paste-only` 单独复测。测试在隐藏窗口中等候 AppKit「编辑 → 粘贴」的 WebKit 校验结果，再用测试清单和图片驱动粘贴事件。记录空白画布、选中分支、任务详情和编辑表单的结果，使用独立临时数据库和内存中的剪贴板样例。全量验收会运行这项检查并保存 `native-paste.json`。

完整验收包含隐藏窗口的原生键盘回归，可用 `./tools/verify.sh --check native-keyboard <证据目录>` 单独运行。已有预览包时使用 `python3 tools/verify-desktop.py <证据目录> --package <预览包.zip> --keyboard-only`。用例检查 F2、回车、Esc、文本和任务版本的撤销与重做，并在第一笔项目排序等待回复时再发送一次 Option + ↑。排序后再次撤销任务编辑，核对原始标题和卡片焦点。Cmd + 逗号的用例核对设置请求到达原生窗口处理器，测试窗口保持隐藏。报告 `native-keyboard.json` 记录任务版本、已保存的项目顺序及键盘焦点。

用 `./tools/verify.sh --check native-canvas <证据目录>` 单独验收 Mac 画布。也可以复用已有产物，运行 `python3 tools/verify-desktop.py <证据目录> --package <预览包.zip> --canvas-only`。隐藏的 WKWebView 从空工作区录入样例，验证 AppKit 拖宽、折叠和缩放。用定时器推进帧回调，记录折叠开始至收拢后的卡片位置、视口和键盘焦点。完整结果保存到 `native-canvas.json`。真实帧间隔由桌面性能阶段记录。

原生重开用例会延后最后一次表单的定时保存，确认标题和备注在请求退出前尚未写入草稿。重新打开后检查退出检查点是否保存了两个字段的最新值。

原生设置动效会验证自动播放的末态，并检查 WebKit 动画时间轴上的连线、子主题与完成态。后台窗口实际收到的采样帧数单独记录，滚动帧间隔仍在原生性能阶段验收。原生交互阶段结束后保存 `native-experience.json`，供后续性能或重启检查中断时查看。 [Web Animations](https://drafts.csswg.org/web-animations-1/#dom-animation-currenttime)

测试 App 和解压后的预览包使用独立临时目录与数据库。验收结束时按临时路径注销 App，结果写入 `temporary-app-registrations.json`。阶段意外退出时，Mac 验收入口会先清理临时 App 的注册，再移除临时目录。

Windows 和 Linux 的工作范围是平台适配。Mac 上检查 Windows 包的架构、窗口程序资源与校验和，以及 Debian 包内的 ELF 架构、动态库依赖和应用菜单入口。网站回归检查两类下载。真实桌面启动、原生文件对话框和退出流程的运行结果只记录 Mac。 [构建说明](../README.md#构建与验收)
