// 小红书本机 Edge 持久化浏览器引擎（零外部依赖，基于 Node 24 原生 WebSocket + CDP）
// 核心策略：与抖音执行器同款架构，复用本机 Edge + 独立持久化 Profile（data/xhs-profile）保留真实指纹与长期登录态；
// 通过 CDP 拦截官方 XHR JSON 响应（搜索/评论/发评回执），无需第三方无头二进制，彻底告别反复掉线与 75 秒黑盒超时。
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

export function findXhsBrowser() {
 const custom = process.env.LEAD_XHS_BROWSER_PATH?.trim() || process.env.LEAD_DOUYIN_BROWSER_PATH?.trim();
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
   const timer = setTimeout(() => reject(Error('连接小红书浏览器调试通道超时')), timeoutMs);
   const ws = new WebSocket(this.wsUrl);
   this.ws = ws;
   ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, {once: true});
   ws.addEventListener('error', () => { clearTimeout(timer); reject(Error('无法连接小红书浏览器调试通道')); }, {once: true});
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
    for (const [, {reject: rej}] of this.pending) rej(Error('小红书浏览器调试通道已断开'));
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
  if (!this.ws || this.ws.readyState !== 1) return Promise.reject(Error('小红书浏览器未连接'));
  const id = ++this.seq;
  return new Promise((resolve, reject) => {
   const timer = setTimeout(() => {
    this.pending.delete(id);
    reject(Error('小红书浏览器指令超时: ' + method));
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

// 标准化小红书搜索接口响应为 collector 通用笔记结构
export function normalizeXhsSearchPayload(payload) {
 const raw = payload?.data?.items || payload?.items || payload?.data?.feeds || payload?.feeds || [];
 if (!Array.isArray(raw)) return [];
 const items = [];
 const seen = new Set();
 for (const item of raw) {
  if (!item || typeof item !== 'object') continue;
  const card = item.note_card || item.noteCard || item.note || item;
  const id = String(item.id || item.note_id || card.note_id || card.id || '');
  if (!id || seen.has(id)) continue;
  if (item.model_type && item.model_type !== 'note') continue;
  seen.add(id);
  const user = card.user || card.user_info || item.user || {};
  const interact = card.interact_info || card.interactInfo || item.interact_info || {};
  const xsecToken = String(item.xsec_token || item.xsecToken || card.xsec_token || card.xsecToken || '');
  items.push({
   id,
   model_type: 'note',
   xsec_token: xsecToken,
   note_card: {
    note_id: id,
    id,
    display_title: String(card.display_title || card.displayTitle || card.title || '').slice(0, 140),
    desc: String(card.desc || ''),
    xsec_token: xsecToken,
    user: {
     user_id: String(user.user_id || user.userId || user.id || ''),
     nickname: String(user.nickname || user.nick_name || user.nickName || '')
    },
    interact_info: {
     comment_count: interact.comment_count ?? interact.commentCount
    }
   }
  });
 }
 return items;
}

// 标准化小红书评论接口响应为通用树形评论结构（兼容一级与楼中楼子评论）
export function normalizeXhsCommentsPayload(payload) {
 const list = payload?.data?.comments || payload?.comments?.list || payload?.comments || [];
 if (!Array.isArray(list)) return [];
 const mapOne = (c, parentId = '') => {
  const u = c.user_info || c.userInfo || c.user || {};
  const target = c.target_comment || c.targetComment || {};
  const id = String(c.id || c.comment_id || '');
  return {
   id,
   comment_id: id,
   content: String(c.content || c.text || ''),
   create_time: Number(c.create_time || c.createTime || 0),
   parentId: parentId || '',
   target_comment_id: String(target.id || c.target_comment_id || c.targetCommentId || parentId || ''),
   target_comment: target.id ? {id: String(target.id)} : undefined,
   user_info: {
    user_id: String(u.user_id || u.userId || u.id || ''),
    nickname: String(u.nickname || u.nick_name || u.nickName || '')
   },
   sub_comments: Array.isArray(c.sub_comments || c.subComments)
    ? (c.sub_comments || c.subComments).map(sub => mapOne(sub, id)).filter(x => x.id)
    : []
  };
 };
 return list.map(c => mapOne(c, '')).filter(x => x.id && x.content);
}

// 扁平化小红书评论树供 executor.mjs 核验与回复回收使用
export function flattenXhsComments(tree = []) {
 const rows = [];
 const seen = new Set();
 const walk = (list, parentId = '') => {
  for (const c of list || []) {
   if (!c?.id || seen.has(c.id)) continue;
   seen.add(c.id);
   rows.push({
    id: c.id,
    comment_id: c.id,
    content: c.content || '',
    create_time: Number(c.create_time || 0),
    parentId: parentId || c.parentId || '',
    target_comment_id: c.target_comment_id || parentId || '',
    target_comment: c.target_comment,
    user_info: c.user_info || {user_id: '', nickname: ''}
   });
   if (Array.isArray(c.sub_comments) && c.sub_comments.length) walk(c.sub_comments, c.id);
  }
 };
 walk(tree, '');
 return rows;
}

export function installXhsExecutor({root, all, get, put, now, fetcher = fetch, doctor = null, log = () => {}}) {
 const profileDir = path.join(root, 'data', 'xhs-profile');
 const portFile = path.join(root, 'data', 'xhs-port.json');
 let browserProc = null;
 let debugPort = 0;
 let busy = false;

 const checkState = () => get('executor-check') || {id: 'executor-check', connected: false, loggedIn: false, username: '', platformId: '', at: ''};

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
  return all('account').find(a => a.enabled !== false && a.platform !== 'douyin' && !String(a.platformId || '').startsWith('dy:')) || null;
 }

 async function ensureBrowser({visible = true, minimized = true, account = null} = {}) {
  const effAccount = pickFallbackAccount(account);
  const spec = resolveSandboxSpec(root, 'xhs', effAccount);
  const isDefaultSlot = spec.slot === 'default' && !spec.account?.proxyUrl;
  const fixedPort = isDefaultSlot ? Number(process.env.LEAD_XHS_DEBUG_PORT || 9223) : spec.basePort;
  if (isDefaultSlot && await isPortAlive(fixedPort)) {
   debugPort = fixedPort;
   savePort(fixedPort, spec.portFile);
   return fixedPort;
  }
  if (isDefaultSlot && await isPortAlive(debugPort)) return debugPort;
  const savedMeta = readSavedPortMeta(spec.portFile);
  const savedPort = savedMeta.port;
  const expectedProxyKey = spec.account?.proxyUrl ? await ensureLocalProxyBridge(spec.account.proxyUrl).catch(() => '') : '';
  if (await isPortAlive(savedPort)) {
   if (!spec.account?.proxyUrl || (savedMeta.proxyKey && savedMeta.proxyKey === expectedProxyKey)) {
    if (isDefaultSlot) debugPort = savedPort;
    return savedPort;
   }
   log('warn', 'xhs', `小红书沙箱 [${spec.slot}] 代理地址已更新（旧：${savedMeta.proxyKey || '随机端口'} → 新：${expectedProxyKey}），正在自动重启沙箱浏览器...`);
   await closeBrowserPort(savedPort);
   await new Promise(r => setTimeout(r, 1000));
  }
  const exe = findXhsBrowser();
  if (!exe) throw Error('未在本机找到 Microsoft Edge 或 Chrome 浏览器，无法启动小红书执行器');
  mkdirSync(spec.profileDir, {recursive: true});

  let localProxyUrl = '';
  if (spec.account?.proxyUrl) {
   if (spec.account.strictProxy !== false) {
    const check = await probeAccountProxy(spec.account).catch(e => ({ok: false, error: e.message}));
    if (!check.ok) {
     throw Error(`账号「${spec.account.name || spec.slot}」专属家宽代理不可达（${check.error || '连接失败'}），已触发断连防泄露保护，阻止国内 IP 裸连发评`);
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
    if ((dnsBroken || process.env.LEAD_SECURE_DNS === '1') && enableProfileSecureDns(spec.profileDir)) {
     log('warn', 'xhs', '检测到 DNS 异常，已为小红书浏览器启用安全 DNS（阿里/腾讯 DoH）');
    }
   } catch {}
  }
  if (networkArgs.length) log('info', 'xhs', `小红书浏览器 [${spec.slot}] 启动参数：` + networkArgs.join(' '));
  const port = fixedPort || await pickFreePort();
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
      ? [`--window-size=${spec.windowSize || '1536,864'}`, '--window-position=-3200,-3200', 'https://www.xiaohongshu.com/explore']
      : ['--new-window', `--window-size=${spec.windowSize || '1536,864'}`, 'https://www.xiaohongshu.com/explore'])
     : ['--headless=new', 'about:blank'])
   ];
   browserProc = spawn(exe, args, {stdio: 'ignore', windowsHide: false, detached: true});
   browserProc.unref();
   const deadline = Date.now() + 15000;
   while (Date.now() < deadline) {
    if (await isPortAlive(p)) {
     if (isDefaultSlot) debugPort = p;
     savePort(p, spec.portFile, localProxyUrl);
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
  if (!started) throw Error('小红书 Edge 浏览器启动超时，请先双击项目目录的「启动小红书浏览器.cmd」后重试');
  return started;
 }

 async function getPageTarget(port) {
  const list = await (await fetcher(`http://127.0.0.1:${port}/json/list`, {signal: AbortSignal.timeout(4000)})).json();
  const pages = list.filter(t => t.type === 'page' && t.webSocketDebuggerUrl);
  const page = pages.find(t => /^https:\/\/www\.xiaohongshu\.com\//.test(t.url || '')) || pages.find(t => /^(about:blank|chrome:\/\/newtab|edge:\/\/newtab)/.test(t.url || '')) || pages[0];
  if (page) return page.webSocketDebuggerUrl;
  const created = await (await fetcher(`http://127.0.0.1:${port}/json/new?https://www.xiaohongshu.com/explore`, {method: 'PUT', signal: AbortSignal.timeout(4000)})).json();
  if (!created?.webSocketDebuggerUrl) throw Error('无法打开小红书浏览器标签页');
  return created.webSocketDebuggerUrl;
 }

 async function withPage(fn, {visible = true, waitIdleMs = 25000, minimized = true, account = null} = {}) {
  const effAccount = pickFallbackAccount(account);
  const deadline = Date.now() + waitIdleMs;
  while (busy) {
   if (Date.now() >= deadline) throw Error('小红书浏览器正在执行其他任务，请稍后重试');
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

 async function readLoginInfo(cdp, navigate = false, targetAccount = null) {
  if (navigate) {
   await cdp.send('Page.navigate', {url: 'https://www.xiaohongshu.com/explore'});
   await new Promise(r => setTimeout(r, 3200));
  }
  const hostRes = await cdp.send('Runtime.evaluate', {expression: 'location.hostname', returnByValue: true}).catch(() => null);
  if (!/xiaohongshu\.com$/i.test(hostRes?.result?.value || '')) {
   await cdp.send('Page.navigate', {url: 'https://www.xiaohongshu.com/explore'});
   await new Promise(r => setTimeout(r, 3200));
  }
  const cookiesRes = await cdp.send('Network.getCookies', {urls: ['https://www.xiaohongshu.com', 'https://edith.xiaohongshu.com']});
  const cookies = cookiesRes?.cookies || [];
  const hasWebSession = cookies.some(c => c.name === 'web_session' && c.value && c.value.length > 10);

  let profile = {};
  if (hasWebSession) {
   try {
    const evalRes = await cdp.send('Runtime.evaluate', {
     expression: `(async () => {
      const out = { userId: '', nickname: '', guest: false };
      try {
       const st = window.__INITIAL_STATE__;
       const ui = st?.user?.userInfo?._rawValue || st?.user?.userInfo?.value || st?.user?.userInfo || {};
       if (ui.user_id || ui.userId) out.userId = String(ui.user_id || ui.userId || '');
       if (ui.nickname) out.nickname = String(ui.nickname || '');
       if (ui.guest === true) out.guest = true;
      } catch {}
      if (!out.userId || out.guest) {
       try {
        const r = await fetch('https://edith.xiaohongshu.com/api/sns/web/v2/user/me', { credentials: 'include' });
        const j = await r.json();
        const d = j?.data || {};
        if (d.user_id && !d.guest) {
         out.userId = String(d.user_id);
         out.nickname = String(d.nickname || out.nickname || '');
         out.guest = false;
        } else if (d.guest === true) {
         out.guest = true;
        }
       } catch {}
      }
      if (!out.userId) {
       try {
        const link = document.querySelector('a[href*="/user/profile/"]');
        const m = link?.getAttribute('href')?.match(/\\/user\\/profile\\/([a-f0-9]+)/i);
        if (m) out.userId = m[1];
        const nameEl = document.querySelector('.user-name, .side-bar .channel-list .user .channel, [class*="user"] .name');
        if (nameEl?.textContent) out.nickname = nameEl.textContent.trim();
       } catch {}
      }
      return out;
     })()`,
     awaitPromise: true,
     returnByValue: true
    }, 10000);
    profile = evalRes?.result?.value || {};
   } catch {}
  }

  const loggedIn = Boolean(hasWebSession && profile.userId && !profile.guest);
  const platformId = loggedIn ? String(profile.userId) : '';
  const username = loggedIn ? String(profile.nickname || '小红书已登录账号') : '';

  const saved = put('check', {
   id: 'executor-check',
   connected: true,
   loggedIn,
   platformId,
   username,
   error: '',
   at: now()
  });

  if (loggedIn && platformId) {
   let account = (targetAccount?.id && get(targetAccount.id)) || all('account').find(a => a.platformId === platformId && (!a.platform || a.platform === 'xiaohongshu'));
   if (!account) {
    account = put('account', {
     id: randomUUID(),
     platform: 'xiaohongshu',
     operator: '本机运营',
     name: username || platformId,
     platformId,
     status: '已验证登录',
     verifiedAt: now()
    });
   } else {
    account = put('account', {...account, platformId, name: username || account.name, status: '已验证登录', verifiedAt: now()});
   }
   const wf = get('workflow-config');
   if (!wf?.accountId) {
    put('config', {
     id: 'workflow-config',
     enabled: wf?.enabled ?? true,
     accountId: account.id,
     dailyDraftLimit: wf?.dailyDraftLimit ?? 30,
     commentExperience: wf?.commentExperience || '',
     minIntervalSeconds: wf?.minIntervalSeconds ?? 0,
     maxIntervalSeconds: wf?.maxIntervalSeconds ?? 0,
     activeHoursEnabled: !!wf?.activeHoursEnabled,
     activeStartHour: wf?.activeStartHour ?? 9,
     activeEndHour: wf?.activeEndHour ?? 22
    });
   }
  }
  return saved;
 }

 async function checkLogin({launch = false, account = null} = {}) {
  const effAccount = pickFallbackAccount(account);
  const spec = resolveSandboxSpec(root, 'xhs', effAccount);
  const isDefaultSlot = spec.slot === 'default' && !spec.account?.proxyUrl;
  const fixedPort = isDefaultSlot ? Number(process.env.LEAD_XHS_DEBUG_PORT || 9223) : spec.basePort;
  let activePort = 0;
  if (isDefaultSlot && await isPortAlive(fixedPort)) activePort = fixedPort;
  else if (isDefaultSlot && await isPortAlive(debugPort)) activePort = debugPort;
  else if (await isPortAlive(readSavedPort(spec.portFile))) activePort = readSavedPort(spec.portFile);

  if (!activePort && launch && existsSync(spec.profileDir)) {
   try {
    activePort = await ensureBrowser({visible: true, minimized: true, account});
    log('info', 'xhs', `小红书浏览器 [${spec.slot}] 未运行，已自动以最小化方式重新启动`);
    await new Promise(r => setTimeout(r, 3500));
    return withPage(cdp => readLoginInfo(cdp, true, account), {visible: true, minimized: true, account});
   } catch (error) {
    log('error', 'xhs', '自动启动小红书浏览器失败：' + error.message);
   }
  }
  if (!activePort) {
   return put('check', {
    id: 'executor-check',
    connected: false,
    loggedIn: false,
    platformId: '',
    username: '',
    error: '小红书专用浏览器未运行，请点击「获取小红书二维码」自动拉起，或双击「启动小红书浏览器.cmd」后重试',
    at: now()
   });
  }
  if (isDefaultSlot) debugPort = activePort;
  savePort(activePort, spec.portFile);
  return withPage(cdp => readLoginInfo(cdp, false, effAccount), {visible: true, minimized: true, account: effAccount});
 }

 async function getLoginQrcode({account = null} = {}) {
  let network = null;
  if (doctor && !account?.proxyUrl) network = await doctor.preflight('xhs').catch(() => null);
  const result = await getLoginQrcodeInner(account);
  if (!result.is_logged_in && !result.img) {
   const fresh = doctor && !account?.proxyUrl ? await doctor.diagnose({force: true, platforms: ['xhs']}).catch(() => network) : network;
   log('error', 'xhs', '小红书登录二维码未能识别', {network: fresh && {issues: fresh.issues, proxy: fresh.proxy, reachability: fresh.reachability}});
   if (fresh?.issues?.length) result.networkHint = '网络体检：' + summarizeDiagnosis(fresh);
  }
  return result;
 }

 async function getLoginQrcodeInner(account = null) {
  return withPage(async cdp => {
   await cdp.send('Page.bringToFront').catch(() => {});
   await cdp.send('Page.navigate', {url: 'https://www.xiaohongshu.com/explore'});
   await new Promise(r => setTimeout(r, 2500));
   const statusNow = await readLoginInfo(cdp, false, account);
   if (statusNow.loggedIn) {
    return {is_logged_in: true, img: '', timeout: '0s', user_id: statusNow.platformId, username: statusNow.username};
   }

   const clickLoginBtn = async () => {
    const res = await cdp.send('Runtime.evaluate', {
     expression: `(() => {
      const btn = document.querySelector('#login-btn, .login-btn, button[class*="login"]')
       || Array.from(document.querySelectorAll('button, a, div')).find(el => {
        const t = (el.innerText || '').trim();
        if (t !== '登录' && t !== '马上登录' && t !== '登录/注册') return false;
        const r = el.getBoundingClientRect();
        return r.width > 30 && r.height > 20 && r.width < 260;
       });
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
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

   let img = '';
   let clicked = false;
   const deadline = Date.now() + 18000;
   while (Date.now() < deadline && !img) {
    const st = await readLoginInfo(cdp, false);
    if (st.loggedIn) {
     return {is_logged_in: true, img: '', timeout: '0s', user_id: st.platformId, username: st.username};
    }
    const evalQr = await cdp.send('Runtime.evaluate', {
     expression: `(() => {
      const modal = document.querySelector('.login-container, .login-modal, [class*="login-modal"], [class*="qrcode"]');
      const qrImg = document.querySelector('img.qrcode-img, .qrcode-img img, [class*="qrcode"] img')
       || Array.from(document.querySelectorAll('img')).find(i => {
        const r = i.getBoundingClientRect();
        return i.complete && i.naturalWidth >= 90 && r.width >= 100 && r.width <= 320 && Math.abs(r.width - r.height) < 25 && (
         (i.src && i.src.startsWith('data:image/')) || /qrcode|qr/i.test((i.className || '') + ' ' + (i.alt || '') + ' ' + (i.parentElement?.className || ''))
        );
       });
      if (qrImg) {
       const r = qrImg.getBoundingClientRect();
       if (r.width >= 80 && r.height >= 80) {
        return {
         hasModal: true,
         src: qrImg.src && qrImg.src.startsWith('data:image/') ? qrImg.src : '',
         rect: { x: Math.max(0, r.left - 12), y: Math.max(0, r.top - 12), width: r.width + 24, height: r.height + 24 }
        };
       }
      }
      const qrCanvas = Array.from(document.querySelectorAll('canvas')).find(c => {
       const r = c.getBoundingClientRect();
       return r.width >= 100 && r.width <= 320 && Math.abs(r.width - r.height) < 25;
      });
      if (qrCanvas) {
       const r = qrCanvas.getBoundingClientRect();
       return { hasModal: true, src: '', rect: { x: Math.max(0, r.left - 12), y: Math.max(0, r.top - 12), width: r.width + 24, height: r.height + 24 } };
      }
      return { hasModal: !!modal, src: '', rect: null };
     })()`,
     returnByValue: true
    }).catch(() => null);
    const found = evalQr?.result?.value;
    if (found?.src) {
     img = found.src;
     break;
    }
    if (found?.rect) {
     await new Promise(r => setTimeout(r, 400));
     const shot = await cdp.send('Page.captureScreenshot', {format: 'png', clip: {...found.rect, scale: 1}}).catch(() => null);
     if (shot?.data) { img = 'data:image/png;base64,' + shot.data; break; }
    }
    if (!found?.hasModal && !clicked) {
     clicked = await clickLoginBtn();
    }
    await new Promise(r => setTimeout(r, 800));
   }

   if (!img) {
    const shot = await cdp.send('Page.captureScreenshot', {format: 'png'}).catch(() => null);
    if (shot?.data) img = 'data:image/png;base64,' + shot.data;
   }
   return {is_logged_in: false, img, timeout: '4m0s'};
  }, {visible: true, account});
 }

 async function searchFeeds({keyword, sort = 'general', maxNotes = 25, page = 1} = {}) {
  return withPage(async cdp => {
   const captured = [];
   const seenIds = new Set();
   let hasMore = false;
   const reqIds = [];

   const offRecv = cdp.on('Network.responseReceived', params => {
    const u = params?.response?.url || '';
    if (u.includes('/api/sns/web/v1/search/notes') && params.response.status === 200) {
     reqIds.push(params.requestId);
    }
   });

   try {
    const kw = encodeURIComponent(String(keyword || '').trim());
    const url = `https://www.xiaohongshu.com/search_result?keyword=${kw}&source=web_search_result_notes&type=51`;
    await cdp.send('Page.navigate', {url});
    const waitUntil = Date.now() + 14000;
    while (Date.now() < waitUntil && !reqIds.length) {
     await new Promise(r => setTimeout(r, 400));
    }
    await new Promise(r => setTimeout(r, 1200));

    // 如指定排序（最新 / 最多评论），点击筛选触发新一轮官方 XHR
    if (sort === 'time_descending' || sort === 'comment_descending') {
     const label = sort === 'time_descending' ? '最新' : '最多评论';
     await cdp.send('Runtime.evaluate', {
      expression: `(() => {
       const el = Array.from(document.querySelectorAll('span, div, li, button')).find(e => (e.innerText || '').trim() === ${JSON.stringify(label)});
       if (el) el.click();
      })()`
     }).catch(() => {});
     await new Promise(r => setTimeout(r, 2200));
    }

    // 支持多页补采与较大笔记上限：向下滚动页面触发后续搜索分页 XHR
    const scrollRounds = Math.min(5, Math.max(Number(page) > 1 ? Number(page) : 0, Math.ceil((Number(maxNotes) || 20) / 15) - 1));
    for (let s = 0; s < scrollRounds; s++) {
     await cdp.send('Runtime.evaluate', {
      expression: 'window.scrollBy({top: 1500, behavior: "smooth"})'
     }).catch(() => {});
     await new Promise(r => setTimeout(r, 1600));
    }

    for (const rid of reqIds) {
     try {
      const bodyRes = await cdp.send('Network.getResponseBody', {requestId: rid}, 8000);
      const raw = bodyRes?.base64Encoded ? Buffer.from(bodyRes.body, 'base64').toString('utf8') : bodyRes?.body;
      const parsed = JSON.parse(raw || '{}');
      if (parsed?.data?.has_more) hasMore = true;
      for (const item of normalizeXhsSearchPayload(parsed)) {
       if (!item.id || seenIds.has(item.id)) continue;
       seenIds.add(item.id);
       captured.push(item);
      }
     } catch {}
    }

    // 兜底：若 XHR 未捕获，从 __INITIAL_STATE__ 读取
    if (!captured.length) {
     const initRes = await cdp.send('Runtime.evaluate', {
      expression: `(() => {
       try {
        const feeds = window.__INITIAL_STATE__?.search?.feeds?._rawValue || window.__INITIAL_STATE__?.search?.feeds?.value || window.__INITIAL_STATE__?.search?.feeds || [];
        return JSON.stringify({ items: Array.isArray(feeds) ? feeds : [] });
       } catch { return '{}'; }
      })()`,
      returnByValue: true
     }, 8000).catch(() => null);
     try {
      const parsed = JSON.parse(initRes?.result?.value || '{}');
      for (const item of normalizeXhsSearchPayload(parsed)) {
       if (!item.id || seenIds.has(item.id)) continue;
       seenIds.add(item.id);
       captured.push(item);
      }
     } catch {}
    }
   } finally {
    offRecv();
   }

   if (!captured.length) throw Error('小红书搜索未获取到笔记列表（可能登录态失效或触发了验证，请检查小红书浏览器窗口）');
   return {items: captured.slice(0, Math.max(15, Number(maxNotes) || 25)), has_more: hasMore || captured.length >= 8};
  }, {visible: true, minimized: true});
 }

 async function feedDetail({feedId, xsecToken = '', maxComments = 40, account = null} = {}) {
  return withPage(async cdp => {
   const commentReqIds = [];
   const feedReqIds = [];
   const offRecv = cdp.on('Network.responseReceived', params => {
    const u = params?.response?.url || '';
    if (params.response.status !== 200) return;
    if (u.includes('/api/sns/web/v2/comment/page')) commentReqIds.push(params.requestId);
    else if (u.includes('/api/sns/web/v1/feed')) feedReqIds.push(params.requestId);
   });

   let noteInfo = {id: String(feedId), title: '', desc: '', user_info: {user_id: '', nickname: ''}};
   const comments = [];
   const seen = new Set();

   try {
    // 后台读帖/热帖蹲守/回复核验严禁抢占前台焦点，避免持续弹窗打扰运营
    const targetUrl = `https://www.xiaohongshu.com/explore/${encodeURIComponent(feedId)}${xsecToken ? `?xsec_token=${encodeURIComponent(xsecToken)}&xsec_source=pc_feed` : ''}`;
    await cdp.send('Page.navigate', {url: targetUrl});
    const waitUntil = Date.now() + 12000;
    while (Date.now() < waitUntil && !commentReqIds.length) {
     await new Promise(r => setTimeout(r, 400));
    }
    await new Promise(r => setTimeout(r, 1200));

    // 读取笔记基础信息
    for (const rid of feedReqIds) {
     try {
      const bodyRes = await cdp.send('Network.getResponseBody', {requestId: rid}, 8000);
      const raw = bodyRes?.base64Encoded ? Buffer.from(bodyRes.body, 'base64').toString('utf8') : bodyRes?.body;
      const parsed = JSON.parse(raw || '{}');
      const card = parsed?.data?.items?.[0]?.note_card || parsed?.data?.note_card;
      if (card) {
       noteInfo = {
        id: String(card.note_id || feedId),
        title: String(card.title || '').slice(0, 140),
        desc: String(card.desc || ''),
        user_info: {
         user_id: String(card.user?.user_id || ''),
         nickname: String(card.user?.nickname || '')
        }
       };
      }
     } catch {}
    }

    // 兜底从 __INITIAL_STATE__ 读笔记详情
    if (!noteInfo.title && !noteInfo.desc) {
     const stateRes = await cdp.send('Runtime.evaluate', {
      expression: `(() => {
       try {
        const map = window.__INITIAL_STATE__?.note?.noteDetailMap || {};
        const entry = map[${JSON.stringify(String(feedId))}] || Object.values(map)[0];
        const n = entry?.note || {};
        return JSON.stringify({
         id: n.noteId || n.id || '',
         title: n.title || '',
         desc: n.desc || '',
         user_id: n.user?.userId || n.user?.user_id || '',
         nickname: n.user?.nickname || ''
        });
       } catch { return '{}'; }
      })()`,
      returnByValue: true
     }, 8000).catch(() => null);
     try {
      const n = JSON.parse(stateRes?.result?.value || '{}');
      if (n.title || n.desc || n.user_id) {
       noteInfo = {
        id: String(n.id || feedId),
        title: String(n.title || '').slice(0, 140),
        desc: String(n.desc || ''),
        user_info: {user_id: String(n.user_id || ''), nickname: String(n.nickname || '')}
       };
      }
     } catch {}
    }

    // 解析官方评论分页 XHR
    for (const rid of commentReqIds) {
     try {
      const bodyRes = await cdp.send('Network.getResponseBody', {requestId: rid}, 8000);
      const raw = bodyRes?.base64Encoded ? Buffer.from(bodyRes.body, 'base64').toString('utf8') : bodyRes?.body;
      const parsed = JSON.parse(raw || '{}');
      for (const c of normalizeXhsCommentsPayload(parsed)) {
       if (seen.has(c.id)) continue;
       seen.add(c.id);
       comments.push(c);
       if (comments.length >= maxComments) break;
      }
     } catch {}
    }
   } finally {
    offRecv();
   }

   return {note: noteInfo, comments, has_more: false};
  }, {visible: true, minimized: true, account});
 }

 async function readThread({feedId, xsecToken = '', commentId = '', maxComments = 60, account = null} = {}) {
  const detail = await feedDetail({feedId, xsecToken, maxComments, account});
  const rows = flattenXhsComments(detail.comments);
  if (commentId) {
   try {
    const subRows = await withPage(async cdp => {
     const res = await cdp.send('Runtime.evaluate', {
      expression: `(async () => {
       try {
        const u = 'https://edith.xiaohongshu.com/api/sns/web/v2/comment/sub/page?note_id=' + encodeURIComponent(${JSON.stringify(String(feedId))})
         + '&root_comment_id=' + encodeURIComponent(${JSON.stringify(String(commentId))})
         + '&num=15&cursor=&image_formats=jpg,webp,avif'
         + (${JSON.stringify(String(xsecToken || ''))} ? '&xsec_token=' + encodeURIComponent(${JSON.stringify(String(xsecToken || ''))}) : '');
        const r = await fetch(u, { credentials: 'include' });
        return await r.text();
       } catch { return '{}'; }
      })()`,
      awaitPromise: true,
      returnByValue: true
     }, 10000);
     const parsed = JSON.parse(res?.result?.value || '{}');
     const list = parsed?.data?.comments || [];
     return list.map(c => {
      const u = c.user_info || c.userInfo || {};
      const target = c.target_comment || c.targetComment || {};
      const id = String(c.id || c.comment_id || '');
      return {
       id,
       comment_id: id,
       content: String(c.content || c.text || ''),
       create_time: Number(c.create_time || c.createTime || 0),
       parentId: String(commentId),
       target_comment_id: String(target.id || commentId),
       target_comment: target.id ? {id: String(target.id)} : {id: String(commentId)},
       user_info: {user_id: String(u.user_id || u.userId || ''), nickname: String(u.nickname || '')}
      };
     }).filter(x => x.id);
    }, {visible: true, minimized: true, account});
    const seen = new Set(rows.map(r => r.id));
    for (const s of subRows || []) {
     if (!seen.has(s.id)) { seen.add(s.id); rows.push(s); }
    }
   } catch {}
  }
  return rows;
 }

 async function replyComment({feedId, xsecToken = '', commentId = '', content, account = null} = {}) {
  if (!feedId || !content) throw Object.assign(Error('缺少小红书笔记 ID 或回复正文'), {definitelyUnsent: true});
  return withPage(async cdp => {
   let postResp = null;
   let postHttpStatus = 0;
   let postRequestId = '';
   const postReqIds = new Set();

   const offWillSend = cdp.on('Network.requestWillBeSent', params => {
    const u = params?.request?.url || '';
    if (u.includes('/api/sns/web/v1/comment/post') && String(params?.request?.method || '').toUpperCase() === 'POST') {
     postReqIds.add(params.requestId);
    }
   });
   const offRecv = cdp.on('Network.responseReceived', params => {
    const u = params?.response?.url || '';
    if (u.includes('/api/sns/web/v1/comment/post') && (postReqIds.has(params.requestId) || !postReqIds.size)) {
     if (postReqIds.size && !postReqIds.has(params.requestId)) return;
     postHttpStatus = params.response.status;
     postRequestId = params.requestId;
    }
   });
   const offFinished = cdp.on('Network.loadingFinished', async params => {
    if (postRequestId && params.requestId === postRequestId) {
     try {
      const bodyRes = await cdp.send('Network.getResponseBody', {requestId: postRequestId}, 8000);
      const raw = bodyRes?.base64Encoded ? Buffer.from(bodyRes.body, 'base64').toString('utf8') : bodyRes?.body;
      postResp = JSON.parse(raw || '{}');
     } catch {
      postResp = {_parseError: true};
     }
    }
   });

   try {
    // 后台读帖/热帖蹲守/回复核验严禁抢占前台焦点，避免持续弹窗打扰运营
    const targetUrl = `https://www.xiaohongshu.com/explore/${encodeURIComponent(feedId)}${xsecToken ? `?xsec_token=${encodeURIComponent(xsecToken)}&xsec_source=pc_feed` : ''}`;
    await cdp.send('Page.navigate', {url: targetUrl});
    await new Promise(r => setTimeout(r, 3500));

    // 检查是否触发小红书安全验证或笔记不可访问
    const pageCheck = await cdp.send('Runtime.evaluate', {
     expression: `(() => {
      const txt = (document.body?.innerText || '').slice(0, 600);
      const captcha = /安全验证|滑块验证|请完成验证|验证码/.test(txt);
      const gone = /当前笔记暂时无法浏览|笔记不存在|已被删除/.test(txt);
      const hasNote = !!document.querySelector('#detail-title, .note-content, .comments-container, #content-textarea, .engage-bar-container');
      return { captcha, gone, hasNote, url: location.href };
     })()`,
     returnByValue: true
    }, 8000);
    const pc = pageCheck?.result?.value || {};
    if (pc.captcha) {
     throw Object.assign(Error('小红书触发安全验证：请在已打开的小红书 Edge 窗口中手动完成滑块验证后重试'), {definitelyUnsent: true});
    }
    if (pc.gone) {
     throw Object.assign(Error('目标小红书笔记已删除或不可访问'), {definitelyUnsent: true});
    }
    if (!pc.hasNote) {
     throw Object.assign(Error('小红书笔记详情页未完整加载（可能 xsec_token 已失效，请先重新采集刷新）'), {definitelyUnsent: true});
    }

    // 若为二级回复：在评论区定位目标评论并点击「回复」按钮（最多滚动 18 屏，触底提前结束）
    if (commentId) {
     let clickedReply = false;
     let stuckCount = 0;
     let lastScrollTop = -1;
     for (let attempt = 0; attempt < 18 && !clickedReply; attempt++) {
      const locate = await cdp.send('Runtime.evaluate', {
       expression: `(() => {
        const cid = ${JSON.stringify(String(commentId))};
        const item = document.querySelector('#comment-' + cid)
         || document.querySelector('[id*="' + cid + '"]')
         || document.querySelector('[data-comment-id="' + cid + '"]');
        if (!item) {
         const scroller = document.querySelector('.note-scroller, .comments-container, .interaction-container') || document.scrollingElement;
         const prev = scroller ? scroller.scrollTop : 0;
         if (scroller) scroller.scrollTop += 750;
         const next = scroller ? scroller.scrollTop : 0;
         return { found: false, prev, next };
        }
        item.scrollIntoView({ behavior: 'instant', block: 'center' });
        const replyBtn = item.querySelector('.reply.icon-container, .reply, [class*="reply-btn"]')
         || Array.from(item.querySelectorAll('span, div, button')).find(el => (el.innerText || '').trim() === '回复');
        if (!replyBtn) return { found: true, btn: null };
        const r = replyBtn.getBoundingClientRect();
        return { found: true, btn: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } };
       })()`,
       returnByValue: true
      }, 8000);
      const loc = locate?.result?.value;
      if (loc?.btn && Number.isFinite(loc.btn.x)) {
       await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: loc.btn.x, y: loc.btn.y});
       await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', x: loc.btn.x, y: loc.btn.y, button: 'left', clickCount: 1});
       await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: loc.btn.x, y: loc.btn.y, button: 'left', clickCount: 1});
       await new Promise(r => setTimeout(r, 550));
       // 校验输入框是否真正进入「回复」态；未进入则补发一次 DOM click() 防止物理坐标在最小化窗口下失效
       const inReply = await cdp.send('Runtime.evaluate', {
        expression: `(() => {
         const cid = ${JSON.stringify(String(commentId))};
         const ph = document.querySelector('#content-textarea, [contenteditable="true"].content-input')?.getAttribute('placeholder')
          || document.querySelector('.input-box, .comment-wrapper, .bottom')?.innerText || '';
         if (/回复/.test(ph)) return true;
         const item = document.querySelector('#comment-' + cid) || document.querySelector('[id*="' + cid + '"]');
         const btn = item?.querySelector('.reply.icon-container, .reply, [class*="reply-btn"]')
          || Array.from(item?.querySelectorAll('span, div, button') || []).find(el => (el.innerText || '').trim() === '回复');
         if (btn) btn.click();
         return !!btn;
        })()`,
        returnByValue: true
       }, 6000).catch(() => null);
       clickedReply = true;
       await new Promise(r => setTimeout(r, inReply?.result?.value ? 500 : 750));
       break;
      }
      if (loc && !loc.found) {
       if (loc.next === loc.prev && loc.next === lastScrollTop) {
        if (++stuckCount >= 2) break;
       } else {
        stuckCount = 0;
        lastScrollTop = loc.next;
       }
      }
      await new Promise(r => setTimeout(r, 500));
     }
     if (!clickedReply) {
      throw Object.assign(Error('无法找到目标评论或回复按钮（commentId: ' + commentId + '）'), {definitelyUnsent: true});
     }
    } else {
     // 一级评论：点击底部评论输入触发区
     await cdp.send('Runtime.evaluate', {
      expression: `(() => {
       const box = document.querySelector('#content-textarea, .content-edit, .input-box, .engage-bar-container .inner');
       if (box) box.click();
      })()`
     }).catch(() => {});
     await new Promise(r => setTimeout(r, 600));
    }

    // 聚焦真实输入框并模拟真人键入正文（确保 Vue 编辑器 100% 感知文本变化）
    const focusRes = await cdp.send('Runtime.evaluate', {
     expression: `(() => {
      const el = document.querySelector('#content-textarea')
       || document.querySelector('[contenteditable="true"].content-input, [contenteditable="true"][id*="comment"], [contenteditable="true"]');
      if (!el) return false;
      el.scrollIntoView({ behavior: 'instant', block: 'center' });
      el.click();
      el.focus();
      return true;
     })()`,
     returnByValue: true
    }, 6000);
    if (!focusRes?.result?.value) {
     throw Object.assign(Error('无法找到小红书评论输入框'), {definitelyUnsent: true});
    }
    await new Promise(r => setTimeout(r, 250));
    await cdp.send('Input.insertText', {text: String(content)});
    await new Promise(r => setTimeout(r, 350));

    // 二次校验正文是否已写入编辑器（最小化窗口或聚焦偏移时兜底触发 InputEvent）
    await cdp.send('Runtime.evaluate', {
     expression: `(() => {
      const txt = ${JSON.stringify(String(content))};
      const el = document.querySelector('#content-textarea')
       || document.querySelector('[contenteditable="true"].content-input, [contenteditable="true"][id*="comment"], [contenteditable="true"]');
      if (!el) return false;
      if ((el.innerText || '').trim().length < 2) {
       el.focus();
       el.textContent = txt;
       el.dispatchEvent(new InputEvent('input', { bubbles: true, data: txt, inputType: 'insertText' }));
      }
      return true;
     })()`,
     returnByValue: true
    }, 6000).catch(() => {});
    await new Promise(r => setTimeout(r, 350));

    // 精准定位真正可见的「发送」按钮（过滤 width/height<=10 的隐藏元素，绝不对左上角 (0,0) 点空气）
    const sendBtnRes = await cdp.send('Runtime.evaluate', {
     expression: `(() => {
      const visible = el => {
       if (!el || el.disabled) return false;
       const r = el.getBoundingClientRect();
       return r.width > 10 && r.height > 10;
      };
      const allBtns = Array.from(document.querySelectorAll('button, [role="button"], .submit, .submit-btn'));
      const btn = allBtns.find(b => visible(b) && (b.innerText || '').trim() === '发送')
       || Array.from(document.querySelectorAll('button.submit, .submit-btn')).find(visible);
      if (!btn) return null;
      btn.scrollIntoView({ behavior: 'instant', block: 'center' });
      const r = btn.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
     })()`,
     returnByValue: true
    }, 6000);
    const sb = sendBtnRes?.result?.value;
    if (!sb || !Number.isFinite(sb.x)) {
     throw Object.assign(Error('无法找到可见的小红书评论发送按钮'), {definitelyUnsent: true});
    }
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: sb.x, y: sb.y});
    await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', x: sb.x, y: sb.y, button: 'left', clickCount: 1});
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: sb.x, y: sb.y, button: 'left', clickCount: 1});

    // 若 1.5s 后尚未捕获到评论 POST 请求（常见于窗口最小化导致物理坐标点击失效），自动补发 DOM click()
    await new Promise(r => setTimeout(r, 1500));
    if (postReqIds.size === 0 && !postResp) {
     await cdp.send('Runtime.evaluate', {
      expression: `(() => {
       const visible = el => { if (!el || el.disabled) return false; const r = el.getBoundingClientRect(); return r.width > 10 && r.height > 10; };
       const btn = Array.from(document.querySelectorAll('button, [role="button"], .submit, .submit-btn')).find(b => visible(b) && (b.innerText || '').trim() === '发送')
        || Array.from(document.querySelectorAll('button.submit, .submit-btn')).find(visible);
       if (btn) { btn.click(); return true; }
       return false;
      })()`,
      returnByValue: true
     }, 6000).catch(() => {});
     await new Promise(r => setTimeout(r, 1500));
    }

    // 兜底 2：若再等 1.2s 仍未捕获到 POST 请求，聚焦输入框补发 Enter 快捷键提交
    if (postReqIds.size === 0 && !postResp) {
     await cdp.send('Runtime.evaluate', {
      expression: `(() => {
       const el = document.querySelector('#content-textarea') || document.querySelector('[contenteditable="true"].content-input, [contenteditable="true"]');
       if (el) el.focus();
      })()`
     }, 4000).catch(() => {});
     await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13}).catch(() => {});
     await cdp.send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13}).catch(() => {});
     await new Promise(r => setTimeout(r, 1200));
    }

    // 等待官方 /api/sns/web/v1/comment/post 响应
    const waitPostUntil = Date.now() + 10000;
    while (Date.now() < waitPostUntil && !postResp) {
     await new Promise(r => setTimeout(r, 350));
    }

    if (!postHttpStatus) {
     if (postReqIds.size === 0) {
      // 抓取现场黑匣子快照，方便一眼定位原因（输入框是否为空 / 发送按钮是否禁用 / 是否弹登录或滑块）
      const diagRes = await cdp.send('Runtime.evaluate', {
       expression: `(() => {
        const el = document.querySelector('#content-textarea') || document.querySelector('[contenteditable="true"].content-input, [contenteditable="true"]');
        const txtLen = (el?.innerText || '').trim().length;
        const btns = Array.from(document.querySelectorAll('button, .submit, .submit-btn')).filter(b => (b.innerText || '').trim() === '发送');
        const btnInfo = btns.map(b => ({disabled: !!b.disabled, cls: String(b.className || '').slice(0, 40), w: Math.round(b.getBoundingClientRect().width)})).slice(0, 2);
        const bodyTxt = (document.body?.innerText || '').slice(0, 400);
        const hasLogin = /登录查看更多|扫码登录|手机号登录/.test(bodyTxt);
        const hasCaptcha = /安全验证|滑块验证|验证码/.test(bodyTxt);
        return { txtLen, btnInfo, hasLogin, hasCaptcha };
       })()`,
       returnByValue: true
      }, 4000).catch(() => null);
      const dg = diagRes?.result?.value || {};
      const hint = dg.hasCaptcha ? '页面弹出滑块验证' : dg.hasLogin ? '小红书登录已过期，请重新扫码' : `输入框字数=${dg.txtLen ?? '?'}，发送按钮=${JSON.stringify(dg.btnInfo || [])}`;
      throw Object.assign(Error(`小红书发送按钮未触发提交请求（${hint}）`), {definitelyUnsent: true});
     }
     throw Object.assign(Error('小红书未收到评论提交响应（可能已写入平台，需回读核验）'), {uncertain: true});
    }
    if (postHttpStatus >= 500 || postResp?._parseError) {
     throw Object.assign(Error(`小红书提交响应异常：HTTP ${postHttpStatus}（可能已写入平台，需回读核验）`), {uncertain: true});
    }
    if (postHttpStatus !== 200) {
     throw Object.assign(Error(`小红书明确拒绝发布：HTTP ${postHttpStatus}`), {definitelyUnsent: postHttpStatus >= 400 && postHttpStatus < 500 && postHttpStatus !== 408 && postHttpStatus !== 429});
    }
    if (postResp && (postResp.success === false || (typeof postResp.code === 'number' && postResp.code !== 0))) {
     throw Object.assign(Error('小红书明确拒绝发布：' + (postResp.msg || postResp.message || postResp.code)), {definitelyUnsent: true});
    }
    const cid = String(postResp?.data?.comment?.id || postResp?.data?.id || '');
    return {ok: true, cid, raw: postResp};
   } finally {
    offWillSend();
    offRecv();
    offFinished();
   }
  }, {visible: true, account});
 }

 async function setWindowVisibility({visible = true, account = null} = {}) {
  return withPage(async cdp => {
   const winRes = await cdp.send('Browser.getWindowForTarget').catch(() => null);
   const windowId = winRes?.windowId;
   if (Number.isInteger(windowId)) {
    await cdp.send('Browser.setWindowBounds', {windowId, bounds: {windowState: 'normal'}}).catch(() => {});
    const bounds = visible
     ? {left: 80, top: 40, width: 1360, height: 860, windowState: 'normal'}
     : {left: -3200, top: -3200, width: 1440, height: 900, windowState: 'normal'};
    await cdp.send('Browser.setWindowBounds', {windowId, bounds}).catch(() => {});
   }
   if (visible) await cdp.send('Page.bringToFront').catch(() => {});
   return {ok: true, visible, windowId: windowId ?? null};
  }, {visible: true, minimized: !visible, account});
 }

 function close() {
  try { browserProc?.kill(); } catch {}
  browserProc = null;
  debugPort = 0;
 }

  async function closeAll() {
   for (const slot of ['default', 'slot-1', 'slot-2', 'slot-3']) {
    const sp = resolveSandboxSpec(root, 'xhs', {slot});
    const p = slot === 'default' ? (readSavedPort(sp.portFile) || Number(process.env.LEAD_XHS_DEBUG_PORT || 9223)) : (readSavedPort(sp.portFile) || sp.basePort);
    await closeBrowserPort(p);
   }
   close();
  }

  return {
  state: () => ({
   xhsEdge: {
    browserFound: !!findXhsBrowser(),
    running: !!debugPort,
    lastCheck: checkState()
   }
  }),
  checkLogin,
  getLoginQrcode,
  searchFeeds,
  feedDetail,
  readThread,
  replyComment,
  setWindowVisibility,
  close,
  closeAll
 };
}
