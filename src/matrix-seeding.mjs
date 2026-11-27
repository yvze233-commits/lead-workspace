// 自营帖多账号双簧自动控评 / 错峰盖楼引擎（Matrix Seeding & Shill Orchestration）
// 承接 4 类高转化人设调研与冲鸭教育品牌知识库 v1.9 合规红线，支持小红书 & 抖音跨沙箱错峰接力盖楼
import {randomUUID} from 'node:crypto';

const FORBIDDEN_REDLINE_RE = /公证处|麓山公证|3045号公证|加我微信|加我v(?![a-z])|加v(?![a-z])|私我发|vx[:：]?\s*[a-z0-9_-]{4,}/i;

export const SEEDING_TEMPLATES = [
 {
  id: 'senior-showcase',
  name: '学姐逆袭晒单 · 4步双簧漏斗',
  description: '一楼痛点长评托 → 留子学姐欲擒故纵推老师 → 学员错峰蹲求 → 合同保真口碑护航（适配日语/韩语自营帖）',
  language: 'ja',
  steps: [
   {
    key: 'step-1',
    role: 'pain-asker',
    roleLabel: '1楼痛点托',
    preferredPersona: 'student',
    replyToStep: 0,
    delayMin: 0,
    delayMax: 1,
    content: '天哪太强了，想问下平时上班时间碎、纯零基础的话，大概学多久能顺畅开口啊，自己啃书总觉得发音怪怪的坚持不下去'
   },
   {
    key: 'step-2',
    role: 'senior-reply',
    roleLabel: '学姐推老师',
    preferredPersona: 'overseas_senior',
    replyToStep: 1,
    delayMin: 4,
    delayMax: 8,
    content: '哈哈我当时也是下了班脑子发懵，自学俩月还在五十音打转。后来咬牙找了个带3v1督学的硕博老师从头纠音，每天有人盯进度真的省心太多，少走好多弯路'
   },
   {
    key: 'step-3',
    role: 'crowd-ask',
    roleLabel: '楼中楼蹲求',
    preferredPersona: 'student',
    replyToStep: 1,
    delayMin: 9,
    delayMax: 15,
    content: '蹲一个前辈同款！上班族零基础真怕报到大班没人管，能顺便问下这种带纠音的老师好约晚班吗'
   },
   {
    key: 'step-4',
    role: 'trust-backup',
    roleLabel: '口碑护航托',
    preferredPersona: 'overseas_senior',
    replyToStep: 1,
    delayMin: 16,
    delayMax: 24,
    content: '选课确实得看清师资和排课，我之前比较了好几家，最后挑的是正式合同里直接写明师资标准的，上课时间也能跟着通勤调，踩坑概率小很多'
   }
  ]
 },
 {
  id: 'overseas-tech',
  name: '在日留子干货 · 二编不收徒推老师',
  description: '技术流/留子日常帖专用：四路痛点切入 + 坦诚不收徒轻推靠谱老师 + 学员跟风盖楼',
  language: 'ja',
  steps: [
   {
    key: 'step-1',
    role: 'tech-asker',
    roleLabel: '1楼求教托',
    preferredPersona: 'student',
    replyToStep: 0,
    delayMin: 0,
    delayMax: 1,
    content: '前辈这口语也太地道了，请问去日本前在国内打基础阶段是怎么练听力和纠音的呀，自学感觉完全张不开嘴'
   },
   {
    key: 'step-2',
    role: 'senior-nudge',
    roleLabel: '留子不收徒推师',
    preferredPersona: 'overseas_senior',
    replyToStep: 1,
    delayMin: 5,
    delayMax: 10,
    content: '我自己在东京这边上班平时真没空带人哈哈，不过出国前那半年全靠国内跟的一对一海归老师天天抠发音，把底子打牢了过来之后适应快特别多'
   },
   {
    key: 'step-3',
    role: 'crowd-follow',
    roleLabel: '学员跟风蹲',
    preferredPersona: 'student',
    replyToStep: 1,
    delayMin: 11,
    delayMax: 18,
    content: '同求前辈当时打基础的老师！我准备考级加以后去旅游，就缺个能细抠发音、不会照本宣科念PPT的老师'
   },
   {
    key: 'step-4',
    role: 'study-habit',
    roleLabel: '督学背书托',
    preferredPersona: 'overseas_senior',
    replyToStep: 1,
    delayMin: 19,
    delayMax: 28,
    content: '学小语种前期真不能闭门造车，发音习惯一旦长歪后面很难改，有个靠谱老师加学管盯着打卡比自己硬熬效率高一倍'
   }
  ]
 },
 {
  id: 'korean-topik-duo',
  name: '韩语考级/追星 · 错峰双簧漏斗',
  description: '适配韩语四十音、收音连音纠音与 TOPIK 备考自营帖的 3 步错峰双簧',
  language: 'ko',
  steps: [
   {
    key: 'step-1',
    role: 'ko-asker',
    roleLabel: '1楼痛点托',
    preferredPersona: 'student',
    replyToStep: 0,
    delayMin: 0,
    delayMax: 1,
    content: '姐妹韩语收音和音变规则真的快把我绕晕了，零基础想冲TOPIK中级的话，一般跟老师系统学要多久呀'
   },
   {
    key: 'step-2',
    role: 'ko-senior',
    roleLabel: '前辈推老师',
    preferredPersona: 'overseas_senior',
    replyToStep: 1,
    delayMin: 4,
    delayMax: 9,
    content: '收音连音自己看网课确实容易读成中式韩语哈哈，我当初就是跟留韩硕博老师一对一抠了俩月发音，后面背语法和刷真题顺了特别多'
   },
   {
    key: 'step-3',
    role: 'ko-crowd',
    roleLabel: '楼中楼蹲求',
    preferredPersona: 'student',
    replyToStep: 1,
    delayMin: 10,
    delayMax: 17,
    content: '蹲蹲！我也卡在音变这里好久了，想找个能随时纠音还不强行推销大课包的靠谱老师'
   }
  ]
 }
];

export function parsePostUrl(rawUrl, fallbackPlatform = '') {
 const raw = String(rawUrl || '').trim();
 if (!raw) throw Error('请粘贴自营帖子链接（小红书或抖音）');
 // 小红书链接解析：explore/<id> 或 discovery/item/<id>
 const xhsMatch = raw.match(/xiaohongshu\.com\/(?:explore|discovery\/item)\/([a-zA-Z0-9]+)/i);
 if (xhsMatch) {
  let xsecToken = '';
  try {
   const u = new URL(raw);
   xsecToken = u.searchParams.get('xsec_token') || '';
  } catch {}
  return {platform: 'xiaohongshu', feedId: xhsMatch[1], xsecToken, url: raw};
 }
 // 抖音链接解析：video/<id> 或 modal_id=<id>
 const dyVideo = raw.match(/douyin\.com\/(?:video|note)\/(\d{10,25})/i);
 if (dyVideo) {
  return {platform: 'douyin', feedId: dyVideo[1], xsecToken: '', url: raw};
 }
 const dyModal = raw.match(/modal_id=(\d{10,25})/i);
 if (dyModal) {
  return {platform: 'douyin', feedId: dyModal[1], xsecToken: '', url: raw};
 }
 // 允许直接填纯 ID + 手选平台
 if (/^[a-f0-9]{20,32}$/i.test(raw) && fallbackPlatform !== 'douyin') {
  return {platform: 'xiaohongshu', feedId: raw, xsecToken: '', url: `https://www.xiaohongshu.com/explore/${raw}`};
 }
 if (/^\d{15,25}$/.test(raw)) {
  return {platform: 'douyin', feedId: raw, xsecToken: '', url: `https://www.douyin.com/video/${raw}`};
 }
 throw Error('未能识别帖子链接，请粘贴完整的小红书笔记链接或抖音视频链接');
}

export function assertSeedingContentSafe(text) {
 const s = String(text || '').trim();
 if (!s) throw Error('控评台词不能为空');
 if (s.length > 260) throw Error('单条控评台词请控制在 260 字以内');
 if (FORBIDDEN_REDLINE_RE.test(s.normalize('NFKC').replace(/[\s\p{P}\p{S}\p{Cf}]/gu,''))) {
  throw Error('台词命中合规红线（禁止出现公证处相关表述或直接留微信/加V硬导流），请修改');
 }
 return s;
}

function pickAccountForStep(accounts, {platform, preferredPersona, excludeAccountIds = [], lastAccountId = ''}) {
 const normPlat = platform === 'douyin' ? 'douyin' : 'xiaohongshu';
 const pool = (accounts || []).filter(a => {
  if (a.enabled === false) return false;
  const p = a.platform === 'douyin' || String(a.platformId || '').startsWith('dy:') ? 'douyin' : 'xiaohongshu';
  return p === normPlat;
 });
 if (!pool.length) return null;
 // 1. 优先：匹配人设且不与上一步撞号、且未使用过
 const exactFresh = pool.find(a => a.persona === preferredPersona && a.id !== lastAccountId && !excludeAccountIds.includes(a.id));
 if (exactFresh) return exactFresh;
 // 2. 其次：匹配人设且不与上一步撞号
 const exactAlt = pool.find(a => a.persona === preferredPersona && a.id !== lastAccountId);
 if (exactAlt) return exactAlt;
 // 3. 再次：任意未与上一步撞号的账号
 const anyAlt = pool.find(a => a.id !== lastAccountId);
 if (anyAlt) return anyAlt;
 // 4. 兜底：池中只有一个账号
 return pool[0];
}

export function buildSeedingPlan({
 url,
 platform = '',
 title = '',
 templateId = 'senior-showcase',
 customSteps = null,
 accounts = [],
 nowMs = Date.now(),
 randomFn = Math.random
} = {}) {
 const parsed = parsePostUrl(url, platform);
 const tpl = SEEDING_TEMPLATES.find(t => t.id === templateId) || SEEDING_TEMPLATES[0];
 const rawSteps = Array.isArray(customSteps) && customSteps.length ? customSteps : tpl.steps;
 if (!rawSteps.length || rawSteps.length > 8) throw Error('双簧剧本步骤数需在 1 到 8 步之间');

 const usedIds = [];
 let lastAccountId = '';
 let cursorMs = nowMs;

 const steps = rawSteps.map((st, idx) => {
  const content = assertSeedingContentSafe(st.content);
  const explicitAcc = st.accountId ? accounts.find(a => a.id === st.accountId) : null;
  const picked = explicitAcc || pickAccountForStep(accounts, {
   platform: parsed.platform,
   preferredPersona: st.preferredPersona || (idx % 2 === 0 ? 'student' : 'overseas_senior'),
   excludeAccountIds: usedIds,
   lastAccountId
  });
  if (picked) {
   usedIds.push(picked.id);
   lastAccountId = picked.id;
  }
  const delayMin = Math.max(0, Number(st.delayMin ?? (idx === 0 ? 0 : 4)));
  const delayMax = Math.max(delayMin, Number(st.delayMax ?? (idx === 0 ? 1 : delayMin + 5)));
  const replyToStep = Number(st.replyToStep ?? (idx === 0 ? 0 : 1));
  if (!Number.isFinite(delayMin)||!Number.isFinite(delayMax)||delayMax>1440*365) throw Error(`第 ${idx+1} 步延迟时间无效`);
  if (!Number.isInteger(replyToStep)||replyToStep<0||replyToStep>idx) throw Error(`第 ${idx+1} 步只能回复已定义的前置步骤`);
  let scheduledAt;
  if (st.scheduledAt) {
   const scheduledMs=Date.parse(st.scheduledAt);
   if(!Number.isFinite(scheduledMs))throw Error(`第 ${idx+1} 步执行时间无效`);
   scheduledAt = new Date(scheduledMs).toISOString();
   cursorMs = Math.max(cursorMs, Date.parse(scheduledAt) || cursorMs);
  } else if (idx === 0) {
   const offsetSec = Math.round((delayMin * 60) + randomFn() * Math.max(10, (delayMax - delayMin) * 60));
   cursorMs = nowMs + (delayMin === 0 ? 0 : offsetSec * 1000);
   scheduledAt = new Date(cursorMs).toISOString();
  } else {
   // 相对于上一步保证严格错峰递增（防止同分钟扎堆穿帮）
   const gapMin = Math.max(2, delayMin - Number(rawSteps[idx - 1]?.delayMin ?? 0));
   const spreadMin = Math.max(2, delayMax - delayMin);
   const deltaSec = Math.round((gapMin + randomFn() * spreadMin) * 60);
   cursorMs += deltaSec * 1000;
   scheduledAt = new Date(cursorMs).toISOString();
  }
  return {
   index: idx + 1,
   key: st.key || `step-${idx + 1}`,
   role: st.role || `step-${idx + 1}`,
   roleLabel: st.roleLabel || (idx === 0 ? '1楼痛点托' : `第${idx + 1}步接力`),
   preferredPersona: st.preferredPersona || 'student',
   replyToStep,
   accountId: picked?.id || '',
   accountName: picked?.name || '未分配账号',
   accountSlot: picked?.slot || 'default',
   content,
   scheduledAt,
   status: '待执行',
   commentId: '',
   error: '',
   executedAt: ''
  };
 });

 return {
  id: randomUUID(),
  platform: parsed.platform,
  feedId: parsed.feedId,
  xsecToken: parsed.xsecToken,
  url: parsed.url,
  title: String(title || '').trim() || `${parsed.platform === 'douyin' ? '抖音' : '小红书'}自营帖 ${parsed.feedId.slice(-6)}`,
  templateId: Array.isArray(customSteps) && customSteps.length ? 'custom' : tpl.id,
  templateName: Array.isArray(customSteps) && customSteps.length ? '自定义双簧剧本' : tpl.name,
  status: '进行中',
  paused: false,
  steps,
  createdAt: new Date(nowMs).toISOString(),
  updatedAt: new Date(nowMs).toISOString()
 };
}

export function installMatrixSeeding({all, get, put, now, xhsExec, douyinExec, log}) {
 const emit = (level, msg, meta) => { try { log?.(level, 'seeding', msg, meta); } catch {} };
 let busy = false;
 const activePlans=new Set();

 function reconcilePlan(plan,steps){
  const reconciled=[];
  for(const step of steps){
   const parent=step.replyToStep>0?reconciled[step.replyToStep-1]:null;
   // 仅在整条计划或前置步骤明确「已取消」时级联取消；前置偶发失败或暂缺 cid 时保留待执行，允许人工重跑恢复
   const parentCancelled=step.replyToStep>0&&(!parent||parent.status==='已取消');
   reconciled.push(step.status==='待执行'&&(plan.status==='已取消'||parentCancelled)?{...step,status:'已取消',error:`前置第 ${step.replyToStep} 步已取消`}:step);
  }
  const hasFailed=reconciled.some(step=>step.status==='失败');
  const hasUnknown=reconciled.some(step=>step.status==='结果未知');
  const hasPending=reconciled.some(step=>['待执行','执行中'].includes(step.status));
  const status=plan.status==='已取消'?'已取消':hasUnknown?'结果未知':hasFailed?'部分完成':hasPending?'进行中':'已完成';
  return {...plan,status,steps:reconciled,updatedAt:now()};
 }

 for(const plan of all('seeding-plan')){
  const steps=plan.steps.map(step=>step.status==='执行中'?{...step,status:'结果未知',error:'执行期间服务重启，未自动重发'}:step);
  const recovered=reconcilePlan(plan,steps);
  if(plan.status!==recovered.status||recovered.steps.some((step,index)=>step!==plan.steps[index]))put('seeding-plan',recovered);
 }

 function plans() {
  return all('seeding-plan').sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
 }

 function create(payload = {}) {
  const plan = buildSeedingPlan({
   url: payload.url,
   platform: payload.platform,
   title: payload.title,
   templateId: payload.templateId,
   customSteps: payload.steps,
   accounts: all('account')
  });
  put('seeding-plan', plan);
  emit('info', `新建自营帖双簧控评计划「${plan.title}」（${plan.steps.length}步 · ${plan.platform}）`, {planId: plan.id, feedId: plan.feedId});
  return plan;
 }

 function togglePause({id, paused}) {
  const plan = get(id);
  if (!plan) throw Error('双簧控评计划不存在');
  const next = {...plan, paused: paused !== undefined ? Boolean(paused) : !plan.paused, updatedAt: now()};
  put('seeding-plan', next);
  return next;
 }

 function cancel({id}) {
  const plan = get(id);
  if (!plan) throw Error('双簧控评计划不存在');
  const next = {
   ...plan,
   status: '已取消',
   paused: true,
   steps: plan.steps.map(s => s.status === '待执行' ? {...s, status: '已取消'} : s),
   updatedAt: now()
  };
  put('seeding-plan', next);
  emit('warn', `已取消双簧控评计划「${plan.title}」`, {planId: plan.id});
  return next;
 }

 async function executeStep(planId, stepIndex) {
  const plan = get(planId);
  if (!plan) throw Error('双簧控评计划不存在');
  const idx = Number(stepIndex) - 1;
  const step = plan.steps[idx];
  if (!step) throw Error('控评步骤不存在');
  if (step.status === '已完成') return {ok: true, alreadyDone: true, plan};
  if (activePlans.has(planId)||step.status==='执行中') return {ok:false,alreadyRunning:true,plan};
  if (plan.status==='已取消'||step.status==='已取消'||step.status==='结果未知') throw Error('该步骤已取消或结果未知，不能重复提交');

  // 若该步骤需要回复前一步（楼中楼接力），检查前一步是否已有 commentId
  let parentCommentId = '';
  if (step.replyToStep > 0) {
   const parentStep = plan.steps[step.replyToStep - 1];
   if (!parentStep || parentStep.status !== '已完成') {
    throw Error(`需先完成第 ${step.replyToStep} 步才能进行楼中楼接力`);
   }
   parentCommentId = parentStep.commentId || '';
   if(!parentCommentId)throw Error(`第 ${step.replyToStep} 步缺少评论回执，不能提交楼中楼回复`);
  }

  const acc = step.accountId ? get(step.accountId) : null;
  if (!acc) throw Error(`第 ${step.index} 步未绑定可执行账号，请先在账号矩阵中绑定该平台账号`);

  // 标记执行中
  const runningSteps = plan.steps.map((s, i) => i === idx ? {...s, status: '执行中', error: ''} : s);
  put('seeding-plan', {...plan, steps: runningSteps, updatedAt: now()});
  activePlans.add(planId);

  try {
   let res;
   if (plan.platform === 'douyin') {
    if (!douyinExec?.replyComment) throw Error('抖音执行器未就绪');
    res = await douyinExec.replyComment({
     awemeId: plan.feedId,
     replyId: parentCommentId,
     content: step.content,
     account: acc
    });
   } else {
    if (!xhsExec?.replyComment) throw Error('小红书执行器未就绪');
    res = await xhsExec.replyComment({
     feedId: plan.feedId,
     xsecToken: plan.xsecToken || '',
     commentId: parentCommentId,
     content: step.content,
     account: acc
    });
   }
   const cid = String(res?.cid || res?.verifiedCommentId || res?.commentId || res?.replyId || '');
   const latest = get(planId) || plan;
   const doneSteps = latest.steps.map((s, i) => i === idx ? {
    ...s,
    status: '已完成',
    commentId: cid,
    error: '',
    executedAt: now()
   } : s);
   const updated = put('seeding-plan',reconcilePlan(latest,doneSteps));
   emit('info', `双簧控评「${plan.title}」第 ${step.index} 步（${step.roleLabel} · ${acc.name}）发送成功`, {planId, stepIndex: step.index, commentId: cid});
   return {ok: true, plan: updated, commentId: cid};
  } catch (e) {
   const latest = get(planId) || plan;
   const failSteps = latest.steps.map((s, i) => i === idx ? {
    ...s,
    status: e?.uncertain?'结果未知':'失败',
    error: String(e?.message || e),
    executedAt: now()
   } : s);
   put('seeding-plan',reconcilePlan(latest,failSteps));
   emit('warn', `双簧控评「${plan.title}」第 ${step.index} 步发送失败：${e?.message || e}`, {planId, stepIndex: step.index});
   throw e;
  } finally {
   activePlans.delete(planId);
  }
 }

 async function tick() {
  if (busy) return {ran: 0};
  busy = true;
  let ran = 0;
  try {
   const nowIso = now();
   for (const plan of plans()) {
    if (!['进行中', '部分完成'].includes(plan.status) || plan.paused || activePlans.has(plan.id)) continue;
    const dueStep = plan.steps.find(s => s.status === '待执行' && String(s.scheduledAt || '') <= nowIso && (s.replyToStep===0||(plan.steps[s.replyToStep-1]?.status==='已完成'&&plan.steps[s.replyToStep-1].commentId)));
    if (!dueStep) continue;
    // 如果依赖的前置步骤还未完成，跳过等待
    if (dueStep.replyToStep > 0) {
     const parent = plan.steps[dueStep.replyToStep - 1];
     if (!parent || parent.status !== '已完成') continue;
    }
    try {
     await executeStep(plan.id, dueStep.index);
     ran++;
     // 单次 tick 最多执行 1 步，严格串行保护浏览器与账号风控
     break;
    } catch {}
   }
  } finally {
   busy = false;
  }
  return {ran};
 }

 let timer = null;
 function start() {
  if (timer) return;
  timer = setInterval(() => { tick().catch(error=>emit('warn',`控评调度失败：${error.message}`)); }, 20000);
  timer.unref?.();
 }
 function stop() {
  if (timer) { clearInterval(timer); timer = null; }
 }

 return {
  isBusy:()=>activePlans.size>0,
  state: () => ({
   seedingPlans: plans(),
   seedingTemplates: SEEDING_TEMPLATES
  }),
  create,
  togglePause,
  cancel,
  executeStep,
  tick,
  start,
  stop
 };
}
