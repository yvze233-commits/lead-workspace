// 小红书本机 Edge 持久化浏览器引擎（零外部依赖，基于 Node 24 原生 WebSocket + CDP）
// 核心策略：与抖音执行器同款架构，复用本机 Edge + 独立持久化 Profile（data/xhs-profile）保留真实指纹与长期登录态；
// 通过 CDP 拦截官方 XHR JSON 响应（搜索/评论/发评回执），无需第三方无头二进制，彻底告别反复掉线与 75 秒黑盒超时。
import {existsSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {summarizeDiagnosis} from './network-doctor.mjs';
import {resolveSandboxSpec} from './account-sandbox.mjs';
import {createBrowserLifecycle,findBrowser} from './cdp-browser.mjs';
import {observeCommentPost} from './comment-submission.mjs';

export function findXhsBrowser() {
 return findBrowser(process.env.LEAD_XHS_BROWSER_PATH?.trim() || process.env.LEAD_DOUYIN_BROWSER_PATH?.trim());
}

export function normalizeXhsSearchPayload(payload,{timeFilter='不限',noteType='不限',at=Date.now()}={}) {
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
  const type=String(card.type||card.note_type||card.noteType||'').toLowerCase();
  if((noteType==='视频笔记'&&['normal','image'].includes(type))||(noteType==='普通笔记'&&type==='video'))continue;
  const time=card.create_time??card.createTime??card.publish_time??card.publishTime??card.time??item.create_time??item.publish_time;
  const timestamp=Number(time);
  const published=timestamp>0?(timestamp<1e12?timestamp*1000:timestamp):Date.parse(time);
  const days=({'一天内':1,'一周内':7,'半年内':183})[timeFilter];
  if(days&&Number.isFinite(published)&&published<at-days*86400000)continue;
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
 const {withPage,setWindowVisibility,close,closeAll,isPortAlive,readSavedPort,currentPort}=createBrowserLifecycle({root,platform:'xhs',label:'小红书',homepage:'https://www.xiaohongshu.com/explore',defaultPort:9223,findExecutable:findXhsBrowser,fetcher,doctor,log,now,pickAccount:pickFallbackAccount});

 const checkState = () => get('executor-check') || {id: 'executor-check', connected: false, loggedIn: false, username: '', platformId: '', at: ''};

 function pickFallbackAccount(account = null) {
  if (account) return account;
  return all('account').find(a => a.enabled !== false && a.platform !== 'douyin' && !String(a.platformId || '').startsWith('dy:')) || null;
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
     ...wf,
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
  if (await isPortAlive(fixedPort)) activePort = fixedPort;
  else if (isDefaultSlot && await isPortAlive(currentPort())) activePort = currentPort();
  else if (await isPortAlive(readSavedPort(spec.portFile))) activePort = readSavedPort(spec.portFile);

  if (!activePort && launch && existsSync(spec.profileDir)) {
   try {
    return await withPage(async cdp => {
     log('info', 'xhs', `小红书浏览器 [${spec.slot}] 未运行，已自动以最小化方式重新启动`);
     await new Promise(r => setTimeout(r, 3500));
     return readLoginInfo(cdp, true, effAccount);
    }, {visible: true, minimized: true, account: effAccount});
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

 async function searchFeeds({keyword, sort = 'general', timeFilter='不限', noteType='不限', maxNotes = 25, page = 1} = {}) {
  return withPage(async cdp => {
   const captured = [];
   const filters={timeFilter,noteType,at:Date.parse(now())};
   const seenIds = new Set();
   const firstPage = Math.max(1, Math.trunc(Number(page) || 1));
   const limit = Math.max(1, Math.trunc(Number(maxNotes) || 25));
   let hasMore;
   let lastPage = 0;
   let foundRequestedPage = false;
   const reqIds = [];
   const requestPages = new Map();

   const offRequest = cdp.on('Network.requestWillBeSent', ({requestId, request}) => {
    if (request.method !== 'POST' || !request.url.includes('/api/sns/web/v1/search/notes')) return;
    try {
     const requestPage = Number(JSON.parse(request.postData).page);
     if (Number.isInteger(requestPage) && requestPage > 0) requestPages.set(requestId, requestPage);
    } catch {}
   });
   const offRecv = cdp.on('Network.responseReceived', params => {
    const u = params?.response?.url || '';
    if (u.includes('/api/sns/web/v1/search/notes') && params.response.status === 200 && requestPages.has(params.requestId)) {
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
    const scrollRounds = Math.min(9, firstPage - 1 + Math.ceil(limit / 15) - 1);
    for (let s = 0; s < scrollRounds; s++) {
     await cdp.send('Runtime.evaluate', {
      expression: 'window.scrollTo({top: document.scrollingElement.scrollHeight, behavior: "instant"})'
     }).catch(() => {});
     await new Promise(r => setTimeout(r, 1600));
    }

    for (const rid of reqIds.sort((a, b) => requestPages.get(a) - requestPages.get(b))) {
     try {
      const bodyRes = await cdp.send('Network.getResponseBody', {requestId: rid}, 8000);
      const raw = bodyRes?.base64Encoded ? Buffer.from(bodyRes.body, 'base64').toString('utf8') : bodyRes?.body;
      const parsed = JSON.parse(raw || '{}');
      const responsePage = requestPages.get(rid);
      const data = parsed?.data || parsed;
      if (parsed.success === false || (parsed.code && Number(parsed.code) !== 0) || !Array.isArray(data?.items || data?.feeds)) continue;
      if (responsePage === firstPage) foundRequestedPage = true;
      if (responsePage >= lastPage) {
       lastPage = responsePage;
       hasMore = data.has_more;
      }
      if (responsePage < firstPage) continue;
      for (const item of normalizeXhsSearchPayload(parsed,filters)) {
       if (!item.id || seenIds.has(item.id)) continue;
       seenIds.add(item.id);
       captured.push(item);
      }
     } catch {}
    }

    // 兜底：若 XHR 未捕获，从 __INITIAL_STATE__ 读取
    if (!captured.length && firstPage === 1 && !lastPage) {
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
      for (const item of normalizeXhsSearchPayload(parsed,filters)) {
       if (!item.id || seenIds.has(item.id)) continue;
       seenIds.add(item.id);
       captured.push(item);
      }
     } catch {}
    }
   } finally {
    offRequest();
    offRecv();
   }

   if ((!captured.length && hasMore !== false && lastPage < firstPage) || (lastPage > firstPage && !foundRequestedPage)) {
    throw Error('小红书搜索未获取到第 ' + firstPage + ' 页笔记（请检查网络和小红书浏览器窗口）');
   }
   return {items: captured.slice(0, limit), has_more: captured.length > limit || (hasMore ?? captured.length > 0)};
  }, {visible: true, minimized: true});
 }

 async function feedDetail({feedId, xsecToken = '', maxComments = 40, account = null, requireCommentList = false, fullCommentList = false} = {}) {
  return withPage(cdp=>readFeedDetail(cdp,{feedId,xsecToken,maxComments,requireCommentList,fullCommentList}),{visible:true,minimized:true,account});
 }

 async function readFeedDetail(cdp,{feedId,xsecToken,maxComments,requireCommentList,fullCommentList}) {
   const commentReqIds = [];
   const feedReqIds = [];
   const offRecv = cdp.on('Network.responseReceived', params => {
    const u = params?.response?.url || '';
    if (params.response.status !== 200) return;
    if (u.includes('/api/sns/web/v2/comment/page')) {
     if (!requireCommentList || new URL(u).searchParams.get('note_id') === String(feedId)) {
      commentReqIds.push({id: params.requestId, url: u});
     }
    }
    else if (u.includes('/api/sns/web/v1/feed')) feedReqIds.push(params.requestId);
   });

   let noteInfo = {id: String(feedId), title: '', desc: '', user_info: {user_id: '', nickname: ''}};
   const comments = [];
   const seen = new Set();
   let lastCommentPage, commentPageUrl;
   function addComments(parsed) {
    for (const c of normalizeXhsCommentsPayload(parsed)) {
     if (seen.has(c.id)) continue;
     seen.add(c.id);
     comments.push(c);
     if (!fullCommentList && comments.length >= maxComments) break;
    }
   }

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
    for (const {id, url} of commentReqIds) {
     try {
      const bodyRes = await cdp.send('Network.getResponseBody', {requestId: id}, 8000);
      const raw = bodyRes?.base64Encoded ? Buffer.from(bodyRes.body, 'base64').toString('utf8') : bodyRes?.body;
      const parsed = JSON.parse(raw || '{}');
      if (parsed.success === false || (parsed.code && Number(parsed.code) !== 0)) continue;
      if (Array.isArray(parsed?.data?.comments)) {
       lastCommentPage = parsed.data;
       commentPageUrl = url;
      } else if (requireCommentList) continue;
      addComments(parsed);
     } catch {}
    }
    if (fullCommentList && lastCommentPage?.has_more) {
     const url = new URL(commentPageUrl);
     const cursors = new Set([url.searchParams.get('cursor')]);
     for (let page = 1; page < 3 && lastCommentPage.has_more; page++) {
      const cursor = lastCommentPage.cursor;
      if (!cursor || cursors.has(cursor)) break;
      cursors.add(cursor);
      url.searchParams.set('cursor', cursor);
      try {
       const parsed = await readCommentPage(cdp, url);
       lastCommentPage = parsed.data;
       addComments(parsed);
      } catch { break; }
     }
    }
   } finally {
    offRecv();
   }

   return {note: noteInfo, comments, has_more: false};
 }

 async function readCommentPage(cdp, url) {
  const res = await cdp.send('Runtime.evaluate', {
   expression: `(async () => {
    try {
     const response = await fetch(${JSON.stringify(url.href)}, {credentials: 'include',signal:AbortSignal.timeout(8000)});
     if (!response.ok) return JSON.stringify({__err: 'HTTP ' + response.status});
     return await response.text();
    } catch (e) {
     return JSON.stringify({__err: e?.message || String(e)});
    }
   })()`,
   awaitPromise: true,
   returnByValue: true
  }, 10000);
  if (res?.exceptionDetails) {
   throw Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || '页面脚本执行失败');
  }
  const raw = res?.result?.value;
  let payload = {};
  if (typeof raw === 'string') {
   try { payload = JSON.parse(raw || '{}'); } catch { throw Error('评论接口返回非 JSON 文本'); }
  } else if (raw && typeof raw === 'object') {
   payload = raw;
  }
  if (payload.__err) throw Error(payload.__err);
  if (payload.success === false || (payload.code && Number(payload.code) !== 0) || !Array.isArray(payload.data?.comments)) {
   throw Error('未能读取目标小红书评论列表');
  }
  return payload;
 }

 async function readThread({feedId, xsecToken = '', commentId = '', maxComments = 60, account = null, preflight = false} = {}) {
  return withPage(async cdp=>{
  const detail = await readFeedDetail(cdp,{feedId,xsecToken,maxComments,requireCommentList:preflight,fullCommentList:preflight&&!commentId});
  const rows = flattenXhsComments(detail.comments);
  if (commentId) {
   const rootId = rows.find(row => row.id === String(commentId))?.parentId || String(commentId);
   const seen = new Set(rows.map(row=>row.id));
   const limit=Math.max(1,Math.trunc(Number(maxComments)||60));
   const pageSize=Math.min(20,limit);
   const maxPages=Math.min(5,Math.ceil(limit/pageSize));
   let cursor='', count=0;
   for(let page=0;page<maxPages&&count<limit;page++){
    try{
      const url = new URL('https://edith.xiaohongshu.com/api/sns/web/v2/comment/sub/page');
      for (const [name, value] of Object.entries({note_id: feedId, root_comment_id: rootId, num: pageSize, cursor, image_formats: 'jpg,webp,avif'})) {
       url.searchParams.set(name, String(value));
      }
      if (xsecToken) url.searchParams.set('xsec_token', xsecToken);
      const payload = await readCommentPage(cdp, url);
      const data = payload.data;
      for (const row of flattenXhsComments(normalizeXhsCommentsPayload(payload))) {
       if(seen.has(row.id))continue;
       seen.add(row.id);
       rows.push({...row, parentId: row.parentId || rootId, target_comment_id: row.target_comment_id || rootId});
       if(++count>=limit)break;
      }
      if (!data.has_more) break;
      if (!data.cursor || data.cursor === cursor) break;
      cursor = data.cursor;
    }catch(error){log('warn','xhs','小红书楼中楼暂不可读，保留已读取评论：'+error.message);break;}
   }
  }
  return rows;
  },{visible:true,minimized:true,account});
 }

 async function prepareReplyPage(cdp,feedId,xsecToken,commentId,content) {
  // 后台读帖/热帖蹲守/回复核验严禁抢占前台焦点，避免持续弹窗打扰运营
  const targetUrl = `https://www.xiaohongshu.com/explore/${encodeURIComponent(feedId)}${xsecToken ? `?xsec_token=${encodeURIComponent(xsecToken)}&xsec_source=pc_feed` : ''}`;
  // 若当前标签页已停留在目标笔记页且内容已就绪（如发前预读刚打开），直接复用避免短时间重复加载触发风控
  const alreadyRes = await cdp.send('Runtime.evaluate', {
   expression: `(() => {
    const onFeed = location.pathname.includes('/explore/' + ${JSON.stringify(encodeURIComponent(feedId))});
    const hasNote = !!document.querySelector('#detail-title, .note-content, .comments-container, #content-textarea, .engage-bar-container');
    const txt = (document.body?.innerText || '').slice(0, 600);
    const blocked = /安全验证|滑块验证|请完成验证|验证码|当前笔记暂时无法浏览|笔记不存在|已被删除/.test(txt);
    return onFeed && hasNote && !blocked;
   })()`,
   returnByValue: true
  }, 4000).catch(() => null);
  if (!alreadyRes?.result?.value) {
   await cdp.send('Page.navigate', {url: targetUrl});
   await new Promise(r => setTimeout(r, 3500));
  }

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
       // 展开折叠的二级回复（最多点 2 个，避免瞬间触发过多请求）
       let expanded = 0;
       for (const el of Array.from(document.querySelectorAll('.show-more, [class*="show-more"], span, div'))) {
        if (expanded >= 2) break;
        const t = (el.innerText || '').trim();
        if (/^展开\s*\d*\s*条?回复$|^展开更多回复$/.test(t)) {
         const r = el.getBoundingClientRect();
         if (r.width > 10 && r.height > 10 && r.top >= -100 && r.top <= window.innerHeight + 200) {
          el.click();
          expanded++;
         }
        }
       }
       const candidates = [
        document.querySelector('.note-scroller'),
        document.querySelector('.interaction-container'),
        document.querySelector('.comments-container'),
        document.scrollingElement
       ].filter(Boolean);
       const scroller = candidates.find(el => el.scrollHeight > el.clientHeight + 20) || document.scrollingElement;
       const prev = scroller ? scroller.scrollTop : window.scrollY;
       if (scroller && scroller.scrollHeight > scroller.clientHeight + 20) {
        scroller.scrollTop += 750;
       } else {
        window.scrollBy(0, 750);
       }
       const next = scroller ? scroller.scrollTop : window.scrollY;
       return { found: false, prev, next, expanded };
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
     if (!loc.expanded && loc.next === loc.prev && loc.next === lastScrollTop) {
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

  // 唤醒后台页面焦点（窗口仍在屏幕外不弹桌面），防止 contenteditable 失焦导致点击发送无响应
  await cdp.send('Page.bringToFront').catch(() => {});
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
 }

 async function readXhsReceipt(post) {
  const {response, raw, error, requestSent} = await post.wait(10000);
  const status = response?.status;
  if (!requestSent && !status) {
   throw Object.assign(Error('小红书未观察到评论提交请求，已安全中止（可自动重试）'), {definitelyUnsent: true});
  }
  if (error || !status || status >= 500) {
   throw Object.assign(Error(`小红书提交响应异常：${error || 'HTTP ' + (status || 0)}（可能已写入平台，需回读核验）`), {uncertain: true});
  }
  if (status !== 200) {
   const definitelyUnsent = status >= 400 && status < 500 && status !== 408 && status !== 429;
   throw Object.assign(Error(`小红书${definitelyUnsent ? '明确拒绝发布' : '提交响应异常'}：HTTP ${status}`), {definitelyUnsent, uncertain: !definitelyUnsent});
  }
  let body;
  try { body = JSON.parse(raw); } catch {}
  if (body?.success === false || (typeof body?.code === 'number' && body.code !== 0)) {
   throw Object.assign(Error('小红书明确拒绝发布：' + (body.msg || body.message || body.code)), {definitelyUnsent: true});
  }
  const cid = String(body?.data?.comment?.id || body?.data?.id || '');
  if (!cid && body?.success !== true && body?.code !== 0) {
   throw Object.assign(Error('小红书提交响应缺少有效回执（需回读核验）'), {uncertain: true});
  }
  return {ok: true, cid, raw: body};
 }

 async function replyComment({feedId, xsecToken = '', commentId = '', content, account = null} = {}) {
  if (!feedId || !content) throw Object.assign(Error('缺少小红书笔记 ID 或回复正文'), {definitelyUnsent: true});
  let submitAttempted = false;
  try {
   return await withPage(async cdp => {
    await prepareReplyPage(cdp,feedId,xsecToken,commentId,content);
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
    const post = observeCommentPost(cdp, '/api/sns/web/v1/comment/post');
    try {
     submitAttempted = true;
     await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', x: sb.x, y: sb.y, button: 'left', clickCount: 1});
     await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: sb.x, y: sb.y, button: 'left', clickCount: 1});
     await new Promise(r => setTimeout(r, 600));
     if (!post.requestSent) {
      await cdp.send('Runtime.evaluate', {
       expression: `(() => {
        const visible = el => { if (!el || el.disabled) return false; const r = el.getBoundingClientRect(); return r.width > 10 && r.height > 10; };
        const allBtns = Array.from(document.querySelectorAll('button, [role="button"], .submit, .submit-btn'));
        const btn = allBtns.find(b => visible(b) && (b.innerText || '').trim() === '发送')
         || Array.from(document.querySelectorAll('button.submit, .submit-btn')).find(visible);
        if (btn) btn.click();
       })()`,
       returnByValue: true
      }, 4000).catch(() => {});
     }

     return await readXhsReceipt(post);
    } finally {
     post.close();
    }
   }, {visible: true, account});
  } catch (err) {
   if (!submitAttempted && err && typeof err === 'object') err.definitelyUnsent = true;
   throw err;
  }
 }

  return {
  state: () => ({
   xhsEdge: {
    browserFound: !!findXhsBrowser(),
    running: !!currentPort(),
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
