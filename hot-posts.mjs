// 高转化热帖持续蹲守池（Hot Post Watcher）
// 核心逻辑：
//  1. 自动从历史采集中识别产生过 ≥ minBuyers 个高意向买方或收到过客户追问的「爆款选课帖」；
//  2. 支持运营直接粘贴小红书笔记链接（含 xsec_token）或抖音视频链接手动加入蹲守池；
//  3. 定时或一键只刷这些高转化热帖的最新评论，发现新买方立即入队分析并抢首评，不浪费搜索请求额度。
import {randomUUID} from 'node:crypto';
import {hasCourseIntent, isLowValueComment} from './contact-policy.mjs';
import {isTeamAccount, findTeamReplyInSubComments, collisionReason, getTeamRoster} from './whitelist.mjs';
import {sourceTime} from './source-time.mjs';

export function detectPostLanguage(text) {
 const s = String(text || '');
 const ko = /韩语|韩文|四十音|收音|TOPIK|延世|首尔大|赴韩/i.test(s);
 const ja = /日语|五十音|JLPT|EJU|赴日|考研日语|\bN[1-5]\b/i.test(s);
 if (ko && !ja) return 'ko';
 if (ja && !ko) return 'ja';
 return 'all';
}

export function parsePostInput(rawInput, explicitToken = '') {
 const s = String(rawInput || '').trim();
 if (!s) throw Error('请输入小红书笔记链接/ID 或抖音视频链接/ID');
 if (/douyin\.com/i.test(s) || /^dy:/i.test(s)) {
  const m = s.match(/\/video\/(\d+)/) || s.match(/modal_id=(\d+)/) || s.match(/(\d{10,22})/);
  if (!m) throw Error('无法从抖音链接中识别视频 ID');
  return {platform: 'douyin', feedId: m[1], xsecToken: ''};
 }
 try {
  if (/^https?:\/\//i.test(s)) {
   const u = new URL(s);
   const m = u.pathname.match(/\/(?:explore|discovery\/item)\/([a-zA-Z0-9]+)/);
   const feedId = m?.[1] || u.pathname.split('/').filter(Boolean).at(-1) || '';
   const xsecToken = explicitToken || u.searchParams.get('xsec_token') || '';
   if (!feedId) throw Error('无法从小红书链接中识别笔记 ID');
   return {platform: 'xhs', feedId, xsecToken};
  }
 } catch (e) {
  if (e.message.includes('无法从')) throw e;
 }
 if (/^\d{15,22}$/.test(s)) return {platform: 'douyin', feedId: s, xsecToken: ''};
 return {platform: 'xhs', feedId: s, xsecToken: String(explicitToken || '').trim()};
}

export function installHotPosts({all, get, put, now, enqueueAnalysis, executorSource = null, douyinSource = null, onShare = null, log = () => {}}) {
 let polling = false;
 const config = () => {
  const c = get('hot-posts-config') || {};
  return {
   id: 'hot-posts-config',
   enabled: c.enabled ?? true,
   intervalMinutes: c.intervalMinutes ?? 30,
   maxPostsPerRun: c.maxPostsPerRun ?? 3,
   minBuyers: c.minBuyers ?? 1,
   languageFilter: ['ja', 'ko', 'all'].includes(c.languageFilter) ? c.languageFilter : 'all'
  };
 };

 function listPosts() {
  const cfg = config();
  const savedMap = new Map(all('hot-post').map(p => [p.feedId, p]));
  const agg = new Map();

  for (const l of all('lead')) {
   if (!l.feedId) continue;
   let row = agg.get(l.feedId);
   if (!row) {
    const firstLine = String(l.context || '').split(/\r?\n/)[0]?.trim() || '';
    row = {
     feedId: l.feedId,
     platform: l.platform === 'douyin' ? 'douyin' : 'xhs',
     xsecToken: l.xsecToken || '',
     noteAuthorId: l.noteAuthorId || '',
     title: firstLine.slice(0, 80) || l.keyword || l.feedId,
     keyword: l.keyword || '',
     goal: l.collectionGoal || '',
     exclude: l.excludeCriteria || '',
     totalComments: 0,
     buyers: new Set(),
     lastLeadAt: ''
    };
    agg.set(l.feedId, row);
   }
   if (!row.xsecToken && l.xsecToken) row.xsecToken = l.xsecToken;
   if (!row.noteAuthorId && l.noteAuthorId) row.noteAuthorId = l.noteAuthorId;
   if (l.sourceType === 'comment') row.totalComments++;
   if (l.analysis?.value === '可跟进' || hasCourseIntent(l)) row.buyers.add(l.userId);
   const stamp = l.createdAt || '';
   if (stamp > row.lastLeadAt) row.lastLeadAt = stamp;
  }

  const replyCountByFeed = new Map();
  const verifiedByFeed = new Map();
  const execById = new Map(all('execution').map(x => [x.id, x]));
  for (const x of all('execution')) {
   if (x.feedId && x.status === '已核验成功') verifiedByFeed.set(x.feedId, (verifiedByFeed.get(x.feedId) || 0) + 1);
  }
  for (const e of all('event').filter(e => e.action === '收到回复')) {
   const feedId = execById.get(e.executionId)?.feedId || get(e.leadId)?.feedId;
   if (feedId) replyCountByFeed.set(feedId, (replyCountByFeed.get(feedId) || 0) + 1);
  }

  const sharedList = getTeamRoster(get).sharedHotPosts || [];
  const sharedMap = new Map(sharedList.filter(p => p?.feedId).map(p => [String(p.feedId), p]));

  for (const [feedId, saved] of savedMap) {
   if (!agg.has(feedId)) {
    agg.set(feedId, {
     feedId,
     platform: saved.platform || 'xhs',
     xsecToken: saved.xsecToken || '',
     noteAuthorId: saved.noteAuthorId || '',
     title: saved.title || feedId,
     keyword: saved.keyword || '热帖蹲守',
     goal: saved.goal || '',
     exclude: saved.exclude || '',
     totalComments: 0,
     buyers: new Set(),
     lastLeadAt: saved.createdAt || ''
    });
   }
  }
  for (const [feedId, sp] of sharedMap) {
   if (!agg.has(feedId)) {
    agg.set(feedId, {
     feedId,
     platform: sp.platform === 'douyin' ? 'douyin' : 'xhs',
     xsecToken: sp.xsecToken || '',
     noteAuthorId: '',
     title: sp.title || feedId,
     keyword: '团队共享热帖',
     goal: '',
     exclude: '',
     totalComments: 0,
     buyers: new Set(),
     lastLeadAt: sp.updatedAt || ''
    });
   }
  }

  const out = [];
  for (const [feedId, row] of agg) {
   const saved = savedMap.get(feedId) || {};
   const sharedPost = sharedMap.get(feedId) || null;
   const buyerCount = row.buyers.size;
   const replyCount = replyCountByFeed.get(feedId) || 0;
   const verifiedCount = verifiedByFeed.get(feedId) || 0;
   const pinned = saved.pinned === true;
   const muted = saved.muted === true;
   const shared = Boolean(sharedPost);
   if (!pinned && !shared && buyerCount < cfg.minBuyers && replyCount < 1) continue;
   const isDy = (saved.platform || sharedPost?.platform || row.platform) === 'douyin';
   // 小红书 xsec_token 团队接力保鲜：本机或共享池谁更新鲜优先用谁
   const xsecToken = (sharedPost?.updatedAt && (!saved.updatedAt || sharedPost.updatedAt > saved.updatedAt) && sharedPost.xsecToken)
    ? sharedPost.xsecToken
    : (saved.xsecToken || sharedPost?.xsecToken || row.xsecToken || '');
   const title = saved.title || sharedPost?.title || row.title || feedId;
   const language = (['ja', 'ko'].includes(saved.language) && saved.language)
    || (['ja', 'ko'].includes(sharedPost?.language) && sharedPost.language)
    || detectPostLanguage(title + ' ' + (row.keyword || ''));
   const maxTeamComments = sharedPost?.maxTeamComments ?? saved.maxTeamComments ?? 6;
   const teamCommentCount = Math.max(Number(sharedPost?.teamCommentCount || 0), verifiedCount);
   const teamFull = maxTeamComments > 0 && teamCommentCount >= maxTeamComments;
   const url = isDy
    ? `https://www.douyin.com/video/${encodeURIComponent(feedId)}`
    : `https://www.xiaohongshu.com/explore/${encodeURIComponent(feedId)}${xsecToken ? '?xsec_token=' + encodeURIComponent(xsecToken) : ''}`;
   const score = (pinned ? 1000 : 0) + (shared ? 400 : 0) + replyCount * 250 + buyerCount * 100 + verifiedCount * 30 - (teamFull ? 800 : 0);
   out.push({
    id: 'hot-post:' + feedId,
    feedId,
    platform: isDy ? 'douyin' : 'xhs',
    xsecToken,
    noteAuthorId: saved.noteAuthorId || row.noteAuthorId || '',
    title,
    language,
    keyword: saved.keyword || row.keyword || (shared ? '团队共享热帖' : '热帖蹲守'),
    goal: saved.goal || row.goal || '',
    exclude: saved.exclude || row.exclude || '',
    url,
    pinned,
    muted,
    shared,
    submittedBy: sharedPost?.submittedBy || saved.submittedBy || '',
    maxTeamComments,
    teamCommentCount,
    teamFull,
    totalComments: row.totalComments,
    buyerCount,
    verifiedCount,
    replyCount,
    score,
    lastPolledAt: saved.lastPolledAt || '',
    nextPollAt: saved.nextPollAt || '',
    lastNewLeads: saved.lastNewLeads ?? 0,
    totalNewLeads: saved.totalNewLeads ?? 0,
    lastError: saved.lastError || ''
   });
  }
  return out.sort((a, b) => b.score - a.score || String(b.lastPolledAt || '').localeCompare(String(a.lastPolledAt || '')));
 }

 async function pollOne(post) {
  const isDy = post.platform === 'douyin';
  let data;
  if (isDy) {
   if (!douyinSource?.videoComments) throw Error('未启用抖音本机 Edge 采集');
   data = await douyinSource.videoComments({awemeId: post.feedId, maxComments: 40});
  } else {
   if (!executorSource?.feedDetail) throw Error('未启用小红书本机执行器采集');
   if (!post.xsecToken) throw Error('该小红书笔记缺少 xsec_token，请粘贴带 xsec_token 的笔记链接更新');
   data = await executorSource.feedDetail({feedId: post.feedId, xsecToken: post.xsecToken, maxComments: 40});
  }
  const note = data?.note || {};
  const noteAuthorId = String(note.user_info?.user_id || post.noteAuthorId || '');
  const title = String(note.title || post.title || post.feedId).slice(0, 120);
  const desc = String(note.desc || '');
  const rows = Array.isArray(data?.comments) ? data.comments : [];
  const prefix = isDy ? 'dy' : 'xhs';
  let added = 0, rank = 0;

  const ingestOne = (c, parentText = '', teamReplier = '') => {
   const u = c.user_info || c.userInfo || c.user || {};
   const userId = String(u.user_id || u.userId || u.id || '');
   const nick = String(u.nickname || u.nick_name || '');
   const cid = String(c.comment_id || c.id || '');
   const content = String(c.content || c.text || '').trim();
   if (!userId || !cid || !content) return;
   if (!noteAuthorId) return;
   if (userId === noteAuthorId) return;
   if (isTeamAccount({all, get}, {userId, name: nick})) return;
   const sourceId = `${prefix}:comment:${cid}`;
   if (all('lead').some(l => l.sourceId === sourceId)) return;

   const collision = teamReplier
    ? `团队账号「${teamReplier}」已在该评论下回复过`
    : collisionReason({all, get}, {userId, name: nick, commentId: cid});
   const lowValue = isLowValueComment(content, {name: nick});
   const skipAI = lowValue || !!collision;
   const noteUrl = isDy ? `https://www.douyin.com/video/${post.feedId}` : `https://www.xiaohongshu.com/explore/${post.feedId}`;
   const lead = put('lead', {
    id: randomUUID(),
    platform: isDy ? 'douyin' : 'xhs',
    userId,
    name: nick || userId,
    sourceId,
    content,
    context: [title, desc, parentText].filter(Boolean).join('\n'),
    url: noteUrl,
    sourcePublishedAt: sourceTime(c),
    firstSeenAt: now(),
    createdAt: now(),
    status: '待处理',
    analysis: collision
     ? {demandType: '非目标', identity: '潜在学员', need: '团队已触达或白名单免打扰', intent: '无', value: '无效', evidence: content.slice(0, 40), reason: '防撞车/白名单拦截：' + collision}
     : lowValue
      ? {demandType: '非目标', identity: '其他', need: '互动水词或非选课留言', intent: '无', value: '无效', evidence: content.slice(0, 40), reason: '本地预筛：纯表情、打卡水词、求免费资料或同行引流，跳过 AI 计费'}
      : null,
    ...(skipAI ? {analyzedAt: now(), model: collision ? 'team-collision-guard' : 'local-prefilter'} : {}),
    keyword: post.keyword || '热帖蹲守',
    feedId: String(post.feedId),
    xsecToken: post.xsecToken || '',
    commentId: cid,
    sourceType: 'comment',
    noteAuthorId: noteAuthorId || post.noteAuthorId || 'hot_author_' + post.feedId,
    collectionGoal: post.goal || '',
    excludeCriteria: post.exclude || '',
    commentRank: rank
   });
   added++;
   if (!skipAI && enqueueAnalysis) enqueueAnalysis(lead.id, {automatic: true});
  };

  for (const c of rows) {
   rank++;
   const teamReplier = findTeamReplyInSubComments({all, get}, c.sub_comments || []);
   ingestOne(c, '', teamReplier);
   for (const sub of c.sub_comments || []) {
    rank++;
    ingestOne(sub, c.content || '', teamReplier);
   }
  }

  const saved = get('hot-post:' + post.feedId) || {id: 'hot-post:' + post.feedId, feedId: post.feedId, createdAt: now()};
  const staggerMs = process.env.NODE_ENV === 'test' ? 0 : Math.floor(Math.random() * 180000);
  // 单视频连续无新增评论自动降频：间隔 ×1 → ×2 → ×4 → ×8（封顶），一旦刷出新评论立即恢复原间隔，避免反复重进同一批老视频
  const zeroStreak = added > 0 ? 0 : (saved.zeroStreak || 0) + 1;
  const cooldownFactor = 2 ** Math.min(zeroStreak, 3);
  const updated = put('hot-post', {
   ...saved,
   platform: isDy ? 'douyin' : 'xhs',
   xsecToken: post.xsecToken || saved.xsecToken || '',
   noteAuthorId: noteAuthorId || saved.noteAuthorId || '',
   title,
   language: saved.language || post.language || detectPostLanguage(title),
   maxTeamComments: saved.maxTeamComments ?? post.maxTeamComments ?? 6,
   keyword: post.keyword || saved.keyword || '热帖蹲守',
   lastPolledAt: now(),
   nextPollAt: new Date(Date.parse(now()) + config().intervalMinutes * 60000 * cooldownFactor + staggerMs).toISOString(),
   zeroStreak,
   lastNewLeads: added,
   totalNewLeads: (saved.totalNewLeads || 0) + added,
   lastError: ''
  });
  if (added > 0 && onShare) Promise.resolve(onShare(updated)).catch(() => {});
  if (added > 0) log('info', 'hot-posts', `高转化热帖「${title.slice(0, 24)}」刷出 ${added} 条新评论`, {feedId: post.feedId, added});
  return {feedId: post.feedId, added};
 }

 async function poll({feedId = '', force = false} = {}) {
  if (polling) return {skipped: true, reason: '热帖巡检正在运行中'};
  const cfg = config();
  if (!force && !cfg.enabled) return {skipped: true};
  polling = true;
  let checked = 0, added = 0, errors = 0;
  try {
   const matchesLang = p => cfg.languageFilter === 'all' || p.language === 'all' || p.language === cfg.languageFilter;
   const allPosts = listPosts().filter(p => !p.muted && (p.platform === 'douyin' || p.xsecToken));
   // 抖音遇到验证码中间页后整体暂停蹲守，等人工「拉回桌面介入」完成验证；手动「立即巡检」(force) 视为已处理并解除暂停
   const dyPause = get('hot-posts-pause:douyin');
   if (force && dyPause?.pausedUntil) put('config', {...dyPause, pausedUntil: '', clearedAt: now()});
   let dyPaused = !force && !!dyPause?.pausedUntil && Date.parse(dyPause.pausedUntil) > Date.parse(now());
   const targets = feedId
    ? allPosts.filter(p => p.feedId === feedId)
    : allPosts.filter(p => !p.teamFull && !(dyPaused && p.platform === 'douyin') && matchesLang(p) && (force || !p.nextPollAt || Date.parse(p.nextPollAt) <= Date.parse(now()))).slice(0, cfg.maxPostsPerRun);
   for (const post of targets) {
    if (dyPaused && post.platform === 'douyin') continue;
    checked++;
    try {
     const r = await pollOne(post);
     added += r.added;
    } catch (err) {
     errors++;
     const saved = get('hot-post:' + post.feedId) || {id: 'hot-post:' + post.feedId, feedId: post.feedId, createdAt: now()};
     put('hot-post', {
      ...saved,
      platform: post.platform,
      xsecToken: post.xsecToken || saved.xsecToken || '',
      title: post.title || saved.title || post.feedId,
      lastPolledAt: now(),
      nextPollAt: new Date(Date.parse(now()) + Math.min(3600000, cfg.intervalMinutes * 60000)).toISOString(),
      lastError: err.message
     });
     if (post.platform === 'douyin' && err?.verificationRequired) {
      dyPaused = true;
      put('config', {id: 'hot-posts-pause:douyin', pausedUntil: new Date(Date.parse(now()) + 3600000).toISOString(), reason: err.message, feedId: post.feedId, at: now()});
      log('warn', 'hot-posts', '抖音热帖蹲守遇到验证码，已暂停本轮及后续 60 分钟抖音蹲守，不再反复跳页。请在多账号沙箱点「拉回桌面介入」手动完成验证，再点「藏回后台」，然后点「立即巡检」恢复', {feedId: post.feedId, alert: 'DOUYIN_CAPTCHA'});
     }
     if (feedId) throw err;
    }
   }
   return {checked, added, errors};
  } finally {
   polling = false;
  }
 }

 function pin(b = {}) {
  const parsed = parsePostInput(b.url || b.feedId, b.xsecToken);
  const old = get('hot-post:' + parsed.feedId) || {};
  const title = String(b.title || old.title || parsed.feedId).trim().slice(0, 120);
  const language = ['ja', 'ko', 'all'].includes(b.language) ? b.language : (old.language || detectPostLanguage(title));
  const rawMax = b.maxTeamComments !== undefined && b.maxTeamComments !== '' ? Number(b.maxTeamComments) : (old.maxTeamComments ?? 6);
  const maxTeamComments = Number.isInteger(rawMax) && rawMax >= 0 && rawMax <= 50 ? rawMax : 6;
  const saved = put('hot-post', {
   ...old,
   id: 'hot-post:' + parsed.feedId,
   feedId: parsed.feedId,
   platform: parsed.platform,
   xsecToken: parsed.xsecToken || old.xsecToken || '',
   title,
   language,
   maxTeamComments,
   keyword: String(b.keyword || old.keyword || '手动蹲守热帖').trim().slice(0, 60),
   pinned: true,
   muted: false,
   createdAt: old.createdAt || now(),
   updatedAt: now()
  });
  if (onShare) Promise.resolve(onShare(saved)).catch(() => {});
  return saved;
 }

 function toggle(b = {}) {
  const feedId = String(b.feedId || '').trim();
  if (!feedId) throw Error('缺少帖子 ID');
  const old = get('hot-post:' + feedId) || {id: 'hot-post:' + feedId, feedId, createdAt: now()};
  return put('hot-post', {
   ...old,
   ...(b.pinned !== undefined ? {pinned: b.pinned === true} : {}),
   ...(b.muted !== undefined ? {muted: b.muted === true} : {}),
   updatedAt: now()
  });
 }

 function configure(b = {}) {
  const intervalMinutes = Number(b.intervalMinutes ?? config().intervalMinutes);
  const maxPostsPerRun = Number(b.maxPostsPerRun ?? config().maxPostsPerRun);
  const minBuyers = Number(b.minBuyers ?? config().minBuyers);
  const languageFilter = ['ja', 'ko', 'all'].includes(b.languageFilter) ? b.languageFilter : config().languageFilter;
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < 5 || intervalMinutes > 1440) throw Error('热帖蹲守间隔需为 5–1440 分钟');
  if (!Number.isInteger(maxPostsPerRun) || maxPostsPerRun < 1 || maxPostsPerRun > 20) throw Error('单轮巡检热帖数需为 1–20 篇');
  if (!Number.isInteger(minBuyers) || minBuyers < 1 || minBuyers > 10) throw Error('入池门槛需为 1–10 位高意向客户');
  return put('config', {
   id: 'hot-posts-config',
   enabled: b.enabled !== false,
   intervalMinutes,
   maxPostsPerRun,
   minBuyers,
   languageFilter,
   updatedAt: now()
  });
 }

 return {
  poll,
  pin,
  toggle,
  configure,
  state: () => ({
   hotPostsConfig: {...config(), polling, douyinPausedUntil: (p => p?.pausedUntil && Date.parse(p.pausedUntil) > Date.parse(now()) ? p.pausedUntil : '')(get('hot-posts-pause:douyin')), douyinPauseReason: get('hot-posts-pause:douyin')?.reason || ''},
   hotPosts: listPosts()
  })
 };
}
