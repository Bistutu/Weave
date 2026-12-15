# 备份、隐私与常见问题

[文档中心](../index.md) · [在线交互版](https://bistutu.github.io/Weave/docs.html#faq) · [English](../en/faq.md)

## 本地架构与数据流

```mermaid
flowchart LR
  UI["桌面界面<br/>Vue 3 + Canvas 2D"] <--> Core["本地 Go 核心<br/>127.0.0.1 回环"]
  Core <--> DB[("SQLite workspace.db<br/>任务 · 原图 · 回收站 · 历史")]
  DB --> Snap[".parallel 完整备份<br/>(VACUUM INTO)"]
  DB --> Json["JSON 结构导出"]
```

## 备份与恢复

- **`.parallel` 完整备份（设置 → 数据）**：通过 SQLite `VACUUM INTO` 导出独立快照，包含项目、任务、备注、依赖与原图。**导入副本**会校验图片并原子并入工作区（重名自动加「副本」标记），回执中断时重试或重开页面可自动恢复。
- **JSON 导出（设置 → 数据）**：导出可读的项目、任务、备注、链接与依赖（不含图片二进制）。
- **持久化回收站（设置 → 回收站）**：被删除的任务分支（连同图片）与项目在重启后仍可恢复；原位置失效时可选择 **恢复到收集箱**。
- **SQLite 单文件迁移**：彻底退出 Weave（<kbd>⌘</kbd>+<kbd>Q</kbd> / 关闭应用）后直接复制 `workspace.db`，即可完整备份含回收站与历史版本在内的全部数据。

## 隐私与安全

- **100% 本地优先、零遥测**：无需账号、无云端同步、无统计上报，核心应用不发起外部网络请求。
- **严格回环监听**：内嵌 Go 服务仅绑定 `127.0.0.1`，采用会话凭证鉴权并在退出时提供 5 秒优雅落盘保护。
- 安全漏洞请按 [SECURITY.md](../../.github/SECURITY.md) 私密上报。

## 常见问题

| 问题 | 解决办法 |
| --- | --- |
| **macOS 提示无法打开或来自未识别的开发者** | 先将 `Weave.app` 拖入「应用程序」，右键选择 **打开** 并确认（或在 **系统设置 → 隐私与安全性** 中允许）。需要 **macOS 14+**。 |
| **Windows 无法启动或提示缺少 WebView2** | 请完整解压压缩包并保持 `Weave.exe` 与 `parallel-core.exe` 在同一目录，核对 **x64 / ARM64** 架构，并安装 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。 |
| **Debian 12 安装提示缺少依赖库** | 请使用 `sudo apt update && sudo apt install ./weave_*.deb`（而非裸 `dpkg -i`）自动补齐 GTK 3、WebKitGTK 4.1 与 SQLite 3.40.1+。 |
| **端口 `47633`（或 `47634` / `47635`）被占用** | 先彻底退出已运行的 Weave 实例（<kbd>⌘</kbd>+<kbd>Q</kbd>）；命令行直接运行时可传入 `-port 0` 自动分配空闲端口。 |
| **从 `0.1` 或 `0.4` 旧版本升级** | 首次启动自动迁移数据库并保留任务、依赖与顺序；大版本升级前建议先导出 `.parallel` 备份。 |
| **MCP 客户端提示凭证无效或无法连接** | 确认 Weave 保持打开、`-port` 与当前版本一致（`47633` / `47634` / `47635`），并在更改权限或重启后从 **设置 → Agent** 重新复制最新配置。 |

自动化发布与 GitHub Pages 官网部署说明请见 [CI/CD 与发版流水线](../release-cicd.md)。更多问题欢迎前往 [GitHub Issues](https://github.com/Bistutu/Weave/issues)。

---

← [接入 AI Agent（MCP）](./agent.md) · [文档中心](../index.md)
