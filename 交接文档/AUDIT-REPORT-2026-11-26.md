# 项目全面代码审计与优化建议报告（2026-11-26）

> **审计范围**：`D:\lead-workspace`（核心服务、业务编排与平台执行器、前端页面与静态资源、外围业务模块、打包与运维脚本）  
> **使用说明**：本报告每一项均分配了唯一编号（`P0-01` ~ `P0-20`、`P1-01` ~ `P1-19`、`P2-01` ~ `P2-04`）。另一个 Agent 修复完成后，请按本报告中的编号逐项出具解决报告（注明状态：`已修复` / `部分修复` / `暂不处理`、改动文件、以及验证结果）。  
> **测试基线**：全量 `tests/*.mjs` 共 136 项用例，非网络单元测试 125/125 通过（另 11 项 E2E 用例因沙箱限制本地 socket 未在沙箱内执行；注意 `package.json` 的 `npm test` 漏掉了 10 个测试文件，详见 `P1-18`）。

---

## 一、P0 严重问题（安全漏洞 / 核心业务 Bug / 崩溃与运维阻断）

### A. 业务执行与防风控核心 Bug

#### `[P0-01]` 抖音评论发送存在严重的「重复发送（Double/Triple Submit）」风险
- **位置**：`src/douyin-executor.mjs` L1076-L1168
- **问题说明**：
  1. L1088 点击发送按钮后仅等待 350ms（L1092）即检查 `!publishResponses.length`（L1093），未收到响应便补发 `Enter` 键。由于 `publishResponses` 在 `Network.responseReceived`（而非 `requestWillBeSent`）才写入，代理延迟 >350ms 会导致同条评论被连续提交两次。
  2. L1113-L1168 在 DOM 点击与 Enter 均已执行但 7.5 秒内未收到 `responseReceived` 时，会落入 `else` 分支直接发起一次全新的原始 `XMLHttpRequest POST /aweme/v1/web/comment/publish`，极易造成二连/三连发并触发风控。
- **修复建议**：监听 `Network.requestWillBeSent` 标记已发出请求；已发请求时绝不补发 `Enter` 或回退原始 XHR，改为进入未知结果核验流程。

#### `[P0-02]` 小红书 MCP 执行器对「提交后未渲染」错误自动重试，违反发送幂等性
- **位置**：`src/executor.mjs` L61-L63
- **问题说明**：自动重试正则中包含了 `回复提交后未在评论区渲染`。该错误发生在点击提交**之后**（如审核延迟或前端未刷新），自动重试会直接导致重复回复。
- **修复建议**：从自动重试正则中移除 `回复提交后未在评论区渲染`，仅保留提交前 UI 定位/点击失败的重试；提交后未渲染应走回读核验流程。

#### `[P0-03]` 小红书 Edge 发评监听未过滤 CORS `OPTIONS` 预检请求，可能误判发送成功
- **位置**：`src/xhs-executor.mjs` L860-L884, L1107-L1145
- **问题说明**：`offRecv` 条件 `postReqIds.has(params.requestId) || !postReqIds.size` 会在真实 `POST` 前捕获跨域 `OPTIONS` 预检响应（HTTP 200/204），使 `replyComment` 在真实 `POST` 完成前（甚至失败时）即返回 `{ok: true, cid: '', raw: {}}`。同时未监听 `Network.loadingFailed`，断网时会干等满 10 秒。
- **修复建议**：仅匹配 `requestWillBeSent` 中 `request.method === 'POST'` 记录的 `requestId`，移除 `!postReqIds.size` 兜底；同时监听 `Network.loadingFailed` 及时失败退出。

#### `[P0-04]` 抖音/小红书 Edge 发评拿到 `cid` 后跳过了延迟可见性复核与 TikHub 独立核验
- **位置**：`src/executor.mjs` L314-L334（抖音）、L360-L380（小红书 Edge）
- **问题说明**：拿到官方 `cid` 后直接写入 `status: '已核验成功'` 并 `return`，未设置 `visibilityAuditStartedAt` 与 `nextVisibilityAuditAt`，导致平台秒吞或仅自己可见的评论被永久误判为成功，完全绕过 `automation.mjs` 的延迟复核与 `independentRead`。
- **修复建议**：写入成功记录时同步初始化 `visibilityAuditStartedAt` 与 `nextVisibilityAuditAt`，纳入统一的延迟可见性复核流程。

#### `[P0-05]` `executor.mjs` 透传 `searchFeeds` 时丢弃 `maxNotes` 和 `page`，导致小红书翻页补采失效
- **位置**：`src/executor.mjs` L162-L166；`src/collector.mjs` L95-L96；`src/campaigns.mjs` L122
- **问题说明**：`executor.mjs` 仅解构并透传 `{keyword, sort, timeFilter, noteType}`，丢弃了 `maxNotes` 和 `page`，导致 `campaigns.mjs` 触发 `/api/collect-extend` 翻页补采（`page=2..6`）时每次都只抓取首页前 25 篇重复笔记。
- **修复建议**：完整透传 `{keyword, sort, timeFilter, noteType, maxNotes, page}`。

#### `[P0-06]` 抖音 `XMLHttpRequest.prototype` Hook 永久污染页面导致人工验证串台
- **位置**：`src/douyin-executor.mjs` L932-L957
- **问题说明**：`replyComment` 覆写 `XMLHttpRequest.prototype.open/send` 并设置 `window.__dyTargetReplyId` / `window.__dyTargetAwemeId`，但结束后（含 `finally`）从未清除。运营按 L1172 提示手动发评完成二次验证时，会被 Hook 劫持到旧视频/旧评论下；且二级回复未点击目标评论的“回复”按钮，完全依赖篡改已签名请求体，易触发风控。
- **修复建议**：在 `finally` 中清除 `window.__dyTargetReplyId` / `window.__dyTargetAwemeId`（或还原 Hook）；二级回复优先通过 DOM 定位并点击目标评论的回复按钮。

#### `[P0-07]` Edge 执行器分支跳过了发前实时防重与团队防撞车检查
- **位置**：`src/executor.mjs` L304-L305（抖音）、L349（小红书 Edge），对比 L382（旧 MCP 分支）
- **问题说明**：硬编码 `beforeIds: []` 且发前不拉取实时评论列表，绕过了“本账号已发相同正文”和“团队其他账号已在目标评论下回复”的防撞车拦截，也削弱了 `verify()` 的 `beforeIds` 排重保护。
- **修复建议**：在 Edge 发评前复用实时读评防重校验并记录真实 `beforeIds`。

#### `[P0-08]` 沙箱浏览器复用时绕过家宽代理探活，且小红书取消代理后不重启浏览器
- **位置**：`src/douyin-executor.mjs` L254-L285；`src/xhs-executor.mjs` L245-L276
- **问题说明**：
  1. `probeAccountProxy(spec.account)` 仅在新启动浏览器时执行；复用存活浏览器时不检测代理是否已断连。
  2. `src/xhs-executor.mjs` L255 判断 `!spec.account?.proxyUrl` 为真时直接复用旧端口，导致账号从“有代理”改为“取消代理”后仍复用绑定旧代理的浏览器进程。
- **修复建议**：复用存活浏览器前同样校验 `savedMeta.proxyKey === expectedProxyKey`（取消代理时 `expectedProxyKey` 应为 `'direct'`，与旧代理不匹配则重启），并在配置代理时先执行探活（可加短时缓存）。

---

### B. 安全漏洞（RCE / SSRF / XSS / CSRF / 越权）

#### `[P0-09]` 局域网 UDP 发现协议无鉴权 + 自动热切换上报与更新地址 → 凭据窃取与局域网 RCE 链
- **位置**：`src/lan-discovery.mjs` L62-L72, L89-L107；`src/server.mjs` L122-L132, L267-L297, L367-L397；`src/lan-updater.mjs` L119-L145
- **问题说明**：主控机明文 UDP 广播 `hubId`；同局域网伪造该 `hubId` 的 `hub-beacon` 即可让分机自动改写 `reporting-config.url` 和 `logUrl` 并立刻发送 `Authorization: Bearer <token>`，随后分机明文 HTTP 拉取无数字签名/HMAC 校验的 OTA 代码文件并执行 `remote-commands`，形成完整局域网 RCE 链。
- **修复建议**：禁止仅凭未鉴权 UDP 广播自动覆盖已配对的 `hub` 地址（需基于预共享密钥 HMAC 验签或人工确认）；OTA 清单与文件强制使用 HMAC-SHA256 或 Ed25519 验签。

#### `[P0-10]` `lan-updater.mjs` Windows 跨盘符路径遍历写盘 & 覆盖失败无回滚
- **位置**：`src/lan-updater.mjs` L43-L49, L147-L165
- **问题说明**：`isAllowedUpdatePath` 未禁止冒号 `:`，类似 `C:evil.mjs` 可绕过检查，且 `applyRemoteUpdate`（L148）写盘前缺少 `dest.startsWith(path.resolve(root) + path.sep)` 校验；L160-L161 先 `unlinkSync(dest)` 再 `renameSync(tmp, dest)`，中途抛错会导致原文件永久丢失且无回滚。
- **修复建议**：`isAllowedUpdatePath` 禁止 `:` 及非法字符；写盘前强制校验解析后路径位于 `root` 内；更新前备份旧文件，任一文件失败则回滚全部已替换文件。

#### `[P0-11]` 局域网代理中转服务绑定 `0.0.0.0` 且无任何认证（开放代理 + SSRF 穿透本机）
- **位置**：`src/account-sandbox.mjs` L157, L399-L452；`src/hub.mjs` L44-L66, L370-L385
- **问题说明**：
  1. `startProxyRelayServer` 与 `applyProxyRelay` 监听 `0.0.0.0` 且无 `Proxy-Authorization` 认证，局域网任意设备可盗用上游付费家宽代理，还可通过 `CONNECT 127.0.0.1:8770/8780/18060` 穿透访问本机回环管理接口。
  2. `account-sandbox.mjs` L157 硬编码 `rejectUnauthorized: false` 关闭了 Trojan TLS 证书校验。
- **修复建议**：默认仅监听 `127.0.0.1`；若需局域网共享必须启用 `Proxy-Authorization` 认证并禁止代理目标指向回环/私网地址；校检目标端口为 `1~65535` 整数（兼容 IPv6）；TLS 默认校验证书（仅在显式配置时允许跳过）。

#### `[P0-12]` `hub.mjs` 单一共享 `_deployment` 密钥导致分机可横向冒充任意设备；本机管理接口缺 CSRF 防护
- **位置**：`src/hub.mjs` L179-L183, L249, L274-L292, L305-L360, L370-L395
- **问题说明**：
  1. `/api/pair` 给所有分机下发同一 `_deployment` 密钥，任意分机篡改 `deviceId` 即可窃取/伪造其他分机远程指令（L289 `UPDATE remote_commands` 甚至未校验 `AND deviceId=?`）、覆盖同步数据或释放他人客户锁。
  2. `hub.mjs` 未调用 `http-guard.mjs`，本机访问恶意网页可通过 `no-cors` POST 篡改 `/api/shared-config` 或 `/api/proxy-relays/save`。
- **修复建议**：为每台设备签发独立 per-device token 并与 `deviceId` 强绑定；`remote_commands` 更新加 `AND deviceId=?`；所有 `hub.mjs` 管理写接口接入 `http-guard.mjs` 校验 `Origin`/`Sec-Fetch-Site`/`Content-Type: application/json`。

#### `[P0-13]` `server.mjs` 在 `LEAD_LAN=1` 局域网模式下无身份认证，暴露全部高危管理接口
- **位置**：`src/server.mjs` L717-L721；`src/http-guard.mjs` L4-L12；`src/supervisor.mjs` L100-L103
- **问题说明**：`LEAD_LAN=1` 时绑定 `0.0.0.0:8770`，仅校验可伪造的 `Host` 头，局域网任意主机可直接调用 `/api/hub/remote-command`、`/api/hub/push-update`、`/api/admin/config` 等高危接口；且 `supervisor.mjs` 在非 LAN 模式也会把所有网卡 IP 注入 `LEAD_ALLOWED_HOSTS`。
- **修复建议**：局域网模式强制启用管理员口令/Token 认证；仅在 `LEAD_LAN=1` 时填充 `LEAD_ALLOWED_HOSTS`。

#### `[P0-14]` `reporting.mjs` `isLocalOrLan` 校验失效，允许公网 IPv4 明文 HTTP 传输凭据与业务数据
- **位置**：`src/reporting.mjs` L47-L48
- **问题说明**：`isLocalOrLan` 对**任意合法 IPv4**（包括公网 IP）均返回 `true`，违背“公网必须 HTTPS”约束，导致 `Bearer <token>` 与客户数据可明文 HTTP 传输。
- **修复建议**：严格限定仅放行 `127.0.0.0/8`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`100.64.0.0/10`、`localhost` 及 `.local`。

#### `[P0-15]` 前端多处 Stored / DOM XSS 漏洞与密钥透传
- **位置**：
  - `public/app.js` L360, L706（热帖 `href="${esc(p.url)}"` 缺少 `https?://` 协议白名单，存在 `javascript:` 注入）
  - `public/app.js` L1377, L1633（二维码 `<img src="${img}">` 未转义且未校验 `/^data:image\/(png|jpeg|webp);base64,/`）
  - `public/app.js` L307, L323；`public/hub.html` L60；`public/hub-logs.html` L76（多处字段直接拼入 `innerHTML` 未转义）
  - `public/hub-logs.html` L64（将鉴权 `key` 明文放在 URL query 中传递）
- **修复建议**：所有外链统一走协议白名单函数；二维码 `src` 严格校验 Data URL 白名单并转义；补全所有 `innerHTML` 插值转义；`hub-logs.html` 改用 Header 传递鉴权密钥。

---

### C. 数据库稳定性、崩溃 DoS 与运维/打包阻断

#### `[P0-16]` `hub.mjs` 截断超长 JSON 后入库，读取侧直接 `JSON.parse` 导致接口永久崩溃（DoS）
- **位置**：`src/hub.mjs` L168, L189-L195, L209, L321, L324；`src/hub-bridge.mjs` L179, L250-L253, L417
- **问题说明**：写入日志/心跳/诊断包时直接 `JSON.stringify(...).slice(0, N)`，超长即写入非法半截 JSON；读取侧全部直接 `JSON.parse` 无 `try/catch`，单条超长记录即导致 `/api/logs`、`/api/devices`、`/api/diagnostics`、`/api/state` 全部崩溃，若 `devices` 表存在脏数据还会导致 `hub.mjs` 启动无限崩溃。
- **修复建议**：超长内容先包装为合法 JSON 对象（如 `{truncated: true, preview: ...}`）再入库；所有读取侧 `JSON.parse` 统一用 `safeJsonParse` 兜底。

#### `[P0-17]` `leads.db` 未开启 WAL 与 `busy_timeout`，`hub.mjs` 客户锁操作无事务保护
- **位置**：`src/server.mjs` L60-L61；`src/supervisor.mjs` L69-L71；`src/hub.mjs` L334-L358
- **问题说明**：`leads.db` 未开启 `PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;`，与 `supervisor.mjs` 每小时 `VACUUM INTO` 并发极易触发 `SQLITE_BUSY`；`hub.mjs` 的 `reserve-customer`/`begin-contact` 检查与写入及 `devices` 更新均未包在 `BEGIN IMMEDIATE` 事务内，跨进程共写 `hub.db` 存在竞态与半写入风险。
- **修复建议**：`server.mjs` 与 `supervisor.mjs` 统一开启 WAL 与 `busy_timeout=5000`；`hub.mjs` 客户锁与同步写入包裹在 `BEGIN IMMEDIATE ... COMMIT` 事务中。

#### `[P0-18]` `server.mjs` 存在严重 N+1 全表扫描（OOM / 事件循环卡死风险）
- **位置**：`src/server.mjs` L608, L610, L688
- **问题说明**：`POST /api/ai`（L688）在 `all('event').filter(...)` 内部反复调用 `all('lead')`；`POST /api/leads`（L610）批量导入循环内反复调用 `all('lead').some(...)`；`GET /api/state`（L608）单次轮询重复多次全表读取并无分页序列化。
- **修复建议**：`POST /api/ai` 与 `POST /api/leads` 改为先建 `Map`/`Set` 索引（O(N+M)）；`GET /api/state` 减少重复读库并规划分页/按需拉取。

#### `[P0-19]` 打包、启动与网络修复脚本存在 4 处确定性故障
- **位置**：
  1. `scripts/pack-release.ps1` L68-L70, L129-L131；`src/runtime-check.mjs` L4-L12；`scripts/upgrade.ps1` L25-L29：默认模式仅打包 1 个 `node.exe` 且未用 `@(...)` 包裹，`ConvertTo-Json` 输出为对象而非数组，且缺旧 MCP 清单项，导致所有便携包启动与升级必然校验失败。
  2. `scripts/修复网络.cmd` L3, L8, L12：`cd /d "%~dp0"` 停在 `scripts\` 目录，引用 `./network-doctor.mjs` 与 `scripts\runtime\node\node.exe` 必然报 `ERR_MODULE_NOT_FOUND`。
  3. `scripts/build-release.ps1` L12, L28-L32：硬编码 `public/` 列表漏掉 5 个文件（`executor-ui.js`、`layout.js`、`logo.jpg`、`miku-hero.png`、`miku-silhouette.png`），且打包后未删除含明文密钥的暂存目录 `$stage`。
  4. `start.cmd` L12-L13；`scripts/start-visible.cmd` L1-L3：启动前无条件强杀 8770/8780 的所有 `node` 进程（误杀总控台 `hub.mjs`、留下孤儿 `xiaohongshu-mcp.exe`），与 `README.md` 行为矛盾。
- **修复建议**：`pack-release.ps1` 用 `@(...)` 强制数组并让 `runtime-check.mjs` 区分便携版与含旧 MCP 版清单；修正 `修复网络.cmd` 切换到 `%~dp0..` 并指向 `src/network-doctor.mjs`；`build-release.ps1` 自动复制整个 `public/` 并在 `finally` 清理 `$stage`；`start.cmd` 改为检测运行状态/优雅停止而非无差别强杀 8780。

#### `[P0-20]` `notifier.mjs` Webhook 失败后无限重试并持续桌面弹窗轰炸
- **位置**：`src/notifier.mjs` L109-L135
- **问题说明**：虽然记录了 `notification-retry:<id>` 并在 `>= 3` 时标为失败，但循环开头只检查了 `notification-sent:<id>`，从未跳过已达上限的失败项，导致 Webhook 失效后每轮 `tick()` 无限重发并反复弹窗蜂鸣。
- **修复建议**：循环开头检查 `notification-retry:<id>`，若 `attempts >= 3` 或 `status === '失败'` 则跳过，并增加重试退避间隔。

---

## 二、P1 中等问题（稳定性 / 业务逻辑缺陷 / 交互与工程问题）

#### `[P1-01]` `hub.mjs` `?key=` 鉴权路由失效 & `server.mjs` 未解析 pathname
- **位置**：`src/hub.mjs` L182, L326, L361；`src/server.mjs` L717
- **说明**：`req.url === '/api/dashboard'` 精确匹配导致携带 `?key=...` 直接 404；`server.mjs` 路由/静态资源带任意 query（如 `/?v=1`）亦返回 404。应统一使用 `url.pathname`。

#### `[P1-02]` `server.mjs` / `hub.mjs` 请求体 UTF-8 多字节截断 Bug 与 O(N²) 字节长度计算
- **位置**：`src/server.mjs` L717；`src/hub.mjs` L183, L327
- **说明**：`raw += chunk` 会在 TCP 分包切断中文时损坏 UTF-8 编码；`hub.mjs` 每次分块重算全量 `Buffer.byteLength(raw)`。应改为 `Buffer` 数组累加字节数，最后 `Buffer.concat(chunks).toString('utf8')`。

#### `[P1-03]` `hub-bridge.mjs` 远程指令超时后仍为 `pending`，导致分机上线后延迟执行僵尸指令
- **位置**：`src/hub-bridge.mjs` L512-L533
- **说明**：28 秒轮询超时抛错后未将记录置为 `timeout`，数小时后分机上线仍会拉取执行。应在超时分支更新数据库状态，且拉取接口过滤过期指令。

#### `[P1-04]` `supervisor.mjs` 子进程无限重启无熔断、关闭留孤儿进程、`EPERM` 误判
- **位置**：`src/supervisor.mjs` L26, L51-L63, L110-L120, L138-L141, L158-L161
- **说明**：异常退出固定间隔无限重启；`stop()` 未等子进程退出且未清理匿名 timer、`bundled?.stop()` 未 `.catch()`；`process.kill(pid, 0)` 把 `EPERM` 当成进程已死。

#### `[P1-05]` `log-shipper.mjs` UTF-8 偏移错位、无总超时与响应上限、轮转 TOCTOU
- **位置**：`src/log-shipper.mjs` L49-L64, L91-L127, L182-L221
- **说明**：`readChunk` 先转字符串再算字节偏移，64KB 截断多字节字符会错位；`directSocketPost` 缺响应体上限、总超时和 `res.on('error')`。应在原始 `Buffer` 上用 `lastIndexOf(0x0a)` 切分行与算偏移。

#### `[P1-06]` 脱敏模块遗漏多种敏感字段与代理协议，诊断包泄露代理环境变量
- **位置**：`src/report-redaction.mjs` L1-L8；`src/diagnostics.mjs` L4；`.gitignore` L1-L15
- **说明**：`report-redaction.mjs` 未脱敏 `token`/`password`/`secret`/`proxyUrl`/`webhookUrl`、`socks5://`/`trojan://` 凭据、企业微信 `key` 参数，且缺 `WeakSet` 防循环引用；`diagnostics.mjs` 直接导出未脱敏的 `s.network` 代理环境变量；`deployment/role.json` 未加入 `.gitignore`。

#### `[P1-07]` SSRF 校验缺失、内存泄漏与缺少优雅退出
- **位置**：`src/server.mjs` L104-L106, L398-L406, L528-L542, L677, L718-L725；`src/hub.mjs` L211-L223, L399-L401；`src/lan-discovery.mjs` L45-L46, L84-L88, L160-L167；`src/sync-protocol.mjs` L2, L4
- **说明**：`/api/lan/pair` 未校验端口范围与链路本地地址（`169.254.x.x`）；`POST /api/event` 未判空 `get(t.leadId)`；`pairFailures` / `discoveredHubs` / `discoveredPeers` Map 无容量上限；`lan-discovery` 错误时漏清 `beaconTimer`；`server.mjs` 与 `hub.mjs` 缺少 `SIGINT`/`SIGTERM` 优雅关闭资源；`sync-protocol.mjs` 缺空值校验。

#### `[P1-08]` CDP 连接泄漏、多沙箱 `browserProc` 覆盖与 `checkLogin` 漏传 `effAccount`
- **位置**：`src/douyin-executor.mjs` L43-L91, L199, L314-L331, L630-L644；`src/xhs-executor.mjs` L44-L92, L190, L307-L324, L472-L486
- **说明**：`CDPClient.connect` 超时未 `ws.close()`，`send()` 缺 `try/catch` 致 timer 泄漏；单变量 `browserProc` 在多槽位下覆盖旧句柄导致僵尸进程；`checkLogin` 自动重启分支误传原始 `account` 而非 `effAccount`。

#### `[P1-09]` 抖音/小红书采集与回读存在多处静默失真
- **位置**：`src/douyin-executor.mjs` L752-L756, L1219-L1235；`src/xhs-executor.mjs` L617-L703, L805-L849
- **说明**：抖音 `readThread` 无超时与风控头检查，风控空响应被误判为评论不可见；抖音搜索 DOM 兜底跳过相关性过滤；小红书 `searchFeeds` 忽略 `timeFilter`/`noteType`；小红书 `readThread` 存在锁空窗、子评论硬编码只拉 15 条且吞掉异常。

#### `[P1-10]` 多账号路由、熔断、调度与队列存在 6 处状态/竞态缺陷
- **位置**：
  - `src/campaigns.mjs` L46-L57, L97-L108 vs `src/workflow.mjs` L51-L77（单帖限额仅看首选账号，与实际多账号负载均衡不一致，导致误报与提前补采）
  - `src/workflow.mjs` L90-L103（验证熔断按平台而非账号维度，导致同平台多账号连坐与误解锁）
  - `src/schedules.mjs` L7, L10（全局互斥阻塞跨平台定时任务；未校验 `b.plan` 存在性）
  - `src/analysis-queue.mjs` L10, L22, L48（先写 `autoReviewAt` 再 `enqueue`，入队失败会永久漏审；`setImmediate(drain)` 无 `.catch()`）
  - `src/collector.mjs` L72-L83, L144（`paceDelay` 读上一次 `replay` 错位；`save()` 全量覆盖风险）
  - `src/executor.mjs` L46, L273；`src/douyin-executor.mjs` L495-L496；`src/xhs-executor.mjs` L452-L466（`/api/executor/edit` 跳过风格校验；重启恢复 `coordinating` 未置 `releasePending: true`；自动初始化 `workflow-config` 覆盖丢失 `maxCommentsPerFeed`）

#### `[P1-11]` 话术与意向校验规则存在红线漏洞与文档脱节
- **位置**：`src/comment-style.mjs` L5, L156-L157, L237-L287；`src/contact-policy.mjs` L34, L56, L89
- **说明**：`comment-style.mjs` 未校验品牌全称“冲鸭教育”与固定报价；公证处红线可被标点绕过；引流词表漏掉 `看主页/点头像/v信`；问句结尾可被尾缀符号绕过；`experience` 参数未在函数体中使用。`contact-policy.mjs` 的代考/包过/买答案因含日/韩语词而被豁免；水词正则未去标点。

#### `[P1-12]` `matrix-seeding.mjs` 并发重发、崩溃卡死与红线绕过
- **位置**：`src/matrix-seeding.mjs` L5, L242-L244, L338-L413, L423-L429
- **说明**：`executeStep` 无并发锁且不拦截 `'执行中'` 状态；崩溃后无恢复机制且前置失败导致计划永久卡在 `'进行中'`；非法 `scheduledAt` 抛未捕获 `RangeError`；红线正则未去空格/标点。

#### `[P1-13]` `account-sandbox.mjs` 与 `network-doctor.mjs` 资源泄漏与边界崩溃
- **位置**：`src/account-sandbox.mjs` L147-L158, L255, L425-L452, L479-L529；`src/network-doctor.mjs` L277-L297, L306-L309
- **说明**：Trojan 超时未 `sock.destroy()`、WS 握手 `buf` 无上限、`CONNECT` 端口未校验、本地桥接缓存键漏掉 Trojan 参数；`repairNetwork` 缺 `root` 参数时直接抛 `TypeError`，且 DoH 修复漏掉 `xhs-profile` 与多账号沙箱目录。

#### `[P1-14]` 前端 `api()` 非 JSON 崩溃、空指针与状态刷新竞态
- **位置**：`public/app.js` L59-L64, L82-L95, L1169-L1173, L1545, L1560-L1575, L1689-L1690；`public/hub.html` L61；`public/hub-logs.html` L105-L107
- **说明**：`api()` 直接 `await r.json()` 未兜底非 JSON 响应；`refresh()` 复用写操作前的在途轮询 Promise 导致刚提交的修改被旧数据覆盖；多处 `.find()` 未判空；`data-ai` 异常时按钮文案卡死在 `处理中…`；`hub.html`/`hub-logs.html` 轮询缺并发控制。

#### `[P1-15]` 前端全量重绘与轮询逻辑缺陷
- **位置**：`public/app.js` L186, L222, L245, L262, L384, L1031, L1066-L1091, L1727-L1734；`public/hub-logs.html` L81, L86
- **说明**：表单 `dataset.dirty='true'` 永不清除导致后台轮询被永久阻塞；`watchCustomerAnalysis` 切标签页后永久停止；全量 `innerHTML` 重绘会清空等待扫码的二维码、重置滚动条并折叠 `hub-logs.html` 的 `<details>`；`sessionStorage` 导航记忆写入未读取；`customerAnalysisLabel` 存在双重转义；互动收件箱搜索区分大小写。

#### `[P1-16]` `motion.js` 高频布局抖动与轻量模式切换 Bug
- **位置**：`public/motion.js` L94-L102, L138-L220, L244-L354
- **说明**：`pointermove` 中 `MagicBento` 交替读写触发 Layout Thrashing，侧边栏外每帧重复执行 `resetDock()`；初始轻量模式切回全息模式后 Canvas 永不初始化，反之 120ms `setInterval` 永不释放；直接操作 `#toast` 与 `app.js` 冲突。

#### `[P1-17]` 备份恢复、升级脚本与文档路径不一致
- **位置**：`src/admin-db.mjs` L7-L13；`scripts/stop.ps1` L12；`scripts/restore.cmd` L1-L6；`scripts/upgrade.ps1` L31；`README.md` L3, L12, L56-L60；`启动小红书浏览器.cmd` L10-L11
- **说明**：`stop.ps1` 强杀残留 `-wal`/`-shm` 会导致 `admin-db.mjs restore` 拒绝对数据库恢复；`restore.cmd` 缺空参校验；`upgrade.ps1` 硬编码 `runtime\node\node.exe` 导致源码环境无法升级；`README.md` 所列维护脚本路径全部少了 `scripts\` 前缀；`启动小红书浏览器.cmd` L10-L11 重复检测同一 Chrome 路径。

#### `[P1-18]` `package.json` 的 `npm test` 漏跑 10 个测试文件（占 30%）
- **位置**：`package.json` L7
- **说明**：仅列举 23 个测试文件，遗漏 `acceptance-fixes.test.mjs`、`account-sandbox.test.mjs`、`collector-queue.test.mjs`、`comment-style.test.mjs`、`fullstack-api-e2e.test.mjs`、`lan-pairing.test.mjs`、`lan-updater.test.mjs`、`matrix-seeding.test.mjs`、`shared-hot-posts.test.mjs`、`xhs-executor.test.mjs`。建议改为 `node --test tests/*.mjs`。

#### `[P1-19]` 外围工具边界缺陷（`admin-setup.mjs` / `admin-config.mjs` / `bundled-executor.mjs`）
- **位置**：`src/admin-setup.mjs` L6, L19；`src/admin-config.mjs` L5-L7；`src/bundled-executor.mjs` L126-L129, L141
- **说明**：`admin-setup.mjs` 丢弃服务端 `data.error` 且非 JSON 响应误报为配置格式错误；`admin-config.mjs` 缺字段白名单且备份无限累积明文密钥；`bundled-executor.mjs` 缺重启退避与 `abort` 监听器清理。

---

## 三、P2 架构、性能与工程化优化建议

#### `[P2-01]` 抽取共享 CDP 浏览器基础层并合并 Edge 发送编排管道
- **位置**：`src/douyin-executor.mjs`（69KB）、`src/xhs-executor.mjs`（54KB）、`src/executor.mjs` L286-L381
- **建议**：抽离 `src/cdp-browser.mjs` 统一管理浏览器探测、端口分配、`CDPClient`、窗口可见性与槽位生命周期（改用 `account-sandbox.mjs` 的 `SANDBOX_SLOTS` 而非硬编码）；合并 `executor.mjs` 中双平台 Edge 发送逻辑，避免行为漂移与双倍漏改；将 300+ 行的 `replyComment` 拆分为职责清晰的子函数。

#### `[P2-02]` 高频接口性能优化与 SQLite 索引补齐
- **位置**：`src/hub-bridge.mjs` L359-L398；`src/hub.mjs` L108-L167；`src/workflow.mjs` L142-L146；`src/feedback.mjs` L18；`src/hot-posts.mjs` L231；`src/whitelist.mjs` L108；`src/reporting.mjs` L10；`public/campaign-view.js` L23；`public/insights.js` L1
- **建议**：
  1. `hub-bridge.mjs` 缓存 `buildCodeManifest()` 结果，避免每次 `/api/state` 轮询同步哈希全量源码，并不再随 `/api/state` 明文下发 `_deployment` 密钥。
  2. `hub.mjs` 为 `logs(receivedAt)`、`customer_owners(deviceId, updatedAt)`、`remote_commands(deviceId, status, createdAt)` 建索引；`buildTeamRoster` 避免全表重复 `JSON.parse` 20MB 级 `devices.body`。
  3. 消除 `workflow`/`feedback`/`hot-posts`/`whitelist`/`reporting` 中的 O(N×M) 嵌套扫描，复用单个 `Intl.DateTimeFormat` 实例。

#### `[P2-03]` 前端资源压缩、缓存策略与代码瘦身
- **位置**：`public/miku-hero.png`（2.03MB）、`public/miku-silhouette.png`（1.09MB）、`public/logo.jpg`（127KB）、`public/app.js`（168KB）、`public/style.css`（117KB，226 处 `!important`）、`public/layout.js`、`public/executor-ui.js`、`public/motion.js` L356、`src/server.mjs` L717
- **建议**：将三张图片压缩/转为 WebP 及低分辨率蒙版（总计可从 3.2MB+ 降至 ~170KB），为静态资源增加 ETag/`Cache-Control`；删除未引用的死代码 `layout.js` 与 `executor-ui.js`；清理 `style.css` 中多代叠加覆盖的废弃样式；按模块逐步拆分 `app.js` 并消除 `globalThis.motion` 全局污染。

#### `[P2-04]` 可观测性与规范化收口
- **位置**：`src/server.mjs` L215, L220, L251, L401, L404, L432, L434；`src/http-guard.mjs` L8；`src/hub-bridge.mjs` L36-L38；`src/douyin-executor.mjs` L116-L119
- **建议**：将 `server.mjs` 中静默吞错的 `.catch(() => {})` 统一改为限频 `logger.warn`；`http-guard.mjs` 兼容 IPv6 回环 `::1`；`hub-bridge.mjs` 优先读取 `process.env.DATA_DIR`；`isDouyinVideoRelevant` 关键词配置化；`启动总控台.cmd` 补充 Node 24 校验并脱敏终端回显的 token。

---

## 四、修复进度追踪表（供后续 Agent 填写解决报告）

| 阶段 | 编号范围 | 重点目标 | 状态 |
| :--- | :--- | :--- | :--- |
| **第 1 阶段（止血）** | `P0-01` ~ `P0-08` | 消除重复发评、风控串台、误判成功、补采失效与代理绕过 | 已完成（详见 `AUDIT-RESOLUTION-2026-11-26.md`） |
| **第 2 阶段（安全与稳定）** | `P0-09` ~ `P0-18`, `P0-20` | 堵住局域网 RCE/开放代理/XSS/CSRF、JSON 崩溃、SQLite 锁与 N+1 | 已完成（详见 `AUDIT-RESOLUTION-2026-11-26.md`） |
| **第 3 阶段（交付与测试）** | `P0-19`, `P1-17`, `P1-18` | 修复打包/升级/网络修复脚本，补齐 10 个漏跑测试 | 已完成（详见 `AUDIT-RESOLUTION-2026-11-26.md`） |
| **第 4 阶段（深化与重构）** | `P1-01` ~ `P1-16`, `P1-19`, `P2-01` ~ `P2-04` | 清理中等问题、抽取共享 CDP 层、前端瘦身与性能优化 | 已完成（详见 `AUDIT-RESOLUTION-2026-11-26.md`） |
