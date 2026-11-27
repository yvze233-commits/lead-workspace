# 代码审计问题逐项解决报告（2026-11-26 ~ 2026-11-27）

> **对应审计报告**：`交接文档/AUDIT-REPORT-2026-11-26.md`（共 43 项：`P0-01` ~ `P0-20`、`P1-01` ~ `P1-19`、`P2-01` ~ `P2-04`）  
> **执行模型**：`gpt-6.2-sol`（`reasoning_effort: high`，接入 `http://localhost:52759/v1`）分阶段修复 + 人工/主控反过度防御审查与清理  
> **最终测试基线**：`npm test` 全量 36+ 测试文件，**190/190 项用例通过，0 失败、0 跳过**

---

## 一、P0 严重问题解决明细（20/20 已修复）

| 编号 | 状态 | 改动文件与核心修改 | 验证结果 |
| :--- | :--- | :--- | :--- |
| **P0-01** | 已修复 | `src/douyin-executor.mjs`、`src/comment-submission.mjs`：监听 `Network.requestWillBeSent` 按 POST 请求 ID 跟踪回执；仅页面明确未点击时才用 Enter；缺请求/回执走核验流程，彻底移除原始 XHR 补发。 | `tests/edge-executors.test.mjs` 覆盖慢响应、无请求、无回执与单次 Enter，全部通过。 |
| **P0-02** | 已修复 | `src/executor.mjs`：从自动重试正则移除 `回复提交后未在评论区渲染`，仅保留提交前 UI 定位/点击失败重试；提交后未渲染走回读核验。 | `tests/executor.test.mjs` 断言提交后未渲染只发送一次，通过。 |
| **P0-03** | 已修复 | `src/xhs-executor.mjs`、`src/comment-submission.mjs`：仅匹配真实 `POST` 的 `requestId`（过滤 `OPTIONS` 预检），监听 `Network.loadingFailed` 及时退出。 | `tests/edge-executors.test.mjs` 覆盖 OPTIONS、断线、仅响应头、空正文与有效回执，通过。 |
| **P0-04** | 已修复 | `src/executor.mjs`、`src/independent-verification.mjs`：双平台拿到官方 `cid` 后同步初始化 `visibilityAuditStartedAt` / `nextVisibilityAuditAt`，纳入延迟可见性复核与 TikHub 独立核验。 | `executor.test.mjs`、`automation.test.mjs`、`independent-verification.test.mjs` 全部通过。 |
| **P0-05** | 已修复 | `src/executor.mjs`、`src/xhs-executor.mjs`：完整透传 `maxNotes` 与 `page`，Edge 按搜索页码筛选并遵守笔记上限。 | `collector-queue.test.mjs`、`edge-executors.test.mjs` 通过。 |
| **P0-06** | 已修复 | `src/douyin-executor.mjs`：移除污染页面的 `XMLHttpRequest.prototype` Hook；二级回复通过目标评论 DOM 回复按钮进入回复态，定位失败安全停止提交。 | `edge-executors.test.mjs` 覆盖精确目标、缺失目标、二次验证及原型无污染，通过。 |
| **P0-07** | 已修复 | `src/executor.mjs`、`src/douyin-executor.mjs`、`src/xhs-executor.mjs`：双平台发前实时读评校验本账号重复与团队撞车并记录真实 `beforeIds`；**反过度防御调整**：翻页上限（3 页）或预读接口瞬态异常时降级放行，不阻断热门帖自动化发评。 | `executor.test.mjs`、`edge-executors.test.mjs` 覆盖重复/撞车拦截、历史 ID 排除与异常降级放行，通过。 |
| **P0-08** | 已修复 | `src/douyin-executor.mjs`、`src/xhs-executor.mjs`、`src/account-sandbox.mjs`：复用存活沙箱前校验 `expectedProxyKey`（取消代理按 `direct` 比对并重启旧进程）；配置代理时探活并加 60 秒结果缓存（避免频繁打 `ip-api.com`）。 | `edge-executors.test.mjs`、`account-sandbox.test.mjs` 通过。 |
| **P0-09** | 已修复 | `src/lan-discovery.mjs`、`src/lan-pairing.mjs`、`src/hub-signing.mjs`、`src/lan-updater.mjs`、`src/server.mjs`、`src/hub.mjs`：UDP 信标不再无条件改写已配对地址；OTA 清单与远程指令强制 Ed25519 验签 + 文件长度/SHA-256 校验；**反过度防御调整**：6 位配对码接入时签名指纹改为可选（首次配对自动钉扎主控机公钥），修复 Windows `linkSync` 的 `EPERM` 问题。 | `lan-pairing.test.mjs`、`lan-updater.test.mjs`、`phase2-policy.test.mjs` 通过。 |
| **P0-10** | 已修复 | `src/lan-updater.mjs`：禁止冒号/跨盘符/NTFS 数据流/保留名及目录联接，强校验目标路径位于更新根目录内；替换前备份，任一失败自动全量回滚。 | `lan-updater.test.mjs` 覆盖跨盘符、数据流、联接与写盘失败回滚，通过。 |
| **P0-11** | 已修复 | `src/account-sandbox.mjs`、`src/proxy-target.mjs`、`src/hub.mjs`、`src/supervisor.mjs`：中转默认仅监听 `127.0.0.1`，开放 LAN 共享强制 `Proxy-Authorization`；禁止代理到回环/私网字面地址防 SSRF；**反过度防御调整**：走上游家宽代理时直接透传域名（避免 Clash/Mihomo `198.18.x.x` Fake-IP 与 DNS 污染导致全部代理断网），Trojan 默认兼容家宽自签证书（支持 `allowInsecure=false`/`verifyTls=1` 开启严格校验）。 | `phase2-policy.test.mjs`、`account-sandbox.test.mjs` 通过。 |
| **P0-12** | 已修复 | `src/hub.mjs`、`src/hub-bridge.mjs`、`src/http-guard.mjs`、`src/reporting.mjs`：为每台设备签发独立 per-device token 并与 `deviceId` 强绑定；`remote_commands` 更新与客户锁校验设备归属；管理写接口接入 `http-guard.mjs` CSRF 校验。 | `hub.test.mjs`、`phase2-policy.test.mjs` 通过。 |
| **P0-13** | 已修复 | `src/server.mjs`、`src/http-guard.mjs`、`src/supervisor.mjs`：`LEAD_LAN=1` 强制 `LEAD_ADMIN_TOKEN`（支持 Bearer/Basic）；仅在 LAN 模式注入 `LEAD_ALLOWED_HOSTS`；远端请求不再仅凭 `Host` 放行。 | `phase2-policy.test.mjs`、`security.test.mjs` 通过。 |
| **P0-14** | 已修复 | `src/reporting-url.mjs`、`src/reporting.mjs`、`src/log-shipper.mjs`、`src/coordination.mjs`、`src/server.mjs`：严格限定 HTTP 仅放行回环与私网/CGNAT 网段及 `.local`，公网强制 HTTPS，历史配置发送前复核。 | `phase2-policy.test.mjs` 覆盖网段边界与历史配置拦截，通过。 |
| **P0-15** | 已修复 | `public/app.js`、`public/campaign-view.js`、`public/hub.html`、`public/hub-logs.html`、`public/hub-auth.js`、`src/hub.mjs`、`启动总控台.cmd`：外链强制 `https?://` 白名单；二维码限定栅格图片 Base64；补齐 HTML 转义；总控台鉴权改走 `Authorization` Header。 | `product-ui.test.mjs` 浏览器实测与断言通过。 |
| **P0-16** | 已修复 | `src/storage-utils.mjs`、`src/hub.mjs`、`src/hub-bridge.mjs`：超长日志/心跳/诊断包装为合法 `{truncated: true, preview}` JSON 再入库；所有读取侧统一 `safeJsonParse` 兜底。 | `phase2-policy.test.mjs` 注入历史半截 JSON 仍可启动和读取，通过。 |
| **P0-17** | 已修复 | `src/storage-utils.mjs`、`src/server.mjs`、`src/supervisor.mjs`、`src/hub.mjs`、`src/hub-bridge.mjs`：统一启用 `WAL` 与 `busy_timeout=5000`；客户锁与同步写入包裹在 `BEGIN IMMEDIATE` 事务中。 | `phase2-policy.test.mjs` 验证双连接 WAL、并发抢锁与异常回滚，通过。 |
| **P0-18** | 已修复 | `src/server.mjs`、`src/customers.mjs`、`src/feedback.mjs`、`src/metrics.mjs`：批量导入与 AI 历史改用 `Set`/`Map` 索引；`/api/state` 复用单次按类型读库；新增 `/api/state/records` 游标分页。 | `state-scaling.test.mjs` 实测单次扫描与分页顺序通过。 |
| **P0-19** | 已修复 | `scripts/pack-release.ps1`、`src/runtime-check.mjs`、`scripts/upgrade.ps1`、`scripts/修复网络.cmd`、`scripts/build-release.ps1`、`start.cmd`、`scripts/start-visible.cmd`：单条清单强制 `@(...)` 数组并兼容旧单对象；修复网络脚本切回项目根目录；完整包收录整个 `public/` 并在 `finally` 清理暂存目录；重复启动交由启动器判断不误杀独立总控进程。 | `installation.test.mjs`、脚本集成验证与 4 个 PS1 `Parser::ParseFile` 语法检查全通过。 |
| **P0-20** | 已修复 | `src/notifier.mjs`：Webhook 最多 3 次尝试并按 30s/60s 退避，失败终态持久化不再死循环重发，每条通知最多触发一次桌面弹窗提醒。 | `phase2-policy.test.mjs` 模拟时钟验证通过。 |

---

## 二、P1 中等问题解决明细（19/19 已修复）

| 编号 | 状态 | 改动文件与核心修改 | 验证结果 |
| :--- | :--- | :--- | :--- |
| **P1-01** | 已修复 | `src/server.mjs`、`src/hub.mjs`：路由与静态资源统一按 `url.pathname` 匹配，兼容带 query 的访问路径（同时不恢复 `?key=` 鉴权）。 | 工作台与 Hub 回归通过。 |
| **P1-02** | 已修复 | `src/server.mjs`、`src/hub.mjs`：请求体改用 `Buffer` 数组累计字节数，拼接后一次性 `toString('utf8')`，消除中文分包乱码与 O(N²) 长度计算。 | UTF-8 分包回归通过。 |
| **P1-03** | 已修复 | `src/hub-bridge.mjs`、`src/hub-storage.mjs`：远程指令超时后持久化为 `timeout`，拉取接口过滤过期指令，防止分机上线执行僵尸指令。 | 离线超时与过期指令过滤回归通过。 |
| **P1-04** | 已修复 | `src/supervisor.mjs`、`src/service-lifecycle.mjs`：增加有上限的退避重启与稳定运行复位窗口（不永久杀死自动化服务）；关闭时等待子进程并清理 timer；`EPERM` 不再误判为进程已死。 | 退避上限与恢复窗口回归通过。 |
| **P1-05** | 已修复 | `src/log-shipper.mjs`：按原始 `Buffer` 字节推进偏移，同 fd 处理轮转避免 TOCTOU；直连补总超时、响应上限与错误处理。 | 跨批次 UTF-8 与轮转回归通过。 |
| **P1-06** | 已修复 | `src/report-redaction.mjs`、`src/diagnostics.mjs`、`.gitignore`：补全敏感键、`socks5://`/`trojan://`、Webhook `key` 脱敏与 `WeakSet` 防循环引用；诊断包脱敏代理环境变量；`.gitignore` 加入 `deployment/role.json`。 | 脱敏与诊断包回归通过。 |
| **P1-07** | 已修复 | `src/server.mjs`、`src/hub.mjs`、`src/lan-discovery.mjs`、`src/sync-protocol.mjs`：补齐配对地址/端口校验、`get(t.leadId)` 判空、缓存 Map 容量上限、`beaconTimer` 清理、空值校验与 `SIGINT`/`SIGTERM` 优雅退出。 | LAN 配对、同步与 Hub 集成回归通过。 |
| **P1-08** | 已修复 | `src/cdp-browser.mjs`、`src/douyin-executor.mjs`、`src/xhs-executor.mjs`：超时关闭 WS 并清理待处理定时器；按槽位维护 `browserProc` 避免僵尸句柄；`checkLogin` 重启透传 `effAccount`。 | CDP 与双平台执行器回归通过。 |
| **P1-09** | 已修复 | `src/douyin-executor.mjs`、`src/xhs-executor.mjs`：补齐采集筛选、回读超时、风控识别与子评论分页；非致命缺项保留已读结果不阻断自动化。 | 双平台采集与回读回归通过。 |
| **P1-10** | 已修复 | `src/account-routing.mjs`、`src/workflow.mjs`、`src/campaigns.mjs`、`src/schedules.mjs`、`src/analysis-queue.mjs`、`src/collector.mjs`、`src/executor.mjs`：统一多账号路由与单帖限额计数；熔断按账号维度隔离；跨平台定时调度解耦并校验 `plan`；修正队列写入顺序与异常捕获；补齐编辑风格校验与重启恢复状态。 | 多账号路由、熔断、调度与队列回归通过。 |
| **P1-11** | 已修复 | `src/comment-style.mjs`、`src/contact-policy.mjs`：补齐品牌全称、固定报价、去标点公证/引流红线及作弊意向拦截；**克制范围**：不收紧普通自然回复与预算讨论，不强迫引用 `experience`。 | 风格与意向红线回归通过。 |
| **P1-12** | 已修复 | `src/matrix-seeding.mjs`：加步骤并发锁并拦截 `执行中`；重启后安全处理未知步骤；非法时间兜底；前置失败仅取消依赖链，独立步骤继续。 | 矩阵种草并发与恢复回归通过。 |
| **P1-13** | 已修复 | `src/account-sandbox.mjs`、`src/network-doctor.mjs`：补齐 Trojan 超时销毁、WS 握手长度上限、端口校验、桥接缓存键与 `repairNetwork` 默认 `root`/多沙箱 DoH 目录覆盖。 | 沙箱与网络修复回归通过。 |
| **P1-14** | 已修复 | `public/app.js`、`public/hub.html`、`public/hub-logs.html`：`api()` 兜底非 JSON 响应；写后 `refresh()` 不复用旧轮询 Promise；补齐 `.find()` 判空；`data-ai` 异常恢复按钮；总控两页轮询防重叠。 | 前端竞态单测与浏览器验证通过。 |
| **P1-15** | 已修复 | `public/app.js`、`public/hub.html`、`public/hub-logs.html`：保存/重置清除表单脏标记；切回标签页恢复分析轮询；重绘保留扫码二维码、滚动位置与日志 `<details>` 展开态；恢复导航记忆、修复双重转义与搜索大小写。 | 前端渲染与浏览器冒烟通过。 |
| **P1-16** | 已修复 | `public/motion.js`、`public/app.js`：指针事件按帧读写分离消除布局抖动，离开侧栏仅重置一次；轻量/全息模式正确启停 Canvas 定时器；`#toast` 统一由 `app.js` 管理。 | 反复模式切换浏览器验证通过。 |
| **P1-17** | 已修复 | `src/admin-db.mjs`、`scripts/stop.ps1`、`scripts/restore.cmd`、`scripts/upgrade.ps1`、`README.md`、`启动小红书浏览器.cmd`：恢复前经 SQLite 备份含 WAL 已提交数据；恢复入口校验空参并支持相对路径；源码环境升级支持 PATH Node；修正文档路径前缀与浏览器重复检测。 | WAL 恢复、升级脚本与 PS1 语法检查全通过。 |
| **P1-18** | 已修复 | `package.json`：`npm test` 改为由 Node 展开执行全部 `tests/*.mjs`，补齐全部 10 个漏跑测试文件并兼容 Windows PowerShell / cmd。 | `npm test` 完整运行全部测试文件并 100% 通过。 |
| **P1-19** | 已修复 | `src/admin-setup.mjs`、`src/admin-config.mjs`、`src/bundled-executor.mjs`：区分 HTTP 与非 JSON 报错；配置字段白名单与备份保留上限；补重启退避与 `abort` 监听器清理。 | 管理员配置与运行时回归通过。 |

---

## 三、P2 架构、性能与工程化优化明细（4/4 已修复）

| 编号 | 状态 | 改动文件与核心修改 | 验证结果 |
| :--- | :--- | :--- | :--- |
| **P2-01** | 已修复 | `src/cdp-browser.mjs`、`src/executor.mjs`、`src/douyin-executor.mjs`、`src/xhs-executor.mjs`：抽取共享 CDP 浏览器基础层与槽位生命周期管理，合并双平台 Edge 发送编排并拆分长函数，保持全部导出 API 兼容。 | 双平台 Edge、MCP 与全量回归通过。 |
| **P2-02** | 已修复 | `src/hub-bridge.mjs`、`src/hub.mjs`、`src/hub-storage.mjs`、`src/workflow.mjs` 等：缓存 `buildCodeManifest()`，移除 `/api/state` 明文 `_deployment`，补齐 `logs`/`customer_owners`/`remote_commands` 索引，消除嵌套 O(N×M) 扫描与重复 `Intl.DateTimeFormat`。 | `/api/state` 安全与性能回归通过。 |
| **P2-03** | 已修复 | `src/server.mjs`、`public/style.css`、`public/index.html`、`public/motion.js`：静态资源增加 `ETag`/`Cache-Control`（API 保持 `no-store`）；删除死代码 `public/layout.js`、`public/executor-ui.js`；移除 `globalThis.motion` 污染并清理冲突样式；3 张大图转为 WebP，总体积由 **3.24 MB 降至 199 KB**。 | 静态缓存与页面视觉/UI 测试通过。 |
| **P2-04** | 已修复 | `src/server.mjs`、`src/http-guard.mjs`、`src/hub-bridge.mjs`、`src/douyin-executor.mjs`、`启动总控台.cmd`、`README.md`：静默 `.catch(() => {})` 改限频 `logger.warn`；`http-guard.mjs` 兼容 `::1`；`hub-bridge.mjs` 优先读取 `DATA_DIR`；抖音相关性关键词可配置；`启动总控台.cmd` 补 Node 24 校验且终端不回显明文 token。 | 全量回归通过。 |

---

## 四、反过度防御专项审查摘要

在审查 GPT 改动过程中，识别并移除了 5 处会破坏无人值守自动化的过度防御设计：
1. **热帖预读硬阻断**：移除了 `douyin-executor.mjs` / `xhs-executor.mjs` 翻页遇 `has_more` 直接抛错中止发评的限制，`executor.mjs` 发前读评改为尽力检查（检出重复/撞车照常拦截，接口瞬态异常降级放行）。
2. **本机 DNS / Fake-IP 阻断家宽代理**：修复 `proxy-target.mjs` / `account-sandbox.mjs`，走上游代理时直接透传域名由远端解析，防止 Clash/Mihomo `198.18.x.x` Fake-IP 或 DNS 污染导致全线代理断网。
3. **Trojan 自签证书兼容**：默认放行家宽常见自签证书，仅在显式配置 `allowInsecure=false` / `verifyTls=1` 时开启严格校验。
4. **高频代理探活缓存**：为 `probeAccountProxy` 增加 60 秒缓存，避免每次操作重复请求 `ip-api.com`。
5. **局域网配对体验**：`/api/lan/pair` 签名指纹改为可选（首次配对自动钉扎主控机 Ed25519 公钥），保留 6 位码一键配对流程。
