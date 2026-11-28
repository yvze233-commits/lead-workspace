// 抖音本机 Edge 持久化浏览器引擎（零外部依赖，基于 Node 24 原生 WebSocket + CDP）
// 核心策略：复用本机 Edge + 持久化 Profile 保留真实指纹与登录态；通过 CDP 拦截官方 XHR JSON 响应，无需破解签名。
import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {enableProfileSecureDns, shouldBypassLocalProxy, summarizeDiagnosis} from './network-doctor.mjs';
import {resolveSandboxSpec, ensureLocalProxyBridge, buildSandboxEdgeFlags, applyCdpSandboxEmulation, probeAccountProxy} from './account-sandbox.mjs';

const BROWSER_CANDIDATES = [
 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
];

export function findSystemBrowser() {
 const custom = process.env.LEAD_DOUYIN_BROWSER_PATH?.trim();
 if (custom && existsSync(custom)) return custom;
 return BROWSER_CANDIDATES.find(p => existsSync(p)) || null;
}

function pickFreePort() {
 return new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.once('error', reject);
  srv.listen({host: '127.0.0.1', port: 0, exclusive: true}, () => {
   const addr = srv.address();
   srv.close(() => resolve(addr.port));
  });
 });
}

class CDPClient {
 constructor(wsUrl) {
  this.wsUrl = wsUrl;
  this.seq = 0;
  this.pending = new Map();
  this.listeners = new Map();
  this.ws = null;
 }
 async connect(timeoutMs = 10000) {
  await new Promise((resolve, reject) => {
   const timer = setTimeout(() => reject(Error('连接抖音浏览器调试通道超时')), timeoutMs);
   const ws = new WebSocket(this.wsUrl);
   this.ws = ws;
   ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, {once: true});
   ws.addEventListener('error', () => { clearTimeout(timer); reject(Error('无法连接抖音浏览器调试通道')); }, {once: true});
   ws.addEventListener('message', ev => {
    let msg;
    try { msg = JSON.parse(String(ev.data)); } catch { return; }
    if (msg.id && this.pending.has(msg.id)) {
     const {resolve: res, reject: rej} = this.pending.get(msg.id);
     this.pending.delete(msg.id);
     if (msg.error) rej(Error(msg.error.message || 'CDP 调用失败'));
     else res(msg.result);
    } else if (msg.method) {
     const handlers = this.listeners.get(msg.method);
     if (handlers) for (const fn of handlers) { try { fn(msg.params); } catch {} }
    }
   });
   ws.addEventListener('close', () => {
    for (const [, {reject: rej}] of this.pending) rej(Error('抖音浏览器调试通道已断开'));
    this.pending.clear();
   });
  });
 }
 on(method, fn) {
  if (!this.listeners.has(method)) this.listeners.set(method, new Set());
  this.listeners.get(method).add(fn);
  return () => this.listeners.get(method)?.delete(fn);
 }
 send(method, params = {}, timeoutMs = 25000) {
  if (!this.ws || this.ws.readyState !== 1) return Promise.reject(Error('抖音浏览器未连接'));
  const id = ++this.seq;
  return new Promise((resolve, reject) => {
   const timer = setTimeout(() => {
    this.pending.delete(id);
    reject(Error('抖音浏览器指令超时: ' + method));
   }, timeoutMs);
   this.pending.set(id, {
    resolve: v => { clearTimeout(timer); resolve(v); },
    reject: e => { clearTimeout(timer); reject(e); }
   });
   this.ws.send(JSON.stringify({id, method, params}));
  });
 }
 close() {
  try { this.ws?.close(); } catch {}
 }
}

// 识别抖音「验证码中间页」/滑块/图片验证页（仅用于检测并暂停、提示人工处理，不做任何自动滑过）
export function isDouyinVerifyPage(text) {
 return /验证码中间页|请完成下列验证|拖动滑块|完成拼图|Verify to continue|captcha/i.test(String(text || ''));
}

// 解析标准 JSON 或抖音流式分块（HTTP chunked stream）响应
export function parseDouyinJsonChunks(rawText) {
 const text = String(rawText || '').trim();
 if (!text) return [];
 try {
  return [JSON.parse(text)];
 } catch {}
 const list = [];
 for (const line of text.split(/\r?\n/)) {
  const s = line.trim();
  if (!s.startsWith('{') && !s.startsWith('[')) continue;
  try { list.push(JSON.parse(s)); } catch {}
 }
 return list;
}

// 根据搜索词校验视频相关性，过滤抖音综合搜索混入的热门游戏/娱乐榜单无关视频
export function isDouyinVideoRelevant(item, keyword = '') {
 const kw = String(keyword || '').trim();
 if (!kw) return true;
 const text = `${item?.note_card?.display_title || ''} ${item?.note_card?.desc || ''} ${item?.note_card?.user?.nickname || ''}`;
 if (!text.trim()) return false;
 const isKoKw = /韩语|韩文|四十音|TOPIK|延世|首尔|赴韩|韩国/i.test(kw);
 const isJaKw = /日语|五十音|JLPT|EJU|\bN[1-5]\b|赴日|日本/i.test(kw);
 if (isKoKw) return /韩语|韩文|韩国|四十音|收音|TOPIK|延世|首尔|小语种|外语|语言|留学/i.test(text);
 if (isJaKw) return /日语|日本|五十音|JLPT|EJU|\bN[1-5]\b|假名|小语种|外语|语言|留学/i.test(text);
 return true;
}

// 标准化抖音搜索接口响应为 collector 通用笔记结构
export function normalizeDouyinSearchPayload(payload, keyword = '') {
 const raw = payload?.data || payload?.aweme_list || [];
 const items = [];
 const seen = new Set();
 const pushAweme = aweme => {
  if (!aweme || typeof aweme !== 'object') return;
  const id = String(aweme.aweme_id || aweme.id || '');
  if (!id || seen.has(id)) return;
  seen.add(id);
  const author = aweme.author || {};
  const stats = aweme.statistics || {};
  items.push({
   id,
   model_type: 'note',
   xsec_token: '',
   note_card: {
    note_id: id,
    id,
    display_title: String(aweme.desc || aweme.preview_title || '').slice(0, 120),
    desc: String(aweme.desc || ''),
    user: {
     user_id: String(author.uid || author.sec_uid || ''),
     nickname: String(author.nickname || '')
    },
    interact_info: {
     comment_count: stats.comment_count ?? aweme.comment_count
    }
   }
  });
 };
 if (Array.isArray(raw)) {
  const directItems = [];
  for (const row of raw) {
   if (row?.aweme_info) directItems.push(row.aweme_info);
   else if (row?.aweme_id || row?.desc) directItems.push(row);
  }
  if (directItems.length) {
   directItems.forEach(pushAweme);
  } else {
   for (const row of raw) {
    if (row?.aweme_list && Array.isArray(row.aweme_list)) row.aweme_list.forEach(pushAweme);
   }
  }
 }
 if (keyword) {
  const relevant = items.filter(it => isDouyinVideoRelevant(it, keyword));
  if (relevant.length) return relevant;
 }
 return items;
}

// 标准化抖音评论接口响应为 collector 通用评论结构
export function normalizeDouyinCommentsPayload(payload) {
 const list = payload?.comments || payload?.data?.comments || [];
 if (!Array.isArray(list)) return [];
 const mapOne = c => {
  const u = c.user || {};
  return {
   id: String(c.cid || c.id || ''),
   comment_id: String(c.cid || c.id || ''),
   content: String(c.text || c.content || ''),
   create_time: Number(c.create_time || 0),
   user_info: {
    user_id: String(u.uid || u.sec_uid || ''),
    nickname: String(u.nickname || '')
   },
   sub_comments: Array.isArray(c.reply_comment) ? c.reply_comment.map(mapOne) : []
  };
 };
 return list.map(mapOne).filter(x => x.id && x.content);
}

export function installDouyinExecutor({root, all, get, put, now, fetcher = fetch, doctor = null, log = () => {}}) {
 const profileDir = path.join(root, 'data', 'douyin-profile');
 const portFile = path.join(root, 'data', 'douyin-port.json');
 let browserProc = null;
 let debugPort = 0;
 let busy = false;

 const checkState = () => get('douyin-check') || {id: 'douyin-check', connected: false, loggedIn: false, username: '', platformId: '', at: ''};

 function readSavedPortMeta(pFile = portFile) {
  try {
   const j = JSON.parse(readFileSync(pFile, 'utf8'));
   return {port: Number(j?.port) || 0, proxyKey: String(j?.proxyKey || '')};
  } catch { return {port: 0, proxyKey: ''}; }
 }
 function readSavedPort(pFile = portFile) {
  return readSavedPortMeta(pFile).port;
 }
 function savePort(port, pFile = portFile, proxyKey = undefined) {
  try {
   mkdirSync(path.dirname(pFile), {recursive: true});
   const finalProxyKey = proxyKey !== undefined ? proxyKey : readSavedPortMeta(pFile).proxyKey;
   writeFileSync(pFile, JSON.stringify({port, proxyKey: finalProxyKey, at: now()}));
  } catch {}
 }
 async function closeBrowserPort(port) {
  if (!port) return;
  try {
   const r = await fetcher(`http://127.0.0.1:${port}/json/version`, {signal: AbortSignal.timeout(1500)});
   if (!r.ok) return;
   const info = await r.json().catch(() => null);
   if (info?.webSocketDebuggerUrl) {
    const c = new CDPClient(info.webSocketDebuggerUrl);
    await c.connect(3000);
    await c.send('Browser.close').catch(() => {});
    c.close();
   }
  } catch {}
 }

 async function isPortAlive(port) {
  if (!port) return false;
  try {
   const r = await fetcher(`http://127.0.0.1:${port}/json/version`, {signal: AbortSignal.timeout(1500)});
   return r.ok;
  } catch { return false; }
 }

 function pickFallbackAccount(account = null) {
  if (account) return account;
  return all('account').find(a => a.enabled !== false && (a.platform === 'douyin' || String(a.platformId || '').startsWith('dy:'))) || null;
 }

 async function ensureBrowser({visible = true, minimized = true, account = null} = {}) {
  const effAccount = pickFallbackAccount(account);
  const spec = resolveSandboxSpec(root, 'douyin', effAccount);
  const isDefaultSlot = spec.slot === 'default' && !spec.account?.proxyUrl;
  const fixedPort = isDefaultSlot ? Number(process.env.LEAD_DOUYIN_DEBUG_PORT || 9222) : spec.basePort;
  if (isDefaultSlot && await isPortAlive(fixedPort)) {
   debugPort = fixedPort;
   savePort(fixedPort, spec.portFile);
   return fixedPort;
  }
  if (isDefaultSlot && await isPortAlive(debugPort)) return debugPort;
  const savedMeta = readSavedPortMeta(spec.portFile);
  const savedPort = savedMeta.port;
  const expectedProxyKey = spec.account?.proxyUrl ? await ensureLocalProxyBridge(spec.account.proxyUrl).catch(() => '') : 'direct';
  if (await isPortAlive(savedPort)) {
   if (savedMeta.proxyKey && savedMeta.proxyKey === expectedProxyKey) {
    if (isDefaultSlot) debugPort = savedPort;
    return savedPort;
   }
   log('warn', 'douyin', `抖音沙箱 [${spec.slot}] 网络代理已变更（旧：${savedMeta.proxyKey || '旧代理'} → 新：${expectedProxyKey}），正在自动重启沙箱浏览器...`);
   await closeBrowserPort(savedPort);
   await new Promise(r => setTimeout(r, 1000));
  }
  const exe = findSystemBrowser();
  if (!exe) throw Error('未在本机找到 Microsoft Edge 或 Chrome 浏览器，无法启动抖音执行器');
  mkdirSync(spec.profileDir, {recursive: true});

  let localProxyUrl = '';
  if (spec.account?.proxyUrl) {
   if (spec.account.strictProxy !== false) {
    const check = await probeAccountProxy(spec.account).catch(e => ({ok: false, error: e.message}));
    if (!check.ok) {
     throw Error(`抖音账号「${spec.account.name || spec.slot}」专属家宽代理不可达（${check.error || '连接失败'}），已触发断连防泄露保护，阻止国内 IP 裸连发评`);
    }
   }
   localProxyUrl = await ensureLocalProxyBridge(spec.account.proxyUrl);
  }

  const networkArgs = [];
  if (localProxyUrl) {
   networkArgs.push(...buildSandboxEdgeFlags({localProxyUrl, windowSize: spec.windowSize}));
  } else {
   try {
    if (await shouldBypassLocalProxy()) networkArgs.push('--no-proxy-server');
    const report = doctor?.last?.() || null;
    const dnsBroken = report?.issues?.some(i => ['DNS_POLLUTED', 'ADAPTER_DNS_HIJACKED', 'TUN_ADAPTER_LEFT'].includes(i.code));
    if ((dnsBroken || process.env.LEAD_SECURE_DNS === '1') && enableProfileSecureDns(spec.profileDir)) log('warn', 'douyin', '检测到 DNS 异常，已为抖音浏览器启用安全 DNS（阿里/腾讯 DoH）');
   } catch {}
  }
  if (networkArgs.length) log('info', 'douyin', `抖音浏览器 [${spec.slot}] 启动参数：` + networkArgs.join(' '));
  const port = (!isDefaultSlot && fixedPort) ? fixedPort : await pickFreePort();
  const tryPort = async p => {
   const args = [
    `--remote-debugging-port=${p}`,
    `--user-data-dir=${spec.profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    ...networkArgs,
    ...(visible
     ? (minimized
      ? [`--window-size=${spec.windowSize || '1536,864'}`, '--window-position=-3200,-3200', 'https://www.douyin.com/']
      : ['--new-window', `--window-size=${spec.windowSize || '1536,864'}`, 'https://www.douyin.com/'])
     : ['--headless=new', 'about:blank'])
   ];
   browserProc = spawn(exe, args, {stdio: 'ignore', windowsHide: false, detached: true});
   browserProc.unref();
   const deadline = Date.now() + 15000;
   while (Date.now() < deadline) {
    if (await isPortAlive(p)) {
     if (isDefaultSlot) debugPort = p;
     savePort(p, spec.portFile, localProxyUrl || 'direct');
     return p;
    }
    await new Promise(r => setTimeout(r, 300));
   }
   return 0;
  };
  let started = await tryPort(port);
  if (!started) {
   const fallbackPort = await pickFreePort();
   started = await tryPort(fallbackPort);
  }
  if (!started) throw Error('抖音 Edge 浏览器启动超时，请先双击项目目录的「启动抖音浏览器.cmd」后重试');
  return started;
 }

 async function getPageTarget(port) {
  const list = await (await fetcher(`http://127.0.0.1:${port}/json/list`, {signal: AbortSignal.timeout(4000)})).json();
  // 优先复用已打开的标签页，避免调用 /json/new 导致窗口弹出
  const pages = list.filter(t => t.type === 'page' && t.webSocketDebuggerUrl);
  const page = pages.find(t => /^https:\/\/www\.douyin\.com\//.test(t.url || '')) || pages.find(t => /^(about:blank|chrome:\/\/newtab|edge:\/\/newtab)/.test(t.url || '')) || pages[0];
  if (page) return page.webSocketDebuggerUrl;
  const created = await (await fetcher(`http://127.0.0.1:${port}/json/new?https://www.douyin.com/`, {method: 'PUT', signal: AbortSignal.timeout(4000)})).json();
  if (!created?.webSocketDebuggerUrl) throw Error('无法打开抖音浏览器标签页');
  return created.webSocketDebuggerUrl;
 }

 async function withPage(fn, {visible = true, waitIdleMs = 25000, minimized = true, account = null} = {}) {
  const effAccount = pickFallbackAccount(account);
  const deadline = Date.now() + waitIdleMs;
  while (busy) {
   if (Date.now() >= deadline) throw Error('抖音浏览器正在执行其他任务，请稍后重试');
   await new Promise(r => setTimeout(r, 400));
  }
  busy = true;
  let cdp;
  try {
   const port = await ensureBrowser({visible, minimized, account: effAccount});
   const wsUrl = await getPageTarget(port);
   cdp = new CDPClient(wsUrl);
   await cdp.connect();
   await cdp.send('Page.enable');
   await cdp.send('Network.enable');
   await cdp.send('Emulation.setFocusEmulationEnabled', {enabled: true}).catch(() => {});
   if (effAccount) await applyCdpSandboxEmulation(cdp, effAccount);
   return await fn(cdp);
  } finally {
   cdp?.close();
   busy = false;
  }
 }

 async function tryOneClickRelogin(cdp) {
  const result = await cdp.send('Runtime.evaluate', {
   expression: `(() => {
    if (location.origin !== 'https://www.douyin.com') return null;
    const clickPoint = el => {
     const r = el.getBoundingClientRect();
     if (r.width <= 60 || r.height <= 24 || el.matches(':disabled, [aria-disabled="true"]')) return null;
     const x = r.left + r.width / 2;
     const y = r.top + r.height / 2;
     if (!el.contains(document.elementFromPoint(x, y))) return null;
     const s = getComputedStyle(el);
     return s.visibility === 'visible' && Number(s.opacity) > 0 ? {x, y} : null;
    };
    const matches = el => ['一键登录', 'One-click login'].includes((el.innerText || el.value || '').trim());
    for (const selector of ['button, [role="button"], input[type="button"], input[type="submit"]', 'a, div, span']) {
     const el = Array.from(document.querySelectorAll(selector)).reverse().find(el => matches(el) && clickPoint(el));
     if (!el) continue;
     el.click();
     return {clicked: true, point: el.isConnected && matches(el) ? clickPoint(el) : null};
    }
    return null;
   })()`,
   returnByValue: true
  }).catch(() => null);
  const attempt = result?.result?.value;
  if (!attempt?.clicked) return false;
  if (attempt.point) {
   const {x, y} = attempt.point;
   await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', clickCount: 1}).catch(() => {});
   await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button: 'left', clickCount: 1}).catch(() => {});
  }
  await new Promise(r => setTimeout(r, 4000));
  return true;
 }

 async function readLoginInfo(cdp, navigate = false, targetAccount = null) {
  if (navigate) {
   await cdp.send('Page.navigate', {url: 'https://www.douyin.com/'});
   await new Promise(r => setTimeout(r, 3500));
  }
  await tryOneClickRelogin(cdp);
  const cookiesRes = await cdp.send('Network.getCookies', {urls: ['https://www.douyin.com']});
  const cookies = cookiesRes?.cookies || [];
  const hasSession = cookies.some(c => ['sessionid', 'sessionid_ss', 'sid_tt', 'passport_auth_status'].includes(c.name) && c.value);
  let info = {};
  try {
   const evalRes = await cdp.send('Runtime.evaluate', {
    expression: `(() => {
     const ready = document.readyState === 'complete' && /douyin\\.com$/i.test(location.hostname);
     const headerLoginBtn = ready && Array.from(document.querySelectorAll('[data-e2e="login-button"], button')).some(b => {
      const r = b.getBoundingClientRect();
      const t = (b.innerText || '').trim();
      return r.width > 30 && r.height > 18 && r.top >= 0 && r.top < 105 && /^(登录|立即登录|Login|Log in)$/i.test(t);
     });
     const unloginBar = ready && !!document.querySelector('.comment-input-un-login-container');
     const avatar = Array.from(document.querySelectorAll('[data-e2e="user-avatar"] img, header img')).find(i => {
      const r = i.getBoundingClientRect();
      return r.width >= 20 && r.width <= 68 && r.top >= 0 && r.top < 105 && r.left > 480;
     });
     let localNick = '', localUid = '';
     try {
      for (let i = 0; i < localStorage.length; i++) {
       const k = localStorage.key(i) || '';
       if (/user_info|passport|user_detail/i.test(k)) {
        const v = JSON.parse(localStorage.getItem(k) || '{}');
        const u = v?.info || v?.user || v?.data || v;
        if (u?.uid && !localUid) localUid = String(u.uid);
        if (u?.nickname && !localNick) localNick = String(u.nickname);
       }
      }
     } catch {}
     return { title: document.title, ready, hasLoginBtn: Boolean(headerLoginBtn && !avatar), unloginBar, avatarAlt: avatar?.alt || '', localNick, localUid };
    })()`,
    returnByValue: true
   });
   info = evalRes?.result?.value || {};
  } catch {}
  const loggedIn = Boolean(hasSession && !info.hasLoginBtn && !info.unloginBar);
  // 读取真实抖音 uid / 昵称（与评论接口里的 user.uid 一致，核验与防重才能对上）；失败时退回本地缓存或 Cookie 标识
  let profile = {uid: info.localUid || '', nickname: info.localNick || ''};
  if (loggedIn) {
   try {
    const r = await cdp.send('Runtime.evaluate', {
     expression: `(async () => { try { if (!/douyin\\.com$/.test(location.hostname)) return {}; const r = await fetch('/aweme/v1/web/user/profile/self/?device_platform=webapp&aid=6383&channel=channel_pc_web', {credentials: 'include'}); const txt = await r.text(); if (!txt) return {}; const j = JSON.parse(txt); const u = j.user || {}; return {uid: String(u.uid || ''), secUid: String(u.sec_uid || ''), nickname: String(u.nickname || '')}; } catch (e) { return {}; } })()`,
     awaitPromise: true,
     returnByValue: true
    }, 8000);
    const fetched = r?.result?.value || {};
    if (fetched.uid) profile.uid = fetched.uid;
    if (fetched.nickname) profile.nickname = fetched.nickname;
   } catch {}
  }
  const uidCookie = cookies.find(c => c.name === 'uid_tt' || c.name === 'uid_tt_ss')?.value || '';
  const platformId = !loggedIn ? '' : (profile.uid ? profile.uid : uidCookie ? 'dy:' + uidCookie.slice(0, 24) : 'dy:session');
  const cleanAvatarNick = (info.avatarAlt || '').replace(/的?头像$|\s*avatar$/i, '').trim();
  const username = !loggedIn ? '' : (profile.nickname || cleanAvatarNick || targetAccount?.name || '抖音已登录账号');
  const saved = put('check', {
   id: 'douyin-check',
   connected: true,
   loggedIn,
   platformId,
   username,
   error: '',
   at: now()
  });
  if (loggedIn && platformId) {
   let account = (targetAccount?.id && get(targetAccount.id)) || all('account').find(a => a.platformId === platformId) || (profile.uid ? all('account').find(a => a.platform === 'douyin' && String(a.platformId || '').startsWith('dy:')) : null);
   if (!account) {
    account = put('account', {
     id: randomUUID(),
     platform: 'douyin',
     operator: '本机运营',
     name: username || '抖音账号',
     platformId,
     status: '已验证登录',
     verifiedAt: now()
    });
   } else {
    const keepNumericPid = /^\d+$/.test(String(account.platformId || '')) && String(platformId).startsWith('dy:');
    const nextPid = keepNumericPid ? account.platformId : platformId;
    const shouldUpdateName = Boolean(profile.nickname || cleanAvatarNick) && (!account.name || /^(抖音已登录账号|待扫码账号|抖音账号)$/.test(account.name));
    account = put('account', {
     ...account,
     platform: 'douyin',
     platformId: nextPid,
     name: shouldUpdateName ? (profile.nickname || cleanAvatarNick) : account.name,
     status: '已验证登录',
     verifiedAt: now()
    });
   }
   const wf = get('workflow-config');
   if (!wf?.accountId) put('config', {id: 'workflow-config', enabled: wf?.enabled ?? true, accountId: account.id, dailyDraftLimit: wf?.dailyDraftLimit ?? 30, commentExperience: wf?.commentExperience || '', minIntervalSeconds: wf?.minIntervalSeconds ?? 0, maxIntervalSeconds: wf?.maxIntervalSeconds ?? 0, activeHoursEnabled: !!wf?.activeHoursEnabled, activeStartHour: wf?.activeStartHour ?? 9, activeEndHour: wf?.activeEndHour ?? 22});
  }
  return saved;
 }

 async function openLoginWindow({account = null, silent = false} = {}) {
  // 扫码前网络体检：自动修复残留的系统代理 / DNS 缓存（Clash 退出后最常见的“二维码出不来”原因）
  let network = null;
  if (doctor && !account?.proxyUrl) network = await doctor.preflight('douyin').catch(() => null);
  const result = await openLoginWindowInner(account, {silent});
  if (!result.loggedIn && result.qrFallback) {
   const fresh = doctor && !account?.proxyUrl ? await doctor.diagnose({force: true, platforms: ['douyin']}).catch(() => network) : network;
   log('error', 'douyin', '抖音登录二维码未能识别，已返回整页截图', {network: fresh && {issues: fresh.issues, proxy: fresh.proxy, dns: fresh.dns, reachability: fresh.reachability}});
   if (fresh?.issues?.length) result.networkHint = '网络体检：' + summarizeDiagnosis(fresh);
  }
  return result;
 }
 async function openLoginWindowInner(account = null, {silent = false} = {}) {
  return withPage(async cdp => {
   if (!silent) await cdp.send('Page.bringToFront').catch(() => {});
   await cdp.send('Page.navigate', {url: 'https://www.douyin.com/user/self'});
   const clickLogin = async () => {
    const res = await cdp.send('Runtime.evaluate', {
     expression: `(() => {
      const el = Array.from(document.querySelectorAll('button')).find(b => {
       const t = (b.innerText || '').trim();
       if (!/login|登录/i.test(t)) return false;
       const r = b.getBoundingClientRect();
       return r.width > 30 && r.height > 20 && r.top >= 0 && r.top < 120;
      });
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
     })()`,
     returnByValue: true
    }).catch(() => null);
    const p = res?.result?.value;
    if (!p || !Number.isFinite(p.x)) return false;
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: p.x, y: p.y}).catch(() => {});
    await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1}).catch(() => {});
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1}).catch(() => {});
    return true;
   };
   // 先等待顶部「登录 / Login」按钮出现且页面加载稳定
   let foundBtn = false;
   const waitBtnUntil = Date.now() + 14000;
   while (Date.now() < waitBtnUntil) {
    await new Promise(r => setTimeout(r, 800));
    const statusNow = await readLoginInfo(cdp, false);
    if (statusNow.loggedIn) return {...statusNow, qrImage: ''};
    const readyRes = await cdp.send('Runtime.evaluate', {
     expression: `document.readyState === 'complete' && Array.from(document.querySelectorAll('button')).some(b => /login|登录/i.test((b.innerText || '').trim()) && b.getBoundingClientRect().top < 120 && b.getBoundingClientRect().width > 30)`,
     returnByValue: true
    }).catch(() => null);
    if (readyRes?.result?.value) { foundBtn = true; break; }
   }
   if (foundBtn) {
    await new Promise(r => setTimeout(r, 1200));
    await clickLogin();
   }
   // 智能等待高清二维码渲染完成（最多 12 秒；若 4 秒仍未弹出登录框则自动补点一次）
   let qrImage = '';
   let retriedClick = false;
   const waitQrStart = Date.now();
   const waitQrUntil = waitQrStart + 12000;
   while (Date.now() < waitQrUntil && !qrImage) {
    await new Promise(r => setTimeout(r, 800));
    try {
     const evalQr = await cdp.send('Runtime.evaluate', {
      expression: `(() => {
       const modalVisible = /Scan to Log In|扫码登录|抖音App/i.test(document.body?.innerText || '');
       const imgs = Array.from(document.querySelectorAll('img'));
       const qrImg = imgs.find(i => {
        const r = i.getBoundingClientRect();
        return i.complete && i.naturalWidth >= 100 && r.width >= 110 && r.width <= 340 && Math.abs(r.width - r.height) < 25 && r.left > 180 && r.top > 120 && (
         (i.src && i.src.startsWith('data:image/')) ||
         /二维码|qrcode|qr/i.test((i.alt || '') + ' ' + (i.className || '') + ' ' + (i.parentElement?.className || ''))
        );
       });
       if (qrImg) {
        const r = qrImg.getBoundingClientRect();
        return { modalVisible, src: qrImg.src?.startsWith('data:image/') ? qrImg.src : '', rect: { x: Math.max(0, r.left - 14), y: Math.max(0, r.top - 14), width: r.width + 28, height: r.height + 28 } };
       }
       const canvases = Array.from(document.querySelectorAll('canvas'));
       const qrCanvas = canvases.find(c => {
        const r = c.getBoundingClientRect();
        return r.width >= 110 && r.width <= 340 && Math.abs(r.width - r.height) < 25 && r.left > 180 && r.top > 120;
       });
       if (qrCanvas) {
        const r = qrCanvas.getBoundingClientRect();
        return { modalVisible, src: '', rect: { x: Math.max(0, r.left - 14), y: Math.max(0, r.top - 14), width: r.width + 28, height: r.height + 28 } };
       }
       return { modalVisible, src: '', rect: null };
      })()`,
      returnByValue: true
     });
     const found = evalQr?.result?.value;
     if (!found?.modalVisible && !retriedClick && Date.now() - waitQrStart > 3500) {
      retriedClick = true;
      await clickLogin();
      continue;
     }
     if (found?.src) {
      qrImage = found.src;
     } else if (found?.rect) {
      await new Promise(r => setTimeout(r, 600));
      const shot = await cdp.send('Page.captureScreenshot', {format: 'png', clip: {...found.rect, scale: 1}});
      if (shot?.data) qrImage = 'data:image/png;base64,' + shot.data;
     }
    } catch {}
   }
   let qrFallback = false;
   if (!qrImage) {
    qrFallback = true;
    try {
     const shot = await cdp.send('Page.captureScreenshot', {format: 'png'});
     if (shot?.data) qrImage = 'data:image/png;base64,' + shot.data;
    } catch {}
   }
   const finalStatus = await readLoginInfo(cdp, false, account);
   return {...finalStatus, qrImage, qrFallback};
  }, {visible: true, account});
 }

 async function checkLogin({launch = false, account = null} = {}) {
  const effAccount = pickFallbackAccount(account);
  const spec = resolveSandboxSpec(root, 'douyin', effAccount);
  const isDefaultSlot = spec.slot === 'default' && !spec.account?.proxyUrl;
  const fixedPort = isDefaultSlot ? Number(process.env.LEAD_DOUYIN_DEBUG_PORT || 9222) : spec.basePort;
  let activePort = 0;
  if (isDefaultSlot && await isPortAlive(fixedPort)) activePort = fixedPort;
  else if (isDefaultSlot && await isPortAlive(debugPort)) activePort = debugPort;
  else if (await isPortAlive(readSavedPort(spec.portFile))) activePort = readSavedPort(spec.portFile);
  if (!activePort && launch && existsSync(spec.profileDir)) {
   // 自动任务：浏览器被关掉时用同一个持久化配置目录重新拉起（最小化）
   try {
    activePort = await ensureBrowser({visible: true, minimized: true, account});
    log('info', 'douyin', `抖音浏览器 [${spec.slot}] 未运行，已自动以最小化方式重新启动`);
    await new Promise(r => setTimeout(r, 4000));
    return withPage(cdp => readLoginInfo(cdp, true, account), {visible: true, minimized: true, account});
   } catch (error) {
    log('error', 'douyin', '自动启动抖音浏览器失败：' + error.message);
   }
  }
  if (!activePort) {
   return put('check', {id: 'douyin-check', connected: false, loggedIn: false, platformId: '', username: '', error: '请点击「打开沙箱窗口扫码」或双击项目目录的「启动抖音浏览器.cmd」打开可见 Edge 窗口后，再点检查登录', at: now()});
  }
  if (isDefaultSlot) debugPort = activePort;
  savePort(activePort, spec.portFile);
  return withPage(cdp => readLoginInfo(cdp, false, effAccount), {visible: true, minimized: true, account: effAccount});
 }

 async function searchVideos({keyword, maxNotes = 8, page = 1, account = null} = {}) {
  return withPage(async cdp => {
   // 确保当前页面在 douyin.com 域下，复用页面内字节官方 bdms 运行时自动签名 fetch
   const hostRes = await cdp.send('Runtime.evaluate', {expression: 'location.hostname', returnByValue: true}).catch(() => null);
   if (!/douyin\.com$/i.test(hostRes?.result?.value || '')) {
    await cdp.send('Page.navigate', {url: 'https://www.douyin.com/'});
    await new Promise(r => setTimeout(r, 3800));
   }
   await tryOneClickRelogin(cdp);
   const kw = JSON.stringify(String(keyword || '').trim());
   const count = Math.min(20, Math.max(8, Number(maxNotes) || 8));
   const offset = Math.max(0, (Math.max(1, Number(page) || 1) - 1) * count);
   const captured = [];
   const seenIds = new Set();
   let hasMore = false;
   const addSearchResponse = rawText => {
    for (const parsed of parseDouyinJsonChunks(rawText)) {
     if (parsed?.has_more === 1 || parsed?.has_more === true) hasMore = true;
     for (const item of normalizeDouyinSearchPayload(parsed, keyword)) {
      if (!item?.id || seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      captured.push(item);
     }
    }
   };
   const fetchSearch = async (itemOnly = false) => {
    const evalRes = await cdp.send('Runtime.evaluate', {
     expression: `(async () => {
      const kw = encodeURIComponent(${kw});
      const urls = [
       '/aweme/v1/web/search/item/?device_platform=webapp&aid=6383&channel=channel_pc_web&search_channel=aweme_video_web&keyword=' + kw + '&search_source=normal_search&query_correct_type=1&is_filter_search=0&offset=${offset}&count=${count}',
       '/aweme/v1/web/general/search/single/?device_platform=webapp&aid=6383&channel=channel_pc_web&search_channel=aweme_general&enable_history=1&keyword=' + kw + '&search_source=normal_search&query_correct_type=1&is_filter_search=0&offset=${offset}&count=${count}'
      ];
      const bodies = [];
      for (const u of (${itemOnly} ? urls.slice(0, 1) : urls)) {
       try {
        const r = await fetch(u, { credentials: 'include', signal: AbortSignal.timeout(8500) });
        const txt = await r.text();
        if (txt && txt.length > 50) bodies.push(txt);
        if (bodies.length && txt.includes('aweme_id')) break;
       } catch {}
      }
      return bodies;
     })()`,
     awaitPromise: true,
     returnByValue: true
    }, 20000).catch(() => null);
    for (const rawText of evalRes?.result?.value || []) addSearchResponse(rawText);
   };
   await fetchSearch();
   // 兜底：若直接页内 fetch 被字节前端签名拦截返回空包，自动静默跳转真实搜索页抓包并解析视频卡片
   if (!captured.length) {
    const searchReqIds = [];
    const offSearch = cdp.on('Network.responseReceived', params => {
     const u = params?.response?.url || '';
     if (u.includes('/aweme/v1/web/search/item') || u.includes('/aweme/v1/web/general/search/single')) {
      searchReqIds.push(params.requestId);
     }
    });
    try {
     const searchUrl = `https://www.douyin.com/search/${encodeURIComponent(String(keyword || '').trim())}?type=video`;
     await cdp.send('Page.navigate', {url: searchUrl}, 30000);
     const waitUntil = Date.now() + 9000;
     while (Date.now() < waitUntil && !searchReqIds.length) {
      await new Promise(r => setTimeout(r, 500));
     }
     await new Promise(r => setTimeout(r, 1200));
     if (await tryOneClickRelogin(cdp)) await fetchSearch(true);
     for (const reqId of searchReqIds) {
      try {
       const bRes = await cdp.send('Network.getResponseBody', {requestId: reqId}, 5000);
       const txt = bRes?.base64Encoded ? Buffer.from(bRes.body, 'base64').toString('utf8') : (bRes?.body || '');
       addSearchResponse(txt);
      } catch {}
     }
     if (!captured.length) {
      const domCards = await cdp.send('Runtime.evaluate', {
       expression: String.raw`(() => {
        const cards = new Map();
        const add = (id, text = '') => {
         const title = text.replace(/\s+/g, ' ').trim().slice(0, 120);
         if (!cards.has(id) || (!cards.get(id).title && title)) cards.set(id, {id, title});
        };
        for (const el of document.querySelectorAll('a[href*="/video/"], [id*="waterfall_item_"]')) {
         const m = (el.getAttribute('href') || '').match(/\/video\/(\d{15,22})(?!\d)/) || el.id.match(/waterfall_item_(\d{18,20})(?!\d)/);
         if (m) add(m[1], el.innerText || '');
        }
        for (const script of document.scripts) {
         const text = script.textContent.replace(/\\+"/g, '"');
         for (const m of text.matchAll(/waterfall_item_(\d{18,20})(?!\d)|"aweme_id"\s*:\s*"(\d{18,20})"/g)) add(m[1] || m[2]);
        }
        return Array.from(cards.values());
       })()`,
       returnByValue: true
      }).catch(() => null);
      for (const card of domCards?.result?.value || []) {
       if (!card.id || seenIds.has(card.id)) continue;
       seenIds.add(card.id);
       captured.push({id: card.id, note_card: {display_title: card.title || keyword, user: {nickname: ''}}});
      }
     }
    } finally {
     offSearch();
    }
   }
   if (!captured.length) throw Error('抖音搜索未获取到视频列表（可能登录态失效或触发了风控验证，请重新扫码登录）');
   return {items: captured.slice(0, maxNotes), has_more: hasMore};
  }, {visible: true, minimized: true, account});
 }

 async function videoComments({awemeId, maxComments = 40, account = null} = {}) {
  return withPage(async cdp => {
   const comments = [];
   const videoId = String(awemeId);
   let noteInfo = {id: videoId, title: '', desc: '', user_info: {user_id: '', nickname: ''}};
   const origin = 'https://www.douyin.com';
   const originRes = await cdp.send('Runtime.evaluate', {expression: 'location.origin', returnByValue: true}).catch(() => null);
   if (originRes?.result?.value !== origin) {
    await cdp.send('Page.navigate', {url: `${origin}/`});
    await new Promise(r => setTimeout(r, 3500));
   }
   const get = async endpoint => {
    const res = await cdp.send('Runtime.evaluate', {
     expression: `new Promise(resolve => {
      if (location.origin !== ${JSON.stringify(origin)}) return resolve(null);
      const xhr = new XMLHttpRequest();
      xhr.open('GET', ${JSON.stringify(endpoint)}, true);
      xhr.withCredentials = true;
      xhr.timeout = 10000;
      xhr.onload = () => resolve({status: xhr.status, text: xhr.responseText || '', verify: !!xhr.getResponseHeader('x-tt-verify-passport-decision')});
      xhr.onerror = xhr.ontimeout = xhr.onabort = () => resolve(null);
      xhr.send();
     })`,
     awaitPromise: true,
     returnByValue: true
    }, 15000).catch(() => null);
    return res?.result?.value;
   };
   const denied = res => res?.verify || [401, 403, 429].includes(res?.status);
   const requestBase = 'device_platform=webapp&aid=6383&channel=channel_pc_web&aweme_id=' + encodeURIComponent(videoId);
   const detail = await get('/aweme/v1/web/aweme/detail/?' + requestBase);
   if (denied(detail)) throw Object.assign(Error('抖音拒绝读取视频详情或要求验证，请在抖音页面确认'), {verificationRequired: true});
   try {
    const aweme = JSON.parse(detail?.text || '{}')?.aweme_detail;
    if (aweme) {
     noteInfo = {
      id: String(aweme.aweme_id || videoId),
      title: String(aweme.desc || '').slice(0, 120),
      desc: String(aweme.desc || ''),
      user_info: {user_id: String(aweme.author?.uid || aweme.author?.sec_uid || ''), nickname: String(aweme.author?.nickname || '')}
     };
    }
   } catch {}
   const seen = new Set();
   const addBatch = batch => {
    for (const c of batch) {
     if (comments.length >= maxComments) break;
     if (seen.has(c.id)) continue;
     seen.add(c.id);
     comments.push(c);
    }
   };
   let cursor = 0;
   let needsPage = false;
   for (let page = 0; page < 3 && comments.length < maxComments; page++) {
    const res = await get('/aweme/v1/web/comment/list/?' + requestBase + `&cursor=${cursor}&count=20&item_type=0`);
    if (denied(res)) throw Object.assign(Error('抖音拒绝读取评论或要求验证，请在抖音页面确认'), {verificationRequired: true});
    if (!res?.text?.trim()) {
     needsPage = !comments.length;
     break;
    }
    let parsed;
    try { parsed = JSON.parse(res.text); } catch { break; }
    if (Number(parsed?.status_code || 0) !== 0) break;
    const batch = normalizeDouyinCommentsPayload(parsed);
    addBatch(batch);
    if (!batch.length && !Array.isArray(parsed?.comments) && !comments.length) needsPage = true;
    if (!parsed?.has_more || !batch.length) break;
    cursor = Number(parsed.cursor) || (cursor + 20);
    await new Promise(r => setTimeout(r, 600));
   }
   if (needsPage) {
    // 仅回读目标视频页面自然发出的评论列表请求，不重放请求。
    const pending = new Set();
    const completed = [];
    const offResponse = cdp.on('Network.responseReceived', ({requestId, response}) => {
     try {
      const url = new URL(response.url);
      if (url.origin === origin && url.pathname.replace(/\/$/, '') === '/aweme/v1/web/comment/list' &&
          url.searchParams.get('aweme_id') === videoId && response.status >= 200 && response.status < 300 &&
          !Object.entries(response.headers || {}).some(([key, value]) => key.toLowerCase() === 'x-tt-verify-passport-decision' && value)) {
       pending.add(requestId);
      }
     } catch {}
    });
    const offFinished = cdp.on('Network.loadingFinished', ({requestId}) => {
     if (pending.delete(requestId)) completed.push(requestId);
    });
    try {
     const nav = await cdp.send('Page.navigate', {url: `${origin}/video/${encodeURIComponent(videoId)}`}, 15000);
     if (!nav?.errorText) {
      const deadline = Date.now() + 10000;
      let receivedList = false;
      while (Date.now() < deadline && !receivedList && comments.length < maxComments) {
       const requestId = completed.shift();
       if (!requestId) {
        await new Promise(r => setTimeout(r, 200));
        continue;
       }
       try {
        const body = await cdp.send('Network.getResponseBody', {requestId}, Math.max(1, Math.min(3000, deadline - Date.now())));
        const text = body?.base64Encoded ? Buffer.from(body.body, 'base64').toString('utf8') : body?.body;
        for (const parsed of parseDouyinJsonChunks(text || '')) {
         if (Number(parsed?.status_code || 0) !== 0) continue;
         const batch = normalizeDouyinCommentsPayload(parsed);
         addBatch(batch);
         if (batch.length || Array.isArray(parsed?.comments)) receivedList = true;
        }
       } catch {}
      }
     }
    } finally {
     offFinished();
     offResponse();
    }
    if (!comments.length) {
     // 回退打开视频页后若被抖音拦到「验证码中间页」，立即抛出 verificationRequired，交给上层暂停并提示人工处理（绝不自动滑块）
     const pageTxt = await cdp.send('Runtime.evaluate', {expression: `(document.title + ' ' + (document.body?.innerText || '')).replace(/\\s+/g, ' ').slice(0, 300)`, returnByValue: true}).catch(() => null);
     if (isDouyinVerifyPage(pageTxt?.result?.value)) {
      throw Object.assign(Error('抖音弹出图片/滑块验证码（验证码中间页），请在多账号沙箱点「拉回桌面介入」手动完成后再「藏回后台」'), {verificationRequired: true, code: 'DOUYIN_CAPTCHA'});
     }
    }
   }
   return {note: noteInfo, comments, has_more: false};
  }, {visible: true, minimized: true, account});
 }

 async function replyComment({awemeId, replyId = '', content, account = null} = {}) {
  if (!awemeId || !content) throw Object.assign(Error('缺少抖音视频 ID 或回复正文'), {definitelyUnsent: true});
  let submitAttempted = false;
  try {
   return await withPage(async cdp => {
    const videoUrl = `https://www.douyin.com/video/${encodeURIComponent(String(awemeId))}`;
    const curUrlRes = await cdp.send('Runtime.evaluate', {expression: 'location.href', returnByValue: true}).catch(() => null);
    const curUrl = String(curUrlRes?.result?.value || '');
    if (!curUrl.includes(`/video/${awemeId}`)) {
     await cdp.send('Page.navigate', {url: videoUrl}, 35000);
     await new Promise(r => setTimeout(r, 4500));
    }

   // 监听抖音原生评论发布接口响应
   const publishResponses = [];
   const offRecv = cdp.on('Network.responseReceived', params => {
    const u = params?.response?.url || '';
    if (u.includes('/aweme/v1/web/comment/publish')) {
     const headers = params?.response?.headers || {};
     const verifyHeader = headers['x-tt-verify-passport-decision'] || headers['X-Tt-Verify-Passport-Decision'] || '';
     publishResponses.push({
      requestId: params.requestId,
      status: params.response.status,
      verifyHeader
     });
    }
   });

   try {
    let prep = {found: false};
    let unloginHits = 0;
    let reloginTried = false;
    let boxDeadline = Date.now() + 20000;
    while (Date.now() < boxDeadline && !prep.found) {
     const boxPrep = await cdp.send('Runtime.evaluate', {
      expression: `(() => {
       try {
        document.querySelectorAll('video').forEach(v => { v.muted = true; v.pause(); });
        // 抖音 2026 新版视频页评论区位于内层滚动容器 .route-scroll-container 首屏下方，仅在还在顶部时滚下去触发懒加载
        document.querySelectorAll('.route-scroll-container, .parent-route-container, div, main').forEach(el => {
         if (el.scrollHeight > el.clientHeight + 80 && el.clientWidth > 400 && el.scrollTop < 320) {
          el.scrollTop = 620;
         }
        });
        window.__dyTargetReplyId = ${JSON.stringify(String(replyId || ''))};
        window.__dyTargetAwemeId = ${JSON.stringify(String(awemeId))};
        if (!window.__dyReplyHookInstalled) {
         window.__dyReplyHookInstalled = true;
         const origOpen = XMLHttpRequest.prototype.open;
         const origSend = XMLHttpRequest.prototype.send;
         XMLHttpRequest.prototype.open = function(method, url, ...rest) {
          this.__dyUrl = String(url || '');
          return origOpen.call(this, method, url, ...rest);
         };
         XMLHttpRequest.prototype.send = function(body) {
          try {
           if (this.__dyUrl && this.__dyUrl.includes('/aweme/v1/web/comment/publish') && typeof body === 'string') {
            const params = new URLSearchParams(body);
            if (window.__dyTargetReplyId && !params.get('reply_id')) {
             params.set('reply_id', window.__dyTargetReplyId);
            }
            if (window.__dyTargetAwemeId) {
             params.set('aweme_id', window.__dyTargetAwemeId);
            }
            body = params.toString();
           }
          } catch {}
          return origSend.call(this, body);
         };
        }
        const unloginEl = document.querySelector('.comment-input-un-login-container');
        if (unloginEl && unloginEl.getBoundingClientRect().width > 50) {
         return { found: false, unlogged: true, diag: 'unloginBar=' + (unloginEl.innerText || '').trim().slice(0, 60) };
        }
        const isExcluded = n => !n || Boolean(n.closest('.xgplayer, [class*="danmaku"], [class*="Danmaku"], [class*="un-login"], header, [data-e2e*="search"], .semi-modal'));
        const selectors = [
         '.comment-input-inner-container .public-DraftEditor-content',
         '.comment-input-inner-container [contenteditable="true"]',
         '.comment-input-inner-container [contenteditable]',
         '.public-DraftEditor-content[contenteditable="true"]',
         '.public-DraftEditor-content',
         '[data-e2e="comment-input"] [contenteditable]',
         '[role="textbox"][contenteditable]',
         '[contenteditable="true"]',
         '[contenteditable="plaintext-only"]',
         '.comment-input-inner-container textarea',
         '[data-e2e="comment-input"] textarea',
         'textarea'
        ];
        let box = null;
        for (const s of selectors) {
         const list = Array.from(document.querySelectorAll(s));
         const el = list.find(n => n.getBoundingClientRect().width > 20 && !isExcluded(n));
         if (el) { box = el; break; }
        }
        if (!box && document.activeElement && !isExcluded(document.activeElement)) {
         const ae = document.activeElement;
         if ((ae.isContentEditable || ae.tagName === 'TEXTAREA') && ae.getBoundingClientRect().width > 20) box = ae;
        }
        if (!box) {
         const placeholder = Array.from(document.querySelectorAll('.comment-input-inner-container, [data-e2e="comment-input"], [class*="comment-input"]')).find(n => {
          const cls = String(n.className || '');
          return n.getBoundingClientRect().width > 80 && !/un-login/i.test(cls) && !isExcluded(n);
         });
         if (placeholder) {
          placeholder.scrollIntoView({block: 'center'});
          placeholder.click();
          const r = placeholder.getBoundingClientRect();
          const innerSample = placeholder.innerHTML.replace(/\s+/g, ' ').slice(0, 180);
          return {
           found: false,
           clickPlaceholder: { x: Math.round(r.left + 60), y: Math.round(r.top + r.height / 2) },
           diag: 'placeholder=' + String(placeholder.className || '').slice(0, 60) + '|html=' + innerSample
          };
         }
         const icon = document.querySelector('[data-e2e="feed-comment-icon"]');
         if (icon && icon.getBoundingClientRect().width > 5) icon.click();
         const bodyTxt = (document.body?.innerText || '').replace(/\s+/g, ' ').slice(0, 100);
         return { found: false, diag: 'title=' + document.title + '|url=' + location.pathname + '|txt=' + bodyTxt };
        }
        box.scrollIntoView({block: 'center'});
        box.focus();
        box.click();
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(box);
        sel.removeAllRanges();
        sel.addRange(range);
        const rect = box.getBoundingClientRect();
        return { found: true, x: Math.round(rect.left + Math.min(80, rect.width / 2)), y: Math.round(rect.top + rect.height / 2) };
       } catch (e) {
        return { found: false, diag: 'err=' + e.message };
       }
      })()`,
      returnByValue: true
     }).catch(() => null);
     prep = boxPrep?.result?.value || {found: false};
     if (prep.unlogged) {
      if (!reloginTried) {
       reloginTried = true;
       if (await tryOneClickRelogin(cdp)) {
        boxDeadline = Date.now() + 20000;
        continue;
       }
      }
      unloginHits++;
      if (unloginHits >= 2) {
       put('check', {id: 'douyin-check', connected: true, loggedIn: false, platformId: '', username: '', error: '登录态已过期', at: now()});
       throw Object.assign(Error('抖音当前沙箱登录态已过期（页面显示需登录后评论），请重新扫码登录'), {code: 'LOGIN_REQUIRED', definitelyUnsent: true});
      }
     }
     if (!prep.found && prep.clickPlaceholder) {
      await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', x: prep.clickPlaceholder.x, y: prep.clickPlaceholder.y, button: 'left', clickCount: 1}).catch(() => {});
      await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: prep.clickPlaceholder.x, y: prep.clickPlaceholder.y, button: 'left', clickCount: 1}).catch(() => {});
     }
     if (!prep.found) await new Promise(r => setTimeout(r, 900));
    }

    if (!prep.found) {
     if (/验证码中间页|滑块|请完成下列验证|Verify to continue/i.test(String(prep.diag || ''))) {
      throw Object.assign(Error('抖音页面弹出访问滑块验证（IP触发风控）：' + (prep.diag || '')), {definitelyUnsent: true, verificationRequired: true});
     }
     throw Object.assign(Error('未找到抖音评论输入框（' + (prep.diag || '视频可能已关闭评论或页面仍在加载') + '）'), {definitelyUnsent: true});
    }
    if (prep.found) {
     submitAttempted = true;
     // 2. 通过真实鼠标点击 + 真实键盘输入写入抖音原生 Draft.js 评论框，触发完整的字节官方前端事件链与 35+ 指纹参数签名
     if (prep.x > 0 && prep.y > 0) {
      await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', x: prep.x, y: prep.y, button: 'left', clickCount: 1}).catch(() => {});
      await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: prep.x, y: prep.y, button: 'left', clickCount: 1}).catch(() => {});
      await new Promise(r => setTimeout(r, 250));
     }
     await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8}).catch(() => {});
     await cdp.send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8}).catch(() => {});
     await cdp.send('Input.insertText', {text: String(content)});
     await new Promise(r => setTimeout(r, 750));

     // 3. 优先点击抖音原生评论发送按钮（兼容中英文 UI 及右侧图标按钮），并辅以真实 Enter 键提交
     await cdp.send('Runtime.evaluate', {
      expression: `(() => {
       try {
        const box = Array.from(document.querySelectorAll('.public-DraftEditor-content, [contenteditable="true"], [contenteditable], textarea')).find(n => n.getBoundingClientRect().width > 20 && !n.closest('.xgplayer, header, .semi-modal'));
        const root = (box && (box.closest('.comment-input-inner-container') || box.closest('[data-e2e="comment-input"]') || box.parentElement?.parentElement?.parentElement)) || document;
        const btns = Array.from(root.querySelectorAll('span, div, button')).filter(el => {
         const r = el.getBoundingClientRect();
         if (r.width < 14 || r.width > 96 || r.height < 14 || r.height > 60) return false;
         const cls = String(el.className || '');
         const txt = (el.innerText || '').trim();
         return txt === '发送' || txt === '发布' || /^(post|send)$/i.test(txt) || /submit|send|enter|right-ct/i.test(cls) || (el.querySelector('svg') && r.left > (box?.getBoundingClientRect().right || 0) - 90);
        });
        if (btns.length) btns[btns.length - 1].click();
       } catch {}
      })()`
     }).catch(() => {});
     await new Promise(r => setTimeout(r, 350));
     if (!publishResponses.length) {
      await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13}).catch(() => {});
      await cdp.send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13}).catch(() => {});
     }

     const waitUntil = Date.now() + 7500;
     while (Date.now() < waitUntil && !publishResponses.length) {
      await new Promise(r => setTimeout(r, 350));
     }
    }

    let res = null;
    if (publishResponses.length) {
     const last = publishResponses[publishResponses.length - 1];
     let txt = '';
     try {
      const bRes = await cdp.send('Network.getResponseBody', {requestId: last.requestId}, 6000);
      txt = bRes?.base64Encoded ? Buffer.from(bRes.body, 'base64').toString('utf8') : (bRes?.body || '');
     } catch {}
     res = {status: last.status, txt, verifyHeader: last.verifyHeader};
    } else {
     // 4. 兜底：若页面 DOM 评论框未渲染，则借用页面内真实请求的完整查询参数串发起 XHR
     const payload = JSON.stringify({awemeId: String(awemeId), replyId: String(replyId || ''), text: String(content)});
     const evalRes = await cdp.send('Runtime.evaluate', {
      expression: `(async () => {
       const p = ${payload};
       let query = 'device_platform=webapp&aid=6383&channel=channel_pc_web';
       try {
        const entries = performance.getEntriesByType('resource').map(e => e.name).filter(u => u.includes('/aweme/v1/web/') && u.includes('device_platform=webapp'));
        if (entries.length) {
         const u = new URL(entries[entries.length - 1]);
         u.searchParams.delete('a_bogus');
         u.searchParams.delete('cursor');
         u.searchParams.delete('count');
         u.searchParams.delete('item_type');
         query = u.searchParams.toString() || query;
        }
       } catch {}
       let csrfToken = '';
       try {
        const hr = await fetch('/aweme/v1/web/comment/publish', {
         method: 'HEAD',
         credentials: 'include',
         headers: { 'x-secsdk-csrf-request': '1', 'x-secsdk-csrf-version': '1.2.22' }
        });
        const rawCsrf = hr.headers.get('x-ware-csrf-token') || '';
        csrfToken = rawCsrf.split(',')[1] || '';
       } catch {}
       const body = new URLSearchParams();
       body.set('aweme_id', p.awemeId);
       body.set('text', p.text);
       body.set('comment_send_celltime', String(3200 + Math.floor(Math.random() * 2800)));
       body.set('comment_video_follow', 'false');
       body.set('one_level_comment_rank', '-1');
       body.set('paste_edit_method', 'non_paste');
       if (p.replyId) body.set('reply_id', p.replyId);
       return await new Promise(resolve => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/aweme/v1/web/comment/publish?' + query, true);
        xhr.withCredentials = true;
        xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded; charset=UTF-8');
        if (csrfToken) xhr.setRequestHeader('x-secsdk-csrf-token', csrfToken);
        xhr.onload = () => resolve({
         status: xhr.status,
         txt: xhr.responseText || '',
         verifyHeader: xhr.getResponseHeader('x-tt-verify-passport-decision') || ''
        });
        xhr.onerror = () => resolve({ status: 0, txt: '', verifyHeader: '' });
        xhr.send(body.toString());
       });
      })()`,
      awaitPromise: true,
      returnByValue: true
     }, 20000);
     res = evalRes?.result?.value || {};
    }

    if (res?.verifyHeader) {
     await cdp.send('Page.bringToFront').catch(() => {});
     throw Object.assign(Error('抖音触发评论二次身份验证（账号保护）：请在抖音窗口中手动发一条评论完成验证，完成后点击任务卡片「已完成验证 · 立即重试失败评论」即可继续'), {definitelyUnsent: true, verificationRequired: true});
    }
    let parsed = {};
    try { parsed = JSON.parse(res?.txt || '{}'); } catch {}
    if (!res?.status || res.status >= 500 || (res.status === 200 && !res.txt)) {
     throw Object.assign(Error(`抖音提交响应异常：HTTP ${res?.status || 0}（可能已写入平台，需回读核验）`), {uncertain: true});
    }
    if (res.status !== 200) {
     throw Object.assign(Error(`抖音明确拒绝发布：HTTP ${res.status}`), {definitelyUnsent: res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429});
    }
    if (parsed?.status_code && parsed.status_code !== 0) {
     throw Object.assign(Error('抖音明确拒绝发布：' + (parsed.status_msg || parsed.status_code)), {definitelyUnsent: true});
    }
    const cid = String(parsed?.comment?.cid || '');
    return {ok: true, cid, raw: parsed};
   } finally {
    offRecv();
   }
  }, {visible: true, minimized: true, account});
  } catch (err) {
   if (!submitAttempted && err && typeof err === 'object') err.definitelyUnsent = true;
   throw err;
  }
 }

 // 读取评论线程用于发布后核验与回复回收：
 //  - commentId 为空：读取视频一级评论（含接口自带的部分回复）
 //  - commentId 不为空：读取该条评论下的全部回复（/comment/list/reply/），parentId 指向该评论
 async function readThread({awemeId, commentId = '', maxPages = 3, account = null} = {}) {
  return withPage(async cdp => {
   const hostRes = await cdp.send('Runtime.evaluate', {expression: 'location.hostname', returnByValue: true}).catch(() => null);
   if (!/douyin\.com$/i.test(hostRes?.result?.value || '')) {
    await cdp.send('Page.navigate', {url: 'https://www.douyin.com/'});
    await new Promise(r => setTimeout(r, 3500));
   }
   const rows = [], seen = new Set();
   const push = (c, parentId) => {
    const id = String(c.cid || '');
    if (!id || seen.has(id)) return;
    seen.add(id);
    const u = c.user || {};
    const replyTo = String(c.reply_to_reply_id || '');
    rows.push({id, comment_id: id, content: String(c.text || ''), create_time: Number(c.create_time || 0), parentId,
     target_comment_id: replyTo && replyTo !== '0' ? replyTo : (parentId || ''), user_info: {user_id: String(u.uid || ''), nickname: String(u.nickname || '')}});
    for (const r of c.reply_comment || []) push(r, id);
   };
   let cursor = 0;
   for (let page = 0; page < maxPages; page++) {
    const endpoint = commentId
     ? `/aweme/v1/web/comment/list/reply/?device_platform=webapp&aid=6383&channel=channel_pc_web&item_id=${encodeURIComponent(awemeId)}&comment_id=${encodeURIComponent(commentId)}&cursor=${cursor}&count=20`
     : `/aweme/v1/web/comment/list/?device_platform=webapp&aid=6383&channel=channel_pc_web&aweme_id=${encodeURIComponent(awemeId)}&cursor=${cursor}&count=20&item_type=0`;
    const res = await cdp.send('Runtime.evaluate', {
     expression: `(async () => { const r = await fetch(${JSON.stringify(endpoint)}, {credentials: 'include'}); return await r.text(); })()`,
     awaitPromise: true, returnByValue: true
    }, 15000);
    let parsed = {};
    try { parsed = JSON.parse(res?.result?.value || '{}'); } catch { throw Error('抖音评论接口返回异常，可能触发风控'); }
    if (parsed.status_code && parsed.status_code !== 0) throw Error('抖音评论读取失败：' + (parsed.status_msg || parsed.status_code));
    for (const c of parsed.comments || []) push(c, commentId || '');
    if (!parsed.has_more || !(parsed.comments || []).length) break;
    cursor = Number(parsed.cursor) || cursor + 20;
    await new Promise(r => setTimeout(r, 500));
   }
   return rows;
  }, {visible: true, minimized: true, account});
 }

 async function diagnosePage({url = '', scroll = true, account = null} = {}) {
  return withPage(async cdp => {
   if (url) {
    await cdp.send('Page.navigate', {url: String(url)}, 35000);
    await new Promise(r => setTimeout(r, 5000));
   }
   const login = await readLoginInfo(cdp, false, account);
   const domRes = await cdp.send('Runtime.evaluate', {
    expression: `(async () => {
     document.querySelectorAll('video').forEach(v => { v.muted = true; v.pause(); });
     if (${scroll ? 'true' : 'false'}) {
      document.querySelectorAll('.route-scroll-container, .parent-route-container, div, main').forEach(el => {
       if (el.scrollHeight > el.clientHeight + 80 && el.clientWidth > 400 && el.scrollTop < 320) el.scrollTop = 620;
      });
      await new Promise(r => setTimeout(r, 1800));
     }
     const editables = Array.from(document.querySelectorAll('[contenteditable], textarea, .comment-input-inner-container, .comment-input-un-login-container, [data-e2e*="comment-input"]')).map(el => {
      const r = el.getBoundingClientRect();
      return { tag: el.tagName, cls: String(el.className || '').slice(0, 80), ce: el.getAttribute('contenteditable'), rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], html: el.outerHTML.replace(/\\s+/g, ' ').slice(0, 260) };
     });
     return { href: location.href, title: document.title, editables,
       search: location.pathname.startsWith('/search/') ? {
        ready: document.readyState,
        text: (document.body?.innerText || '').slice(0, 900),
        videos: document.querySelectorAll('a[href*="/video/"]').length,
        waterfall: document.querySelectorAll('[id*="waterfall_item_"]').length,
        scriptsWithAwemeIds: Array.from(document.scripts).filter(el => el.textContent.includes('aweme_id')).length,
        frames: Array.from(document.querySelectorAll('iframe'), el => ({origin: (() => { try { return new URL(el.src).origin; } catch { return ''; } })(), title: el.title})),
        loginControls: Array.from(document.querySelectorAll('button, [role="button"], a, div, span')).filter(el => ['一键登录', 'One-click login'].includes((el.innerText || '').trim()) && el.getBoundingClientRect().width > 0).slice(-8).map(el => { const r = el.getBoundingClientRect(); return {tag: el.tagName, width: r.width, height: r.height, hit: el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))}; })
       } : null };
    })()`,
    awaitPromise: true,
    returnByValue: true
   }, 12000).catch(() => null);
   let screenshot = '';
   try {
    const shot = await cdp.send('Page.captureScreenshot', {format: 'jpeg', quality: 65});
    if (shot?.data) screenshot = 'data:image/jpeg;base64,' + shot.data;
   } catch {}
   return {login, dom: domRes?.result?.value || {}, screenshot};
  }, {visible: true, minimized: true, account});
 }

 async function handle2FA({step = 'inspect', code = '', clickX = 0, clickY = 0, submitX = 0, submitY = 0, account = null} = {}) {
  return withPage(async cdp => {
   const metrics = await cdp.send('Page.getLayoutMetrics').catch(() => ({}));
   const vp = metrics?.cssLayoutViewport || metrics?.layoutViewport || {};
   const clickAt = async (x, y) => {
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y}).catch(() => {});
    await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', clickCount: 1}).catch(() => {});
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button: 'left', clickCount: 1}).catch(() => {});
   };
   const domInfo = await cdp.send('Runtime.evaluate', {
    expression: `(() => {
     const docs = [document];
     for (const f of Array.from(document.querySelectorAll('iframe'))) {
      try { if (f.contentDocument) docs.push(f.contentDocument); } catch {}
     }
     const iframes = Array.from(document.querySelectorAll('iframe')).map(f => {
      const r = f.getBoundingClientRect();
      return { src: (f.src || '').slice(0, 120), rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] };
     });
     const found = [];
     for (const d of docs) {
      for (const el of Array.from(d.querySelectorAll('button, span, div, a, input'))) {
       const t = (el.innerText || el.placeholder || '').trim();
       if (/获取验证码|重新获取|请输入验证码|^验证$|使用原设备扫码/.test(t) && t.length <= 20) {
        const r = el.getBoundingClientRect();
        if (r.width > 15 && r.height > 12) found.push({ tag: el.tagName, txt: t, rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] });
       }
      }
     }
     return { vw: window.innerWidth, vh: window.innerHeight, dpr: window.devicePixelRatio, iframes, found };
    })()`,
    returnByValue: true
   }).catch(() => null);
   if (step === 'click' && clickX > 0 && clickY > 0) {
    await clickAt(clickX, clickY);
    await new Promise(r => setTimeout(r, 1800));
   }
   if (step === 'fill-code' && code) {
    if (clickX > 0 && clickY > 0) {
     await clickAt(clickX, clickY);
     await new Promise(r => setTimeout(r, 300));
    }
    for (let i = 0; i < 8; i++) {
     await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8}).catch(() => {});
     await cdp.send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8}).catch(() => {});
    }
    await cdp.send('Input.insertText', {text: String(code).trim()});
    await new Promise(r => setTimeout(r, 600));
    if (submitX > 0 && submitY > 0) {
     await clickAt(submitX, submitY);
     await new Promise(r => setTimeout(r, 3500));
    }
   }
   let screenshot = '';
   try {
    const shot = await cdp.send('Page.captureScreenshot', {format: 'jpeg', quality: 75});
    if (shot?.data) screenshot = 'data:image/jpeg;base64,' + shot.data;
   } catch {}
   return {vp, dom: domInfo?.result?.value || {}, screenshot};
  }, {visible: true, minimized: true, account});
 }

 async function setWindowVisibility({visible = true, account = null} = {}) {
  return withPage(async cdp => {
   const winRes = await cdp.send('Browser.getWindowForTarget').catch(() => null);
   const windowId = winRes?.windowId;
   if (Number.isInteger(windowId)) {
    await cdp.send('Browser.setWindowBounds', {windowId, bounds: {windowState: 'normal'}}).catch(() => {});
    const bounds = visible
     ? {left: 80, top: 40, width: 1360, height: 860, windowState: 'normal'}
     : {left: -3200, top: -3200, width: 1536, height: 864, windowState: 'normal'};
    await cdp.send('Browser.setWindowBounds', {windowId, bounds}).catch(() => {});
   }
   if (visible) await cdp.send('Page.bringToFront').catch(() => {});
   return {ok: true, visible, windowId: windowId ?? null};
  }, {visible: true, minimized: !visible, account});
 }

 async function closeAll() {
  for (const slot of ['default', 'slot-1', 'slot-2', 'slot-3']) {
   const sp = resolveSandboxSpec(root, 'douyin', {slot});
   const p = slot === 'default' ? (readSavedPort(sp.portFile) || Number(process.env.LEAD_DOUYIN_DEBUG_PORT || 9222)) : (readSavedPort(sp.portFile) || sp.basePort);
   await closeBrowserPort(p);
  }
  close();
 }

 function close() {
  try { browserProc?.kill(); } catch {}
  browserProc = null;
  debugPort = 0;
 }

 return {
  state: () => ({
   douyin: {
    browserFound: !!findSystemBrowser(),
    running: !!debugPort,
    lastCheck: checkState()
   }
  }),
  openLoginWindow,
  checkLogin,
  searchVideos,
  videoComments,
  replyComment,
  readThread,
  diagnosePage,
  handle2FA,
  setWindowVisibility,
  close,
  closeAll
 };
}
