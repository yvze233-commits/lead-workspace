# 反过度防御 & 自动化影响专项审查报告（2026-11-27）

> **审查对象**：`交接文档/AUDIT-RESOLUTION-2026-11-26.md` 对应的全部代码改动与新增模块（主工程师：`gpt-6.2-sol`）  
> **审查目标**：识别并清理为了“绝对安全 / 理论洁癖”而破坏无人值守自动化、误杀高意向线索、导致老部署升级断联或引入新回归 Bug 的过度防御机制。  
> **使用说明**：本报告共 **18 项**，分配唯一编号 **`OD-01` ~ `OD-18`**（Over-Defense）。负责整改的 Agent 完成后，请按本报告编号在 `交接文档/` 中输出对应的解决报告（注明状态、改动文件与验证结果）。

---

## 一、执行器与代理自动化阻断（`OD-01` ~ `OD-05`，阻断级）

### `[OD-01]` 抖音二级回复改为纯 DOM 属性定位，实战中几乎必然大面积失败
- **级别**：阻断级
- **位置**：`src/douyin-executor.mjs` L649-L650, L666-L670, L693-L728, L779, L867, L882-L884
- **当前过度防御逻辑**：
  1. 彻底移除了 XHR Hook，改为在 DOM 中硬查 `[data-comment-id]`、`[data-cid]`、`#comment-<cid>`、`#<cid>`；找不到即滚动并最终 20s 超时中止提交。
  2. 点击「回复」按钮后立即置 `replyActivated = true` 不再重试，且要求输入框在 `item` 子树内或 `el === document.activeElement`。
  3. 提交前强制要求 `(box.value ?? box.innerText ?? '').trim() === content.trim()` 全等。
- **对自动化的破坏**：
  - 抖音 Web 端 React 评论通常**不输出**上述 4 个属性，且无展开折叠子评论逻辑；后台最小化窗口下 DOM `click()` 常无法将全局共用评论框设为 `activeElement`；DraftJS 自动插入 `@昵称 ` 或多行换行会直接触发全等校验失败并中止提交。
- **调整建议**：
  1. 改为**可控混合策略**：优先 DOM 定位；若未命中或评论被折叠，允许回退到**单次请求级、限定当前 `awemeId`、发完 `finally` 立即撤销还原**的 `reply_id` 注入。
  2. 未进入回复态输入框时允许重试点击（CDP 坐标 + DOM click 双保险），不要靠 `replyActivated = true` 一次锁死。
  3. 提交前文本校验改为归一化后包含关键正文子串（如 `.includes(expected.slice(0, 12))`），放行 `@昵称` 前缀与换行差异。

---

### `[OD-02]` 未发出任何请求（`requestSent === false`）仍被打成「结果未知」锁死线索，且 Enter/DOM 兜底失效
- **级别**：阻断级
- **位置**：`src/comment-submission.mjs` L10-L32；`src/douyin-executor.mjs` L829-L832, L869-L889；`src/xhs-executor.mjs` L842-L845, L889-L900；`src/executor.mjs` L367-L370
- **当前过度防御逻辑**：
  1. `comment-submission.mjs` 超时返回 `未观察到提交请求`（`requestSent === false`），但双平台执行器未区分 `requestSent`，一概抛 `{uncertain: true}`，外层 `executor.mjs` 直接将任务永久锁在 `状态: 结果未知`。
  2. 抖音发送按钮选择器过宽（`div`/`span` 命中 `/submit|send|enter|right-ct/i`），点中外层容器仍返回 `'clicked'`，导致 `L886` 的 `Enter` 兜底永远不触发。
  3. 小红书发送按钮仅发物理坐标 `Input.dispatchMouseEvent`，在最小化/离屏窗口下无 DOM `btn.click()` 兜底。
  4. `comment-submission.mjs` 对 `endpoint` 严格全等，且 `status === 200` 但 `getResponseBody` 偶发失败时直接抹成异常。
- **调整建议**：
  1. 抖音点击按钮后短等（如 600ms），只要 `!post.requestSent` 即补发一次 `Enter`；小红书物理点击后 600ms 内 `!post.requestSent` 即补发一次 DOM `btn.click()`。
  2. 最终确认 `!post.requestSent` 且无任何响应时，标记为 `definitelyUnsent: true`（允许自动重试/释放占用），绝不打成「结果未知」。
  3. `status === 200` 但 `getResponseBody` 偶发失败时，保留 `status: 200` 交由核验流程确认。

---

### `[OD-03]` `probeAccountProxy` 阻塞复用且对本机代理跳过缓存，强依赖易限流的 `ip-api.com`
- **级别**：阻断级
- **位置**：`src/cdp-browser.mjs` L145-L149；`src/account-sandbox.mjs` L43, L584-L647
- **当前过度防御逻辑**：
  - `ensureBrowser` 甚至在复用已存活浏览器前也无条件 `await probeAccountProxy(spec.account)`；`strictProxy` 默认为 `true`；且 `isLoopbackProxy`（`127.0.0.1`/`localhost`）**直接跳过 60s 缓存**，每次操作都向免费限流（45 次/分）的 `ip-api.com:80` 发公网 HTTP 请求。
- **对自动化的破坏**：
  - 使用本机 Clash/Mihomo 或本机中转时，单次发评流程打 3~4 次 `ip-api.com`，极易触发 429 限流或超时；一旦 `ip-api.com` 波动，即使浏览器早已存活且平台连通，**全站采集与发评全部瘫痪**。
- **调整建议**：
  - 仅在**新启动浏览器**或超过较长周期（如 10~15 分钟）时探活，复用存活浏览器时不阻塞查公网 API；
  - 本机代理同样启用缓存；优先做本地 TCP 连通性探活（能连上代理端口即可），外部 IP 查询仅作为低频状态展示或配多备用源，不作为全站硬熔断开关。

---

### `[OD-04]` 随机桥接端口写入 `proxyKey` 导致每次重启强杀持久化浏览器 + 全局单锁废掉多槽位并发
- **级别**：阻断级
- **位置**：`src/cdp-browser.mjs` L105, L141-L162, L196-L198, L212-L219；`src/account-sandbox.mjs` L541-L548
- **当前过度防御逻辑**：
  1. `ensureLocalProxyBridge` 使用 `listenPort: 0` 随机端口并作为 `expectedProxyKey` 写入 `portFile`，程序每次重启/热更新换端口即触发 `closeBrowserPort` 强杀用户正在运行的浏览器。
  2. `cdp-browser.mjs` 使用平台级单锁 `let busy = false`，把 `default` / `slot-1` / `slot-2` / `slot-3` 独立物理沙箱强行串行化。
  3. 非 default 或带代理槽位在 `portFile` 缺失时跳过 `isPortAlive(fixedPort)` 检测，撞 Edge 同 `user-data-dir` 单实例锁空等 30s 超时；且 `currentPort()` 对这些槽位恒返回 `0`。
- **调整建议**：
  1. `proxyKey` 存上游代理规范化指纹（而非本地随机桥接端口），或为每个槽位分配确定性固定桥接端口，仅在上游代理真实变更或桥接已死时才重启浏览器。
  2. 改为按 `spec.slot` 维护 `slotBusy = new Map()` 恢复多槽位并发。
  3. 所有槽位均允许探测 `fixedPort` 并在 `currentPort()` / `running` 中反映真实存活状态。

---

### `[OD-05]` 发前预读导致小红书同一笔记 10 秒连开两次 + 楼中楼误撞车 + 延迟复核抢锁
- **级别**：高危
- **位置**：`src/executor.mjs` L88, L109-L131, L339-L354；`src/xhs-executor.mjs` L635-L668；`src/automation.mjs` L49, L62
- **当前过度防御逻辑**：
  1. 小红书发前预读 `readThread` 会 `Page.navigate` 打开笔记页 + 多页拉评，紧接着 `replyComment` 再次 `Page.navigate` 同一笔记页，极短时间内连刷两次完整加载，显著放大风控。
  2. 楼中楼防撞车用 `String(c.parentId||'') === x.commentId`，当团队在同一根评论下回复过其他客户时会误拦当前目标客户，且错误直接打成「发送前失败」。
  3. 拿到官方 `cid` 后仍强制 2 分钟后最多 3 次重开页面复核，抢占浏览器锁。
- **调整建议**：
  1. 小红书预读与发评复用同一已打开页面会话（或将发前预读设为按采集新鲜度触发，如采集超过 30 分钟才预读）；二级回复精准按目标评论/用户匹配，避免同楼误拦。
  2. 已有官方 `cid` 的延迟复核改为可配置/低频抽样，或合并进后续正常回复巡检。

---

## 二、局域网协同、升级兼容与守护中断（`OD-06` ~ `OD-10`，阻断级 / 高危）

### `[OD-06]` 主控机 DHCP 换 IP 后全团队分机永久失联（P0-09 过度一刀切）
- **级别**：阻断级
- **位置**：`src/lan-discovery.mjs` L1-L2, L29-L42, L95-L107；`src/server.mjs` L143-L163；`public/app.js` L25-L39, L857
- **当前过度防御逻辑**：
  - 彻底删除了 `onHubFound` 自动热切换逻辑，要求主控换 IP 后全员人工重配；且前端对 `hubFingerprint` 仍强加 `required`（尽管服务端已改为选填）并取消了扫描到的 IP 自动预填。
- **对自动化的破坏**：
  - 办公室 DHCP 重启换 IP 后，所有分机的数据上报、日志、防撞车协调（会阻断自动发评）、OTA 和远程指令全部永久失联。
- **调整建议**：
  - **验签后自动无缝切换**：恢复 `onHubFound(hub)`，分机已配对且存在 `rc.hubPublicKey` 时，收到同 `hubId` 的局域网新地址信标后，后台向新地址 `/api/pair/key` 发带随机 `X-Hub-Nonce` 探测并校验 Ed25519 签名；验签通过即自动热更新 `rc.url`/`rc.logUrl` 并立即 `flush`。
  - 前端恢复自动预填扫描到的 IP/端口，将 `hubFingerprint` 改为选填（或支持“一键复制/粘贴组合配对串”）。

---

### `[OD-07]` 老分机升级立刻 401 且陷入 OTA 死锁；预置分机远程能力静默瘫痪
- **级别**：阻断级
- **位置**：`src/hub.mjs` L192-L208, L311-L319；`src/server.mjs` L301, L400；`src/lan-updater.mjs` L182；`src/hub-bridge.mjs` L377-L383；`src/reporting.mjs` L27, L35, L69-L70
- **当前过度防御逻辑**：
  1. `hub.mjs` 强拒 `_deployment` 且 `/api/update/manifest` 强制 `X-Hub-Nonce`，老分机在主控升级后全部 401，连拉取新版 OTA 自救的通道都被掐断。
  2. 缺少 `hubPublicKey` 的旧分机/预置分机，`server.mjs` 直接静默跳过 OTA 与远程指令轮询。
  3. `hub-bridge.mjs` 的 `clientConfigTemplate` 去掉了 `token` 且 `enabled: false`，原本的一键复制分机配置彻底不可用。
- **调整建议**：
  1. 提供兼容过渡期支持（默认兼容旧 `devices.json` 中的 `_deployment` 访问上报与 OTA，并可在后台自动换发 per-device token 迁移），避免升级即死锁。
  2. 对已有有效 `token` 但缺 `hubPublicKey` 的受管分机，支持在首次可信连接时 TOFU 钉扎（或通过 `deployment/client.json` 中的 `hubFingerprint` 校验后自动拉取钉扎）。
  3. 主控台提供“为指定设备签发独立 `deployment/client.json`（含独立 token 与公钥）”按钮，恢复跨网段/免配对发包能力。

---

### `[OD-08]` 局域网代理中转默认锁死 `127.0.0.1` + 强制密码认证 + Fake-IP 冲突废掉省流优化
- **级别**：高危
- **位置**：`src/hub.mjs` L58-L60；`src/account-sandbox.mjs` L431-L458, L562；`src/proxy-target.mjs` L6, L38-L50
- **当前过度防御逻辑**：
  1. `hub.mjs` 代理中转默认监听改为 `127.0.0.1` 且非本机监听强制要求 `Basic relay:<token>`，导致分机共享主控代理全部 `ECONNREFUSED` / `407`，且无自动下发中转凭证机制。
  2. `proxy-target.mjs` 拦截 `198.18.0.0/15`（Clash/Mihomo TUN Fake-IP），导致 `hub.mjs` 静态图片/视频 CDN 直连省流优化 100% 抛错回退走上游家宽代理，白烧流量；同时 Edge 启动参数 `--proxy-bypass-list=<-loopback>` 与本地桥接禁回环冲突导致本机回环请求 403。
- **调整建议**：
  1. 主控局域网模式下代理中转支持按局域网私网来源 IP 白名单放行（或由配对流程自动下发 `proxyToken`），避免升级即全线 407。
  2. `directForHost` 静态 CDN 直连优化对合法公网域名（排除回环/私网字面量与 `.local`）放行系统直连，不因本机 TUN 返回 `198.18.x.x` 而回退烧家宽流量；移除与回环策略冲突的 `<-loopback>` 或对内部受控端口豁免。

---

### `[OD-09]` `reporting-url.mjs` 公网 HTTP 硬拦截无逃生口 & `LEAD_LAN=1` 无 token 崩溃拒启
- **级别**：高危
- **位置**：`src/reporting-url.mjs` L3-L19；`src/supervisor.mjs` L203；`src/http-guard.mjs` L16-L17, L32-L36；`src/server.mjs` L839, L858-L859
- **当前过度防御逻辑**：
  1. `reporting-url.mjs` 在每次发送前硬拦截所有非私网 IPv4 的 `http://` 且无任何逃生口，导致使用自建公网 IP VPS / frp 中转的存量部署全线瘫痪（上报、日志、协调全挂）。
  2. `LEAD_LAN=1` 未配 `LEAD_ADMIN_TOKEN` 直接崩溃退出；Basic Auth 用户名硬编码为 `admin`（弹窗填错用户名无限 401）。
- **调整建议**：
  1. 为 `reporting-url.mjs` 增加明确逃生开关（如 `LEAD_ALLOW_INSECURE_HTTP=1` 或允许受管 `deployment/client.json` 显式配置）。
  2. `LEAD_LAN=1` 缺 `LEAD_ADMIN_TOKEN` 时自动生成并持久化随机密码打印到日志而非崩溃；Basic Auth 仅校验密码等于 `token`（忽略用户名）。

---

### `[OD-10]` Windows OTA 删除只读/占用兜底 + 热重启撞 `EADDRINUSE` 导致守护进程连锅端自杀
- **级别**：高危
- **位置**：`src/lan-updater.mjs` L75-L84, L128-L164；`src/supervisor.mjs` L142-L147；`tests/lan-updater.test.mjs` L88
- **当前过度防御逻辑**：
  1. `lan-updater.mjs` 删光了旧版 Windows `attrib -R`/`chmodSync`/重试兜底，裸 `renameSync` 在微信接收目录只读属性、Defender 扫描或 `start.cmd` 被 `cmd.exe` 占用时必然 `EPERM`/`EBUSY` 触发整批回滚失败；`buildCodeManifest` 的 `try/catch` 盖住整个目录循环可能静默产出残缺清单。
  2. `supervisor.mjs` 在 OTA 热重启（exit 75 → 250ms 后拉起）时，若新进程撞上短暂端口释放延迟（exit code 98），直接调用 `stop(1)` 把 `supervisor`、`hub.mjs` 和所有子进程连锅端彻底杀停。
  3. 另：`tests/lan-updater.test.mjs` L88 调用 `symlinkSync` 在 Windows 非管理员环境下必报 `EPERM`。
- **调整建议**：
  1. 恢复 `replaceUpdateFiles` 与回滚分支的 Windows `EPERM`/`EACCES`/`EBUSY` 短暂重试 + `attrib -R` + `chmodSync(0o666)` 兜底；`buildCodeManifest` 的 `try/catch` 下沉到单文件级并记录日志。
  2. `supervisor.mjs` 对热重启后的 `code === 98` 改为退避重试 3~5 次确认端口真被外部占用后再退出。
  3. `tests/lan-updater.test.mjs` 改用 Windows 非管理员可用的 `junction` 或对 `EPERM` 降级跳过，保证普通权限可跑全量测试。

---

## 三、误杀高意向线索、堵死人工救场与多账号流转（`OD-11` ~ `OD-15`，高危）

### `[OD-11]` `contact-policy.mjs` 无条件硬拦截 `包过|保过` 且去标点匹配，直接丢弃高意向考级客户
- **级别**：高危
- **位置**：`src/contact-policy.mjs` L35, L48, L51, L59, L76, L80, L93
- **当前过度防御逻辑**：
  - 将 `包过|保过` 抽入 `cheatingDemand` 绕过日韩语白名单，并在 `plainComment` 去标点后匹配；命中后采集入库直接标 `无效`，连 AI 都不送。
  - 同时 `waterWords` 去标点匹配与 `comment-style.mjs:24` 避雷帖 `蹲一个` 场景冲突。
- **会被误杀的真实例子**：
  - `想报个日语N2保过班，有靠谱机构推荐吗？`（命中 `保过`）
  - `避雷那些吹牛保过的机构，求推踏实教日语N1的老师`（命中 `保过`）
  - `之前买了个大课包，过了半年全是录播想换老师`（去标点跨句误拼出 `包过`）
- **调整建议**：
  - `cheatingDemand` 收敛为明确违法作弊词 `/代考|替考|买答案|卖答案|枪手/`，移除 `包过|保过`（交由 AI 结合上下文判断），且不要在去标点拼接串上匹配短词；协调 `蹲一个` 与 `comment-style.mjs` 的策略一致性。

---

### `[OD-12]` `/api/executor/edit` 套用 `automatic: true` 全套校验，堵死运营人工微调救场
- **级别**：高危
- **位置**：`src/executor.mjs` L20-L25, L41, L301, L304；`src/comment-style.mjs` L238, L262
- **当前过度防御逻辑**：
  - 自动生成的待发草稿带 `autoPublish: true`，运营调用 `/api/executor/edit` 手工微调并保存时，强跑 `checkAutomaticReply` + `assertCommentStyle(..., {automatic: true})`。
  - 导致运营修改后带问号、含正常避坑词（`别光`/`你得`/`先确定`/`报名前问清`）、超 160 字、与近期重复或改过亲历版本时**连保存都保存不了**；`maintain()` 还会因亲历变更静默把已排队草稿永久取消。
- **调整建议**：
  - `/api/executor/edit` 作为人工编辑通道，仅校验底线合规红线（`automatic: false`），不强拦风格/问句/重复度/亲历版本；移除 `serviceTone` 中的正常避坑表达。

---

### `[OD-13]` `comment-style.mjs` 去标点跨句误杀 & `pastCost` 过严误杀正常学员口语
- **级别**：高危
- **位置**：`src/comment-style.mjs` L237, L239-L242, L252, L255-L259
- **会被误杀的真实例子**：
  - `选课别光看，主页置顶的刷屏帖全是广告`（去标点变成 `...看主页...` 命中引流红线）
  - `我报的班学费是3000元，分期公司贴息0利息`（缺“时”字不匹配 `pastCost`，被当固定报价拦截）
  - `之前问过好几家大机构，正式课报价8000块还没一对一纠音`（开头无“我”字被拦截）
  - `只要199块体验课的后面大多要逼单，别信`（句首命中 `directQuote`）
- **调整建议**：
  - `contactDiversion` / `promotion` 保留句内标点边界，并对避坑否定前缀（`别|不要|警惕|让你`）放行；
  - 放宽 `pastCost` 豁免（覆盖 `之前|原来|外面|别的机构|问过|我报的` 等回顾/对比语境）并排除避坑吐槽语境。

---

### `[OD-14]` 多账号熔断/满额时不降级到健康通用号，全冷却时误写「等待配置」引发误操作
- **级别**：高危
- **位置**：`src/account-routing.mjs` L28-L45；`src/workflow.mjs` L109-L110, L119-L136
- **当前过度防御逻辑**：
  1. `account-routing.mjs` L42 先选完 `languageMatched` 再过滤 `!blocked(account.id)`。日语专号进入 15 分钟冷却或该帖满额时，**不会降级到池中健康的通用号**，直接返回空。
  2. 所有号冷却时返回 `''`，`workflow.mjs` L132 无法区分“冷却中”与“未配置账号”，将新线索全部写死为 `status: '等待配置', error: '请先扫码登录抖音账号 / 请选择默认跟进账号'`，触发红字告警误导运营反复扫码。
- **调整建议**：
  - 先过滤健康账号 `healthy = pool.filter(a => !blocked(a.id))`（并在单帖限额满时同样允许回退），再按 `languageMatched -> general -> healthy` 降级；
  - `workflow.mjs` 在存在就绪账号但全部处于冷却期时，仅跳过等待冷却结束，不要写入 `等待配置` 报错。

---

### `[OD-15]` 矩阵种草单步偶发失败或无 `cid` 即永久取消全部后续步骤且禁止重跑
- **级别**：高危
- **位置**：`src/matrix-seeding.mjs` L5, L180, L303-L312, L369, L379
- **当前过度防御逻辑**：
  - 第 1 步偶发网络抖动失败或平台成功但未解析出 `cid` 时，`reconcilePlan` 立刻将第 2/3/4 步永久改写为 `status: '已取消'`，且 L369 禁止人工重跑，导致重跑第 1 步成功后整盘剧本仍作废。
  - 另：L5/L180 去空格匹配 `/加v/i` 会误杀 `每天加 Vlog 精听` 等正常英文词。
- **调整建议**：
  - 前置步骤处于 `失败`/`结果未知` 时，后续步骤保持 `待执行` 等待前置恢复（`tick()` 已有门控），仅整条计划人工取消时才级联取消；`加v` 改为 `加v(?![a-z])`。

---

## 四、脱敏过度、前端新回归与运维体验退化（`OD-16` ~ `OD-18`，中危 / 高危）

### `[OD-16]` `report-redaction.mjs` 过度脱敏毁坏中文日志，且整字段删除代理排障信息
- **级别**：高危
- **位置**：`src/report-redaction.mjs` L1-L20；`src/admin-config.mjs` L7-L11
- **当前过度防御逻辑**：
  1. URL 正则 `/(?:https?|socks5h?|trojan):\/\/[^\s<>"']+/gi` 会吞掉紧跟在 URL 后的中文标点和整句中文（如 `请求 http://127.0.0.1:8770，连接超时`），导致 `new URL()` 报错后把整句业务日志替换成 `[已隐藏的无效 URL]`。
  2. `secretKey` 整字段删除 `proxyUrl`/`upstreamUrl`，导致总控台诊断包丢失网络排障关键信息；`secretQuery` 泛化匹配 `key` 误删普通业务参数；`admin-config.mjs` 备份连 `baseUrl`/`business` 都删掉导致无法回滚。
- **调整建议**：
  - URL 正则排除中文字符与中文标点，`catch` 仅对含 `@` 账密特征的无效 URL 脱敏，其余保留原文；
  - `proxyUrl`/`upstreamUrl` 改为保留协议+主机+端口、仅脱敏账密；`admin-config.mjs` 备份至少保留非密钥字段完整快照。

---

### `[OD-17]` 远程扫码二维码 8 秒后被后台刷新清空（新回归 Bug）& `qrImageUrl` 正则过严
- **级别**：高危
- **位置**：`public/app.js` L50-L52, L140-L148, L1433-L1441
- **当前问题**：
  - `#remote-qr-box` 渲染远程二维码后漏加 `freshBox.dataset.pendingQr = ''`，8 秒后台轮询直接把二维码清空；
  - `qrImageUrl` 正则不允许 base64 中的换行符 `\r\n` 或 `image/jpg` / `image/gif`，易误拒有效二维码。
- **调整建议**：补上 `freshBox.dataset.pendingQr = ''`（并在检查登录完成/失败后清理）；校验二维码前先 `.trim()` 并去除 base64 空白字符，兼容 `jpg`/`gif`。

---

### `[OD-18]` 运维脚本去自愈与去 `pause` 闪退、总控台切页反复输密码 & `upgrade.ps1` 跨版本耦合
- **级别**：中危
- **位置**：`start.cmd` L7-L13；`stop.cmd` L3；`scripts/stop.ps1` L10-L24；`scripts/backup.cmd` L7；`scripts/restore.cmd` L12；`scripts/upgrade.cmd` L7；`scripts/upgrade.ps1` L39-L42；`启动总控台.cmd` L14-L18；`public/hub-auth.js` L1-L21；`public/hub.html` L54-L57；`public/hub-logs.html` L60-L63；`src/notifier.mjs` L46-L47, L155-L168
- **当前问题**：
  1. `start.cmd` / `stop.ps1` 去掉孤儿进程清理且 `.cmd` 脚本删光 `pause`，占口僵死时运营双击直接闪退且无法自愈。
  2. `启动总控台.cmd` 不再打印访问 URL；`hub-auth.js` 仅把 `adminToken` 存在内存局部变量中，`/` 与 `/logs` 互跳或刷新都要重新粘贴 token，且登录框藏在页面最底部。
  3. `upgrade.ps1` 调用旧目录的 `runtime-check.mjs` 校验新包，旧版（2.0.4）升级到新轻量包会被旧硬编码规则拦截。
  4. `notifier.mjs` 退避总窗口仅 90 秒（30s+60s），修改 `webhookUrl` 后也不重置近期失败记录。
- **调整建议**：
  1. `start.cmd` / `stop.ps1` 恢复针对本目录命令行的孤儿进程安全清理；`.cmd` 出错时保留 `pause`（支持 `LEAD_NON_INTERACTIVE=1` 跳过）。
  2. `启动总控台.cmd` 恢复打印看板/日志访问地址（不打印 token）；`hub-auth.js` 改用 `sessionStorage` 缓存 token 并将登录框置顶/弹窗化。
  3. `upgrade.ps1` 改用 PowerShell 原生校验 `runtime-manifest.json` 避免耦合旧版 JS；`notifier.mjs` 放宽退避窗口并在更换 `webhookUrl` 时重置近期失败项。

---

## 五、整改追踪表（供后续 Agent 填写解决报告）

| 编号 | 级别 | 核心模块 | 简要主题 | 状态 |
| :--- | :--- | :--- | :--- | :--- |
| **OD-01** | 阻断级 | `douyin-executor.mjs` | 抖音二级回复纯 DOM 定位失败与全等校验误杀 | 待处理 |
| **OD-02** | 阻断级 | `comment-submission.mjs` / 双执行器 | 未发请求却锁死「结果未知」+ Enter/DOM 兜底失效 | 待处理 |
| **OD-03** | 阻断级 | `cdp-browser.mjs` / `account-sandbox.mjs` | 复用浏览器阻塞探活 & 本机代理跳过 `ip-api.com` 缓存 | 待处理 |
| **OD-04** | 阻断级 | `cdp-browser.mjs` / `account-sandbox.mjs` | 随机桥接端口写 `proxyKey` 重启强杀浏览器 + 全局单锁 | 待处理 |
| **OD-05** | 高危 | `executor.mjs` / `xhs-executor.mjs` | 发前预读连开两次笔记、楼中楼误撞车与高频复核抢锁 | 待处理 |
| **OD-06** | 阻断级 | `lan-discovery.mjs` / `server.mjs` / `app.js` | 主控 DHCP 换 IP 永久失联（应改为验签后自动热切换） | 待处理 |
| **OD-07** | 阻断级 | `hub.mjs` / `server.mjs` / `hub-bridge.mjs` | 老分机升级 401 + OTA 死锁 & 一键配置模板不可用 | 待处理 |
| **OD-08** | 高危 | `hub.mjs` / `account-sandbox.mjs` / `proxy-target.mjs` | 局域网代理中转锁死回环 + Fake-IP 废掉 CDN 省流优化 | 待处理 |
| **OD-09** | 高危 | `reporting-url.mjs` / `supervisor.mjs` / `http-guard.mjs` | 公网 HTTP 硬拦无逃生口 & `LEAD_LAN=1` 缺 token 崩溃 | 待处理 |
| **OD-10** | 高危 | `lan-updater.mjs` / `supervisor.mjs` | Windows OTA 删只读兜底 + 热重启撞 98 连锅端自杀 | 待处理 |
| **OD-11** | 高危 | `contact-policy.mjs` | `包过\|保过` 无条件硬拦误杀高意向考级客户 | 待处理 |
| **OD-12** | 高危 | `executor.mjs` / `comment-style.mjs` | `/api/executor/edit` 强套自动发布校验堵死人工微调 | 待处理 |
| **OD-13** | 高危 | `comment-style.mjs` | 去标点跨句误杀 & `pastCost` 过严误杀学员口语 | 待处理 |
| **OD-14** | 高危 | `account-routing.mjs` / `workflow.mjs` | 专号冷却不降级健康通用号 & 全冷却误报「等待配置」 | 待处理 |
| **OD-15** | 高危 | `matrix-seeding.mjs` | 单步抖动失败或无 `cid` 永久取消整盘剧本 | 待处理 |
| **OD-16** | 高危 | `report-redaction.mjs` / `admin-config.mjs` | URL 正则吞中文毁坏日志 & 代理排障字段整删 | 待处理 |
| **OD-17** | 高危 | `public/app.js` | 远程扫码二维码 8 秒被清空（新回归）& Base64 校验过严 | 待处理 |
| **OD-18** | 中危 | 启动/升级脚本 / `hub-auth.js` / `notifier.mjs` | 脚本去自愈闪退、总控台切页重登、升级脚本跨版本耦合 | 待处理 |
