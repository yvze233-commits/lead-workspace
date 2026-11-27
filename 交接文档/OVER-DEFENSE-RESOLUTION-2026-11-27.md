# 反过度防御 & 自动化影响专项整改解决报告（2026-11-27）

> **对应审查报告**：`交接文档/OVER-DEFENSE-AUDIT-2026-11-27.md`（`OD-01` ~ `OD-18`）  
> **整改状态**：全部 18 项已完成修复并经全量自动化测试验证通过  
> **验证命令**：`node --test tests/*.test.mjs` → **194/194 全部通过，0 失败**

---

## 一、整改总览表

| 编号 | 级别 | 核心改动文件 | 整改摘要 | 状态 |
| :--- | :--- | :--- | :--- | :--- |
| **OD-01** | 阻断级 | `src/douyin-executor.mjs` | 抖音二级回复改为可控混合策略（优先 DOM，未命中回退单次/限 `awemeId`/`finally` 必还原的 `reply_id` 注入）；支持 DOM+CDP 多次重试点击；提交前正文校验改为去空白后包含核心子串 | 已完成 |
| **OD-02** | 阻断级 | `src/comment-submission.mjs`、`src/douyin-executor.mjs`、`src/xhs-executor.mjs`、`tests/edge-executors.test.mjs` | 收窄抖音发送按钮匹配，点击后 600ms 未见请求自动补发 `Enter`；小红书物理点击后 600ms 未见请求补发 DOM `btn.click()`；确认 `!requestSent` 且无响应时标记 `definitelyUnsent: true` 不锁「结果未知」；`status===200` 读包失败保留 200 交由核验 | 已完成 |
| **OD-03** | 阻断级 | `src/account-sandbox.mjs`、`src/cdp-browser.mjs`、`tests/edge-executors.test.mjs` | 复用已存活浏览器时不再阻塞调用公网 `ip-api.com`；新启动浏览器改用轻量 TCP 探活 `probeProxyTcp`；所有代理（含回环）统一启用 10 分钟探活缓存 | 已完成 |
| **OD-04** | 阻断级 | `src/account-sandbox.mjs`、`src/cdp-browser.mjs` | `proxyKey` 改为保存上游代理规范化指纹 `proxyFingerprint` 并为每槽位优先绑定确定性桥接端口，避免重启误杀持久化浏览器；`cdp-browser.mjs` 改为按 `slot` 维度并发锁 `slotBusy`；全槽位支持 `fixedPort` 探测与 `currentPort` 状态反映 | 已完成 |
| **OD-05** | 高危 | `src/xhs-executor.mjs`、`src/executor.mjs`、`src/automation.mjs` | 小红书 `prepareReplyPage` 检测当前页已在目标笔记且 DOM 就绪时直接复用，消除 10 秒连刷两次加载；楼中楼防撞车精准校验 `target_comment_id` 避免同楼误拦；延迟可见性复核支持配置关闭且在有待发任务时让路不抢锁 | 已完成 |
| **OD-06** | 阻断级 | `src/lan-discovery.mjs`、`src/server.mjs`、`public/app.js` | 恢复 `onHubFound` 回调，已配对分机收到同 `hubId` 新地址信标后向 `/api/pair/key` 发起带 nonce 的 Ed25519 验签，验签通过自动热切换 `url`/`logUrl` 并立即 `flush`；前端恢复自动预填局域网 IP/端口并将指纹改为选填 | 已完成 |
| **OD-07** | 阻断级 | `src/hub.mjs`、`src/server.mjs`、`src/reporting.mjs`、`src/hub-bridge.mjs` | 主控过渡期默认允许旧 `_deployment` 访问上报与 OTA 接口（仍拒 `/api/remote-commands`），`/api/update/manifest` 兼容旧版无 nonce 请求；缺 `hubPublicKey` 的受管/旧分机自动执行 TOFU 公钥钉扎恢复 OTA 与远程指令；新增 `issueClientConfig` 与 `/api/hub/issue-client-config` 签发独立 `client.json` | 已完成 |
| **OD-08** | 高危 | `src/hub.mjs`、`src/account-sandbox.mjs` | 局域网代理中转默认支持无密码局域网私网来源 IP 白名单放行（仍可通过 `HUB_PROXY_RELAY_TOKEN` 强制认证）；静态 CDN 直连在 TUN Fake-IP (`198.18.x.x`) 下按已校验公网域名直连不回退烧家宽流量；Edge 启动参数将 `<-loopback>` 改为 `localhost;127.0.0.1;::1` | 已完成 |
| **OD-09** | 高危 | `src/reporting-url.mjs`、`src/reporting.mjs`、`src/lan-updater.mjs`、`src/http-guard.mjs`、`src/server.mjs`、`src/supervisor.mjs` | `validatedReportingUrl` 增加 `LEAD_ALLOW_INSECURE_HTTP=1` 与 `allowInsecureHttp` 逃生口；`LEAD_LAN=1` 缺 `LEAD_ADMIN_TOKEN` 时自动生成并持久化至 `data/lan-admin-token.txt` 而非崩溃；Basic Auth 忽略用户名仅校验密码匹配 `token` | 已完成 |
| **OD-10** | 高危 | `src/lan-updater.mjs`、`src/supervisor.mjs`、`tests/lan-updater.test.mjs` | 恢复 Windows `EPERM`/`EACCES`/`EBUSY` 重试 + `attrib -R` + `chmodSync(0o666)` + `copyFileSync` 兜底；`buildCodeManifest` 异常捕获下沉到单文件级并记日志；`supervisor.mjs` 对退出码 98 退避重试 5 次再退出；`lan-updater.test.mjs` 对非管理员 `EPERM` 降级兼容 | 已完成 |
| **OD-11** | 高危 | `src/contact-policy.mjs` | `cheatingDemand` 收敛为 `/代考\|替考\|买答案\|卖答案\|枪手/`，移除 `包过\|保过`；保留句界不跨标点误拼短词（仍防 `代、考` 混淆）；避雷/机构语境下放行 `蹲一个` | 已完成 |
| **OD-12** | 高危 | `src/executor.mjs`、`src/comment-style.mjs`、`tests/executor.test.mjs` | `/api/executor/edit` 标记 `manuallyEdited: true` 并仅校验 `automatic: false` 合规红线，不拦问句/字数/亲历版本；移除 `serviceTone` 中正常避坑词（`别光`/`你得`/`先确定`/`报名前问清`） | 已完成 |
| **OD-13** | 高危 | `src/comment-style.mjs` | `promotion`/`contactDiversion` 按分句边界校验（不跨逗号拼出 `看主页`），放行避坑警示前缀；放宽 `pastCost` 与避坑语境报价豁免，放行正常学员回顾与吐槽口语 | 已完成 |
| **OD-14** | 高危 | `src/account-routing.mjs`、`src/workflow.mjs` | 先过滤健康账号与未达单帖限额账号，再按 `专号 → 通用号 → 剩余健康号` 降级；`workflow.mjs` 在平台存在就绪账号但全处冷却期时仅跳过等待，不再误写「等待配置」告警 | 已完成 |
| **OD-15** | 高危 | `src/matrix-seeding.mjs`、`tests/phase4a.test.mjs` | `reconcilePlan` 仅在整条计划或前置明确 `已取消` 时级联取消，前置偶发失败或暂缺 `cid` 时保留后续步骤为 `待执行` 支持重跑恢复；`加v` 改为 `加v(?![a-z])` 放行 `加 Vlog` | 已完成 |
| **OD-16** | 高危 | `src/report-redaction.mjs`、`src/admin-config.mjs`、`tests/phase4a.test.mjs` | URL 正则排除中文与中文标点，仅对含 `@` 凭证的无效 URL 脱敏；`proxyUrl`/`upstreamUrl` 改为保留协议+主机+端口仅脱敏账密；`admin-config.mjs` 备份保留 `baseUrl`/`model`/`business` 非密钥快照 | 已完成 |
| **OD-17** | 高危 | `public/app.js`、`tests/product-ui.test.mjs` | `#remote-qr-box` 渲染远程二维码时补齐 `freshBox.dataset.pendingQr = ''` 防止 8 秒轮询清空（登录确认或失败后自动清理）；`qrImageUrl` 支持 `.trim()`、去除 base64 空白换行并兼容 `jpg`/`gif` | 已完成 |
| **OD-18** | 中危 | `start.cmd`、`stop.cmd`、`启动总控台.cmd`、`scripts/stop.ps1`、`scripts/backup.cmd`、`scripts/restore.cmd`、`scripts/upgrade.cmd`、`scripts/upgrade.ps1`、`public/hub-auth.js`、`public/hub.html`、`public/hub-logs.html`、`src/notifier.mjs`、`tests/phase2-policy.test.mjs` | `stop.ps1` 恢复针对本目录的孤儿 Node 进程安全清理；`.cmd` 脚本异常退出保留 `pause`（支持 `LEAD_NON_INTERACTIVE=1` 跳过）；`启动总控台.cmd` 恢复打印看板与日志 URL；总控台改用 `sessionStorage` 缓存 token 并将登录框置顶；`upgrade.ps1` 改为原生 PowerShell 校验 `runtime-manifest.json`；`notifier.mjs` 退避放宽为 5 次（30s/60s/180s/600s）并在更换 `webhookUrl` 后重置近 24h 失败项 | 已完成 |

---

## 二、新增专项回归测试

- 新增测试文件：`tests/over-defense-fixes.test.mjs`，覆盖 `OD-04`、`OD-08`、`OD-09`、`OD-11`、`OD-12`、`OD-13`、`OD-14`、`OD-15`、`OD-16` 关键回归用例；
- 同步更新现有测试以匹配整改后的预期行为：`tests/edge-executors.test.mjs`、`tests/executor.test.mjs`、`tests/lan-updater.test.mjs`、`tests/phase2-policy.test.mjs`、`tests/phase4a.test.mjs`、`tests/product-ui.test.mjs`。

## 三、全量验证结果

```text
node --test tests/*.test.mjs
ℹ tests 194
ℹ suites 0
ℹ pass 194
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ duration_ms 6815.262
```
