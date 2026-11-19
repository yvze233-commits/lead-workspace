// 抖音本机 Edge 持久化浏览器引擎（零外部依赖，基于 Node 24 原生 WebSocket + CDP）
// 核心策略：复用本机 Edge + 持久化 Profile 保留真实指纹与登录态；通过 CDP 拦截官方 XHR JSON 响应，无需破解签名。
import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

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

// 标准化抖音搜索接口响应为 collector 通用笔记结构
export function normalizeDouyinSearchPayload(payload) {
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
  for (const row of raw) {
   if (row?.aweme_info) pushAweme(row.aweme_info);
   else if (row?.aweme_list && Array.isArray(row.aweme_list)) row.aweme_list.forEach(pushAweme);
   else pushAweme(row);
  }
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

export function installDouyinExecutor({root, all, get, put, now, fetcher = fetch}) {
 const profileDir = path.join(root, 'data', 'douyin-profile');
 const portFile = path.join(root, 'data', 'douyin-port.json');
 let browserProc = null;
 let debugPort = 0;
 let busy = false;

 const checkState = () => get('douyin-check') || {id: 'douyin-check', connected: false, loggedIn: false, username: '', platformId: '', at: ''};

 function readSavedPort() {
  try { return Number(JSON.parse(readFileSync(portFile, 'utf8'))?.port) || 0; } catch { return 0; }
 }
 function savePort(port) {
  try { mkdirSync(path.dirname(portFile), {recursive: true}); writeFileSync(portFile, JSON.stringify({port, at: now()})); } catch {}
 }

 async function isPortAlive(port) {
  if (!port) return false;
  try {
   const r = await fetcher(`http://127.0.0.1:${port}/json/version`, {signal: AbortSignal.timeout(1500)});
   return r.ok;
  } catch { return false; }
 }

 async function ensureBrowser({visible = true} = {}) {
  const fixedPort = Number(process.env.LEAD_DOUYIN_DEBUG_PORT || 9222);
  if (await isPortAlive(fixedPort)) {
   debugPort = fixedPort;
   savePort(fixedPort);
   return fixedPort;
  }
  if (await isPortAlive(debugPort)) return debugPort;
  const savedPort = readSavedPort();
  if (await isPortAlive(savedPort)) {
   debugPort = savedPort;
   return savedPort;
  }
  const exe = findSystemBrowser();
  if (!exe) throw Error('未在本机找到 Microsoft Edge 或 Chrome 浏览器，无法启动抖音执行器');
  mkdirSync(profileDir, {recursive: true});
  const port = await pickFreePort();
  const args = [
   `--remote-debugging-port=${port}`,
   `--user-data-dir=${profileDir}`,
   '--no-first-run',
   '--no-default-browser-check',
   '--disable-blink-features=AutomationControlled',
   ...(visible ? ['--new-window', '--window-size=1180,820', 'https://www.douyin.com/'] : ['--headless=new', 'about:blank'])
  ];
  browserProc = spawn(exe, args, {stdio: 'ignore', windowsHide: !visible, detached: true});
  browserProc.unref();
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
   if (await isPortAlive(port)) {
    debugPort = port;
    savePort(port);
    return port;
   }
   await new Promise(r => setTimeout(r, 300));
  }
  throw Error('抖音 Edge 浏览器启动超时，请先双击项目目录的「启动抖音浏览器.cmd」后重试');
 }

 async function getPageTarget(port) {
  const list = await (await fetcher(`http://127.0.0.1:${port}/json/list`, {signal: AbortSignal.timeout(4000)})).json();
  const page = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
  if (page) return page.webSocketDebuggerUrl;
  const created = await (await fetcher(`http://127.0.0.1:${port}/json/new?about:blank`, {method: 'PUT', signal: AbortSignal.timeout(4000)})).json();
  if (!created?.webSocketDebuggerUrl) throw Error('无法打开抖音浏览器标签页');
  return created.webSocketDebuggerUrl;
 }

 async function withPage(fn, {visible = true, waitIdleMs = 25000} = {}) {
  const deadline = Date.now() + waitIdleMs;
  while (busy) {
   if (Date.now() >= deadline) throw Error('抖音浏览器正在执行其他任务，请稍后重试');
   await new Promise(r => setTimeout(r, 400));
  }
  busy = true;
  let cdp;
  try {
   const port = await ensureBrowser({visible});
   const wsUrl = await getPageTarget(port);
   cdp = new CDPClient(wsUrl);
   await cdp.connect();
   await cdp.send('Page.enable');
   await cdp.send('Network.enable');
   return await fn(cdp);
  } finally {
   cdp?.close();
   busy = false;
  }
 }

 async function readLoginInfo(cdp, navigate = false) {
  if (navigate) {
   await cdp.send('Page.navigate', {url: 'https://www.douyin.com/'});
   await new Promise(r => setTimeout(r, 3500));
  }
  const cookiesRes = await cdp.send('Network.getCookies', {urls: ['https://www.douyin.com']});
  const cookies = cookiesRes?.cookies || [];
  const hasSession = cookies.some(c => ['sessionid', 'sessionid_ss', 'sid_tt', 'passport_auth_status'].includes(c.name) && c.value);
  let info = {};
  try {
   const evalRes = await cdp.send('Runtime.evaluate', {
    expression: `(() => {
     const text = document.body?.innerText || '';
     const loginBtn = !!document.querySelector('[data-e2e="login-button"], button:not([disabled])[class*="login"]');
     const avatar = document.querySelector('[data-e2e="user-avatar"] img, img[alt*="头像"]');
     return { title: document.title, hasLoginBtn: loginBtn && !avatar, avatarAlt: avatar?.alt || '' };
    })()`,
    returnByValue: true
   });
   info = evalRes?.result?.value || {};
  } catch {}
  const loggedIn = hasSession;
  const uidCookie = cookies.find(c => c.name === 'uid_tt' || c.name === 'uid_tt_ss')?.value || '';
  const platformId = uidCookie ? 'dy:' + uidCookie.slice(0, 24) : (loggedIn ? 'dy:session' : '');
  const username = (info.avatarAlt || '').replace(/的?头像$/, '').trim() || (loggedIn ? '抖音已登录账号' : '');
  const saved = put('check', {
   id: 'douyin-check',
   connected: true,
   loggedIn,
   platformId,
   username,
   error: '',
   at: now()
  });
  if (loggedIn && platformId && !all('account').some(a => a.platformId === platformId)) {
   put('account', {
    id: randomUUID(),
    platform: 'douyin',
    operator: '本机运营',
    name: username || '抖音账号',
    platformId,
    status: '已验证登录',
    verifiedAt: now()
   });
  }
  return saved;
 }

 async function openLoginWindow() {
  return withPage(async cdp => {
   await cdp.send('Page.bringToFront').catch(() => {});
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
   if (!qrImage) {
    try {
     const shot = await cdp.send('Page.captureScreenshot', {format: 'png'});
     if (shot?.data) qrImage = 'data:image/png;base64,' + shot.data;
    } catch {}
   }
   const finalStatus = await readLoginInfo(cdp, false);
   return {...finalStatus, qrImage};
  }, {visible: true});
 }

 async function checkLogin() {
  const fixedPort = Number(process.env.LEAD_DOUYIN_DEBUG_PORT || 9222);
  let activePort = 0;
  if (await isPortAlive(fixedPort)) activePort = fixedPort;
  else if (await isPortAlive(debugPort)) activePort = debugPort;
  else if (await isPortAlive(readSavedPort())) activePort = readSavedPort();
  if (!activePort) {
   return put('check', {id: 'douyin-check', connected: false, loggedIn: false, platformId: '', username: '', error: '请双击项目目录的「启动抖音浏览器.cmd」打开可见 Edge 窗口后，再点检查登录', at: now()});
  }
  debugPort = activePort;
  savePort(activePort);
  return withPage(cdp => readLoginInfo(cdp, false), {visible: true});
 }

 async function searchVideos({keyword, maxNotes = 8} = {}) {
  return withPage(async cdp => {
   // 确保当前页面在 douyin.com 域下，复用页面内字节官方 bdms 运行时自动签名 fetch
   const hostRes = await cdp.send('Runtime.evaluate', {expression: 'location.hostname', returnByValue: true}).catch(() => null);
   if (!/douyin\.com$/i.test(hostRes?.result?.value || '')) {
    await cdp.send('Page.navigate', {url: 'https://www.douyin.com/'});
    await new Promise(r => setTimeout(r, 3800));
   }
   const kw = JSON.stringify(String(keyword || '').trim());
   const count = Math.min(20, Math.max(8, Number(maxNotes) || 8));
   const captured = [];
   const seenIds = new Set();
   const evalRes = await cdp.send('Runtime.evaluate', {
    expression: `(async () => {
     const kw = encodeURIComponent(${kw});
     const urls = [
      '/aweme/v1/web/search/item/?device_platform=webapp&aid=6383&channel=channel_pc_web&search_channel=aweme_video_web&keyword=' + kw + '&search_source=normal_search&query_correct_type=1&is_filter_search=0&offset=0&count=${count}',
      '/aweme/v1/web/general/search/single/?device_platform=webapp&aid=6383&channel=channel_pc_web&search_channel=aweme_general&enable_history=1&keyword=' + kw + '&search_source=normal_search&query_correct_type=1&is_filter_search=0&offset=0&count=${count}'
     ];
     const bodies = [];
     for (const u of urls) {
      try {
       const r = await fetch(u, { credentials: 'include' });
       const txt = await r.text();
       if (txt && txt.length > 50) bodies.push(txt);
       if (bodies.length && txt.includes('aweme_id')) break;
      } catch {}
     }
     return bodies;
    })()`,
    awaitPromise: true,
    returnByValue: true
   }, 20000);
   for (const rawText of evalRes?.result?.value || []) {
    for (const parsed of parseDouyinJsonChunks(rawText)) {
     for (const item of normalizeDouyinSearchPayload(parsed)) {
      if (!item?.id || seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      captured.push(item);
     }
    }
   }
   if (!captured.length) throw Error('抖音搜索未获取到视频列表（可能登录态失效或触发了风控验证，请重新扫码登录）');
   return {items: captured.slice(0, maxNotes), has_more: false};
  }, {visible: true});
 }

 async function videoComments({awemeId, maxComments = 40} = {}) {
  return withPage(async cdp => {
   const comments = [];
   let noteInfo = {id: String(awemeId), title: '', desc: '', user_info: {user_id: '', nickname: ''}};
   // 确保当前页面在 douyin.com 域下，复用页面内字节官方 bdms 运行时自动签名 fetch
   const hostRes = await cdp.send('Runtime.evaluate', {expression: 'location.hostname', returnByValue: true}).catch(() => null);
   if (!/douyin\.com$/i.test(hostRes?.result?.value || '')) {
    await cdp.send('Page.navigate', {url: 'https://www.douyin.com/'});
    await new Promise(r => setTimeout(r, 3500));
   }
   const idStr = JSON.stringify(String(awemeId));
   // 1. 页内 fetch 获取视频详情（标题 + 作者信息）
   try {
    const detRes = await cdp.send('Runtime.evaluate', {
     expression: `(async () => {
      const r = await fetch('/aweme/v1/web/aweme/detail/?device_platform=webapp&aid=6383&channel=channel_pc_web&aweme_id=' + encodeURIComponent(${idStr}), { credentials: 'include' });
      return await r.text();
     })()`,
     awaitPromise: true,
     returnByValue: true
    }, 15000);
    const parsed = JSON.parse(detRes?.result?.value || '{}');
    const aweme = parsed?.aweme_detail;
    if (aweme) {
     noteInfo = {
      id: String(aweme.aweme_id || awemeId),
      title: String(aweme.desc || '').slice(0, 120),
      desc: String(aweme.desc || ''),
      user_info: {user_id: String(aweme.author?.uid || aweme.author?.sec_uid || ''), nickname: String(aweme.author?.nickname || '')}
     };
    }
   } catch {}
   // 2. 页内 fetch 分页获取评论列表（自动带 a_bogus / msToken，无需跳页渲染）
   const seen = new Set();
   let cursor = 0;
   for (let page = 0; page < 3 && comments.length < maxComments; page++) {
    try {
     const cRes = await cdp.send('Runtime.evaluate', {
      expression: `(async () => {
       const r = await fetch('/aweme/v1/web/comment/list/?device_platform=webapp&aid=6383&channel=channel_pc_web&aweme_id=' + encodeURIComponent(${idStr}) + '&cursor=${cursor}&count=20&item_type=0', { credentials: 'include' });
       return await r.text();
      })()`,
      awaitPromise: true,
      returnByValue: true
     }, 15000);
     const parsed = JSON.parse(cRes?.result?.value || '{}');
     const batch = normalizeDouyinCommentsPayload(parsed);
     for (const c of batch) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      comments.push(c);
      if (comments.length >= maxComments) break;
     }
     if (!parsed?.has_more || !batch.length) break;
     cursor = Number(parsed?.cursor) || (cursor + 20);
     await new Promise(r => setTimeout(r, 600));
    } catch { break; }
   }
   if (!noteInfo.user_info.user_id) noteInfo.user_info.user_id = 'dy_author_' + awemeId;
   return {note: noteInfo, comments, has_more: false};
  }, {visible: true});
 }

 async function replyComment({awemeId, replyId = '', content} = {}) {
  if (!awemeId || !content) throw Error('缺少抖音视频 ID 或回复正文');
  return withPage(async cdp => {
   // 确保当前页面在 douyin.com 域下，复用页面内字节官方 bdms 运行时自动签名 fetch
   const hostRes = await cdp.send('Runtime.evaluate', {expression: 'location.hostname', returnByValue: true}).catch(() => null);
   if (!/douyin\.com$/i.test(hostRes?.result?.value || '')) {
    await cdp.send('Page.navigate', {url: 'https://www.douyin.com/'});
    await new Promise(r => setTimeout(r, 3800));
   }
   const payload = JSON.stringify({
    awemeId: String(awemeId),
    replyId: String(replyId || ''),
    text: String(content)
   });
   const evalRes = await cdp.send('Runtime.evaluate', {
    expression: `(async () => {
     const p = ${payload};
     // 先获取字节官方 secsdk CSRF Token（第二段为有效 token）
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
     body.set('comment_send_celltime', String(2800 + Math.floor(Math.random() * 2500)));
     body.set('comment_video_follow', 'false');
     body.set('one_level_comment_rank', '-1');
     body.set('paste_edit_method', 'non_paste');
     if (p.replyId) body.set('reply_id', p.replyId);
     // 使用 XMLHttpRequest 发送 POST，确保字节官方 bdms 运行时自动附加 a_bogus 与 msToken 签名
     const res = await new Promise(resolve => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/aweme/v1/web/comment/publish?device_platform=webapp&aid=6383&channel=channel_pc_web', true);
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
     return res;
    })()`,
    awaitPromise: true,
    returnByValue: true
   }, 20000);
   const res = evalRes?.result?.value || {};
   if (res.verifyHeader) {
    throw Error('抖音触发评论二次身份验证（账号保护）：请确保 douyin.com 走国内直连网络，并在双击「启动抖音浏览器.cmd」打开的窗口中手动发一条评论完成扫码/短信验证后，即可正常自动回复');
   }
   let parsed = {};
   try { parsed = JSON.parse(res.txt || '{}'); } catch {}
   if (res.status !== 200 || !res.txt) {
    throw Error(`抖音返回发布失败：HTTP ${res.status || 0}（可能触发登录校验或频率限制）`);
   }
   if (parsed?.status_code && parsed.status_code !== 0) {
    throw Error('抖音返回发布失败：' + (parsed.status_msg || parsed.status_code));
   }
   const cid = String(parsed?.comment?.cid || '');
   if (!cid && parsed?.status_code !== 0) {
    throw Error('抖音返回发布失败：响应未包含有效评论 ID');
   }
   return {ok: true, cid, raw: parsed};
  }, {visible: true});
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
  close
 };
}
