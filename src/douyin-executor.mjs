// 抖音本机 Edge 持久化浏览器引擎（零外部依赖，基于 Node 24 原生 WebSocket + CDP）
// 核心策略：复用本机 Edge + 持久化 Profile 保留真实指纹与登录态；通过 CDP 拦截官方 XHR JSON 响应，无需破解签名。
import {existsSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {summarizeDiagnosis} from './network-doctor.mjs';
import {resolveSandboxSpec} from './account-sandbox.mjs';
import {createBrowserLifecycle,findBrowser} from './cdp-browser.mjs';
import {observeCommentPost} from './comment-submission.mjs';

export function findSystemBrowser() {
 return findBrowser(process.env.LEAD_DOUYIN_BROWSER_PATH?.trim());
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
const extraKeywords=key=>String(process.env[key]||'').split(/[,，]/).map(term=>term.trim().toLowerCase()).filter(Boolean);
const extraKoKeywords=extraKeywords('LEAD_DOUYIN_KO_KEYWORDS');
const extraJaKeywords=extraKeywords('LEAD_DOUYIN_JA_KEYWORDS');
const includesTerm=(text,terms)=>terms.some(term=>text.toLowerCase().includes(term));
export function isDouyinVideoRelevant(item, keyword = '') {
 const kw = String(keyword || '').trim();
 if (!kw) return true;
 const text = `${item?.note_card?.display_title || ''} ${item?.note_card?.desc || ''} ${item?.note_card?.user?.nickname || ''}`;
 if (!text.trim()) return false;
 const isKoKw = /韩语|韩文|四十音|TOPIK|延世|首尔|赴韩|韩国/i.test(kw)||includesTerm(kw,extraKoKeywords);
 const isJaKw = /日语|五十音|JLPT|EJU|\bN[1-5]\b|赴日|日本/i.test(kw)||includesTerm(kw,extraJaKeywords);
 if (isKoKw) return /韩语|韩文|韩国|四十音|收音|TOPIK|延世|首尔|小语种|外语|语言|留学/i.test(text)||includesTerm(text,extraKoKeywords);
 if (isJaKw) return /日语|日本|五十音|JLPT|EJU|\bN[1-5]\b|假名|小语种|外语|语言|留学/i.test(text)||includesTerm(text,extraJaKeywords);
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
 const {withPage,setWindowVisibility,close,closeAll,isPortAlive,readSavedPort,currentPort}=createBrowserLifecycle({root,platform:'douyin',label:'抖音',homepage:'https://www.douyin.com/',defaultPort:9222,findExecutable:findSystemBrowser,fetcher,doctor,log,now,pickAccount:pickFallbackAccount});

 const checkState = () => get('douyin-check') || {id: 'douyin-check', connected: false, loggedIn: false, username: '', platformId: '', at: ''};

 function pickFallbackAccount(account = null) {
  if (account) return account;
  return all('account').find(a => a.enabled !== false && (a.platform === 'douyin' || String(a.platformId || '').startsWith('dy:'))) || null;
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
  const rawPlatformId = !loggedIn ? '' : (profile.uid ? profile.uid : uidCookie ? 'dy:' + uidCookie.slice(0, 24) : 'dy:session');
  const cleanAvatarNick = (info.avatarAlt || '').replace(/的?头像$|\s*avatar$/i, '').trim();
  const username = !loggedIn ? '' : (profile.nickname || cleanAvatarNick || targetAccount?.name || '抖音已登录账号');
  let platformId = rawPlatformId;
  if (loggedIn && rawPlatformId) {
   let account = (targetAccount?.id && get(targetAccount.id)) || all('account').find(a => a.platformId === rawPlatformId) || (profile.uid ? all('account').find(a => a.platform === 'douyin' && String(a.platformId || '').startsWith('dy:')) : null) || (!profile.uid ? all('account').find(a => a.enabled !== false && a.platform === 'douyin' && /^\d+$/.test(String(a.platformId || ''))) : null);
   if (!account) {
    account = put('account', {
     id: randomUUID(),
     platform: 'douyin',
     operator: '本机运营',
     name: username || '抖音账号',
     platformId: rawPlatformId,
     status: '已验证登录',
     verifiedAt: now()
    });
   } else {
    const keepNumericPid = /^\d+$/.test(String(account.platformId || '')) && !/^\d+$/.test(String(rawPlatformId || ''));
    const nextPid = keepNumericPid ? account.platformId : rawPlatformId;
    platformId = nextPid;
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
   if (!wf?.accountId) put('config', {...wf, id: 'workflow-config', enabled: wf?.enabled ?? true, accountId: account.id, dailyDraftLimit: wf?.dailyDraftLimit ?? 30, commentExperience: wf?.commentExperience || '', minIntervalSeconds: wf?.minIntervalSeconds ?? 0, maxIntervalSeconds: wf?.maxIntervalSeconds ?? 0, activeHoursEnabled: !!wf?.activeHoursEnabled, activeStartHour: wf?.activeStartHour ?? 9, activeEndHour: wf?.activeEndHour ?? 22});
  }
  const saved = put('check', {
   id: 'douyin-check',
   connected: true,
   loggedIn,
   platformId,
   username,
   error: '',
   at: now()
  });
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
  if (await isPortAlive(fixedPort)) activePort = fixedPort;
  else if (isDefaultSlot && await isPortAlive(currentPort())) activePort = currentPort();
  else if (await isPortAlive(readSavedPort(spec.portFile))) activePort = readSavedPort(spec.portFile);
  if (!activePort && launch && existsSync(spec.profileDir)) {
   // 自动任务：浏览器被关掉时用同一个持久化配置目录重新拉起（最小化）
   try {
    return await withPage(async cdp => {
     log('info', 'douyin', `抖音浏览器 [${spec.slot}] 未运行，已自动以最小化方式重新启动`);
     await new Promise(r => setTimeout(r, 4000));
     return readLoginInfo(cdp, true, effAccount);
    }, {visible: true, minimized: true, account: effAccount});
   } catch (error) {
    log('error', 'douyin', '自动启动抖音浏览器失败：' + error.message);
   }
  }
  if (!activePort) {
   return put('check', {id: 'douyin-check', connected: false, loggedIn: false, platformId: '', username: '', error: '请点击「打开沙箱窗口扫码」或双击项目目录的「启动抖音浏览器.cmd」打开可见 Edge 窗口后，再点检查登录', at: now()});
  }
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
       const item={id:card.id,note_card:{display_title:card.title||'',user:{nickname:''}}};
       if(card.title&&!isDouyinVideoRelevant(item,keyword))continue;
       seenIds.add(card.id);
       captured.push(item);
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
   if (denied(detail)) throw Error('抖音拒绝读取视频详情或要求验证，请在抖音页面确认');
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
    if (denied(res)) throw Error('抖音拒绝读取评论或要求验证，请在抖音页面确认');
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
   }
   return {note: noteInfo, comments, has_more: false};
  }, {visible: true, minimized: true, account});
 }

 async function prepareReplyPage(cdp,awemeId,replyId) {
  const videoUrl = `https://www.douyin.com/video/${encodeURIComponent(String(awemeId))}`;
  await cdp.send('Page.bringToFront').catch(() => {});
  // 建立干净的页面上下文，清除上一次的回复态和旧版本遗留的 XHR Hook。
  const navigation = await cdp.send('Page.navigate', {url: videoUrl}, 35000);
  if (!navigation?.loaderId && !navigation?.errorText) await cdp.send('Page.reload', {}, 35000);
  await new Promise(r => setTimeout(r, 4500));

  let prep = {found: false};
  let unloginHits = 0;
  let reloginTried = false;
  let navRetried = false;
  let navigationError = navigation?.errorText || '';
  let replyClickAttempts = 0;
  let useScopedReplyHook = false;
  const startedAt = Date.now();
  let boxDeadline = startedAt + 20000;
  const domFallbackAt = startedAt + 6000;
  while (Date.now() < boxDeadline && !prep.found) {
   const allowFallback = Boolean(replyId) && Date.now() >= domFallbackAt;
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
      const pageDiag = () => 'title=' + document.title + '|url=' + location.pathname + '|txt='
       + (document.body?.innerText || '').replace(/\\s+/g, ' ').slice(0, 100);
      const findGenericBox = () => {
       for (const s of selectors) {
        const el = Array.from(document.querySelectorAll(s)).find(n => n.getBoundingClientRect().width > 20 && !isExcluded(n));
        if (el) return el;
       }
       return null;
      };
      const wakeGenericPlaceholder = () => {
       const c = document.querySelector('.comment-input-inner-container') || Array.from(document.querySelectorAll('div, span, p')).find(n => {
        if (isExcluded(n) || n.children.length > 2) return false;
        const t = (n.innerText || '').trim();
        if (!/^(留下你的精彩评论吧|善语结善缘|说点什么|有爱评论)/.test(t) || t.length > 24) return false;
        const r = n.getBoundingClientRect();
        return r.width > 40 && r.height > 10 && r.height < 80;
       });
       if (c && !isExcluded(c) && c.getBoundingClientRect().width > 40) {
        c.scrollIntoView({block: 'center'});
        const r = c.getBoundingClientRect();
        c.dispatchEvent(new MouseEvent('mousedown', {bubbles: true, clientX: r.left + 80, clientY: r.top + 20}));
        c.click();
        return true;
       }
       return false;
      };
      let box = null;
      let fallbackHook = false;
      const cid = ${JSON.stringify(String(replyId))};
      if (cid) {
       const item = Array.from(document.querySelectorAll('[data-comment-id], [data-cid]')).find(el =>
        el.getAttribute('data-comment-id') === cid || el.getAttribute('data-cid') === cid)
        || document.getElementById('comment-' + cid) || document.getElementById(cid);
       if (!item) {
        if (${allowFallback}) {
         box = findGenericBox();
         if (!box && wakeGenericPlaceholder()) {
          box = findGenericBox();
          if (!box) return {found: false, diag: '已点击唤醒抖音评论占位框'};
         }
         if (box) fallbackHook = true;
        }
        if (!box) {
         const icon = document.querySelector('[data-e2e="feed-comment-icon"]');
         const scroller = document.querySelector('.route-scroll-container, .parent-route-container') || document.scrollingElement;
         if (icon && !document.querySelector('[data-e2e="comment-list"], [data-e2e="comment-item"]')) icon.click();
         if (scroller) scroller.scrollTop += 600;
         return {found: false, diag: '未找到目标评论|' + pageDiag()};
        }
       } else {
        const itemSelector = '[data-comment-id], [data-cid], [id^="comment-"], [data-e2e="comment-item"]';
        const belongsToItem = el => {
         const owner = el.closest(itemSelector);
         return !owner || owner === item || owner.contains(item);
        };
        const editors = Array.from(document.querySelectorAll(selectors.join(',')));
        if (${replyClickAttempts} > 0) {
         box = editors.find(el => {
          if (isExcluded(el) || el.getBoundingClientRect().width <= 20) return false;
          const placeholder = [el.getAttribute('placeholder'), el.getAttribute('aria-label'),
           el.getAttribute('data-placeholder'), el.closest('.DraftEditor-root')?.querySelector('.public-DraftEditorPlaceholder-inner')?.textContent].join(' ');
          return (item.contains(el) && belongsToItem(el)) || /回复|reply/i.test(placeholder);
         });
        }
        if (!box) {
         const reply = Array.from(item.querySelectorAll('button, [role="button"], [data-e2e*="reply"], span')).find(el => {
          const rect = el.getBoundingClientRect();
          return rect.width > 5 && rect.height > 5 && belongsToItem(el)
           && /^(回复|reply)$/i.test((el.innerText || el.getAttribute('aria-label') || '').trim());
         });
         if (reply && ${replyClickAttempts} < 4) {
          reply.scrollIntoView({block: 'center'});
          reply.click();
          const rr = reply.getBoundingClientRect();
          return {found: false, replyClicked: true, clickReply: Number.isFinite(rr.left) ? {x: Math.round(rr.left + rr.width / 2), y: Math.round(rr.top + rr.height / 2)} : null};
         }
         if (${allowFallback}) {
          box = findGenericBox();
          if (box) fallbackHook = true;
         }
         if (!box) return {found: false, diag: reply ? '未识别到目标评论的回复输入框' : '未找到目标评论的回复按钮'};
        }
       }
      } else {
       box = findGenericBox();
       if (!box && wakeGenericPlaceholder()) box = findGenericBox();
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
       return { found: false, diag: pageDiag() };
      }
      box.scrollIntoView({block: 'center'});
      box.focus();
      box.click();
      if (box.tagName === 'TEXTAREA') box.select();
      else {
       const sel = window.getSelection();
       const range = document.createRange();
       range.selectNodeContents(box);
       sel.removeAllRanges();
       sel.addRange(range);
      }
      return {found: document.activeElement === box, fallbackHook};
     } catch (e) {
      return { found: false, diag: 'err=' + e.message };
     }
    })()`,
    returnByValue: true
   }).catch(() => null);
   prep = boxPrep?.result?.value || {found: false};
   if (!prep.found && navigationError) prep.diag = navigationError + '|' + (prep.diag || '');
   if (prep.replyClicked) {
    replyClickAttempts++;
    if (replyClickAttempts >= 2 && prep.clickReply && Number.isFinite(prep.clickReply.x)) {
     await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', x: prep.clickReply.x, y: prep.clickReply.y, button: 'left', clickCount: 1}).catch(() => {});
     await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: prep.clickReply.x, y: prep.clickReply.y, button: 'left', clickCount: 1}).catch(() => {});
    }
   }
   if (prep.found && prep.fallbackHook) useScopedReplyHook = true;
   if (prep.unlogged) {
    if (!reloginTried) {
     reloginTried = true;
     if (await tryOneClickRelogin(cdp)) {
      replyClickAttempts = 0;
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
   if (!prep.found && !navRetried && /ERR_TIMED_OUT|ERR_CONNECTION|ERR_PROXY|无法访问此页面|响应时间太长/i.test(String(prep.diag || ''))) {
    navRetried = true;
    const retry = await cdp.send('Page.navigate', {url: videoUrl}, 35000).catch(() => null);
    navigationError = retry?.errorText || '';
    replyClickAttempts = 0;
    await new Promise(r => setTimeout(r, 4500));
    boxDeadline = Date.now() + 18000;
    continue;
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
   if (/ERR_TIMED_OUT|ERR_CONNECTION|ERR_PROXY|无法访问此页面|响应时间太长/i.test(String(prep.diag || ''))) {
    throw Object.assign(Error('抖音页面加载失败（网络或代理超时，请将 douyin.com 设为代理直连）：' + (prep.diag || '').slice(0, 120)), {definitelyUnsent: true});
   }
   throw Object.assign(Error('未找到抖音评论输入框（' + (prep.diag || '视频可能已关闭评论或页面仍在加载') + '）'), {definitelyUnsent: true});
  }
  return {useScopedReplyHook};
 }

 async function installScopedReplyHook(cdp, awemeId, replyId) {
  await cdp.send('Runtime.evaluate', {
   expression: `(() => {
    const targetAweme = ${JSON.stringify(String(awemeId))};
    const targetReply = ${JSON.stringify(String(replyId))};
    if (!targetReply || typeof XMLHttpRequest === 'undefined') return false;
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    let restored = false;
    const restore = () => {
     if (restored) return;
     restored = true;
     XMLHttpRequest.prototype.open = origOpen;
     XMLHttpRequest.prototype.send = origSend;
     try { delete window.__dyScopedRestore; } catch {}
    };
    window.__dyScopedRestore = restore;
    XMLHttpRequest.prototype.open = function(method, url, ...rest) {
     this.__dyPublishUrl = typeof url === 'string' && url.includes('/aweme/v1/web/comment/publish') ? url : '';
     return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function(body) {
     if (this.__dyPublishUrl) {
      let nextBody = body;
      if (typeof body === 'string' && (!targetAweme || body.includes('aweme_id=' + encodeURIComponent(targetAweme)) || body.includes('aweme_id=' + targetAweme))) {
       const params = new URLSearchParams(body);
       if (!params.get('reply_id') || params.get('reply_id') === '0') {
        params.set('reply_id', targetReply);
        nextBody = params.toString();
       }
      }
      restore();
      return origSend.call(this, nextBody);
     }
     return origSend.call(this, body);
    };
    return true;
   })()`,
   returnByValue: true
  }).catch(() => {});
 }

 async function clearScopedReplyHook(cdp) {
  await cdp.send('Runtime.evaluate', {
   expression: `(() => { if (typeof window.__dyScopedRestore === 'function') window.__dyScopedRestore(); })()`,
   returnByValue: true
  }).catch(() => {});
 }

 async function readDouyinReceipt(cdp,post) {
  const {response, raw, error, requestSent} = await post.wait(7500);
  const headers = Object.entries(response?.headers || {});
  if (headers.some(([name, value]) => name.toLowerCase() === 'x-tt-verify-passport-decision' && value)) {
   await cdp.send('Page.bringToFront').catch(() => {});
   throw Object.assign(Error('抖音触发评论二次身份验证（账号保护）：请在抖音窗口中手动发一条评论完成验证，完成后点击任务卡片「已完成验证 · 立即重试失败评论」即可继续'), {definitelyUnsent: true, verificationRequired: true});
  }
  const status = response?.status;
  if (!requestSent && !status) {
   throw Object.assign(Error('抖音未观察到评论提交请求，已安全中止（可自动重试）'), {definitelyUnsent: true});
  }
  if (error || !status || status >= 500) {
   throw Object.assign(Error(`抖音提交响应异常：${error || 'HTTP ' + (status || 0)}（可能已写入平台，需回读核验）`), {uncertain: true});
  }
  if (status !== 200) {
   const definitelyUnsent = status >= 400 && status < 500 && status !== 408 && status !== 429;
   throw Object.assign(Error(`抖音${definitelyUnsent ? '明确拒绝发布' : '提交响应异常'}：HTTP ${status}`), {definitelyUnsent, uncertain: !definitelyUnsent});
  }
  let parsed;
  try { parsed = JSON.parse(raw); } catch {}
  if (!parsed || (parsed.status_code === undefined && !parsed.comment?.cid)) {
   throw Object.assign(Error('抖音提交响应缺少有效回执（需回读核验）'), {uncertain: true});
  }
  if (Number(parsed.status_code || 0) !== 0) {
   throw Object.assign(Error('抖音明确拒绝发布：' + (parsed.status_msg || parsed.status_code)), {definitelyUnsent: true});
  }
  return {ok: true, cid: String(parsed.comment?.cid || ''), raw: parsed};
 }

 async function replyComment({awemeId, replyId = '', content, account = null} = {}) {
  if (!awemeId || !content) throw Object.assign(Error('缺少抖音视频 ID 或回复正文'), {definitelyUnsent: true});
  let submitAttempted = false;
  try {
   return await withPage(async cdp => {
    const {useScopedReplyHook} = await prepareReplyPage(cdp,awemeId,replyId);
    // 使用刚定位的输入框；编辑成功之前的异常仍属于发送前失败。
    await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8});
    await cdp.send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8});
    await cdp.send('Input.insertText', {text: String(content)});
    await new Promise(r => setTimeout(r, 750));

    const post = observeCommentPost(cdp, '/aweme/v1/web/comment/publish');
    if (useScopedReplyHook && replyId) await installScopedReplyHook(cdp, awemeId, replyId);
    try {
     submitAttempted = true;
     const click = await cdp.send('Runtime.evaluate', {
      expression: `(() => {
       const box = document.activeElement;
       if (!box || (!box.isContentEditable && box.tagName !== 'TEXTAREA')) return 'no-editor';
       const norm = s => String(s || '').replace(/\\s+/g, '');
       const expected = norm(${JSON.stringify(String(content))});
       const actual = norm(box.value ?? box.innerText ?? '');
       const snippet = expected.slice(0, Math.min(12, expected.length));
       if (!snippet || !actual.includes(snippet)) return 'no-editor';
       const root = box.closest('.comment-input-inner-container') || box.closest('[data-e2e="comment-input"]') || box.parentElement?.parentElement?.parentElement;
       const btn = Array.from(root?.querySelectorAll('button, [role="button"], span, div') || []).reverse().find(el => {
        const r = el.getBoundingClientRect();
        if (el.disabled || el.getAttribute('aria-disabled') === 'true' || r.width < 14 || r.width > 96 || r.height < 14 || r.height > 60) return false;
        const txt = (el.innerText || el.getAttribute('aria-label') || '').trim();
        if (/^(发送|发布|post|send)$/i.test(txt)) return true;
        return !el.querySelector?.('button, [role="button"]') && /submit|send|comment-submit/i.test(String(el.className || ''));
       });
       if (!btn) return 'no-button';
       btn.click();
       return 'clicked';
      })()`,
      returnByValue: true
     });
     const outcome = click?.result?.value;
     if (!post.requestSent && outcome === 'no-editor') {
      throw Object.assign(Error('抖音评论输入框未就绪，已停止提交'), {definitelyUnsent: true});
     }
     if (!post.requestSent && outcome === 'clicked') {
      await new Promise(r => setTimeout(r, 600));
     }
     if (!post.requestSent) {
      await cdp.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13});
      await cdp.send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13});
     }

     return await readDouyinReceipt(cdp,post);
    } finally {
     if (useScopedReplyHook) await clearScopedReplyHook(cdp);
     post.close();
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
 async function readThread({awemeId, commentId = '', account = null, preflight = false, maxPages = 3} = {}) {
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
    let parsed;
    try{
     const res=await cdp.send('Runtime.evaluate',{
      expression:`(async()=>{
       const response=await fetch(${JSON.stringify(endpoint)},{credentials:'include',signal:AbortSignal.timeout(10000)});
       return {status:response.status,verify:!!response.headers.get('x-tt-verify-passport-decision'),text:await response.text()};
      })()`,awaitPromise:true,returnByValue:true
     },15000);
     const response=res?.result?.value;
     if(response?.verify||[401,403,429].includes(response?.status))throw Error('抖音评论回读触发风控或需要验证');
     if(!response||response.status<200||response.status>=300)throw Error('抖音评论回读未收到有效响应');
     if(!response.text?.trim()){
      if(preflight)break;
      throw Error('抖音评论回读未收到有效响应');
     }
     parsed=JSON.parse(response.text);
     if(!parsed||(parsed.status_code!=null&&Number(parsed.status_code)!==0))throw Error('抖音评论读取失败：'+(parsed?.status_msg||parsed?.status_code||'响应无效'));
     if(!Array.isArray(parsed.comments)){
      if(parsed.status_code===0&&Number(parsed.total??parsed.comment_count)===0)break;
      if(preflight){log('warn','douyin','抖音发前回读缺少评论列表，继续执行');break;}
      throw Error('抖音回读响应缺少评论列表');
     }
    }catch(error){
     if(!page)throw error;
     log('warn','douyin','抖音后续评论页暂不可读，保留已读取结果：'+error.message);
     break;
    }
    const hasMore = Number(parsed.has_more) > 0;
    for (const c of parsed.comments || []) push(c, commentId || '');
    if (!hasMore || !(parsed.comments || []).length) break;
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

 return {
  state: () => ({
   douyin: {
    browserFound: !!findSystemBrowser(),
    running: !!currentPort(),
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
