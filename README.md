# Weave

Weave 用导图整理手头的事。记一条待办，或把旅行、搬家、学习和工作项目拆成几条分支。可以查看一项任务的前置和后续，在独立的看板里跟进进度。

## 在 Mac 试用

Mac 通用预览包面向 macOS 14 及以上，包含 Apple Silicon 与 Intel 构建。解压后将「Weave.app」拖到「应用程序」并双击打开。新工作区会直接打开可编辑的范例「周末去看海」。关闭窗口或按 ⌘Q 会一并停止本地服务。

桌面 App 的本地服务使用回环地址，正式与演示端口分别为 47633 和 47634。数据保存在 `~/Library/Application Support/Parallel/`，正式库为 `workspace.db`，演示库为 `demo-v2.db`。0.1 正式库会在首次打开时迁移，原任务、依赖和顺序保留，已有任务从项目的第一层开始。通过左上角菜单进入项目或导出任务数据 JSON。SQLite 文件包含任务和原始图片。退出应用后可复制 SQLite 文件做完整备份，0.4 会在首次启动时升级数据库格式。

## 在 Windows 试用

在 Windows 的「设置 → 系统 → 关于」查看系统类型，选择 x64 或 ARM64 预览包。解压整个文件夹，双击 `Weave.exe`。启动器和 `parallel-core.exe` 要放在同一目录。按 `Ctrl + ,` 打开设置。工作区位于 `%APPDATA%\Parallel\`。如果系统缺少 WebView2 Runtime，可从 Microsoft 安装。 [获取 WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)

## 在 Debian 试用

从下载区选择 Debian 12 的 x64 或 ARM64 预览包。在下载目录执行「安装 Debian 版」下对应架构的命令，安装后从应用菜单打开「Weave」。

## 连接 Agent

在「设置 → Agent」选择一个项目并开启 MCP，默认只读。需要让 Agent 创建计划或更新任务时，开启「允许创建和修改」。把连接配置添加到本机客户端，再把接入提示词交给 Agent。任务详情的「历史」可以恢复修改前的版本。 [连接方式和计划示例](docs/agent.md)

## 用键盘整理导图

按 ⌘N 可以直接记下一件事。在总览未选项目或任务时，新建的待办默认进入「收集箱」，首次提交时会自动创建收集箱。选中项目或任务时预选所在项目，聚焦分支时预选该分支。可以把待办拖到计划的分支里。

标题在画布上直接编辑，回车保存，Esc 取消。右键点卡片或按 Shift + F10 打开主题菜单，添加主题、移动分支或打开详情。也可以双击画布空白处新建任务。聚焦分支时，新任务默认加入该分支，可以在「位置」中选择其他项目。一次粘贴多行可批量创建，保存后直接定位到第一张新卡片。

任务表单会在本机保留草稿。多个编辑窗口可以各自保存，刷新后优先恢复当前窗口的草稿。重新打开 App 后，再打开新建任务或原任务的编辑窗口，可继续最近的草稿。关闭已修改的表单时可继续编辑或放弃。若任务也在另一窗口更新过，可以载入最新版本，再提交草稿里改过的字段。

| 快捷键 | 选中主题时的操作 |
| --- | --- |
| ↩ / ⇧ ↩ | 添加下方 / 上方同级 |
| ⇥ / ⇧ ⇥ | 添加子主题 / 提升一级 |
| F2 或双击卡片 | 编辑标题 |
| ⌘↩ / Ctrl+Enter | 提交任务表单，单按回车可在批量标题中换行 |
| D | 标记完成或重新打开 |
| ⌘C / Ctrl+C | 将选中分支复制为 Markdown |
| ⌘V / Ctrl+V | 将剪贴板里的任务粘贴到所选主题下 |
| ⌘Z / Ctrl+Z | 撤销新建、移动、任务修改、删除或图片操作 |
| ⇧⌘Z / Ctrl+Shift+Z 或 Ctrl+Y | 按原顺序重做已撤销的操作 |
| ↑ ↓ / ← → | 任务导图里上下选同级，左选父级，右选子级 |
| L | 切换到末端任务，再按一次返回导图 |
| 空格 | 展开或折叠 |
| Option / Alt + ↑ ↓ | 调整同级顺序 |
| Option / Alt + ← → | 提升一级，或降为前一个同级任务的子任务 |
| F | 聚焦当前分支 |
| Esc | 关闭浮层、取消编辑或退出聚焦 |

左栏切换视图、任务范围和项目。宽窗口默认固定左栏，可点图钉收起，再从左上角重新打开。右上角可以搜索和新建任务，筛选、缩放、快捷键、设置和导出在同一组的选项里。快捷键 `⌘N` 新建，`⌘F` 搜索，`⌘0` 适应画布。

在 Mac 上用 `⌘,` 打开独立设置窗口。左侧可切换通用、画布、动效、数据和快捷键，右侧显示对应设置。动效页可预览分支和完成反馈，可选细腻、简洁或减少动效，并遵循系统的减少动态效果。

新建、分支移动、状态变更、标题、任务详情和删除共用操作历史。一次创建的多张卡片可以整批撤销，重做会恢复原任务、分支、顺序和备注。撤销删除也会恢复任务的依赖和图片。运行期间最多保留 64 次删除或撤销新建，合计最多 256 项任务及 128 MiB 图片。编辑文字时，撤销和重做键作用于输入框。

撤销后再保存修改，会从当前位置开始新的操作顺序。修改项目或导入工作区会开启一段新历史。任务移出当前筛选时，焦点沿视图顺序交给下一项，最后一项完成后回到画布或工作区入口。撤销和重做会保留筛选范围。

聚焦分支后，搜索、状态和负责人都在分支内筛选。右键任务可在画布旁查看前置和后续，未完成的前置任务排在前面。侧栏的看板独立浏览项目与进度，切换时记住各自的位置。卡片详情可以定位回导图。

在侧栏拖动项目可以调整顺序。选中项目后，也可以按住 Option 或 Alt，再按上下方向键排序。右键或按 F2 编辑项目。删除会将项目及其任务移到「设置 → 回收站」，可以整组恢复。

各项目和分支会分别记住两种导图的滚动位置和缩放比例。「下次启动打开」选择「恢复上次视图」时，会恢复上次的视图、项目、分支和选中的任务。筛选和搜索使用临时画布。退出聚焦分支后，可以继续在当前卡片上使用方向键。

在宽窗口打开任务详情，可以对照卡片和备注。切换卡片时详情随之更新，按 Esc 关闭详情并返回卡片。

拖放到另一个主题中央会变成其子主题，拖到主题上沿或下沿会插入同级。在折叠分支中央停留片刻，可以展开并继续往里拖。目标在屏幕外时，把卡片拖到画布边缘，等画布滚动到目标附近。按 `Esc` 可以取消并恢复预览前的折叠状态。跨项目移动会带上子主题及原依赖。移动后点击提示里的「撤销」，可恢复原父级和相邻位置。

搜索、定位已移入的卡片或打开子主题草稿时，会临时展开所需路径。选中分支外的卡片或取消新建后，画布恢复此前的折叠状态。同一工作区的窗口会同步主动设置的分支折叠。

按住 `⌘`（Windows、Linux 用 `Ctrl`）点击可多选。用键盘时，按 `Shift + 空格` 选中卡片，方向键移动焦点后可继续选。拖动任一选中的卡片，或从主题菜单打开「移动所选分支」，可按导图原顺序一起移动。移动面板可以合用项目名、上级主题和标题搜索。用方向键浏览结果，回车选择目标，再确认移动。一次撤销恢复各分支原来的位置。

任务导图用蓝色短线标出没有子任务的卡片。从画布选项打开「末端任务」，可把当前范围内各层的末端任务放到同一层查看。也可以右键分支，查看该分支的末端任务。卡片按项目排列，显示直属上级，悬停可看路径。按 `L` 或 `Esc` 返回原导图及筛选，也可以从任务详情定位到对应卡片。

导图和依赖图的卡片使用统一宽度，长标题在卡片内换行。拖动任意卡片的右边缘可调整统一宽度，双击恢复当前预设。选中后点卡片旁的铅笔，或双击卡片编辑标题。详情中可以更新状态、负责人、来源链接和验收备注。点击状态或按 `D` 完成或重开任务。完成卡片显示浅绿底、绿色标题和勾，项目进度与依赖关系同步更新。刚改过的状态可通过提示撤销。用 `⌘F` 或 `⌘K` 搜索，任务导图会保留匹配主题的上级路径。按 `⌘+`、`⌘−` 或从右上角选项唤出「画布缩放」。右下角短暂显示比例，点百分比可适应画布。Mac App 支持触控板捏合与按住 `⌘` 或 `Ctrl` 滚动，缩放围绕指针位置。用 `?` 打开快捷键。

完成父任务时，整条分支显示为完成。重新打开父任务后，各子任务恢复各自的状态。聚焦一条分支时，完成项收进上级旁的汇总，点击即可展开。看板按状态排列同一批任务，可拖动卡片调整进度。选择「细腻」动效时，聚焦分支完成后会短暂显示彩色火花。

看板里用 ↑ ↓ 浏览当前列，← → 跳到相邻有卡片的列，Home 和 End 跳到当前列的首尾。回车打开详情，Esc 关闭详情并定位回对应卡片。

右键任务可选「复制 Markdown」或「复制 Weave JSON」。Markdown 保留缩进和完成勾选。Weave JSON 还保留原始状态、负责人、备注、链接和复制范围内的前置关系。选中项目或卡片时，可把清单粘贴到那里。空白工作区和未选位置的总览会把清单存到「收集箱」。一次可粘贴最多 200 项任务，整批可撤销。

## 添加图片

把图片拖到任务卡片或已打开的详情。也可以在详情中点「添加图片」或粘贴截图。点击缩略图预览原图。多张图片可用左右方向键或预览里的箭头翻阅，下载和移除作用于当前图片。在当前会话中可以撤销、重做整批添加或单张移除。支持 PNG、JPEG、WebP 和 GIF，每项任务最多 8 张，每张最大 10 MB 和 2500 万像素。

## 备份与迁移

在「设置 → 数据」中保存 `.parallel` 备份，包含当前项目、任务、关系和附件原图。选中备份后点「导入副本」，可以在当前工作区加入这些项目。重名项目会加上「副本」标记。回执中断时可以重试同一次导入。重新打开设置的「数据」页，也能恢复已经提交的导入结果。原有的工作区 JSON 导出适合读取任务列表、备注和依赖。

「设置 → 回收站」可恢复删除的任务分支及图片。回收站和任务版本历史存放在原工作区的数据库里。退出 Weave 后可复制数据库，保留完整的工作区记录。

## 界面与实现

[界面规范](docs/ui-style.md) 和 [组件样例](ui-kit/index.html) 记录了应用及官网共用的颜色、卡片和动效。样例可独立打开，也可随 Playwright 回归检查。[架构说明](docs/architecture.md) 记录了视图、平台宿主和数据层的接口。

界面借鉴 Typora 的留白和就地编辑。默认画布是纯白。「设置」里的「画布背景」可切换点阵并记住选择。项目名、完成进度、任务状态和负责人集中在画布内。窄屏可以横向平移，项目名称会留在视口内。悬停任务时高亮关联分支，短暂停留后连线掠过一束淡色。切换布局或折叠分支时卡片和连线同步移动。动效遵循系统的减少动态效果设置。 [Typora 功能](https://typora.io/)

Go 嵌入 Vue/TypeScript 前端。SQLite 事务保存持久化层级和稀疏顺序，版本校验保护跨窗口编辑。导图的 HTML 主题保留键盘焦点和可访问名称，Canvas 绘制连线。画布渲染视口附近的卡片，并保留正在编辑或拖动的卡片。密集图合并重叠线段并按视口裁剪。首版以本地个人工作区为范围，AI 会话通过来源链接手动关联。[SQLite 事务](https://www.sqlite.org/lang_transaction.html)

## 构建与验收

构建需要 Go 1.23 或更新版本、C 编译器和受支持的 Node 22 或更新版本。Apple Silicon 使用 arm64 的 Node。

```bash
npm ci
npm run build
go build -trimpath -ldflags '-s -w' -o .parallel .
./.parallel -demo -open
```

`-db` 指定数据库文件，`-port 0` 分配临时回环端口。正式使用时省去 `-demo`。用 `-empty` 初始化空白工作区。

Mac 安装包在 macOS 上用 Xcode、Python 3 和 `rsvg-convert` 构建。打包时同时检查服务与窗口程序的两种架构，以及每种架构的最低系统版本。[Apple 通用二进制构建说明](https://developer.apple.com/documentation/apple-silicon/building-a-universal-macos-binary)

```bash
npm ci
python3 tools/package-macos-apps.py --build /path/to/parallel-0.7.9-macos-universal
```

安装包 ZIP 位于输出目录旁边，正式 App 和演示 App 都保存在 ZIP 内。发布新版时同步更新应用版本，并递增 `package.json` 中的 `macosBuildVersion`。

试用开发中的版本可以单独打包 `Weave Preview.app`。新建的预览工作区也会打开范例。任务和图片保存在 `~/Library/Application Support/Weave Preview/`，使用独立的回环端口 `47635` 和 Agent 配置条目 `weave-preview`。

```bash
python3 tools/package-macos-apps.py --build --preview /path/to/weave-preview-macos-universal
```

Windows 可在 Mac 上用 Zig 和 Go 1.26 或更新版本交叉构建。打包命令会生成预览 ZIP 和 SHA-256 校验文件。两套 Go 如需分开指定，使用 `PARALLEL_CORE_GO` 和 `PARALLEL_DESKTOP_GO`。

```bash
python3 tools/package-portable.py windows amd64 /path/to/releases
python3 tools/package-portable.py windows arm64 /path/to/releases
```

Linux 桌面包使用 GTK 3、WebKitGTK 4.1、X11 和系统 SQLite 3.40.1 或更新版本。在 Mac 上交叉构建需要 Zig、`pkg-config`、Go 1.26 或更新版本和目标架构的 Debian 12 sysroot。sysroot 应包含目标库和头文件（包括 `libsqlite3-dev`）、对应的 `usr/lib/x86_64-linux-gnu/pkgconfig` 或 `usr/lib/aarch64-linux-gnu/pkgconfig`，以及共享的 `usr/share/pkgconfig`。库的符号链接应指向 sysroot 内的文件。

```bash
PARALLEL_LINUX_SYSROOT=/path/to/debian-12-amd64 \
  python3 tools/package-portable.py linux amd64 /path/to/releases
PARALLEL_LINUX_SYSROOT=/path/to/debian-12-arm64 \
  python3 tools/package-portable.py linux arm64 /path/to/releases
```

同架构的 Linux 构建环境可直接使用系统 C 编译器、`pkg-config` 和对应开发库。脚本生成含应用菜单、图标和后台服务的 `.deb`，并写入 SHA-256 校验文件。 [Debian 包格式](https://manpages.debian.org/bookworm/dpkg-dev/deb.5.en.html) · [Desktop Entry 规范](https://specifications.freedesktop.org/desktop-entry-spec/latest/)

在耗时受限的构建环境中，可以给 `tools/build-portable.sh <windows|linux> <amd64|arm64> <输出目录>` 追加 `--core-only` 或 `--launcher-only`，单独生成服务程序或启动器。Windows 的 `--warm-sqlite` 可先生成 SQLite 编译缓存，随后用相同工具链复用。

两部分放在同一目录后，给 `package-portable.py` 传入 `--binaries <目录>` 即可组包。组包会核对架构、服务程序内的前端与版本，以及 Windows 启动器的版本资源。

源码中的下载区显示安装包状态。收齐通用 Mac ZIP 和四个适配预览包后，复制静态站点并生成可验收的下载区。

```bash
cp -R site/dist /path/to/release-site
python3 tools/stage-site-release.py --site /path/to/release-site --mac /path/to/weave-0.7.9-macos-universal-app.zip --portable /path/to/releases
```

同一构建的前端已在 Mac 验收时，可给平台打包命令设置 `PARALLEL_VERIFIED_CORE=/path/to/verified/parallel`，校验并复用该前端。更新下载区时传入 `--verified-core`，会逐个核对下载包中的前端内容。

本地验收 Mac 下载时，在独立的站点副本中用 `--mac-only` 代替 `--portable` 参数。这个预览只提供已验收的 Mac 通用包，下载测试使用 `PARALLEL_EXPECTED_SITE_MAC_ONLY=1`。

提供独立的 `Weave Preview.app` 时，使用 `--mac <预览包.zip> --preview`。下载区根据包内架构显示 Apple Silicon、Intel 或通用版，安装提示指向独立预览应用。预览下载路径包含包的 SHA-256 摘要前缀。通过 `PARALLEL_EXPECTED_SITE_TARGETS=macos/arm64` 等目标复测实际下载。

需要验收已生成的一部分适配包时，在独立站点副本中使用 `--portable`，并为每个适配包加上 `--portable-target`，例如 `--portable-target windows/amd64`。浏览器验收可用 `PARALLEL_EXPECTED_SITE_TARGETS=macos/universal,windows/amd64` 指定应出现的下载。完整发布直接使用 `--portable`，并校验全部架构。

生成后的站点从 `downloads/<版本>-<构建编号>/` 提供下载。各安装包的下载文件名包含构建编号，Windows 可执行文件的第四段版本号和 Debian 包的修订号也使用这一编号。脚本检查安装包的版本、架构和打包校验和，再生成下载区、发布清单和 `SHA256SUMS.txt`。 [Windows 文件版本](https://learn.microsoft.com/en-us/windows/win32/api/verrsrc/ns-verrsrc-vs_fixedfileinfo) · [Debian 版本规则](https://www.debian.org/doc/debian-policy/ch-controlfields.html#version)

测试仅在本机 Mac 运行。Windows 和 Linux 的工作范围是平台适配。[桌面验收说明](docs/desktop-qa.md)

安装包和验收证据由本地构建生成。完整验收会检查源码站点中的下载状态。验收完整发布的本地站点时，指定站点目录和预期的版本构建编号，浏览器会下载五个文件并对照清单。

```bash
PARALLEL_SITE_DIST=/path/to/release-site PARALLEL_EXPECTED_SITE_RELEASE=0.7.9-39 \
  npm run test:e2e -- tests/presentation.spec.ts --workers=1 --grep 'desktop downloads'
```

```bash
npx playwright install chromium
./tools/verify.sh /path/to/verification
# 中断后续跑同一轮
./tools/verify.sh --resume /path/to/verification
```

| 检查 | 覆盖范围 | 输出 |
| --- | --- | --- |
| Mac 验收入口 | 共享工作锁、进程归属、资源中断、超时清理和用例续跑 | `qa-control.log`、阶段清理记录 |
| TypeScript 单测 | 视图路由、设定迁移、快捷键匹配、图布局、任务状态和撤销边界 | `frontend-unit.log` |
| Go 单测、API 与竞态检查 | SQLite 迁移与持久化、并发更新、依赖约束、图片校验和接口回归 | `go-unit.log`、`go-coverage.out` |
| 桌面打包 | Windows ZIP、架构与校验和，Debian 归档结构、文件权限、应用菜单和图标 | `portable-packaging.log` |
| Mac 菜单命令单测 | 撤销命令分流、切换窗口和编辑对象时的安全边界 | `native-command.log` |
| 浏览器功能回归 | 建卡、编辑、层级、跨窗口冲突、看板、附件、失败重试、完成与设置 | `browser.log`、HTML 报告和失败追踪 |
| 视觉与动效 | macOS 截图像素比较、缩放与窄屏、完成前后、设置、减少动画 | `screenshots-and-diagnostics/` |
| 原生 Mac App | AppKit 菜单和画布按键、独立设置窗口与侧栏、层级布局、完成状态、图片与 JSON 下载、重载 | `desktop.log`、原生窗口截图和 JSON 结果 |
| 大工作区 | 5,000 项任务的冷启动、滚动、挂载节点数、键盘编辑和 SQLite 查询基准 | 性能 JSON 和 `go-bench.log` |

验收使用隔离数据库。全量脚本会启动独立的 AppKit 测试窗口，使用本轮构建的内嵌服务。各阶段的结果记录在 `checks.tsv`，每次执行的日志与截图保存在证据目录的 `attempts/` 下。

要验收实际下载包，运行 `python3 tools/verify-desktop.py /path/to/evidence --package /path/to/archive.zip`。脚本检查解压后的两个 App 及其签名，启动演示版，确认退出时本地服务关闭，再用同一安装包的服务跑窗口和交互回归。加上 `--package-only` 可在后台检查 ZIP 内的签名、架构、部署版本与任务读写。

`npm run test:coverage` 统计单测加载的 TypeScript 模块。Go 的语句覆盖写入 `go-coverage.out`。用 `./tools/verify.sh --browser-coverage <证据目录>` 可在同一轮界面回归中统计浏览器覆盖率，续跑时复用已采集的记录。报告入口记录在 `coverage-scope.json`。

`npm run test:experience` 可单独跑体验专项。界面改动可先用 `PARALLEL_CAPTURE_ONLY=1 npm run test:visual` 拍图，确认后运行 `npm run test:visual -- --update-snapshots` 并复跑像素检查。截图基线使用 macOS 字体和锁定的 Chromium 版本。可用 `PARALLEL_BROWSER=msedge npm run test:e2e -- experience.spec.ts task-actions.spec.ts` 复核 Edge 交互。
