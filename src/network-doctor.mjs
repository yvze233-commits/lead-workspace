// 网络体检与自动修复：专门处理「开过 Clash/代理后小红书、抖音二维码出不来（HTTP 500 / 加载超时）」。
// 常见根因（按出现频率）：
//  1. Clash 退出/崩溃后系统代理仍指向 127.0.0.1:7890 等已关闭端口 → 浏览器所有请求 ERR_PROXY_CONNECTION_FAILED；
//  2. Clash TUN / fake-ip 模式残留：系统 DNS 缓存或网卡 DNS 仍是 198.18.x.x，域名被解析到不可达的假地址；
//  3. 残留 PAC 地址（AutoConfigURL）或 HTTP_PROXY 等环境变量指向已关闭端口；
//  4. Clash 正在运行但处于「全局」模式，小红书/抖音走了海外节点被拒绝或极慢。
// 只做用户级、可回滚的修复（刷新 DNS 缓存、关闭指向“已死端口”的系统代理），需要管理员的修复交给「修复网络.cmd」。
import {execFile} from 'node:child_process';
import dns from 'node:dns/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

export const PLATFORM_HOSTS = {
 xhs: ['www.xiaohongshu.com', 'edith.xiaohongshu.com', 'fe-static.xhscdn.com', 'sns-webpic-qc.xhscdn.com'],
 douyin: ['www.douyin.com', 'sso.douyin.com', 'lf-douyin-pc-web.douyinstatic.com']
};
const PROBE_URLS = {xhs: 'https://www.xiaohongshu.com/explore', douyin: 'https://www.douyin.com/'};
const INTERNET_SETTINGS = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const PROXY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'];
const PROXY_PROCESS = /^(clash|clash-verge|clash-verge-rev|clash for windows|clash-win64|verge-mihomo|mihomo|clash-meta|v2rayn|xray|sing-box|nekoray|hiddify|shadowsocks|ssr|trojan|qv2ray|flclash|clashx)/i;
const TUN_ADAPTER = /(meta|clash|mihomo|wintun|sing-?box|tun2|nekoray|hiddify|flclash|v2ray)/i;

function run(file, args, timeout = 8000) {
 return new Promise(resolve => {
  execFile(file, args, {windowsHide: true, timeout, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024}, (error, stdout, stderr) => {
   resolve({ok: !error, stdout: String(stdout || ''), stderr: String(stderr || ''), error});
  });
 });
}
const ps = (script, timeout = 10000) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + script], timeout);

export function isFakeIp(ip) {
 const s = String(ip || '');
 if (!s) return false;
 if (s === '0.0.0.0' || s === '::' || s === '::1' || s.startsWith('127.')) return true;
 const p = s.split('.').map(Number);
 // 198.18.0.0/15 是 Clash/Mihomo/sing-box fake-ip 默认网段
 return p.length === 4 && p[0] === 198 && (p[1] === 18 || p[1] === 19);
}
const isLocalHost = host => ['127.0.0.1', 'localhost', '::1', '0.0.0.0'].includes(String(host || '').toLowerCase()) || String(host || '').startsWith('127.');

export function parseProxyServer(value) {
 const out = [];
 for (const part of String(value || '').split(/[;\s]+/).filter(Boolean)) {
  const raw = part.includes('=') ? part.split('=').slice(1).join('=') : part;
  const cleaned = raw.replace(/^[a-z0-9]+:\/\//i, '');
  const m = cleaned.match(/^\[?([^\]]+?)\]?:(\d{1,5})$/);
  if (m) out.push({host: m[1], port: Number(m[2])});
 }
 return out;
}
export function parseUrlHostPort(value) {
 try {
  const u = new URL(String(value));
  return {host: u.hostname, port: Number(u.port || (u.protocol === 'https:' ? 443 : 80))};
 } catch { return null; }
}

export function tcpAlive(host, port, timeout = 900) {
 return new Promise(resolve => {
  const socket = net.connect({host, port});
  const done = ok => { socket.destroy(); resolve(ok); };
  socket.setTimeout(timeout, () => done(false));
  socket.once('connect', () => done(true));
  socket.once('error', () => done(false));
 });
}

async function readRegValue(key, name) {
 const r = await run('reg.exe', ['query', key, '/v', name]);
 if (!r.ok) return null;
 const line = r.stdout.split(/\r?\n/).find(l => l.trim().startsWith(name));
 if (!line) return null;
 const m = line.trim().match(/^\S+\s+(REG_\w+)\s*(.*)$/);
 if (!m) return null;
 if (m[1] === 'REG_DWORD') return parseInt(m[2], 16);
 return m[2];
}

export async function readSystemProxy() {
 if (process.platform !== 'win32') return {enabled: false, server: '', pac: '', targets: []};
 const [enabled, server, pac] = await Promise.all([
  readRegValue(INTERNET_SETTINGS, 'ProxyEnable'),
  readRegValue(INTERNET_SETTINGS, 'ProxyServer'),
  readRegValue(INTERNET_SETTINGS, 'AutoConfigURL')
 ]);
 return {enabled: enabled === 1, server: server || '', pac: pac || '', targets: parseProxyServer(server)};
}

async function resolveSystem(host) {
 try {
  const rows = await Promise.race([
   dns.lookup(host, {all: true, family: 4}),
   new Promise((_, reject) => setTimeout(() => reject(Error('系统 DNS 解析超时')), 4000))
  ]);
  return {ips: rows.map(r => r.address), error: ''};
 } catch (error) {
  return {ips: [], error: error.code || error.message};
 }
}

// 使用阿里公共 DNS 的 HTTPS 接口（直接用 IP 访问，不依赖本机 DNS 和系统代理）作为“干净”的对照组。
export async function resolveDoh(host, fetcher = fetch) {
 for (const server of ['223.5.5.5', '1.12.12.12', 'doh.pub', '223.6.6.6']) {
  try {
   const r = await fetcher(`https://${server}/resolve?name=${encodeURIComponent(host)}&type=1`, {signal: AbortSignal.timeout(3000)});
   if (!r.ok) continue;
   const body = await r.json();
   const ips = (body.Answer || []).filter(a => a.type === 1).map(a => a.data);
   return {ips, error: ips.length ? '' : '无 A 记录'};
  } catch {}
 }
 return {ips: [], error: '公共 DNS 不可达'};
}

async function probeHttps(url, fetcher = fetch) {
 const started = Date.now();
 try {
  // Node 原生 fetch 不读取系统代理，因此这里测试的是“直连”能力。
  const r = await fetcher(url, {method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(8000)});
  return {ok: r.status > 0 && r.status < 500, status: r.status, ms: Date.now() - started, error: ''};
 } catch (error) {
  return {ok: false, status: 0, ms: Date.now() - started, error: error.cause?.code || error.name || error.message};
 }
}

async function adapterDns() {
 if (process.platform !== 'win32') return [];
 const r = await ps("Get-DnsClientServerAddress -AddressFamily IPv4 | Where-Object {$_.ServerAddresses} | ForEach-Object { $_.InterfaceAlias + '|' + ($_.ServerAddresses -join ',') }");
 if (!r.ok) return [];
 return r.stdout.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
  const [alias, servers] = l.split('|');
  return {alias, servers: String(servers || '').split(',').filter(Boolean)};
 });
}
async function tunAdapters() {
 if (process.platform !== 'win32') return [];
 const r = await ps("Get-NetAdapter -IncludeHidden -ErrorAction SilentlyContinue | Where-Object {$_.Status -eq 'Up'} | ForEach-Object { $_.Name + '|' + $_.InterfaceDescription }");
 if (!r.ok) return [];
 return r.stdout.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
  const [name, description] = l.split('|');
  return {name, description: description || ''};
 }).filter(a => TUN_ADAPTER.test(a.name + ' ' + a.description));
}
async function proxyProcesses() {
 if (process.platform !== 'win32') return [];
 const r = await run('tasklist.exe', ['/FO', 'CSV', '/NH']);
 if (!r.ok) return [];
 const names = new Set();
 for (const line of r.stdout.split(/\r?\n/)) {
  const name = line.split('","')[0]?.replace(/^"/, '');
  if (name && PROXY_PROCESS.test(name)) names.add(name);
 }
 return [...names];
}

export function envProxies(env = process.env) {
 return PROXY_ENV_KEYS.filter(k => env[k]).map(k => ({key: k, value: env[k], target: parseUrlHostPort(env[k])}));
}

/**
 * 返回 {ok, issues:[{code, level:'error'|'warn', title, detail, fix:'auto'|'admin'|'manual'}], ...原始数据}
 */
export async function diagnoseNetwork({platforms = ['xhs', 'douyin'], fetcher = fetch} = {}) {
 const at = new Date().toISOString();
 const issues = [];
 const [proxy, adapters, tuns, processes] = await Promise.all([readSystemProxy(), adapterDns(), tunAdapters(), proxyProcesses()]);

 // 1) 系统代理
 const localTargets = proxy.targets.filter(t => isLocalHost(t.host));
 const proxyAlive = proxy.enabled && proxy.targets.length ? (await Promise.all(proxy.targets.map(t => tcpAlive(t.host, t.port)))).some(Boolean) : false;
 if (proxy.enabled && proxy.targets.length && !proxyAlive) {
  issues.push({code: 'STALE_SYSTEM_PROXY', level: 'error', fix: 'auto', title: '系统代理指向的端口已关闭（Clash 等代理软件退出后残留）',
   detail: `系统代理仍开启并指向 ${proxy.server}，但该端口无人监听，浏览器所有网页都会加载失败，二维码页面因此报 500/超时。`});
 } else if (proxy.enabled && proxyAlive && localTargets.length) {
  const procLabel = processes.length ? `（${processes.slice(0, 2).join(' / ')}${processes.length > 2 ? ' 等' : ''}）` : '';
  issues.push({code: 'PROXY_RUNNING', level: 'warn', fix: 'manual', title: '本机代理运行中 · 建议保持规则模式',
   detail: `系统代理 ${proxy.server}${procLabel} 正在运行。请勿开「全局模式」，确保小红书/抖音域名走直连（抖音浏览器已自动绕过本机代理）。`});
 }
 const pacTarget = proxy.pac ? parseUrlHostPort(proxy.pac) : null;
 if (pacTarget && isLocalHost(pacTarget.host) && !(await tcpAlive(pacTarget.host, pacTarget.port))) {
  issues.push({code: 'STALE_PAC', level: 'error', fix: 'auto', title: '自动代理脚本（PAC）地址已失效',
   detail: `系统设置了 PAC 地址 ${proxy.pac}，但该本机端口已关闭，浏览器无法获取代理规则。`});
 }

 // 2) 环境变量代理
 const envList = envProxies();
 const deadEnv = [];
 for (const e of envList) if (e.target && isLocalHost(e.target.host) && !(await tcpAlive(e.target.host, e.target.port))) deadEnv.push(e);
 if (deadEnv.length) {
  issues.push({code: 'STALE_ENV_PROXY', level: 'warn', fix: 'auto', title: '代理环境变量指向已关闭端口',
   detail: deadEnv.map(e => `${e.key}=${e.value}`).join('；') + '。工作台启动的子进程会自动忽略这些变量；也可一键从用户环境变量中删除。'});
 }

 // 3) 网卡 DNS 被改成假地址（TUN 模式残留）
 // TUN 虚拟网卡自身的 DNS 是 198.18.0.2 属正常；只有物理网卡被改，或代理已退出仍残留时才算问题
 const hijacked = adapters.filter(a => a.servers.some(isFakeIp) && (!TUN_ADAPTER.test(a.alias) || !processes.length));
 if (hijacked.length) {
  issues.push({code: 'ADAPTER_DNS_HIJACKED', level: processes.length ? 'warn' : 'error', fix: 'admin', title: '网卡 DNS 被代理软件改成了本机/假地址',
   detail: hijacked.map(a => `${a.alias}: ${a.servers.join(', ')}`).join('；') + (processes.length ? '。代理软件仍在运行，退出后若未自动恢复，请运行「修复网络.cmd」。' : '。代理软件已退出但 DNS 未恢复，请右键「以管理员身份运行」项目目录下的「修复网络.cmd」。')});
 }
 if (tuns.length && !processes.length) {
  issues.push({code: 'TUN_ADAPTER_LEFT', level: 'warn', fix: 'admin', title: '残留的虚拟网卡（TUN）仍处于启用状态',
   detail: tuns.map(t => `${t.name}（${t.description}）`).join('；') + '。代理软件已退出但虚拟网卡仍在接管流量，请运行「修复网络.cmd」或重启电脑。'});
 }

 // 4) 域名解析：系统 DNS vs 公共 DNS
 const dnsResult = {};
 const hosts = [...new Set(platforms.flatMap(p => PLATFORM_HOSTS[p] || []))];
 await Promise.all(hosts.map(async host => {
  const [system, doh] = await Promise.all([resolveSystem(host), resolveDoh(host, fetcher)]);
  const fake = system.ips.filter(isFakeIp);
  dnsResult[host] = {system: system.ips, systemError: system.error, doh: doh.ips, dohError: doh.error, polluted: fake.length > 0 || (!system.ips.length && doh.ips.length > 0)};
 }));
 // 5) 可达性（Node 不走系统代理，但会被 TUN 虚拟网卡接管）
 const reach = {};
 await Promise.all(platforms.map(async p => { if (PROBE_URLS[p]) reach[p] = await probeHttps(PROBE_URLS[p], fetcher); }));

 const polluted = Object.entries(dnsResult).filter(([, r]) => r.polluted);
 if (polluted.length) {
  const fakeOnly = polluted.some(([, r]) => r.system.some(isFakeIp));
  const reachable = Object.values(reach).every(r => r.ok);
  // 代理软件 TUN 模式运行中且平台能打开：假 IP 属于正常工作状态，只提示不报错
  const tunWorking = fakeOnly && processes.length > 0 && reachable;
  const sampleDomains = polluted.slice(0, 2).map(([h, r]) => `${h} → ${r.system[0] || r.systemError || '无结果'}`).join('；') + (polluted.length > 2 ? ` 等 ${polluted.length} 个域名` : '');
  issues.push({code: tunWorking ? 'DNS_FAKE_IP_ACTIVE' : 'DNS_POLLUTED', level: tunWorking ? 'warn' : 'error', fix: tunWorking ? 'manual' : 'auto',
   title: tunWorking ? '代理 TUN 模式接管解析（198.18.x.x · 当前可达）' : fakeOnly ? '域名被解析到 Clash 假 IP（198.18.x.x），代理已失效' : '本机 DNS 无法解析平台域名',
   detail: sampleDomains +
    (tunWorking ? '。当前直连正常；若扫码异常，请关闭 TUN 模式或点下方一键修复。'
     : '。请点击「一键修复代理与 DNS」刷新缓存，或右键管理员运行「修复网络.cmd」。')});
 }

 for (const [p, r] of Object.entries(reach)) {
  if (!r.ok) issues.push({code: 'UNREACHABLE_' + p.toUpperCase(), level: 'error', fix: 'manual', title: (p === 'xhs' ? '小红书' : '抖音') + '直连访问失败',
   detail: `直连 ${PROBE_URLS[p]} 失败（${r.error || 'HTTP ' + r.status}，${r.ms}ms）。请检查网络、防火墙或安全软件拦截。`});
  else if (r.ms > 5000) issues.push({code: 'SLOW_' + p.toUpperCase(), level: 'warn', fix: 'manual', title: (p === 'xhs' ? '小红书' : '抖音') + '访问很慢',
   detail: `首页响应 ${r.ms}ms，二维码页面可能超时，建议更换网络或关闭下载/代理软件。`});
 }

 return {
  at, ok: !issues.some(i => i.level === 'error'), issues,
  proxy: {...proxy, alive: proxyAlive}, env: envList.map(e => ({key: e.key, value: e.value})),
  adapters, tunAdapters: tuns, proxyProcesses: processes, dns: dnsResult, reachability: reach,
  host: {hostname: os.hostname(), release: os.release()}
 };
}

/** 一句话摘要，用于错误提示与日志 */
export function summarizeDiagnosis(report) {
 if (!report) return '';
 const list = report.issues || [];
 if (!list.length) return '网络体检未发现代理/DNS 问题';
 return list.map(i => `【${i.level === 'error' ? '异常' : '提示'}】${i.title}`).join('；');
}

const workspaceRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const workspaceData=root=>process.env.DATA_DIR||path.join(root,'data');
function backupFile(root) { return path.join(workspaceData(root), 'network-backup.json'); }
function saveBackup(root, entry) {
 const file = backupFile(root);
 let list = [];
 try { list = JSON.parse(readFileSync(file, 'utf8')); } catch {}
 list.push({...entry, at: new Date().toISOString()});
 mkdirSync(path.dirname(file), {recursive: true});
 writeFileSync(file, JSON.stringify(list.slice(-50), null, 2));
}

/**
 * 用户级自动修复（无需管理员）。只修改“确定已失效”的配置，并把原值写入 data/network-backup.json。
 */
export async function repairNetwork({root = workspaceRoot, report, fetcher = fetch} = {}) {
 const actions = [];
 const current = report || await diagnoseNetwork({fetcher});
 const codes = new Set(current.issues.map(i => i.code));
 if (process.platform !== 'win32') return {actions, report: current};

 if (codes.has('STALE_SYSTEM_PROXY')) {
  saveBackup(root, {type: 'ProxyEnable', value: 1, server: current.proxy.server});
  const r = await run('reg.exe', ['add', INTERNET_SETTINGS, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '0', '/f']);
  actions.push({action: '关闭已失效的系统代理 ' + current.proxy.server, ok: r.ok});
 }
 if (codes.has('STALE_PAC')) {
  saveBackup(root, {type: 'AutoConfigURL', value: current.proxy.pac});
  const r = await run('reg.exe', ['delete', INTERNET_SETTINGS, '/v', 'AutoConfigURL', '/f']);
  actions.push({action: '移除已失效的 PAC 地址 ' + current.proxy.pac, ok: r.ok});
 }
 if (codes.has('STALE_ENV_PROXY')) {
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) {
   const value = await readRegValue('HKCU\\Environment', key);
   if (!value) continue;
   const target = parseUrlHostPort(value);
   if (!target || !isLocalHost(target.host) || await tcpAlive(target.host, target.port)) continue;
   saveBackup(root, {type: 'env', key, value});
   const r = await run('reg.exe', ['delete', 'HKCU\\Environment', '/v', key, '/f']);
   actions.push({action: `删除失效的用户环境变量 ${key}`, ok: r.ok});
  }
 }
 if (codes.has('STALE_SYSTEM_PROXY') || codes.has('STALE_PAC')) {
  // 通知 WinINet 立即刷新代理设置（否则部分已打开的程序要重启才生效）
  await ps("$s='[DllImport(\"wininet.dll\")]public static extern bool InternetSetOption(IntPtr h,int o,IntPtr b,int l);';$t=Add-Type -MemberDefinition $s -Name W -Namespace N -PassThru;[void]$t::InternetSetOption(0,39,0,0);[void]$t::InternetSetOption(0,37,0,0)");
 }
 // DNS 缓存刷新无需管理员权限，任何 DNS 相关问题或用户主动点击修复都执行
 if (codes.has('DNS_POLLUTED') || codes.has('DNS_FAKE_IP_ACTIVE') || codes.has('ADAPTER_DNS_HIJACKED') || codes.has('STALE_SYSTEM_PROXY') || codes.has('PROXY_RUNNING')) {
  const r = await run('ipconfig.exe', ['/flushdns']);
  actions.push({action: '刷新系统 DNS 缓存', ok: r.ok});
  const profiles=[];
  for(const data of new Set([path.resolve(workspaceData(root)),path.resolve(root,'data')])){
   profiles.push(...['douyin-profile','xhs-profile'].map(name=>path.join(data,name)));
   const sandboxes=path.join(data,'profiles');
   if(existsSync(sandboxes))for(const entry of readdirSync(sandboxes,{withFileTypes:true})){
    if(entry.isDirectory()&&/^(?:xhs|douyin)-slot-\d+$/.test(entry.name))profiles.push(path.join(sandboxes,entry.name));
   }
  }
  const repaired=profiles.filter(profile=>existsSync(profile)&&enableProfileSecureDns(profile));
  if(repaired.length)actions.push({action:`已为 ${repaired.length} 个内置浏览器配置启用阿里/腾讯 DoH 安全 DNS`,ok:true});
 }
 const after = actions.length ? await diagnoseNetwork({fetcher}) : current;
 return {actions, report: after, needsAdmin: after.issues.some(i => i.fix === 'admin')};
}

/** 子进程环境：去掉指向已关闭本机端口的代理变量，避免执行器/浏览器被死代理拖住 */
export async function directEnv(env = process.env) {
 const out = {...env};
 for (const e of envProxies(env)) {
  if (process.env.LEAD_FORCE_DIRECT === '1' || (e.target && isLocalHost(e.target.host) && !(await tcpAlive(e.target.host, e.target.port)))) delete out[e.key];
 }
 return out;
}

/** 是否应让浏览器绕过系统代理：系统代理指向本机（Clash 类）时，国内平台一律直连更稳定 */
export async function shouldBypassLocalProxy() {
 if (process.env.LEAD_DOUYIN_USE_SYSTEM_PROXY === '1') return false;
 const proxy = await readSystemProxy();
 return (proxy.enabled && proxy.targets.some(t => isLocalHost(t.host))) || (!!proxy.pac && isLocalHost(parseUrlHostPort(proxy.pac)?.host));
}

/** 为持久化 Edge/Chrome 配置目录写入“安全 DNS（DoH）”，绕开被污染的系统 DNS。只能在浏览器未运行时写入。 */
export function enableProfileSecureDns(profileDir, template = 'https://223.5.5.5/dns-query https://1.12.12.12/dns-query') {
 try {
  mkdirSync(profileDir, {recursive: true});
  const file = path.join(profileDir, 'Local State');
  let state = {};
  if (existsSync(file)) { try { state = JSON.parse(readFileSync(file, 'utf8')); } catch { state = {}; } }
  if (state.dns_over_https?.mode === 'secure' && state.dns_over_https?.templates === template) return false;
  state.dns_over_https = {mode: 'secure', templates: template};
  writeFileSync(file, JSON.stringify(state));
  return true;
 } catch { return false; }
}

/** 带缓存的体检（默认 2 分钟），避免每次点二维码都跑一遍 */
export function createNetworkDoctor({root, log = () => {}, fetcher = fetch, ttlMs = 120000} = {}) {
 let cached = null, running = null;
 async function diagnose({force = false, platforms} = {}) {
  if (!force && cached && Date.now() - Date.parse(cached.at) < ttlMs) return cached;
  if (running) return running;
  running = diagnoseNetwork({platforms, fetcher}).then(r => {
   cached = r;
   log(r.ok ? 'info' : 'warn', 'network', '网络体检：' + summarizeDiagnosis(r), {issues: r.issues.map(i => i.code)});
   return r;
  }).finally(() => { running = null; });
  return running;
 }
 async function repair() {
  const report = await diagnose({force: true});
  const result = await repairNetwork({root, report, fetcher});
  cached = result.report;
  log(result.actions.length ? 'warn' : 'info', 'network', '网络自动修复：' + (result.actions.map(a => a.action + (a.ok ? '✓' : '✗')).join('；') || '无需修复'), {after: result.report.issues.map(i => i.code)});
  return result;
 }
 /** 扫码前调用：有可自动修复的问题就先修复；返回最新报告 */
 async function preflight(platform) {
  const report = await diagnose({platforms: [platform]});
  if (report.issues.some(i => i.fix === 'auto')) return (await repair()).report;
  return report;
 }
 return {diagnose, repair, preflight, last: () => cached};
}
