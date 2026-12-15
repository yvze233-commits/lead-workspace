# 线索站 · Lead Workspace

> **面向小红书 & 抖音的本地优先、零第三方依赖、全自动 AI 线索挖掘与多账号协同运营工作台（Node.js 24+ / 原生 SQLite / CDP 持久化沙盒 / 主控-分机局域网协同）**

![Node.js](https://img.shields.io/badge/Node.js-24%2B-339933?logo=node.js&logoColor=white)
![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-blue)
![SQLite](https://img.shields.io/badge/Storage-node%3Asqlite-003B57?logo=sqlite&logoColor=white)
![Tests](https://img.shields.io/badge/Tests-202%20Passed-brightgreen)
![License](https://img.shields.io/badge/License-MIT-yellow)

---

## 📖 项目简介

**Lead Workspace（线索站）** 是一套专为小红书、抖音评论区精准获客与多账号矩阵协同打造的**桌面级本地优先运营工作台**。

项目全程基于 **Node.js 24 原生能力（内置 `node:sqlite`、`fetch`、原生 `WebSocket` CDP 协议）** 构建，**零外部 npm 运行时依赖**，单机双击即可启动，同时原生支持**局域网主控台 + 多台运营分机**协同作业、Ed25519 签名配对、一键 LAN OTA 热更新与双平台独立家宽沙盒代理防风控。

### 它解决什么问题？

| 传统人工 / 粗放脚本痛点 | Lead Workspace 的工程解法 |
|---|---|
| 评论区大量水评、同行引流，人工肉眼筛客效率低 | **本地预筛 + AI 语义判客 + 原文锚定复核**，精准识别真实选课/学习意向，自动过滤水评与同行 |
| 多账号共用 IP / 浏览器环境，频繁弹滑块、掉线、封号 | **物理级多账号浏览器沙盒 + 双平台独立 Mihomo 代理池（Fail-Closed `REJECT` 兜底）**，支持独享家宽持久化与无 Cookie 探针防拉黑 |
| AI 生成评论模板味重、容易违规封号或在同帖重复刷屏 | **拟真自然口语话术引擎 + 确定性合规硬防线 + AI 二次自审 + 全局底层单帖限额（默认 1 条）** |
| 发评后不确定是否真的发成功、漏掉客户回复 | **真实 POST 官方 `cid` 回执核验 + 延迟可见性复核 + 每 10 分钟自动回复巡检归因** |
| 多人/多机运营容易撞车回复同一客户，升级维护麻烦 | **局域网主控 Hub（8780）+ 6 位配对码 + 全团队防撞车名册 + 远程扫码/下发任务 + 一键 LAN OTA 热更新** |

---

## 🏗 系统架构

```mermaid
flowchart LR
  subgraph Master["管理员主控机 (8770 / 8780)"]
    UI["Web 工作台 & 总控看板"]
    HUB["Hub 总控服务 (Ed25519 签名配对 / 增量同步 / OTA 热更新)"]
    PM["沙盒代理选区中心 (Mihomo 独立控制面 · Fail-Closed REJECT)"]
  end

  subgraph Worker["运营分机 (单机或多机局域网接入)"]
    COL["采集器 (本机持久化 Edge / TikHub)"]
    AIQ["AI 判客 & 话术引擎 (全局串行优先级队列 · 防 429)"]
    WF["全自动工作流 (选客 / 生成 / 合规自审 / 单帖防重)"]
    EXEC["双平台 CDP 执行器 (小红书 Edge / 抖音 Edge)"]
    AUTO["回复巡检 & 延迟可见性复核"]
    DB[("SQLite 本地库 (data/leads.db)")]
  end

  UI <--> HUB
  HUB <-->|"局域网增量上报 / 远程指令 / OTA"| WF
  PM -->|"小红书独享家宽 :19443 / 抖音家宽 :19445"| EXEC
  COL --> AIQ --> WF --> EXEC --> AUTO
  COL <--> DB
  WF <--> DB
  EXEC <--> DB
```

---

## ✨ 核心功能详解

### 1. 双平台原生 CDP 持久化浏览器执行器
- **小红书（[src/xhs-executor.mjs](src/xhs-executor.mjs)）**：基于原生 Edge CDP 持久化登录态，支持关键词搜索（提取实时新鲜 `xsec_token`）、笔记详情与完整楼中楼评论树读取、自动 `Page.bringToFront` 聚焦发布、真实网络层 POST 回执提取官方 `cid` 与 IP 属地。
- **抖音（[src/douyin-executor.mjs](src/douyin-executor.mjs)）**：支持视频检索、评论读取、网页版懒加载占位框自动 `mousedown + click` 唤醒、请求拦截精准挂载目标 `reply_id` 与官方回执确认，自动规避多标签页堆积。
- **物理级多账号沙盒（[src/account-sandbox.mjs](src/account-sandbox.mjs)）**：按槽位（`slot-1` ~ `slot-n`）独立隔离用户数据目录、调试端口、窗口分辨率，自动注入匹配地区的时区与 WebRTC 防泄露参数。

### 2. 双平台独立沙盒代理与防拉黑选区中心
- **独立代理引擎（[src/proxy-manager.mjs](src/proxy-manager.mjs)）**：由工作台托管独立的 Mihomo 进程与控制端口（`19490`），与用户日常代理软件（如 FlClash `7890`）彻底隔离、零冲突。
- **严格 Fail-Closed 防泄露**：所有平台槽位与代理组兜底策略强制为 `REJECT`，严禁回退 `DIRECT` / `COMPATIBLE` 导致真实本地 IP 暴露；代理不可达时自动熔断并阻止启动浏览器。
- **无 Cookie 独立探针体检**：通过内部探测端口实测各节点对小红书（证书劫持 / 461 拦截）与抖音（滑块风控）的可用性，自动剔除失效或被拉黑节点，支持**独享静态家宽（HTTP/SOCKS5）持久化绑定**，刷新订阅永不覆盖。

### 3. 全自动获客闭环与防 429 调度
- **零成本本地预筛 + AI 语义判客（[src/contact-policy.mjs](src/contact-policy.mjs)、[src/customer-intent.mjs](src/customer-intent.mjs)）**：先在本地过滤纯表情、打卡水词、同行/机构自荐与纯免费资料党，再由 AI 结合原帖语境与本人原话锚定意向分档，避免把博主需求误判给评论者。
- **AI 全局串行互斥 + 优先级插队（[src/server.mjs](src/server.mjs)）**：单机 AI 请求采用优先级串行调度，`comment`（话术生成）与 `audit`（合规审核）自动优先插队于 `classify`（批量判客）之前，并内置 429 冷却保护，彻底避免高并发自相踩踏触发中转站限流。
- **拟真高转化话术与硬防线（[src/comment-style.mjs](src/comment-style.mjs)）**：支持多档账号人设（在读学员 / 海外前辈 / 专业顾问），结合对方原评语境自动识别场景（避雷吃瓜、反广降调、零基础入门、考级冲刺、在职备考等），内置确定性合规校验（防硬广、防联系方式、防固定报价、防近期话术雷同）。

### 4. 底层硬防线：单帖限额 + 全团队防撞车 + 精准核验
- **全局底层单帖限额（[src/executor.mjs](src/executor.mjs)）**：在 `/api/executor/prepare` 与 `/api/executor/send` 双重入口强制校验同一账号在同一条视频/笔记下的评论上限（默认 `1` 条），无论是全自动工作流还是人工手动操作均无法对同一帖子重复刷评。
- **团队级防撞车协调（[src/coordination.mjs](src/coordination.mjs)、[src/whitelist.mjs](src/whitelist.mjs)）**：主控台汇总全团队已触达用户与白名单，多台分机绝不重复触达同一客户。
- **真实回执核验与楼中楼复核**：发送后凭真实 POST 响应中的官方 `cid` 确认状态，区分「真删除/真消失」与「小红书二级楼中楼折叠未展开」，同时每 10 分钟自动巡检新回复并归因到客户跟进档案。

### 5. 局域网主控-分机协同与一键 OTA 热更新
- **主控总控台（[src/hub.mjs](src/hub.mjs)、[src/hub-bridge.mjs](src/hub-bridge.mjs)）**：主控机同时运行本地工作台（`8770`）与团队 Hub（`8780`），集中查看所有在线分机的登录态、代理状态、发评战报与 24 小时诊断日志。
- **远程操控分机**：管理员可在主控端一键给局域网任意分机远程建号、测代理、拉起小红书/抖音登录二维码（扫码即可完成登录）、下发采集与自动发布任务。
- **Ed25519 签名配对与免配置分机包（[scripts/pack-release.ps1](scripts/pack-release.ps1)）**：支持生成内置便携 Node.js 运行时与一次性 `auto-pair.json` 的分机便携包，新同事解压双击 `start.cmd` 即可自动生成独立设备 ID 完成签名配对上线。
- **局域网增量热更新（[src/lan-updater.mjs](src/lan-updater.mjs)）**：主控端一键发布代码指纹（SHA-256），全团队在线分机自动增量拉取并在空闲时 1 秒热重启生效。

---

## 🚀 快速开始

### 环境要求
- **操作系统**：Windows 10 / 11 (x64)（已安装 Microsoft Edge 浏览器）
- **运行时**：**Node.js 24+**（便携打包版已自带 Node.js，无需额外安装）

### 1. 克隆并启动
```bash
git clone https://github.com/yvze233-commits/lead-workspace.git
cd lead-workspace

# Windows 一键启动（启动守护进程、工作台 http://127.0.0.1:8770 与总控 8780）
start.cmd

# 或直接使用 Node 启动
npm start
```

启动后在浏览器访问：
- **本机工作台**：`http://127.0.0.1:8770`
- **团队总控看板**：`http://127.0.0.1:8780`（主控角色下自动启用）

停止所有受管进程：
```bash
stop.cmd
```

### 2. 配置 AI 与可选数据源
1. 打开工作台「**设置 / 接口状态**」，填入兼容 OpenAI 协议的 `baseUrl`、`apiKey` 与 `model`（支持 DeepSeek、GPT、中转聚合等任意 OpenAI Compatible 接口），以及业务简介。
2. 如需通过 CLI 批量初始化，可复制 `deployment/admin.example.json` 到私有目录填写后执行：
   ```bash
   scripts\admin-setup.cmd "D:\private\admin-config.json"
   ```

### 3. 配置账号沙盒与代理
1. 进入「**多账号沙箱**」页面：
   - （可选）在顶部「**沙盒代理与双平台防拉黑选区中心**」添加订阅或绑定小红书 / 抖音独享静态家宽（如 `host:port:user:pass`），一键体检确保节点干净可用。
   - 新增小红书或抖音账号槽位，设置人设、语种与对应代理端口，点击「**扫码登录**」完成持久化登录（重启不掉线）。
2. 进入「**找客户**」页面：
   - 填写目标描述或关键词（支持限定「一天内 / 一周内」）、设定目标评论数，点击启动即可进入**全自动采集 → 判客 → 生成 → 审核 → 发评 → 核验**闭环。
   - 如需长期无人值守，可在「**定时计划**」中配置每日自动采集任务。

---

## 👥 局域网团队部署（主控 + 多分机）

1. **管理员主控机**：运行 `start.cmd`，在「**团队与日志**」页获取主控局域网 IP、端口（默认 `8780`）、6 位配对码与签名指纹。
2. **一键打包免配置分机便携包**：
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\pack-release.ps1 `
     -ClientOnly `
     -AutoPairHubIp 192.168.1.100 `
     -AutoPairHubPort 8780 `
     -AutoPairCode 123456 `
     -AutoPairFingerprint <64位主控签名指纹>
   ```
   将生成的 `release\lead-workspace-运营分机版.zip` 发给同局域网同事，对方**解压后直接双击 `start.cmd`**，系统将自动完成独立设备 ID 注册与签名配对（配对完成后自动删除一次性 `auto-pair.json`）。
3. **局域网热更新**：主控机更新代码后，在界面点击「推送热更新」或调用 `POST /api/hub/push-update`，所有在线分机将自动校验 SHA-256 并平滑重启对齐。

---

## ⚙️ 常用环境变量

| 变量名 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `8770` | 本机工作台 HTTP 端口 |
| `HUB_PORT` | `8780` | 团队主控 Hub 端口 |
| `DATA_DIR` | `./data` | 数据库、日志、备份存储目录 |
| `LEAD_LAN` | `0` | 设为 `1` 允许局域网访问本机工作台（需配合 `LEAD_ADMIN_TOKEN`） |
| `LEAD_ADMIN_TOKEN` | 空 | 开启局域网访问时的管理员认证凭证 |
| `HUB_ADMIN_TOKEN` | 空 | 8780 总控远程看板与日志认证凭证 |
| `LEAD_ALLOW_INSECURE_HTTP` | `0` | 设为 `1` 允许非标准私网段（如企业 `192.167.x.x` 内网）通过 HTTP 接入主控 |
| `LEAD_MANAGE_MIHOMO` | `0` | 设为 `1` 由守护进程自动托管独立 Mihomo 沙盒代理 |
| `LEAD_XHS_ENGINE` | `edge` | 小红书执行引擎，默认本机持久化 Edge，设为 `mcp` 可切回旧版 MCP 兼容模式 |

---

## 📂 项目目录结构

```text
lead-workspace/
├── start.cmd / stop.cmd          # Windows 一键启动与安全停止入口
├── public/                       # 前端单页工作台与团队总控看板 (原生 HTML/CSS/JS)
├── src/
│   ├── supervisor.mjs            # 守护进程：自动拉起/监控/热重启工作台、Hub 与代理
│   ├── server.mjs                # 核心 HTTP API、AI 串行优先级队列、任务编排与安全鉴权
│   ├── xhs-executor.mjs          # 小红书原生 Edge CDP 采集、发评与楼中楼解析引擎
│   ├── douyin-executor.mjs       # 抖音原生 Edge CDP 采集、占位框唤醒与回执核验引擎
│   ├── executor.mjs              # 统一执行状态机、单帖硬拦截、防撞车与可见性复核
│   ├── campaigns.mjs             # 获客任务调度、容量核算与自动补采引擎
│   ├── workflow.mjs              # 全自动草稿生成、审核、路由与发布节流流水线
│   ├── automation.mjs            # 评论区回复定时巡检与客户归因引擎
│   ├── proxy-manager.mjs         # 双平台独立 Mihomo 沙盒代理池、无 Cookie 探针与独享家宽管理
│   ├── account-sandbox.mjs       # 多账号物理隔离沙盒与浏览器指纹/代理桥接
│   ├── comment-style.mjs         # 多人设自然口语话术生成提示词与确定性合规防线
│   ├── contact-policy.mjs        # 本地低价值预筛、意向信号识别与优先级打分
│   ├── hub.mjs / hub-bridge.mjs  # 局域网团队总控服务端与分机增量同步/远程指令通道
│   ├── lan-pairing.mjs           # Ed25519 签名配对与设备凭证签发
│   └── lan-updater.mjs           # SHA-256 增量清单比对与局域网 OTA 热更新
├── scripts/                      # 打包发布、数据备份/恢复、网络诊断修复工具
├── tests/                        # 202 项全量自动化单元测试与端到端回归测试套件
└── docs/                         # 架构设计、协议规范与版本验收报告
```

---

## 🧪 自动化测试与运维脚本

本项目内置 **202 项自动化单元测试与端到端回归测试**（覆盖双平台 CDP 执行契约、单帖防刷屏、小红书楼中楼折叠复核、Fail-Closed 代理防泄露、AI 审核幂等、局域网签名配对、增量同步与断电恢复），全部使用独立临时 SQLite 与模拟服务，不发送真实平台请求：

```bash
# 运行全量测试套件
npm test
# 或直接使用 Node 运行
node --test tests\*.test.mjs tests\tests.mjs
```

常用维护脚本：
- `scripts\backup.cmd` / `scripts\restore.cmd`：热备份与安全回滚（默认自动保留最近 14 天日备份）
- `scripts\diagnostics.cmd`：一键导出脱敏系统诊断报告
- `scripts\修复网络.cmd`：一键清理代理残留与 DNS 异常

---

## ⚠️ 免责声明与合规说明

1. 本项目以 **MIT License** 开源，仅供学习交流、自动化工程架构研究与合规的私有团队运营效率工具开发使用。
2. 请严格遵守小红书、抖音等目标平台的用户协议、社区规范及相关法律法规，**严禁用于垃圾刷屏、恶意营销、虚假评论、绕过验证码/安全风控或侵犯他人隐私等违规用途**。
3. 仓库内不包含任何真实账号 Cookie、API 密钥、代理订阅或用户数据；二次部署时请妥善保管本地 `data/`、`deployment/` 与 `runtime/` 目录，切勿上传至公开仓库。
