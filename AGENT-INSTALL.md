# 线索站 Windows x64 · Agent 安装与启动说明

这份文件给负责操作电脑的 Agent 使用。目标是：把本软件包安装到一个新的 Windows x64 目录，启动工作台和内置小红书无头执行器，并把页面交给用户完成扫码登录。

## 先判断当前环境

1. 确认操作系统是 Windows x64。
2. 确认当前目录就是本软件包根目录，能看到 `start.cmd`。完整分发包通常还包含 `runtime/node/node.exe`、`runtime/executor/xiaohongshu-mcp.exe` 和 `runtime-manifest.json`。源码包缺少这些运行时文件时，启动器会自动下载并校验固定版本的官方 Windows x64 `xiaohongshu-mcp`。
3. 不要复制其他电脑的 `data` 目录、Cookie 或浏览器用户目录。内部包的 deployment/services.json 是管理员预置的接口配置，启动时自动导入。
4. 不要把密钥、Cookie、二维码内容或客户原文写入聊天记录、日志或诊断包。

源码包需要 Node.js 24+。也可通过 `LEAD_XIAOHONGSHU_MCP_PATH` 指定现有执行器的绝对路径。启动器会创建本项目独立的数据目录，并在端口冲突时报告错误。

## 首次安装

在软件包根目录执行：

```powershell
.\start.cmd
```

源码安装可运行 `npm start`，两个入口均使用 `supervisor.mjs` 自动启动并管理工作台和小红书 MCP。

启动成功后打开：

```text
http://127.0.0.1:8770
```

启动器会自动启动并等待健康检查通过：

- 本地运营工作台：`127.0.0.1:8770`
- 小红书 MCP 执行服务：`127.0.0.1:18060`
- 包内 Chromium 无头浏览器

Agent 应等待页面或 `/api/health` 返回 `app=tikhub-leads`，再继续下一步。不要重复启动多个 `start.cmd`。

## 管理员初始化

如果管理员提供了**本地私有配置文件路径**，可以执行：

```powershell
.\admin-setup.cmd "C:\private\lead-settings.json"
```

内部完整包已预置 AI 和 TikHub 配置，运营无需执行管理员初始化。仅在管理员主动更换接口时使用上述命令。内部包包含服务凭据，只通过授权渠道分发，禁止在聊天或日志中输出配置内容。

已有客户数据时，只能使用维护命令：

```powershell
.\admin-maintain.cmd "C:\private\lead-settings.json"
```

该命令会保留客户、任务和历史记录，并在更新前保存旧配置。

## 用户扫码绑定

1. 在工作台进入「评论与回复」→「查看待发评论」。
2. 展开「连接、登录与异常任务修复」。
3. 点击「获取登录二维码」，用户使用自己的小红书 App 扫码。
4. 扫码成功后，工作台会自动登记账号并开启自动发布。可点击「检查连接和登录」刷新状态。

Agent 不得代替用户完成扫码、验证码或平台安全验证，也不能声称已经登录，除非页面返回真实 `loggedIn=true` 和平台账号 ID。

## 安装后检查

执行：

```powershell
.\check.cmd
```

检查结果中应至少看到：Node.js、AI、TikHub、总部配置和执行器连接通过。未登录属于等待用户扫码，不是安装失败。

需要提供诊断文件时执行：

```powershell
.\diagnostics.cmd
```

诊断文件不包含客户正文、账号 ID、密钥、Cookie 或原始平台日志。Agent 可以把诊断文件路径告诉用户，但不要把文件内容直接发送到聊天中。

## 停止、备份和升级

停止工作台及内置执行器：

```powershell
.\stop.cmd
```

在线备份：

```powershell
.\backup.cmd
```

升级前必须先停止服务，并使用与 ZIP 同名的 `.sha256` 文件校验：

```powershell
.\upgrade.cmd "C:\Downloads\lead-workspace-2.0.4-windows-x64-full-internal.zip"
```

不要删除原来的 `data` 和 `deployment/client.json`。恢复数据库前必须停止服务；恢复后总部同步会自动暂停，交给管理员确认版本后再恢复。

## Agent 不得自动执行的动作

- 不得自动输入、复制、转发或打印 AI/TikHub 密钥。
- 不得自动扫码、处理验证码或绕过平台安全验证。
- 不得自动发布评论、点赞、私信或删除数据。
- 不得把总部接收凭证、Cookie、数据库备份上传到第三方。
- 不得在端口冲突时杀掉不属于本软件包的进程；先提示用户关闭旧服务。
- 不得把“执行器连接成功”当成“小红书已登录”。

工作台健康检查通过、内置执行器连接成功以及账号绑定完成后，即可启动自动任务。自动评论发布后会回读核验。

