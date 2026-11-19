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
  throw Error('抖音 Edge 浏览器启动超时，请先关闭已打开的抖音 Edge 窗口后重试');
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
   await new Promise(r => setTimeout(r, 4500));
   const status = await readLoginInfo(cdp, false);
   if (status.loggedIn) return {...status, qrImage: ''};
   // 精准定位顶部「登录 / Login」<button> 并用 CDP 真实鼠标点击
   const btnPos = await cdp.send('Runtime.evaluate', {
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
   const pos = btnPos?.result?.value;
   if (pos && Number.isFinite(pos.x)) {
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: pos.x, y: pos.y}).catch(() => {});
    await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1}).catch(() => {});
    await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1}).catch(() => {});
    await new Promise(r => setTimeout(r, 3800));
   }
   // 精准裁剪登录弹窗或高清二维码图片
   let qrImage = '';
   try {
    const evalQr = await cdp.send('Runtime.evaluate', {
     expression: `(() => {
      const imgs = Array.from(document.querySelectorAll('img'));
      const qr = imgs.find(i => {
       const r = i.getBoundingClientRect();
       return r.width >= 100 && r.width <= 340 && Math.abs(r.width - r.height) < 25 && r.left > 200 && (
        (i.src && i.src.startsWith('data:image/')) ||
        /二维码|qrcode|qr/i.test((i.alt || '') + ' ' + (i.className || '') + ' ' + (i.parentElement?.className || ''))
       );
      });
      if (!qr) return null;
      const r = qr.getBoundingClientRect();
      return { src: qr.src?.startsWith('data:image/') ? qr.src : '', rect: { x: Math.max(0, r.left - 14), y: Math.max(0, r.top - 14), width: r.width + 28, height: r.height + 28 } };
     })()`,
     returnByValue: true
    });
    const found = evalQr?.result?.value;
    if (found?.src) {
     qrImage = found.src;
    } else if (found?.rect) {
     const shot = await cdp.send('Page.captureScreenshot', {format: 'png', clip: {...found.rect, scale: 1}});
     if (shot?.data) qrImage = 'data:image/png;base64,' + shot.data;
    }
   } catch {}
   if (!qrImage) {
    try {
     const shot = await cdp.send('Page.captureScreenshot', {format: 'png'});
     if (shot?.data) qrImage = 'data:image/png;base64,' + shot.data;
    } catch {}
   }
   return {...status, qrImage};
  }, {visible: true});
 }

 async function checkLogin() {
  const activePort = (await isPortAlive(debugPort)) ? debugPort : readSavedPort();
  if (!(await isPortAlive(activePort))) {
   return put('check', {id: 'douyin-check', connected: false, loggedIn: false, platformId: '', username: '', error: '请先点击「打开抖音登录窗口」启动本机 Edge', at: now()});
  }
  debugPort = activePort;
  return withPage(cdp => readLoginInfo(cdp, false), {visible: true});
 }

 async function searchVideos({keyword, maxNotes = 8} = {}) {
  return withPage(async cdp => {
   const captured = [];
   const pendingBodies = [];
   const off = cdp.on('Network.responseReceived', params => {
    const u = params.response?.url || '';
    if (/\/aweme\/v1\/web\/(?:general\/search\/single|search\/item)\//.test(u)) {
     pendingBodies.push(params.requestId);
    }
   });
   try {
    const searchUrl = `https://www.douyin.com/search/${encodeURIComponent(keyword)}?type=video`;
    await cdp.send('Page.navigate', {url: searchUrl});
    const deadline = Date.now() + 14000;
    while (Date.now() < deadline && pendingBodies.length === 0) {
     await new Promise(r => setTimeout(r, 500));
    }
    await new Promise(r => setTimeout(r, 1500));
    for (const reqId of pendingBodies) {
     try {
      const body = await cdp.send('Network.getResponseBody', {requestId: reqId}, 5000);
      const parsed = JSON.parse(body.base64Encoded ? Buffer.from(body.body, 'base64').toString('utf8') : body.body);
      captured.push(...normalizeDouyinSearchPayload(parsed));
     } catch {}
    }
    // 兜底：若页面使用了 SSR / 首屏内嵌链接，直接从 DOM 提取视频链接
    if (!captured.length) {
     const domRes = await cdp.send('Runtime.evaluate', {
      expression: `Array.from(document.querySelectorAll('a[href*="/video/"]')).slice(0, 20).map(a => {
       const m = (a.getAttribute('href') || '').match(/\\/video\\/(\\d+)/);
       return m ? { id: m[1], title: (a.innerText || a.getAttribute('title') || '').trim().slice(0, 100) } : null;
      }).filter(Boolean)`,
      returnByValue: true
     });
     const seen = new Set();
     for (const row of domRes?.result?.value || []) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      captured.push({
       id: row.id, model_type: 'note', xsec_token: '',
       note_card: {note_id: row.id, id: row.id, display_title: row.title || keyword, desc: row.title || keyword, user: {user_id: '', nickname: ''}, interact_info: {}}
      });
     }
    }
   } finally {
    off();
   }
   if (!captured.length) throw Error('抖音搜索未获取到视频列表（可能触发了登录或滑块验证，请先点击「打开抖音登录窗口」在 Edge 中完成验证）');
   return {items: captured.slice(0, maxNotes), has_more: false};
  }, {visible: true});
 }

 async function videoComments({awemeId, maxComments = 40} = {}) {
  return withPage(async cdp => {
   const comments = [];
   let noteInfo = {id: String(awemeId), title: '', desc: '', user_info: {user_id: '', nickname: ''}};
   const commentReqIds = [];
   const detailReqIds = [];
   const off = cdp.on('Network.responseReceived', params => {
    const u = params.response?.url || '';
    if (/\/aweme\/v1\/web\/comment\/list\//.test(u)) commentReqIds.push(params.requestId);
    else if (/\/aweme\/v1\/web\/aweme\/detail\//.test(u)) detailReqIds.push(params.requestId);
   });
   try {
    await cdp.send('Page.navigate', {url: `https://www.douyin.com/video/${encodeURIComponent(awemeId)}`});
    const deadline = Date.now() + 14000;
    while (Date.now() < deadline && commentReqIds.length === 0) {
     await new Promise(r => setTimeout(r, 500));
    }
    // 轻滚一下评论区触发加载更多
    await cdp.send('Runtime.evaluate', {expression: 'window.scrollBy(0, 500);'}).catch(() => {});
    await new Promise(r => setTimeout(r, 1800));
    for (const reqId of detailReqIds) {
     try {
      const body = await cdp.send('Network.getResponseBody', {requestId: reqId}, 5000);
      const parsed = JSON.parse(body.base64Encoded ? Buffer.from(body.body, 'base64').toString('utf8') : body.body);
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
    }
    const seen = new Set();
    for (const reqId of commentReqIds) {
     try {
      const body = await cdp.send('Network.getResponseBody', {requestId: reqId}, 5000);
      const parsed = JSON.parse(body.base64Encoded ? Buffer.from(body.body, 'base64').toString('utf8') : body.body);
      for (const c of normalizeDouyinCommentsPayload(parsed)) {
       if (seen.has(c.id)) continue;
       seen.add(c.id);
       comments.push(c);
       if (comments.length >= maxComments) break;
      }
     } catch {}
    }
    // 若详情接口未捕获作者，给一个非空占位避免被 commentersOnly 误滤
    if (!noteInfo.user_info.user_id) noteInfo.user_info.user_id = 'dy_author_' + awemeId;
   } finally {
    off();
   }
   return {note: noteInfo, comments, has_more: false};
  }, {visible: true});
 }

 async function replyComment({awemeId, content} = {}) {
  if (!awemeId || !content) throw Error('缺少抖音视频 ID 或回复正文');
  return withPage(async cdp => {
   const publishReqIds = [];
   const off = cdp.on('Network.responseReceived', params => {
    if (/\/aweme\/v1\/web\/comment\/publish/.test(params.response?.url || '')) publishReqIds.push(params.requestId);
   });
   try {
    await cdp.send('Page.navigate', {url: `https://www.douyin.com/video/${encodeURIComponent(awemeId)}`});
    await new Promise(r => setTimeout(r, 4000));
    const focused = await cdp.send('Runtime.evaluate', {
     expression: `(() => {
      const box = document.querySelector('[data-e2e="comment-input"] [contenteditable="true"], .DraftEditor-editorContainer [contenteditable="true"], div[contenteditable="true"]');
      if (!box) return false;
      box.focus();
      return true;
     })()`,
     returnByValue: true
    });
    if (!focused?.result?.value) throw Error('未找到抖音评论输入框，请先确认已在 Edge 中登录抖音');
    await cdp.send('Input.insertText', {text: content});
    await new Promise(r => setTimeout(r, 600));
    await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13});
    await cdp.send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13});
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && publishReqIds.length === 0) {
     await new Promise(r => setTimeout(r, 400));
    }
    if (publishReqIds.length) {
     const body = await cdp.send('Network.getResponseBody', {requestId: publishReqIds[0]}, 5000);
     const parsed = JSON.parse(body.base64Encoded ? Buffer.from(body.body, 'base64').toString('utf8') : body.body);
     if (parsed?.status_code && parsed.status_code !== 0) throw Error('抖音返回发布失败：' + (parsed.status_msg || parsed.status_code));
     return {ok: true, cid: String(parsed?.comment?.cid || ''), raw: parsed};
    }
    return {ok: true, cid: '', note: '已触发提交，请在视频页核验'};
   } finally {
    off();
   }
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
