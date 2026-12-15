import {execFile} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

export const REGION_CATALOG = [
 {id: 'tw-home', label: '🇹🇼 台湾家宽', match: n => /(?:台湾|台灣|台北|彰化|台中|高雄|TW)/i.test(n) && /(?:家宽|家寬|住宅|原生|Hinet|中华电信|中華電信)/i.test(n)},
 {id: 'tw', label: '🇹🇼 台湾（普通）', match: n => /(?:台湾|台灣|台北|彰化|台中|高雄|TW)/i.test(n)},
 {id: 'jp-home', label: '🇯🇵 日本家宽', match: n => /(?:日本|东京|東京|大阪|JP)/i.test(n) && /(?:家宽|家寬|住宅|原生)/i.test(n)},
 {id: 'jp', label: '🇯🇵 日本', match: n => /(?:日本|东京|東京|大阪|JP)/i.test(n)},
 {id: 'hk', label: '🇭🇰 香港', match: n => /(?:香港|HK)/i.test(n)},
 {id: 'kr', label: '🇰🇷 韩国', match: n => /(?:韩国|韓國|首尔|首爾|KR)/i.test(n)},
 {id: 'sg', label: '🇸🇬 新加坡', match: n => /(?:新加坡|狮城|獅城|SG)/i.test(n)},
 {id: 'us', label: '🇺🇸 美国', match: n => /(?:美国|美國|洛杉矶|硅谷|圣何塞|US)/i.test(n)},
 {id: 'my', label: '🇲🇾 马来西亚', match: n => /(?:马来|馬來|MY)/i.test(n)},
 {id: 'other', label: '🌐 其他地区', match: () => true}
];

const INFO_NODE_RE = /剩余流量|剩餘流量|套餐到期|距离下次重置|距離下次重置|官网|官網|失联|失聯|续费|續費|到期|重置|流量|公告|群组|群組|频道|頻道|通知|网址|網址|客服|邮箱|郵箱|节点更新/i;
const XHS_BLOCK_RE = /captcha|website-login\/captcha|安全验证|访问异常|请完成验证|暂时无法访问|滑块/i;
const DY_BLOCK_RE = /验证码中间页|请完成下列验证|拖动滑块|完成拼图|Verify to continue|captcha/i;

export function isInfoDummyNode(name) {
 return !name || INFO_NODE_RE.test(String(name).trim());
}

export function classifyRegion(name) {
 const s = String(name || '').trim();
 for (const r of REGION_CATALOG) {
  if (r.match(s)) return r.id;
 }
 return 'other';
}

export function regionLabel(regionId) {
 return REGION_CATALOG.find(r => r.id === regionId)?.label || regionId || '未选择';
}

// 从 Clash YAML 文本中解析节点名（轻量零依赖解析，兼容 - {name: ...} 与 - name: ... 两种常见订阅格式）
export function parseYamlProxyNames(yamlText) {
 const text = String(yamlText || '');
 const names = [];
 const seen = new Set();
 const pushName = raw => {
  const clean = String(raw || '').trim().replace(/^['"]|['"]$/g, '').trim();
  if (!clean || isInfoDummyNode(clean) || seen.has(clean)) return;
  seen.add(clean);
  names.push(clean);
 };

 // 截取 proxies: 到下一个顶层 key 之间的内容（如存在）
 const proxiesIdx = text.search(/^proxies\s*:/m);
 const body = proxiesIdx >= 0 ? text.slice(proxiesIdx) : text;
 const lines = body.split(/\r?\n/);
 let inProxies = proxiesIdx < 0;
 for (const line of lines) {
  if (/^proxies\s*:/.test(line)) {inProxies = true; continue;}
  if (inProxies && /^[a-zA-Z0-9_-]+\s*:/.test(line)) break;
  if (!inProxies) continue;
  // 格式 1: - { name: 'xxx', type: ... }
  const inlineMatch = line.match(/^\s*-\s*\{[^}]*\bname\s*:\s*(['"])(.*?)\1/);
  if (inlineMatch) {pushName(inlineMatch[2]); continue;}
  const inlinePlain = line.match(/^\s*-\s*\{[^}]*\bname\s*:\s*([^,}]+)/);
  if (inlinePlain) {pushName(inlinePlain[1]); continue;}
  // 格式 2: - name: xxx 或   name: xxx
  const blockMatch = line.match(/^\s*(?:-\s*)?name\s*:\s*(.+)$/);
  if (blockMatch) {pushName(blockMatch[1]); continue;}
 }
 return names;
}

export function groupNodesByRegion(nodeNames) {
 const map = new Map();
 for (const r of REGION_CATALOG) map.set(r.id, {id: r.id, label: r.label, nodes: []});
 for (const name of (nodeNames || [])) {
  if (isInfoDummyNode(name)) continue;
  const rid = classifyRegion(name);
  map.get(rid).nodes.push(name);
 }
 return [...map.values()].filter(g => g.nodes.length > 0);
}

// 解析独享家宽代理字符串，支持 "ip:port:user:pass" 或 "socks5://user:pass@ip:port" / "http://user:pass@ip:port"
export function parseDedicatedProxySpec(raw, defaultName = 'DEDICATED') {
 const s = String(raw || '').trim();
 if (!s) return null;
 if (/^(?:socks5h?|https?):\/\//i.test(s)) {
  const u = new URL(s);
  const type = /^socks5/i.test(u.protocol) ? 'socks5' : 'http';
  const port = Number(u.port || (type === 'socks5' ? 1080 : 80));
  if (!u.hostname || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('独享代理地址格式无效');
  return {
   name: defaultName,
   type,
   server: u.hostname,
   port,
   username: decodeURIComponent(u.username || ''),
   password: decodeURIComponent(u.password || '')
  };
 }
 const parts = s.split(':');
 if (parts.length === 4 || parts.length === 2) {
  const server = parts[0].trim();
  const port = Number(parts[1]);
  if (!server || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('独享代理 IP 或端口无效');
  return {
   name: defaultName,
   type: 'socks5',
   server,
   port,
   username: parts[2] ? parts[2].trim() : '',
   password: parts[3] ? parts[3].trim() : ''
  };
 }
 throw new Error('独享代理请使用 ip:port:user:pass 或 socks5://user:pass@ip:port 格式');
}

// 严格 Fail-Closed 的 Mihomo 配置生成器：
// 1) 与本机 FlClash 7890 物理隔离（无 TUN、无系统代理）
// 2) 支持持久化独享家宽（dedicatedProxies），刷新机场订阅或切换另一平台地区时永不丢失
// 3) 每个沙盒槽位组均为粘性 select，兜底写死 REJECT（绝对禁止回退 DIRECT / COMPATIBLE 泄露真实 IP！）
// 4) 独立 19449 内部探针端口，体检时零打扰正在运行的 19443(小红书) / 19445(抖音)
export function buildMihomoConfig({
 subscriptions = [],
 controllerPort = 19490,
 probePort = 19449,
 xhsPort = 19443,
 dyPort = 19445,
 xhsNodes = [],
 dyNodes = [],
 dedicated = {xhs: null, douyin: null},
 allNodes = []
} = {}) {
 const validSubs = (subscriptions || []).map(s => String(s || '').trim()).filter(s => /^https?:\/\//i.test(s));
 const yamlQuote = s => JSON.stringify(String(s || ''));
 const providerNames = validSubs.map((_, i) => `sub-${i}`);

 const customList = [];
 if (dedicated?.xhs?.server) customList.push({...dedicated.xhs, name: dedicated.xhs.name || 'DEDICATED-XHS'});
 if (dedicated?.douyin?.server) customList.push({...dedicated.douyin, name: dedicated.douyin.name || 'DEDICATED-DY'});

 const proxiesSection = customList.length
  ? `proxies:\n${customList.map(p => `  - name: ${yamlQuote(p.name)}
    type: ${p.type || 'socks5'}
    server: ${p.server}
    port: ${p.port}${p.username ? `\n    username: ${yamlQuote(p.username)}` : ''}${p.password ? `\n    password: ${yamlQuote(p.password)}` : ''}
    udp: true`).join('\n')}\n\n`
  : '';

 const providersBlock = validSubs.length
  ? validSubs.map((url, i) => `  sub-${i}:
    type: http
    url: ${yamlQuote(url)}
    path: ./sub-raw${i === 0 ? '' : '-' + i}.yaml
    interval: 3600
    header:
      User-Agent:
        - "clash.meta/1.18.0"
    health-check:
      enable: false`).join('\n')
  : `  sub-0:
    type: file
    path: ./sub-raw.yaml
    health-check:
      enable: false`;

 const useProviders = providerNames.length ? providerNames : ['sub-0'];
 const useBlock = useProviders.map(p => `      - ${p}`).join('\n');
 const escapeRegex = s => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

 // Mihomo 引用 proxy-providers 中的节点必须通过 use + filter（不能直接把 provider 节点名放进 proxies:）
 // 如果绑定了独享家宽，则直接锁定独享家宽 + 兜底 REJECT；否则仅放行干净节点 + 兜底 REJECT
 const buildSlotGroupBody = (list, dedicatedProxy) => {
  if (dedicatedProxy?.server) {
   const dName = dedicatedProxy.name || 'DEDICATED';
   return `    proxies:\n      - ${yamlQuote(dName)}\n      - "REJECT"`;
  }
  const uniq = [...new Set((list || []).filter(Boolean))];
  if (!uniq.length) {
   return `    proxies:\n      - "REJECT"`;
  }
  const exactFilter = `^(?:${uniq.map(escapeRegex).join('|')})$`;
  return `    use:\n${useBlock}\n    filter: ${yamlQuote(exactFilter)}\n    proxies:\n      - "REJECT"`;
 };

 const probeExtra = customList.map(p => `      - ${yamlQuote(p.name)}`).join('\n');
 const probeGroupBody = `    use:\n${useBlock}\n    proxies:\n${probeExtra ? probeExtra + '\n' : ''}      - "REJECT"`;

 return `# 线索工作台 · 防泄露与双平台防拉黑沙盒代理中心（由 proxy-manager 自动生成）
# 严格物理隔离：仅监听局域网中转端口，不接管系统代理/TUN，与 FlClash 7890 零冲突
# 严格 Fail-Closed：所有槽位兜底均为 REJECT，绝不回退泄露真实 IP
log-level: info
allow-lan: true
bind-address: "0.0.0.0"
mode: rule
ipv6: false
external-controller: 127.0.0.1:${controllerPort}

${proxiesSection}proxy-providers:
${providersBlock}

proxy-groups:
  # 小红书沙盒粘性锁定组（独享家宽或已通过防拉黑体检的干净节点 + 兜底 REJECT）
  - name: SLOT-XHS-1
    type: select
${buildSlotGroupBody(xhsNodes, dedicated?.xhs)}

  # 抖音沙盒粘性锁定组（独享家宽或已通过防拉黑体检的干净节点 + 兜底 REJECT）
  - name: SLOT-DY-1
    type: select
${buildSlotGroupBody(dyNodes, dedicated?.douyin)}

  # 内部匿名体检专用组（独立 19449 端口，体检时不打扰 19443 / 19445 业务沙盒）
  - name: PROBE-SELECTOR
    type: select
${probeGroupBody}

listeners:
  - name: sandbox-xhs-${xhsPort}
    type: mixed
    port: ${xhsPort}
    listen: 0.0.0.0
    proxy: SLOT-XHS-1
    udp: true

  - name: sandbox-dy-${dyPort}
    type: mixed
    port: ${dyPort}
    listen: 0.0.0.0
    proxy: SLOT-DY-1
    udp: true

  - name: internal-probe-${probePort}
    type: mixed
    port: ${probePort}
    listen: 127.0.0.1
    proxy: PROBE-SELECTOR
    udp: false

rules:
  - MATCH,REJECT
`;
}

export function classifyXhsProbeResult({curlError = '', httpStatus = 0, location = '', body = ''}) {
 const err = String(curlError || '');
 if (/SEC_E_UNTRUSTED_ROOT|SSL|certificate|schannel|handshake|curl:\s*\(60\)|curl:\s*\(35\)/i.test(err)) {
  return {ok: false, reason: 'cert_hijack', label: '证书劫持/TLS异常'};
 }
 if (err && !httpStatus) {
  return {ok: false, reason: 'network', label: '连接超时/不可达'};
 }
 if (httpStatus === 461 || httpStatus === 471 || httpStatus === 403 || XHS_BLOCK_RE.test(location) || XHS_BLOCK_RE.test(body)) {
  return {ok: false, reason: 'blocked', label: `小红书拉黑(HTTP ${httpStatus || '风控'})`};
 }
 if (httpStatus >= 200 && httpStatus < 400) {
  return {ok: true, reason: 'ok', label: '干净可用'};
 }
 return {ok: false, reason: 'http_err', label: `异常状态(HTTP ${httpStatus})`};
}

export function classifyDouyinProbeResult({curlError = '', httpStatus = 0, location = '', body = ''}) {
 const err = String(curlError || '');
 if (/SEC_E_UNTRUSTED_ROOT|SSL|certificate|schannel|handshake|curl:\s*\(60\)|curl:\s*\(35\)/i.test(err)) {
  return {ok: false, reason: 'cert_hijack', label: '证书/TLS异常'};
 }
 if (err && !httpStatus) {
  return {ok: false, reason: 'network', label: '连接超时/不可达'};
 }
 if (httpStatus === 403 || httpStatus === 429 || DY_BLOCK_RE.test(location) || DY_BLOCK_RE.test(body)) {
  return {ok: false, reason: 'blocked', label: '抖音拉黑/滑块拦截'};
 }
 if (httpStatus >= 200 && httpStatus < 400) {
  return {ok: true, reason: 'ok', label: '干净可用'};
 }
 return {ok: false, reason: 'http_err', label: `异常状态(HTTP ${httpStatus})`};
}

async function runCurl(args, timeoutMs = 9000) {
 try {
  const {stdout, stderr} = await execFileAsync('curl.exe', args, {timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, windowsHide: true});
  return {ok: true, stdout: String(stdout || ''), stderr: String(stderr || '')};
 } catch (e) {
  return {ok: false, stdout: String(e?.stdout || ''), stderr: String(e?.stderr || e?.message || '')};
 }
}

function parseCurlHttp(raw) {
 const text = String(raw || '');
 // 取最后一段 HTTP 响应头（跳过 CONNECT 200 Connection established）
 const parts = text.split(/\r?\n\r?\n/);
 let status = 0;
 let location = '';
 let bodyStartIdx = 0;
 for (let i = 0; i < parts.length; i++) {
  if (/^HTTP\/\d(?:\.\d)?\s+\d{3}/i.test(parts[i].trim())) {
   const m = parts[i].match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})/i);
   const code = m ? Number(m[1]) : 0;
   if (!/Connection established/i.test(parts[i])) {
    status = code;
    const loc = parts[i].match(/^location:\s*(.+)$/im);
    location = loc ? loc[1].trim() : '';
   }
   bodyStartIdx = i + 1;
  }
 }
 const body = parts.slice(bodyStartIdx).join('\n\n').slice(0, 4000);
 return {httpStatus: status, location, body};
}

export function createProxyManager({
 root,
 get,
 put,
 now = () => new Date().toISOString(),
 logger = {info() {}, warn() {}, error() {}},
 mihomoDir = path.join(root, 'runtime', 'mihomo'),
 controllerPort = 19490,
 probePort = 19449,
 xhsPort = 19443,
 dyPort = 19445,
 blacklistTtlMs = 24 * 3600 * 1000,
 customProbeNode = null,
 customReloadMihomo = null
}) {
 const CONFIG_ID = 'proxy-manager-config';
 const controllerBase = `http://127.0.0.1:${controllerPort}`;

 function loadState() {
  const saved = get(CONFIG_ID) || {};
  return {
   id: CONFIG_ID,
   subscriptions: Array.isArray(saved.subscriptions) ? saved.subscriptions : [],
   allNodes: Array.isArray(saved.allNodes) ? saved.allNodes : [],
   slots: {
    xhs: {region: '', activeNode: '', egress: null, meltdown: false, meltdownReason: '', ...(saved.slots?.xhs || {})},
    douyin: {region: '', activeNode: '', egress: null, meltdown: false, meltdownReason: '', ...(saved.slots?.douyin || {})}
   },
   dedicated: {
    xhs: saved.dedicated?.xhs || null,
    douyin: saved.dedicated?.douyin || null
   },
   probeResults: saved.probeResults && typeof saved.probeResults === 'object' ? saved.probeResults : {},
   blacklist: {
    xhs: saved.blacklist?.xhs && typeof saved.blacklist.xhs === 'object' ? saved.blacklist.xhs : {},
    douyin: saved.blacklist?.douyin && typeof saved.blacklist.douyin === 'object' ? saved.blacklist.douyin : {}
   },
   lastParsedAt: saved.lastParsedAt || '',
   lastProbedAt: saved.lastProbedAt || '',
   updatedAt: saved.updatedAt || ''
  };
 }

 function saveState(st) {
  return put('config', {...st, id: CONFIG_ID, updatedAt: now()});
 }

 function isBlacklisted(st, platform, nodeName) {
  const entry = st.blacklist?.[platform]?.[nodeName];
  if (!entry) return false;
  const until = Date.parse(entry.until || '');
  if (Number.isFinite(until) && until <= Date.parse(now())) {
   delete st.blacklist[platform][nodeName];
   return false;
  }
  return true;
 }

 function cleanNodesFor(st, platform, regionId) {
  if (!regionId) return [];
  return (st.allNodes || []).filter(n => {
   if (classifyRegion(n) !== regionId) return false;
   if (isBlacklisted(st, platform, n)) return false;
   const pr = st.probeResults?.[n];
   if (pr && pr[platform] && pr[platform].ok === false) return false;
   return true;
  });
 }

 async function mihomoApi(method, apiPath, body) {
  const r = await fetch(controllerBase + apiPath, {
   method,
   headers: body ? {'Content-Type': 'application/json'} : undefined,
   body: body ? JSON.stringify(body) : undefined,
   signal: AbortSignal.timeout(8000)
  });
  const text = await r.text();
  let json = null;
  try {json = JSON.parse(text);} catch {}
  return {ok: r.ok, status: r.status, json, text};
 }

 async function selectMihomoProxy(groupName, proxyName) {
  return mihomoApi('PUT', `/proxies/${encodeURIComponent(groupName)}`, {name: proxyName});
 }

 async function reloadMihomoConfig(st) {
  if (customReloadMihomo) return customReloadMihomo(st);
  mkdirSync(mihomoDir, {recursive: true});
  const xhsClean = cleanNodesFor(st, 'xhs', st.slots.xhs.region);
  const dyClean = cleanNodesFor(st, 'douyin', st.slots.douyin.region);
  const yaml = buildMihomoConfig({
   subscriptions: st.subscriptions,
   controllerPort,
   probePort,
   xhsPort,
   dyPort,
   xhsNodes: xhsClean,
   dyNodes: dyClean,
   dedicated: st.dedicated,
   allNodes: st.allNodes
  });
  const cfgPath = path.join(mihomoDir, 'config.yaml');
  writeFileSync(cfgPath, yaml, 'utf8');

  // 通过热重载 API 加载新 config.yaml（零停机、绝不碰 FlClash）
  try {
   const r = await mihomoApi('PUT', '/configs?force=true', {path: cfgPath});
   if (!r.ok) throw new Error(`HTTP ${r.status} ${r.text}`);
   // 恢复粘性选中（优先独享家宽，其次同地区干净节点，否则安全熔断 REJECT）
   const xhsTarget = st.dedicated?.xhs?.server
    ? (st.dedicated.xhs.name || 'DEDICATED-XHS')
    : (st.slots.xhs.activeNode && xhsClean.includes(st.slots.xhs.activeNode) ? st.slots.xhs.activeNode : (xhsClean[0] || 'REJECT'));
   const dyTarget = st.dedicated?.douyin?.server
    ? (st.dedicated.douyin.name || 'DEDICATED-DY')
    : (st.slots.douyin.activeNode && dyClean.includes(st.slots.douyin.activeNode) ? st.slots.douyin.activeNode : (dyClean[0] || 'REJECT'));
   await selectMihomoProxy('SLOT-XHS-1', xhsTarget).catch(() => {});
   await selectMihomoProxy('SLOT-DY-1', dyTarget).catch(() => {});
   await selectMihomoProxy('PROBE-SELECTOR', 'REJECT').catch(() => {});
   st.slots.xhs.activeNode = xhsTarget === 'REJECT' ? '' : xhsTarget;
   st.slots.xhs.meltdown = Boolean(st.slots.xhs.region && xhsTarget === 'REJECT');
   st.slots.xhs.meltdownReason = st.slots.xhs.meltdown ? '当前地区无小红书干净可用节点，已熔断阻断（防泄露真实IP）' : '';
   st.slots.douyin.activeNode = dyTarget === 'REJECT' ? '' : dyTarget;
   st.slots.douyin.meltdown = Boolean(st.slots.douyin.region && dyTarget === 'REJECT');
   st.slots.douyin.meltdownReason = st.slots.douyin.meltdown ? '当前地区无抖音干净可用节点，已熔断阻断（防泄露真实IP）' : '';
   return {ok: true};
  } catch (e) {
   logger.warn('proxy', `Mihomo 热重载失败：${e.message}`);
   return {ok: false, error: e.message};
  }
 }

 async function probeSingleNode(nodeName) {
  if (customProbeNode) return customProbeNode(nodeName);
  const sel = await selectMihomoProxy('PROBE-SELECTOR', nodeName);
  if (!sel.ok) {
   return {
    node: nodeName,
    at: now(),
    egress: null,
    xhs: {ok: false, reason: 'select_err', label: '节点未就绪'},
    douyin: {ok: false, reason: 'select_err', label: '节点未就绪'}
   };
  }
  const proxyArg = `http://127.0.0.1:${probePort}`;
  // 1. 测出口 IP + 归属地
  let egress = null;
  const ipRes = await runCurl(['-sS', '-m', '7', '-x', proxyArg, 'http://ip-api.com/json?fields=status,query,country,regionName,city,isp'], 8000);
  if (ipRes.ok) {
   try {
    const j = JSON.parse(ipRes.stdout);
    if (j.status === 'success') egress = {ip: j.query, country: j.country, city: j.city || j.regionName || '', isp: j.isp || ''};
   } catch {}
  }

  // 2. 小红书匿名防拉黑探针（严格校验证书、不带 Cookie）
  const xhsRaw = await runCurl(['-sSi', '-m', '8', '-x', proxyArg, '-A', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36', 'https://www.xiaohongshu.com/explore'], 9500);
  const xhsParsed = parseCurlHttp(xhsRaw.stdout);
  const xhs = classifyXhsProbeResult({curlError: xhsRaw.stderr, ...xhsParsed});

  // 3. 抖音匿名防拉黑探针（不带 Cookie）
  const dyRaw = await runCurl(['-sSi', '-m', '8', '-x', proxyArg, '-A', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36', 'https://www.douyin.com/'], 9500);
  const dyParsed = parseCurlHttp(dyRaw.stdout);
  const douyin = classifyDouyinProbeResult({curlError: dyRaw.stderr, ...dyParsed});

  return {node: nodeName, at: now(), egress, xhs, douyin};
 }

 async function syncSubscriptions(urls) {
  const st = loadState();
  const cleanUrls = [...new Set((urls || []).map(u => String(u || '').trim()).filter(u => /^https?:\/\//i.test(u)))];
  if (!cleanUrls.length) throw new Error('请填写至少一条有效的 http/https 机场订阅链接');
  mkdirSync(mihomoDir, {recursive: true});

  const allParsed = [];
  const fetchResults = [];
  for (let i = 0; i < cleanUrls.length; i++) {
   const url = cleanUrls[i];
   const cacheFile = path.join(mihomoDir, `sub-raw${i === 0 ? '' : '-' + i}.yaml`);
   let yamlText = '';
   let fromCache = false;
   try {
    const r = await fetch(url, {headers: {'User-Agent': 'clash.meta/1.18.0'}, signal: AbortSignal.timeout(12000)});
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const body = await r.text();
    if (!/proxies\s*:/i.test(body)) throw new Error('订阅返回内容不含 Clash proxies 节点列表');
    writeFileSync(cacheFile, body, 'utf8');
    yamlText = body;
   } catch (e) {
    if (existsSync(cacheFile)) {
     yamlText = readFileSync(cacheFile, 'utf8');
     fromCache = true;
     fetchResults.push({url, ok: true, fromCache: true, warn: `拉取失败已回退缓存：${e.message}`});
    } else {
     fetchResults.push({url, ok: false, error: e.message});
    }
   }
   if (yamlText) {
    const names = parseYamlProxyNames(yamlText);
    for (const n of names) if (!allParsed.includes(n)) allParsed.push(n);
    if (!fromCache) fetchResults.push({url, ok: true, fromCache: false, count: names.length});
   }
  }

  // 如果全部缓存和拉取都没解析出节点，尝试兜底读取 mihomo 19490 内存里已有节点
  if (!allParsed.length) {
   try {
    const prov = await mihomoApi('GET', '/providers/proxies');
    if (prov.ok && prov.json?.providers) {
     for (const p of Object.values(prov.json.providers)) {
      for (const n of (p.proxies || [])) {
       if (n?.name && !isInfoDummyNode(n.name) && !allParsed.includes(n.name)) allParsed.push(n.name);
      }
     }
    }
   } catch {}
  }
  if (!allParsed.length) throw new Error('未能从订阅中解析出有效代理节点，请检查订阅链接是否支持 Clash 格式');

  st.subscriptions = cleanUrls;
  st.allNodes = allParsed;
  st.lastParsedAt = now();
  await reloadMihomoConfig(st);
  saveState(st);
  logger.info('proxy', `已解析 ${cleanUrls.length} 条订阅，共识别 ${allParsed.length} 个有效节点`);
  return {ok: true, fetchResults, state: getPublicState()};
 }

 async function probeRegion(regionId) {
  const st = loadState();
  const nodes = (st.allNodes || []).filter(n => classifyRegion(n) === regionId);
  if (!nodes.length) throw new Error(`地区「${regionLabel(regionId)}」下没有可用节点`);

  // 确保 PROBE-SELECTOR 包含这些节点
  await reloadMihomoConfig(st);

  const results = [];
  for (const name of nodes) {
   const r = await probeSingleNode(name);
   st.probeResults[name] = r;
   results.push(r);
  }
  await selectMihomoProxy('PROBE-SELECTOR', 'REJECT').catch(() => {});
  st.lastProbedAt = now();

  // 如果当前小红书/抖音正好选了这个地区，刷新锁定节点（尽量粘性保持原干净节点，坏了才切）
  for (const plat of ['xhs', 'douyin']) {
   if (st.slots[plat].region === regionId) {
    const clean = cleanNodesFor(st, plat, regionId);
    // 尽量让小红书和抖音选不同节点防关联
    const otherPlat = plat === 'xhs' ? 'douyin' : 'xhs';
    const otherActive = st.slots[otherPlat].activeNode;
    if (!st.slots[plat].activeNode || !clean.includes(st.slots[plat].activeNode)) {
     const preferred = clean.find(n => n !== otherActive) || clean[0] || '';
     st.slots[plat].activeNode = preferred;
    }
    st.slots[plat].egress = st.slots[plat].activeNode ? (st.probeResults[st.slots[plat].activeNode]?.egress || null) : null;
   }
  }
  await reloadMihomoConfig(st);
  saveState(st);
  return {ok: true, regionId, tested: results.length, results, state: getPublicState()};
 }

 async function assignRegion({platform = 'all', regionId, autoProbe = true}) {
  const st = loadState();
  const validRegion = REGION_CATALOG.some(r => r.id === regionId);
  if (!validRegion) throw new Error(`不支持的地区：${regionId}`);
  const nodes = (st.allNodes || []).filter(n => classifyRegion(n) === regionId);
  if (!nodes.length) throw new Error(`当前订阅中没有「${regionLabel(regionId)}」节点`);

  const targets = platform === 'all' ? ['xhs', 'douyin'] : [platform === 'douyin' ? 'douyin' : 'xhs'];
  for (const plat of targets) {
   st.slots[plat].region = regionId;
   st.slots[plat].activeNode = '';
   st.slots[plat].meltdown = false;
   st.slots[plat].meltdownReason = '';
  }
  saveState(st);

  if (autoProbe) {
   return probeRegion(regionId);
  }
  await reloadMihomoConfig(st);
  saveState(st);
  return {ok: true, state: getPublicState()};
 }

 async function rotateSlot(platform, {blacklistCurrent = false, reason = ''} = {}) {
  const plat = platform === 'douyin' ? 'douyin' : 'xhs';
  const st = loadState();
  const cur = st.slots[plat].activeNode;
  const reg = st.slots[plat].region;
  if (!reg) throw new Error('尚未给该平台选择落地地区');

  if (blacklistCurrent && cur) {
   st.blacklist[plat][cur] = {
    reason: reason || '运行期触发平台拉黑/风控',
    at: now(),
    until: new Date(Date.parse(now()) + blacklistTtlMs).toISOString()
   };
   logger.warn('proxy', `节点「${cur}」已加入 ${plat} 24h 隔离黑名单：${reason || '运行期风控'}`);
  }

  const clean = cleanNodesFor(st, plat, reg).filter(n => n !== cur);
  const otherActive = st.slots[plat === 'xhs' ? 'douyin' : 'xhs'].activeNode;
  const next = clean.find(n => n !== otherActive) || clean[0] || '';

  st.slots[plat].activeNode = next;
  st.slots[plat].egress = next ? (st.probeResults[next]?.egress || null) : null;
  st.slots[plat].meltdown = !next;
  st.slots[plat].meltdownReason = next ? '' : `地区「${regionLabel(reg)}」已无 ${plat === 'xhs' ? '小红书' : '抖音'} 干净可用节点，已强制熔断 REJECT 防止泄露真实 IP`;

  await reloadMihomoConfig(st);
  saveState(st);
  return {
   ok: Boolean(next),
   platform: plat,
   previousNode: cur,
   activeNode: next,
   meltdown: !next,
   meltdownReason: st.slots[plat].meltdownReason,
   state: getPublicState()
  };
 }

 async function clearBlacklist({platform = 'all'} = {}) {
  const st = loadState();
  if (platform === 'all' || platform === 'xhs') st.blacklist.xhs = {};
  if (platform === 'all' || platform === 'douyin') st.blacklist.douyin = {};
  await reloadMihomoConfig(st);
  saveState(st);
  return {ok: true, state: getPublicState()};
 }

 function getPublicState() {
  const st = loadState();
  const groups = groupNodesByRegion(st.allNodes).map(g => {
   let xhsOk = 0, dyOk = 0, tested = 0, xhsBlocked = 0, dyBlocked = 0, certHijack = 0;
   const details = g.nodes.map(n => {
    const pr = st.probeResults[n] || null;
    const xBl = isBlacklisted(st, 'xhs', n);
    const dBl = isBlacklisted(st, 'douyin', n);
    if (pr) tested++;
    const xOk = !xBl && (!pr || pr.xhs?.ok !== false);
    const dOk = !dBl && (!pr || pr.douyin?.ok !== false);
    if (pr && xOk) xhsOk++;
    if (pr && dOk) dyOk++;
    if (xBl || pr?.xhs?.reason === 'blocked') xhsBlocked++;
    if (dBl || pr?.douyin?.reason === 'blocked') dyBlocked++;
    if (pr?.xhs?.reason === 'cert_hijack' || pr?.douyin?.reason === 'cert_hijack') certHijack++;
    return {
     name: n,
     egress: pr?.egress || null,
     xhs: xBl ? {ok: false, reason: 'blacklisted', label: `运行期拉黑(${st.blacklist.xhs[n]?.reason || '24h冷却'})`} : (pr?.xhs || {ok: null, label: '待体检'}),
     douyin: dBl ? {ok: false, reason: 'blacklisted', label: `运行期拉黑(${st.blacklist.douyin[n]?.reason || '24h冷却'})`} : (pr?.douyin || {ok: null, label: '待体检'})
    };
   });
   return {
    id: g.id,
    label: g.label,
    total: g.nodes.length,
    tested,
    xhsClean: tested ? xhsOk : null,
    douyinClean: tested ? dyOk : null,
    xhsBlocked,
    douyinBlocked: dyBlocked,
    certHijack,
    nodes: details
   };
  });

  return {
   subscriptions: st.subscriptions,
   totalNodes: st.allNodes.length,
   regions: groups,
   slots: {
    xhs: {
     ...st.slots.xhs,
     port: xhsPort,
     regionLabel: regionLabel(st.slots.xhs.region),
     cleanCount: cleanNodesFor(st, 'xhs', st.slots.xhs.region).length
    },
    douyin: {
     ...st.slots.douyin,
     port: dyPort,
     regionLabel: regionLabel(st.slots.douyin.region),
     cleanCount: cleanNodesFor(st, 'douyin', st.slots.douyin.region).length
    }
   },
   blacklistCounts: {
    xhs: Object.keys(st.blacklist.xhs || {}).length,
    douyin: Object.keys(st.blacklist.douyin || {}).length
   },
   lastParsedAt: st.lastParsedAt,
   lastProbedAt: st.lastProbedAt,
   updatedAt: st.updatedAt
  };
 }

 async function setDedicatedProxy({platform = 'xhs', proxySpec = '', label = ''}) {
  const plat = platform === 'douyin' ? 'douyin' : 'xhs';
  const st = loadState();
  const raw = String(proxySpec || '').trim();
  if (!raw) {
   st.dedicated[plat] = null;
   await reloadMihomoConfig(st);
   saveState(st);
   return {ok: true, cleared: true, state: getPublicState()};
  }
  const parsed = parseDedicatedProxySpec(raw, plat === 'xhs' ? 'JP-RESIDENTIAL-XHS' : 'DEDICATED-DY');
  st.dedicated[plat] = {...parsed, label: String(label || `${parsed.server}:${parsed.port}`).trim()};
  st.slots[plat].activeNode = parsed.name;
  st.slots[plat].meltdown = false;
  st.slots[plat].meltdownReason = '';
  await reloadMihomoConfig(st);
  const pr = await probeSingleNode(parsed.name);
  st.probeResults[parsed.name] = pr;
  st.slots[plat].egress = pr?.egress || null;
  await selectMihomoProxy('PROBE-SELECTOR', 'REJECT').catch(() => {});
  saveState(st);
  logger.info('proxy', `已为 ${plat} 持久化绑定独享家宽 ${parsed.server}:${parsed.port}`);
  return {ok: true, probe: pr, state: getPublicState()};
 }

 return {
  state: getPublicState,
  syncSubscriptions,
  probeRegion,
  assignRegion,
  setDedicatedProxy,
  rotateSlot,
  reportRuntimeFailure: (platform, reason) => rotateSlot(platform, {blacklistCurrent: true, reason}),
  clearBlacklist
 };
}
