// 找客户页：指令舱 + 关键指标 + 漏斗/趋势/需求分布 + 任务列表
import {dateKey} from './insights.js';

const monthDay=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric'});
const EXAMPLES=['最近在问日语网课价格的零基础学员','求推荐一对一日语老师、想找人带的人','寻找零基础想报韩语四十音纠音网课的准学员','寻找正在对比韩语一对一私教或备考 TOPIK 的买方'];
const PALETTE={ink:'var(--ink)',rose:'var(--rose)',amber:'var(--amber)',sage:'var(--sage)',slate:'var(--slate)',plum:'var(--plum)'};

export function campaignWorkspace({state,esc,time,title,preview}){
 const cards=state.campaigns||[],q=state.analysisConfig||{},leads=state.leads||[],xs=state.executions||[],es=state.events||[];
 const limit=q.dailyLimit??200,used=q.usedToday||0;
 const limitLabel=limit===0?'不限':limit;
 const remainLabel=limit===0?'不限':(q.remainingToday??Math.max(0,limit-used));
 const usedPct=limit?Math.min(100,Math.round(used/limit*100)):0;
 const total=leads.length,analyzed=leads.filter(l=>l.analysis).length;
 const high=leads.filter(l=>l.analysis?.value==='可跟进'&&['高','中'].includes(l.analysis?.intent)).length;
 const verified=xs.filter(x=>x.status==='已核验成功').length;
 const leadUsers=new Map(leads.map(lead=>[lead.id,lead.userId]));
 const replied=new Set(es.filter(e=>e.action==='收到回复').map(e=>e.responderUserId||leadUsers.get(e.leadId)).filter(Boolean)).size;
 const pct=n=>total?Math.round(n/total*100):0;

 const kpis=[['采集信号',total,'评论区原始留言',PALETTE.ink],['中高意向',high,'AI 判定可跟进',PALETTE.rose],['核验触达',verified,'平台确认已发布',PALETTE.sage],['收到回复',replied,'去重客户数',PALETTE.amber]];
 const funnel=[['采集信号',total,PALETTE.ink],['完成分析',analyzed,PALETTE.slate],['中高意向',high,PALETTE.rose],['核验触达',verified,PALETTE.sage],['收到回复',replied,PALETTE.amber]];
 const demand=[['寻找机构',leads.filter(l=>l.analysis?.demandType==='寻找机构').length,PALETTE.rose],['比较课程',leads.filter(l=>l.analysis?.demandType==='比较课程').length,PALETTE.plum],['费用试听',leads.filter(l=>l.analysis?.demandType==='费用试听').length,PALETTE.amber],['学习方法',leads.filter(l=>l.analysis?.demandType==='学习方法').length,PALETTE.slate],['待分析',total-analyzed,'var(--bg-subtle)']];
 const demandSum=Math.max(1,demand.reduce((s,[,n])=>s+n,0));
 let acc=0;const ring=demand.map(([,n,c])=>{const a=acc;acc+=n/demandSum*100;return `${c} ${a.toFixed(2)}% ${acc.toFixed(2)}%`;}).join(',');

 const leadCounts=new Map(),verifiedCounts=new Map();
 const countDay=(counts,date)=>{const day=dateKey(date);if(day)counts.set(day,(counts.get(day)||0)+1);};
 for(const lead of leads)countDay(leadCounts,lead.createdAt);
 for(const row of xs)if(row.status==='已核验成功')countDay(verifiedCounts,row.finishedAt||row.createdAt);
 const nowMs=Date.now();
 const days=Array.from({length:7},(_,i)=>{const date=new Date(nowMs-(6-i)*86400000),key=dateKey(date);return {label:monthDay.format(date),l:leadCounts.get(key)||0,v:verifiedCounts.get(key)||0};});
 const max=Math.max(4,...days.map(d=>Math.max(d.l,d.v))),W=560,H=150,px=i=>28+i*((W-56)/6),py=n=>H-28-Math.round(n/max*(H-56));
 const line=days.map((d,i)=>`${i?'L':'M'}${px(i)},${py(d.l)}`).join(' ');
 const area=`${line} L${px(6)},${H-28} L${px(0)},${H-28} Z`;

 return title('找客户 · 任务进度','描述目标客户，系统自动规划搜索、筛选评论区意向并准备回复。')+`
 <section class="kpi-strip card">${kpis.map(([k,v,h,c])=>`<div class="kpi"><span class="kpi-label"><i style="background:${c}"></i>${k}</span><strong data-count="${v}">${v}</strong><small>${h}</small></div>`).join('')}</section>
 <div class="campaign-workbench"><section class="card composer spot"><div class="card-head"><div><h2>新建找客任务</h2><p>用一句话描述你要找的人，AI 会生成搜索词、筛选条件和本轮预算。</p></div></div><form id="campaign-goal"><label for="campaign-goal-text" class="sr-only">目标客户描述</label><textarea id="campaign-goal-text" name="goal" rows="3" required maxlength="2000" placeholder="例如：找最近在问日语网课价格、求推荐一对一老师或在对比机构的零基础学员，排除同行广告"></textarea><div class="composer-foot"><div class="chips">${EXAMPLES.map(x=>`<button type="button" class="chip" data-goal-example="${esc(x)}">${esc(x)}</button>`).join('')}</div><button class="primary">生成查找方案 <span class="kbd">↵</span></button></div></form><div id="campaign-preview">${preview}</div></section>
 <aside class="card engine spot"><div class="card-head"><div><h2>AI 分析引擎</h2><p>${q.autoBacklog?'按每日预算自动处理积压':'自动处理已暂停'}</p></div><button type="button" class="switch ${q.autoBacklog?'on':''}" data-analysis-auto aria-pressed="${!!q.autoBacklog}"><i></i><span class="sr-only">切换自动分析</span></button></div><div class="gauge"><svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="50" class="gauge-track"></circle><circle cx="60" cy="60" r="50" class="gauge-value" style="--p:${usedPct}"></circle></svg><div class="gauge-center"><strong>${usedPct}%</strong><small>今日额度</small></div></div><dl class="engine-stats"><div><dt>待分析</dt><dd>${esc(q.unanalysed??q.backlog??0)}</dd></div><div><dt>待复核</dt><dd>${esc(q.reanalysis||0)}</dd></div><div><dt>今日已用</dt><dd>${esc(used)}<small>/${esc(limitLabel)}</small></dd></div><div><dt>剩余</dt><dd>${esc(remainLabel)}</dd></div></dl></aside></div>
 <div class="chart-grid">
  <section class="card spot"><div class="card-head"><div><h2>获客漏斗</h2><p>每一层都基于真实记录统计</p></div></div><div class="funnel">${funnel.map(([k,v,c],i)=>`<div class="funnel-step" style="--w:${Math.max(v?6:0,i?pct(v):100)}%;--c:${c};--i:${i}"><span class="funnel-name">${k}</span><span class="funnel-bar"><i></i></span><span class="funnel-num">${v}<small>${i?pct(v)+'%':''}</small></span></div>`).join('')}</div></section>
  <section class="card spot trend"><div class="card-head"><div><h2>近 7 日趋势</h2><p>新增信号与核验触达</p></div><div class="legend"><span><i class="lg-line"></i>新增信号</span><span><i class="lg-bar"></i>核验触达</span></div></div><svg class="trend-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="近7日趋势"><defs><linearGradient id="trendFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${PALETTE.rose}" stop-opacity=".22"></stop><stop offset="1" stop-color="${PALETTE.rose}" stop-opacity="0"></stop></linearGradient></defs>${[0,1,2].map(r=>`<line x1="20" x2="${W-20}" y1="${28+r*((H-56)/2)}" y2="${28+r*((H-56)/2)}" class="grid-line"></line>`).join('')}${days.map((d,i)=>`<rect class="trend-bar" x="${px(i)-7}" y="${py(d.v)}" width="14" height="${H-28-py(d.v)}" rx="4" style="--i:${i}"></rect>`).join('')}<path d="${area}" fill="url(#trendFill)" class="trend-area"></path><path d="${line}" class="trend-line"></path>${days.map((d,i)=>`<g class="trend-pt"><circle cx="${px(i)}" cy="${py(d.l)}" r="4"></circle><text x="${px(i)}" y="${py(d.l)-10}" text-anchor="middle">${d.l||''}</text><text x="${px(i)}" y="${H-8}" text-anchor="middle" class="axis">${d.label}</text></g>`).join('')}</svg></section>
  <section class="card spot"><div class="card-head"><div><h2>需求构成</h2><p>AI 识别的客户需求类型</p></div><button type="button" class="link" data-page="customers">查看客户 →</button></div><div class="donut"><div class="donut-ring" style="background:conic-gradient(${total?ring:'var(--bg-subtle) 0 100%'})"><div><strong data-count="${total}">${total}</strong><small>条线索</small></div></div><ul class="donut-legend">${demand.map(([k,n,c])=>`<li><i style="background:${c}"></i><span>${k}</span><b>${n}</b></li>`).join('')}</ul></div></section>
 </div>
 <section class="section"><div class="section-head"><h2>任务记录 <span class="count">${cards.length}</span></h2><span class="muted">展开「运行明细」查看采集与核验数据</span></div><div class="task-list">${cards.length?cards.slice().sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||''))).map(c=>taskResult(c,{esc,time})).join(''):emptyBlock('还没有找客任务','在上方描述目标客户，生成第一份查找方案')}</div></section>
 <section class="section"><div class="section-head"><h2>每日自动查找 <span class="count">${(state.schedules||[]).length}</span></h2></div>${(state.schedules||[]).length?`<div class="card list-card">${state.schedules.map(s=>`<div class="list-row"><div><b>${esc(s.plan.goal||s.plan.keyword)}</b><p>${esc(s.plan.keyword)} · 每 ${s.intervalMinutes/60} 小时 · ${s.enabled?'下次 '+time(s.nextRunAt):'已暂停'} · 每轮目标 ${esc(s.plan.targetCount||5)} 条</p></div><button data-schedule-toggle="${esc(s.id)}">${s.enabled?'暂停':'继续'}</button></div>`).join('')}</div>`:emptyBlock('暂无每日计划','生成方案后选择「每天自动查找」即可启用')}</section>`;
}

function emptyBlock(t,s){return `<div class="empty-state"><svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="19"></circle><path d="M16 25h16M24 17v16"></path></svg><b>${t}</b><span>${s}</span></div>`;}

function taskResult(c,{esc,time}){
 const verified=Number(c.verified)||0,target=Number(c.targetCount)||0,percent=target?Math.min(100,Math.round(verified/target*100)):0;
 const metrics=[['发现用户',c.customerCount],['可跟进',c.valuable],['待发送',c.review],['收到回复',c.replied]];
 const evidence=[['读取笔记',c.notes],['读取评论',c.readComments],['分析完成',c.analyzed],['排除原文',c.excluded],['新增原文',c.newSourceCount??c.sourceCount],['重复命中',c.repeatedSourceCount],['数据请求',c.requests],['待分析',c.pending],['核验中',c.verifying],['未确认',c.unresolved],['发送失败',c.failed],['有效咨询',c.consulting]];
 const tone=c.paused?'warn':c.collectionStatus==='运行中'?'live':/完成/.test(c.status||'')?'ok':'neutral';
 return `<article class="task-result"><div class="task-main"><div class="task-id"><div class="task-meta"><span class="tag tag-${tone}">${esc(c.status||'未记录')}</span><span class="tag tag-neutral">${c.provider==='douyin'?'抖音 Edge':c.provider==='executor'?'小红书执行器':'TikHub'}</span><time>${time(c.createdAt)}</time></div><h3>${esc(c.keyword||'未命名任务')}</h3><p class="text-preview">${esc(c.goal)}</p></div><dl class="task-metrics">${metrics.map(([k,v])=>`<div><dt>${k}</dt><dd>${esc(v??'—')}</dd></div>`).join('')}</dl><div class="task-progress"><div class="tp-head"><strong>${verified}</strong><span>/ ${target||'—'} 已核验</span></div><progress max="100" value="${percent}" aria-label="评论目标完成进度"></progress><small>${target?Math.max(0,target-verified)+' 条待完成':'历史任务'}</small></div><div class="task-actions"><button data-campaign-customers="${esc(c.id)}">客户</button><button class="primary" data-campaign-review="${esc(c.id)}">评论 →</button></div></div><details class="task-more" data-keep="task:${esc(c.id)}"><summary>运行明细${(c.issues||[]).length?` <span class="tag tag-bad">${c.issues.length} 项异常</span>`:''}</summary><p class="task-goal">${esc(c.goal)}</p><dl class="task-evidence">${evidence.map(([k,v])=>`<div><dt>${k}</dt><dd>${esc(v??'—')}</dd></div>`).join('')}</dl>${(c.issues||[]).map(x=>`<p class="record-error">${esc(x)}</p>`).join('')}${(c.exclusionReasons||[]).map(r=>`<div class="exclusion-row"><b>${esc(r.name)}</b><p>${esc(r.reason)}</p><button class="link" data-customer="${esc(r.userId)}">查看依据</button></div>`).join('')}<div class="task-actions"><button data-campaign-toggle="${esc(c.id)}" data-paused="${!c.paused}">${c.paused?'继续后续处理':'暂停任务'}</button>${c.targetCount?`<button data-campaign-unlimited="${esc(c.id)}">解除名额上限</button>`:''}${['已中断','部分完成','失败','已停止'].includes(c.collectionStatus)?`<button data-campaign-resume="${esc(c.id)}">从断点继续采集</button>`:''}${['已完成','完成 · AI 部分失败'].includes(c.collectionStatus)&&(!c.targetCount||verified<c.targetCount)?`<button data-campaign-extend="${esc(c.id)}">继续扩采更多笔记</button>`:''}${((c.issues||[]).length||c.failed)?`<button class="primary" data-campaign-retry-failed="${esc(c.id)}">已完成验证 · 立即重试失败评论</button>`:''}</div></details></article>`;
}
