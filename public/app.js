import {insightData,demandType} from './insights.js';
import {campaignWorkspace} from './campaign-view.js';
let state={},page='overview',query='',filter='',leadView='all';
const $=s=>document.querySelector(s);
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const labels={
 overview:'工作台',
 collect:'找客户',
 sources:'采集数据',
 customers:'客户',
 deliveries:'发布记录',
 feedback:'互动收件箱',
 automation:'规则与自动化',
 accounts:'运营账号',
 executor:'评论执行',
 health:'运行状态',
 ai:'接口状态',
 sync:'数据上报',
 leads:'采集数据',
 tasks:'跟进记录',
 reports:'操作日志'
};

async function api(url,body){
 const r=await fetch('/api/'+url,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const d=await r.json();
 if(!r.ok)throw Error(d.error);
 return d;
}

function toast(t){
 const el=$('#toast');
 el.textContent=t;
 el.style.display='block';
 setTimeout(()=>el.style.display='none',4000);
}

let refreshInFlight=null,dataUpdatedAt='';
async function refresh(){
 if(refreshInFlight)return refreshInFlight;
 refreshInFlight=refreshState().finally(()=>{refreshInFlight=null;});
 return refreshInFlight;
}

async function refreshState(){
 const opened=[...document.querySelectorAll('details[data-keep][open]')].map(d=>d.dataset.keep);
 state=await api('state');
 dataUpdatedAt=new Date().toISOString();
 render();
 document.querySelectorAll('details[data-keep]').forEach(d=>{d.open=opened.includes(d.dataset.keep);});
}

const name=id=>(state.accounts||[]).find(a=>a.id===id)?.name||'未分配';
const today=x=>new Date(x).toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'})===new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
const time=x=>x?new Date(x).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):'—';
const empty=t=>`<div class="empty-state">${t}</div>`;
const title=(t,p)=>`<div class="title"><div><h1>${t}</h1><p>${p}</p></div></div>`;

function statusTone(s){
 const v=String(s||'');
 if(/已核验成功|已完成|评论成功|已登录|已配置|可跟进|最近成功|均匹配|已连接|成功|通过|已启用/.test(v))return 'state-success';
 if(/待发送|结果未知|执行器报告成功|进行中|待处理|待核验|自动确认中|自动审核中|尚未登录|待验证|潜在|部分完成|等待/.test(v))return 'state-warning';
 if(/失败|错误|未配置|已拒绝|未通过|未确认成功|未匹配|已中断/.test(v))return 'state-danger';
 return 'state-neutral';
}
const badge=s=>`<span class="state-chip ${statusTone(s)}">${esc(s||'未记录')}</span>`;

function eventsTable(events){
 return events.length?`<table><thead><tr><th>时间</th><th>账号</th><th>动作</th><th>备注 / 来源</th></tr></thead><tbody>${events.slice().reverse().map(e=>`<tr><td>${time(e.at)}</td><td>${esc(name(e.accountId))}</td><td>${badge(e.action)}</td><td>${esc(e.note)}<small>${esc(e.source)}</small></td></tr>`).join('')}</tbody></table>`:empty('暂无操作事件，完成任务后会自动记录在这里。');
}

let campaignScope='',executionScope='',goalText='',dashboardScope='',dashboardExecutionId='';
let feedbackAccount='',feedbackQuery='',feedbackStatus='';
let settingsTab='rules',campaignPreview=null,analysisPoll;

function render(){
 renderNavigation();
 $('#crumb').textContent=labels[page]||'工作台';
 const stamp=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'short',day:'numeric',weekday:'short'}).format(new Date());
 const headerBadge=document.querySelector('header .badge');
 if(headerBadge)headerBadge.textContent=stamp;
 const content=$('#content');
 content.dataset.page=page;
 const direct={
  overview:()=>setupNotice()+productHome(),
  collect:()=>setupNotice()+campaignPage(),
  sources:()=>productDataPage('sources'),
  leads:()=>productDataPage('sources'),
  customers:()=>productDataPage('customers'),
  deliveries:()=>productDataPage('deliveries'),
  feedback:conversationWorkspace,
  automation:policyWorkspace,
  accounts:accountWorkspace,
  executor:()=>executionScope||dashboardExecutionId?productDataPage('deliveries'):executionWorkspace(),
  health:runtimeWorkspace,
  ai:serviceWorkspace,
  reports:activityWorkspace,
  tasks:followupWorkspace,
  sync:reportingPage
 };
 if(direct[page]){
  content.innerHTML=direct[page]();
  if(page==='collect'&&$('#campaign-goal-text'))$('#campaign-goal-text').value=goalText;
  labelWorkspaceForms();
  return;
 }
 content.innerHTML=title('页面不存在','请从左侧导航选择工作区。');
}

function navIcon(key){
 const paths={
  overview:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  collect:'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M20 20l-3.5-3.5',
  sources:'M4 5h16v14H4z M8 9h8 M8 13h5',
  customers:'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M4 20v-2a6 4 0 0 1 16 0v2',
  deliveries:'m3 4 18 8-18 8 4-8-4-8zm4 8h10',
  feedback:'M4 4h16v12H8l-4 4z',
  automation:'M4 7h16 M4 17h16 M8 4v6 M16 14v6',
  accounts:'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 20a8 5 0 0 1 16 0',
  executor:'M8 4h12v16H4V4h4 M8 12l2.5 2.5L16 9',
  health:'M3 12h4l3-7 4 14 3-7h4',
  ai:'M12 3v4 M12 17v4 M3 12h4 M17 12h4 M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z'
 };
 return `<span class="nav-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[key]||paths.sources}"></path></svg></span>`;
}

function renderNavigation(){
 const groups=[
  ['日常工作',['overview','collect']],
  ['数据与客户',['sources','customers','deliveries','feedback']],
  ['系统与配置',['automation','accounts','executor','health','ai']]
 ];
 const counts={
  feedback:(state.followups||[]).filter(x=>x.status==='待处理').length,
  customers:(state.customers||[]).filter(c=>c.stage==='可跟进').length,
  executor:(state.executions||[]).filter(x=>x.status==='待发送').length
 };
 const nav=$('#nav');
 const navScrollTop=nav?.scrollTop||0;
 nav.innerHTML=groups.map(([groupName,keys])=>'<section class="nav-section"><div class="nav-group">'+groupName+'</div>'+keys.map(k=>'<button data-page="'+k+'" title="'+labels[k]+'" '+(page===k?'aria-current="page"':'')+' class="'+(page===k?'active':'')+'">'+navIcon(k)+'<span class="nav-label">'+labels[k]+'</span>'+(counts[k]?'<span class="nav-count">'+counts[k]+'</span>':'')+'</button>').join('')+'</section>').join('');
 nav.scrollTop=navScrollTop;
 $('#nav').querySelectorAll('[data-page]').forEach(b=>b.addEventListener('click',()=>{
  document.body.classList.remove('nav-open');
  $('#nav-toggle').setAttribute('aria-expanded','false');
  sessionStorage.setItem('lead-page',b.dataset.page);
 }));
}

function setupNotice(){
 const missing=[];
 if(!state.settings?.hasKey||!state.settings?.model)missing.push('AI 尚未配置');
 if(!state.tikhub?.hasKey)missing.push('TikHub 尚未配置');
 if(!state.workflow?.enabled||!state.workflow?.accountId)missing.push('自动草稿与跟进账号尚未就绪');
 if(!state.executor?.lastCheck?.loggedIn)missing.push('小红书尚未确认登录，暂不能发布评论');
 if(!missing.length)return '';
 return `<section class="notice setup-banner" role="status"><div class="setup-banner-main"><b>试用准备尚未完成</b><span class="setup-banner-items">${missing.map(m=>`<span class="state-chip state-warning">${esc(m)}</span>`).join('')}</span></div><button data-page="ai">查看接口与登录 →</button></section>`;
}

function customerSignal(c){
 const order=[...(c.signals||[])].sort((a,b)=>(b.sourcePublishedAt||b.createdAt||'').localeCompare(a.sourcePublishedAt||a.createdAt||''));
 return order.find(l=>l.analysis)||order[0];
}

function customerAnalysisStatus(c){
 const jobs=(state.analysisJobs||[]).filter(j=>(c.signals||[]).some(l=>l.id===j.leadId));
 const job=jobs.find(j=>j.status==='分析中')||jobs.find(j=>j.status==='排队中')||jobs.find(j=>j.status!=='已完成');
 return job?job.status+(job.error?' · '+job.error:''):'';
}

function customerAnalysisLabel(a){
 if(a?.value==='待复核')return '证据不足 · 系统保留观察';
 return a?esc(a.intent==='未知'?'意向不明确':a.intent+'意向')+' · '+esc(a.value):'尚未分析';
}

function originalNoteUrl(row){
 const lead=(state.leads||[]).find(l=>l.id===row.leadId)||(state.leads||[]).filter(l=>l.feedId===row.feedId&&l.xsecToken).sort((a,b)=>(b.lastSeenAt||b.createdAt||'').localeCompare(a.lastSeenAt||a.createdAt||''))[0];
 const execution=(state.executions||[]).find(x=>x.id===row.id);
 const feedId=row.feedId||lead?.feedId;
 if(!feedId)return row.url||'';
 const url=new URL('https://www.xiaohongshu.com/explore/'+encodeURIComponent(feedId));
 let saved;try{saved=new URL(row.url);}catch{}
 const token=lead?.xsecToken||row.xsecToken||execution?.xsecToken||saved?.searchParams.get('xsec_token');
 if(token){url.searchParams.set('xsec_token',token);url.searchParams.set('xsec_source',saved?.searchParams.get('xsec_source')||'pc_search');}
 return url.href;
}

function executionResult(x){
 const r=(state.executions||[]).find(e=>e.id===x.id)||x;
 if(r.status==='已核验成功'&&r.independentVisible===false)return '独立接口未找到 · 需复核';
 if(r.status==='已核验成功'&&r.independentVisible===true&&r.lastCommentVisible===true&&!r.visibilityReadError)return '账号回读与独立接口均匹配';
 if(r.status==='已核验成功'&&r.visibilityReadError)return '历史读取成功 · 当前读取失败';
 if(r.status==='已核验成功')return r.lastCommentVisible===false?'曾读取成功 · 当前未匹配':'当前账号曾读取到 · 公开可见未验证';
 if(r.status==='发送前失败'&&/阻止重复评论|已发布相同正文/.test(r.error||''))return '已跳过 · 避免重复触达';
 if(['结果未知','执行器报告成功'].includes(r.status))return r.verificationClosedAt?'未确认成功':'系统自动确认中';
 if(r.status==='待发送')return r.autoPublish?'等待自动发布':r.aiReview?.approved?'AI 已通过 · 待发送':r.aiReviewError?'AI 暂不可用 · 自动重试':'AI 自动审核中';
 return r.status;
}

function campaignPage(){
 return campaignWorkspace({state,esc,time,title,preview:campaignPreview?planPreview(campaignPreview):''});
}

function planPreview(p){
 return '<section class="notice plan-preview-card"><div class="panel-head"><h3>AI 生成的查找方案</h3><span class="state-chip state-success">关键词：'+esc(p.keyword)+'</span></div><p>'+esc(p.goal)+'</p><p class="muted">时间范围：'+esc(p.timeFilter)+' · 本轮最多 '+p.maxRequests+' 次数据请求 · 首批 AI 分析 '+p.maxAI+' 条（剩余按每日 '+(state.analysisConfig?.dailyLimit||200)+' 次预算自动处理）</p><p class="field-hint">'+esc(p.rationale)+'</p><div class="form-grid"><label for="campaign-target">本轮目标回复条数<input id="campaign-target" type="number" min="1" max="30" value="5"></label></div><div class="form-actions"><button class="primary" data-campaign-once>启动本次任务</button><button data-campaign-start>设为每天自动查找</button></div></section>';
}

function detail(id){
 const l=(state.leads||[]).find(x=>x.id===id);if(!l)return;
 const task=(state.tasks||[]).find(t=>t.userId===l.userId&&!['已完成','已取消'].includes(t.status));
 $('#detail').innerHTML=`<div class="drawer-head"><div><h2>${esc(l.name)} · 线索详情</h2><small>${esc(l.userId)} · ${time(l.createdAt)}</small></div><button class="close" data-close>关闭</button></div><div class="detail-badges">${badge(l.status)} ${badge(l.analysis?.value||'待分析')}</div><section class="panel"><h3>评论原话</h3><pre>${esc(l.content)}</pre><p class="muted">${esc(l.context||'无原帖背景')}</p>${/^https?:\/\//.test(l.url)?`<a href="${esc(originalNoteUrl(l))}" target="_blank" rel="noopener noreferrer">打开小红书原帖 ↗</a>`:''}</section><section class="panel"><div class="panel-head"><h3>AI 意向判断</h3></div>${l.analysis?`<div class="analysis-grid">${Object.entries({identity:'人群身份',need:'需求摘要',value:'线索价值',intent:'意向强度',evidence:'原文证据',reason:'判断依据'}).map(([k,label])=>`<div class="analysis-field"><small>${label}</small><b>${esc(l.analysis[k]||'待补充')}</b></div>`).join('')}</div>`:'<p class="muted">尚未分析</p>'}<div class="form-actions">${[['classify','分析线索'],['comment','生成公开评论草稿'],['draft','生成私信草稿'],['summary','总结需求与跟进']].map(([s,n])=>`<button data-ai="${s}" data-id="${id}">${n}</button>`).join('')}</div></section>${l.comment?`<section class="panel"><h3>公开评论草稿</h3><pre>${esc(l.comment)}</pre></section>`:''}${l.draft?`<section class="panel"><h3>私信草稿（需确认）</h3><pre>${esc(l.draft)}</pre></section>`:''}${l.summary?`<section class="panel"><h3>需求总结</h3><pre>${esc(l.summary)}</pre></section>`:''}<section class="panel"><h3>人工修正意向</h3><form id="review-form" class="row" data-id="${id}"><select name="intent" aria-label="人工修正意向">${['高','中','低','无','未知'].map(x=>`<option ${l.analysis?.intent===x?'selected':''}>${x}</option>`).join('')}</select><input name="reason" placeholder="填写修正原因" required><button>保存修正</button></form></section><section class="panel"><h3>跟进任务分配</h3>${task?`<div class="action-line"><div><b>当前跟进账号：${esc(name(task.accountId))}</b><p>已存在进行中的跟进任务</p></div><button type="button" class="primary" data-open-execution="${esc(task.id)}">进入评论队列 →</button></div>`:`<form id="task-form" class="row" data-id="${id}"><select name="accountId" aria-label="选择跟进账号" required><option value="">选择跟进账号</option>${(state.accounts||[]).map(a=>`<option value="${a.id}">${esc(a.operator)} / ${esc(a.name)}</option>`).join('')}</select><button class="primary">分配任务</button></form>`}</section>`;
 $('#detail').setAttribute('aria-label','线索详情');
 if(!$('#detail').open)$('#detail').showModal();
}

function customerDetail(userId){
 const c=(state.customers||[]).find(c=>c.userId===userId);if(!c)return;
 const latest=customerSignal(c),a=latest?.analysis,executions=(state.executions||[]).filter(x=>c.signals.some(l=>l.id===x.leadId)),pending=(state.followups||[]).filter(t=>t.userId===userId&&t.status==='待处理');
 const timeline=[...c.events.map(e=>({at:e.at,title:e.action==='收到回复'?c.name+' · 收到回复':e.action,text:e.note,source:e.source,account:e.accountId})),...c.notes.map(n=>({at:n.at,title:'跟进备注',text:n.text,source:'运营记录'}))].sort((a,b)=>b.at.localeCompare(a.at));
 $('#detail').dataset.customerId=userId;
 $('#detail').innerHTML=`<div class="drawer-head"><div><h2>${esc(c.name)}</h2><small>平台 ID：${esc(c.userId)} · 负责人：${esc(name(c.ownerAccountId||c.tasks.at(-1)?.accountId))}</small></div><button class="close" data-close>关闭</button></div><div class="detail-badges">${badge(c.stage)} <span class="state-chip state-neutral">${customerAnalysisLabel(a)}</span></div><section class="panel"><div class="panel-head"><h3>AI 意向与价值</h3><button class="primary" data-analyze-customers data-user="${esc(userId)}" data-force="${!!a}">${a?'重新分析意向':'AI 分析意向'}</button></div><p><b>需求类型：</b>${esc(demandType(c))}</p>${customerAnalysisStatus(c)?'<p role="status" class="muted">'+esc(customerAnalysisStatus(c))+'</p>':''}<p><b>需求摘要：</b>${esc(a?.need||latest?.content||'等待分析')}</p><p><b>判断依据：</b>${esc(a?.reason||'暂未分析，系统处理后显示')}</p>${a?.evidence?`<blockquote>${esc(a.evidence)}</blockquote>`:''}<small>分析时间：${latest?.analyzedAt?time(latest.analyzedAt):'尚未分析'} · 原文发布：${latest?.sourcePublishedAt?time(latest.sourcePublishedAt):'未知'} · 发现时间：${latest?time(latest.createdAt):'—'}</small>${analysisHistory(c)}</section><section class="panel"><h3>下一步跟进</h3>${(state.workflow?.jobs||[]).filter(j=>j.userId===userId&&j.error).map(j=>`<p class="record-error">自动处理：${esc(j.status)} · ${esc(j.error)}</p>`).join('')}<p>${pending.length?'客户有新的回复或跟进已到期，请查看下方互动。':executions.some(x=>x.status==='待发送')?'评论草稿已准备，可在评论执行页查看发送状态。':executions.some(x=>x.status==='已核验成功')?'已完成评论触达，系统正在持续巡检新回复。':a?.value==='可跟进'?(state.workflow?.enabled?'系统将按任务额度自动准备并发布回复。':'自动发布尚未启用，请检查登录状态和自动发布设置。'):'暂未发现明确选课需求，系统保留观察。'}</p>${executions.some(x=>x.status==='待发送')?'<p><button data-page="executor" data-close>查看待发评论 →</button></p>':''}${pending.map(t=>`<form class="feedback-done row" data-id="${esc(t.id)}"><input name="note" placeholder="补充处理结果（可选）"><button class="primary">完成跟进：${esc(t.reason)}</button></form>`).join('')}<div class="form-actions"><button data-customer-next="${esc(userId)}" data-days="1">明天提醒我</button><button data-customer-next="${esc(userId)}" data-days="3">3 天后提醒我</button><button data-customer-edit="${esc(userId)}">修改阶段 / 备注</button></div><small class="field-hint">${c.nextFollowAt?'下次提醒时间：'+time(c.nextFollowAt):'当前未设置人工跟进提醒'}</small></section><section class="panel"><h3>我方评论与客户回复（${timeline.length}）</h3>${timeline.map(e=>`<div class="timeline-item"><div class="row"><b>${esc(e.title)}</b>${e.account?`<span class="muted">${esc(name(e.account))}</span>`:''}<small>${time(e.at)}</small></div><pre>${esc(e.text||'无正文')}</pre><small>${esc(e.source||'')}</small></div>`).join('')||'<p class="muted">尚未发生互动。</p>'}</section><details><summary>客户原始留言记录（${c.signals.length} 条）</summary>${c.signals.map(l=>`<div class="timeline-item"><p class="muted">${esc(l.context||'')}</p><pre>${esc(l.content)}</pre><div class="row">${/^https:\/\//.test(l.url||'')?`<a href="${esc(originalNoteUrl(l))}" target="_blank" rel="noopener">打开原笔记 ↗</a>`:''}<small>发布：${l.sourcePublishedAt?time(l.sourcePublishedAt):'未知'} · 发现：${time(l.createdAt)}</small></div></div>`).join('')}</details>`;
 if(!$('#detail').open)$('#detail').showModal();
}

function editCustomerDetails(userId){
 const c=(state.customers||[]).find(c=>c.userId===userId),d=$('#detail');if(!c)return;
 d.innerHTML=`<div class="drawer-head"><div><h2>${esc(c.name)} · 修改客户档案</h2><small>${esc(c.userId)}</small></div><button class="close" data-close>关闭</button></div><section class="panel"><form id="customer-form" data-user="${esc(userId)}"><div class="form-grid"><label>客户阶段<select name="stage">${['待判断','可跟进','已触达','已回复','有效咨询','预约试听','已成交','已流失','已拒绝'].map(x=>`<option ${x===c.stage?'selected':''}>${x}</option>`).join('')}</select></label><label>负责跟进账号<select name="ownerAccountId"><option value="">未指定</option>${(state.accounts||[]).map(a=>`<option value="${a.id}" ${a.id===c.ownerAccountId?'selected':''}>${esc(a.name)}</option>`).join('')}</select></label></div><label>标签（用逗号分隔）<input name="tags" value="${esc(c.tags.join(','))}"></label><label>下次跟进时间（北京时间）<input name="nextFollowAt" type="datetime-local" value="${c.nextFollowAt?new Date(Date.parse(c.nextFollowAt)+8*3600000).toISOString().slice(0,16):''}"></label><label>流失原因（阶段设为“已流失”时必填）<input name="lostReason" value="${esc(c.lostReason||'')}"></label><div class="form-actions"><button class="primary">保存客户档案</button><button type="button" data-customer="${esc(userId)}">返回客户详情</button></div></form></section><section class="panel"><h3>添加跟进备注</h3><form id="customer-note-form" data-user="${esc(userId)}"><textarea name="text" rows="3" required maxlength="4000" placeholder="记录沟通情况、微信号或试听安排…"></textarea><div class="form-actions"><button>添加备注</button></div></form>${c.notes.slice().reverse().map(n=>`<div class="timeline-item"><p>${esc(n.text)}</p><small>${time(n.at)}</small></div>`).join('')}</section>`;
 if(!d.open)d.showModal();
}

function analysisHistory(c){
 const rows=(state.analysisHistory||[]).filter(h=>c.signals.some(l=>l.id===h.leadId));
 return rows.length?'<details><summary>历史判断记录（'+rows.length+' 次）</summary>'+rows.slice().reverse().map(h=>'<p class="muted">'+time(h.analyzedAt||h.replacedAt)+' · '+esc(h.analysis.intent)+' · '+esc(h.analysis.value)+'<br>'+esc(h.analysis.reason)+'</p>').join('')+'</details>':'';
}

function reportingPage(){
 const c=state.reporting||{};
 return title('数据上报','本机独立运营，总控制台仅接收增量同步，不下发任务。')+'<div class="split"><form id="reporting-form" class="panel"><h2>总部同步配置</h2><label>本机设备名称<input name="deviceName" required value="'+esc(c.deviceName||'')+'"></label><label>总控制台接收地址<input name="url" type="url" required value="'+esc(c.url||'')+'"></label><label>设备认证凭证<input type="password" name="token" autocomplete="new-password" placeholder="留空则保留现有凭证"></label><label class="check-line"><input type="checkbox" name="enabled" '+(c.enabled?'checked':'')+'>启用每 30 秒自动增量上报</label><small class="field-hint">上报范围：账号、目标客户、评论正文、采集效果与客户阶段；自动剔除 API 密钥、Cookie 和 xsec_token。</small><div class="form-actions"><button class="primary">保存上报配置</button></div></form><section class="panel"><div class="panel-head"><h2>同步运行状态</h2>'+badge(c.status||'未同步')+'</div><dl class="evidence-list"><div><dt>当前状态</dt><dd>'+esc(c.status||'尚未上报')+'</dd></div><div><dt>最近成功确认</dt><dd>'+(c.sentAt?time(c.sentAt):'尚无记录')+'</dd></div>'+(c.error?'<div><dt>最近错误</dt><dd class="text-danger">'+esc(c.error)+'</dd></div>':'')+'</dl><div class="form-actions"><button data-report-now class="primary">立即上报 / 重试</button><button data-page="health">← 返回运行状态</button></div></section></div>';
}

function automationPanel(){
 const a=state.automation||{exceptions:[]};
 return '<section class="panel"><div class="panel-head"><div><h2>平台结果自动回收</h2><p class="field-hint">提交评论后立即回读核验（未匹配时 15s、30s 再核验）；已核验评论按周期巡检新回复。</p></div>'+badge(a.enabled?'巡检已启用':'巡检已暂停')+'</div><form id="automation-form"><label class="check-line"><input type="checkbox" name="enabled" '+(a.enabled?'checked':'')+'>启用已核验评论的回复自动巡检</label><div class="form-grid"><label>巡检间隔（分钟）<input name="intervalMinutes" type="number" min="2" max="1440" value="'+(a.intervalMinutes||10)+'"><small class="field-hint">建议 10–30 分钟</small></label><label>每轮最多检查条数<input name="maxPerRun" type="number" min="1" max="20" value="'+(a.maxPerRun||3)+'"><small class="field-hint">避免单次频繁读取</small></label><label>回看天数范围<input name="lookbackDays" type="number" min="1" max="30" value="'+(a.lookbackDays||7)+'"><small class="field-hint">仅巡检近期发布的评论</small></label></div><div class="form-actions"><button class="primary">保存自动化设置</button><button type="button" data-run-monitor>立即读取一次平台结果</button></div></form></section><section class="panel"><div class="panel-head"><h2>最近巡检与异常</h2></div><p>'+(a.lastRun?time(a.lastRun.at)+' · 检查 '+a.lastRun.checked+' 条 · 新回复 '+a.lastRun.replies+' 条 · 异常 '+a.lastRun.errors+' 条':'尚未执行首次巡检')+'</p>'+((a.exceptions||[]).length?(a.exceptions||[]).map(x=>'<div class="record-error"><b>'+esc(name(x.accountId))+'</b> · '+esc(x.error)+'<br><small>下次重试：'+(x.nextAttemptAt?time(x.nextAttemptAt):'核验已结束')+'</small></div>').join(''):'<div class="empty-state">当前没有巡检或核验异常。</div>')+'</section>';
}

function workflowPanel(){
 const w=state.workflow||{jobs:[]};
 return `<section class="panel"><div class="panel-head"><div><h2>自动分配与发布</h2><p class="field-hint">按意向优先级与留言新鲜度，为评论区高意向客户自动生成回复、发布并回读核验。</p></div>${badge(w.enabled?'自动发布已开启':'自动发布已暂停')}</div><form id="workflow-form"><label class="check-line"><input type="checkbox" name="enabled" ${w.enabled?'checked':''}>启用自动生成与发布</label><div class="form-grid"><label>默认跟进账号<select name="accountId"><option value="">请选择跟进账号</option>${(state.accounts||[]).map(a=>`<option value="${esc(a.id)}" ${w.accountId===a.id?'selected':''}>${esc(a.name)}</option>`).join('')}</select><small class="field-hint">已有负责人的客户优先使用原负责人</small></label><label>每日自动草稿上限<input name="dailyDraftLimit" type="number" min="0" max="200" value="${w.dailyDraftLimit??30}"><small class="field-hint">0 表示不限，失败调用也计入</small></label></div><label>所选账号可公开使用的真实经历（最多 300 字）<small class="field-hint">事实与感受分句写，用分号隔开；AI 只会换口语说法和挑重点，绝不会新增学校、证书、时长或价格</small><textarea name="commentExperience" maxlength="300" rows="4" placeholder="例：我系统学过日语；之前挑花眼了，后来跟了一位早稻田毕业的老师；老师专门带零基础，挺有耐心；入门阶段带得特别细，节奏带得挺稳；我刚开始也乱学，后来跟老师把发音顺了一遍，基础打牢后轻松多了；没踩什么坑，目前学得还挺顺">${esc(w.commentExperience||'')}</textarea></label><div class="form-actions"><button class="primary">保存策略</button><button type="button" data-workflow-run>立即处理 / 刷新进度</button><button type="button" data-page="executor">查看评论发布队列 →</button></div></form>${(w.jobs||[]).length?`<div class="subsection-heading"><h3>最近自动派单记录（${w.jobs.length}）</h3></div>`+(w.jobs||[]).slice(-10).reverse().map(j=>`<div class="action-line"><div><b>${esc(state.leads?.find(l=>l.id===j.leadId)?.name||j.userId)}</b> ${badge(j.status)}<p>${esc(j.error||'按计划处理中')}</p></div>${j.status==='失败'?`<button data-workflow-retry="${esc(j.id)}">重试</button>`:''}</div>`).join(''):''}</section>`;
}

function schedulesPanel(){
 return `<section class="panel"><div class="panel-head"><div><h2>定时采集</h2><p class="field-hint">复用历史采集参数建立定时策略，每轮都有独立请求及 AI 上限。</p></div></div><form id="schedule-form"><div class="form-grid"><label>复用采集参数<select name="collectionId" required>${(state.collections||[]).length?(state.collections||[]).map(j=>`<option value="${esc(j.id)}">${esc(j.keyword)} · ${j.maxRequests} 请求 / ${j.maxAI} AI</option>`).join(''):'<option value="">暂无可选采集批次</option>'}</select></label><label>间隔（分钟，至少 30）<input name="intervalMinutes" type="number" min="30" max="10080" value="1440"></label></div><label class="check-line"><input name="incremental" type="checkbox" checked>跳过近期扫描过的笔记（6 小时后复查）</label><label class="check-line"><input type="checkbox" name="enabled">启用定时任务（到期后自动调用接口）</label><div class="form-actions"><button class="primary">保存定时策略</button></div></form>${(state.schedules||[]).length?(state.schedules||[]).map(s=>`<div class="action-line"><div><b>${esc(s.plan.keyword)}</b> ${badge(s.enabled?'已启用':'已暂停')}<p>下次运行：${time(s.nextRunAt)} ${s.error?'· '+esc(s.error):''}</p></div><button data-schedule-toggle="${esc(s.id)}">${s.enabled?'暂停':'启用'}</button></div>`).join(''):'<div class="empty-state">暂无定时采集计划。</div>'}<div class="subsection-heading"><h3>可恢复采集</h3></div>${(state.collections||[]).filter(j=>['已中断','部分完成','失败','已停止'].includes(j.status)&&j.requests<j.maxRequests).map(j=>`<div class="action-line"><div><b>${esc(j.keyword)}</b> ${badge(j.status)}</div><button data-collect-resume="${esc(j.id)}">从已保存响应恢复</button></div>`).join('')||'<div class="empty-state">当前没有中断待恢复的采集批次。</div>'}</section>`;
}

function analysisSettingsPanel(){
 const c=state.analysisConfig||{};
 return `<section class="panel"><div class="panel-head"><div><h2>AI 队列与预算</h2><p class="field-hint">今日分类已调用 ${c.usedToday||0} / ${c.dailyLimit===0?'不限':c.dailyLimit??200} 次（失败尝试也计数），北京时间次日零点恢复。</p></div></div><form id="analysis-settings"><div class="form-grid"><label>并发分析任务数<input name="concurrency" type="number" min="1" max="5" value="${c.concurrency||2}"><small class="field-hint">1–5，同时请求的 AI 分类数</small></label><label>每日分类调用上限<input name="dailyLimit" type="number" min="0" max="2000" value="${c.dailyLimit??200}"><small class="field-hint">填 0 表示不限制每日次数</small></label></div><div class="form-actions"><button class="primary">保存队列配置</button></div></form></section>`;
}

function rulesPanel(){
 return `<section class="panel"><div class="panel-head"><div><h2>当前执行规则</h2><p class="field-hint">系统内置的客户筛选、人设生成与安全核验准则。</p></div></div><div class="rules-grid"><div class="rule-card"><b>筛选对象与本地预筛</b><p>仅回复评论区非作者留言；0 评论笔记、纯表情、打卡水词、求免费资料及二手转课在入库时直接本地过滤，不消耗 AI 额度。</p></div><div class="rule-card"><b>意向判断与优先级</b><p>要求潜在学员/家长身份、中高意向、寻找机构/比较课程/费用试听且命中选课信号词；按意向强度与评论发布新鲜度优先派单。</p></div><div class="rule-card"><b>关键词职责分离</b><p>搜索关键词负责定位选课/避雷笔记；意向词负责筛选真实买家留言；禁用词负责拦截我方推销话术。</p></div><div class="rule-card"><b>回复人设（90 字内）</b><p>正在学日语的普通学员口吻，只陈述「真实经历」中已确认的事实，把求问主动权交给对方。问“找到了吗/求推荐”只聊体验并留白；问“怎么开始”才给一句入门建议。</p></div><div class="rule-card"><b>正文红线拦截</b><p>严禁“推给你/推荐给你/需要的话”、微信号、私聊、二维码、主页引流及未确认的学校/考级/时长/价格事实；同账号近期近似重复自动拦截重写。</p></div><div class="rule-card"><b>自动发布与防重</b><p>发送前强制核对浏览器当前登录的小红书 ID 与任务账号一致，并检查总部协调锁与历史记录，杜绝同一客户重复触达。</p></div><div class="rule-card"><b>回读核验闭环</b><p>提交后立即读取平台评论并交叉比对正文、作者、时间与目标位置；未匹配时隔 15 秒、30 秒再读，三次未确认记为未确认成功，绝不盲目重发。</p></div><div class="rule-card"><b>目标完成口径</b><p>只有平台回读核验成功且可见的回复才计入任务完成数；待核验记录占用本轮名额，候选耗尽时在预算内自动补采。</p></div></div></section>`;
}
function productTable(headers,rows){return '<div class="product-table"><table><thead><tr>'+headers.map(x=>'<th>'+esc(x)+'</th>').join('')+'</tr></thead><tbody>'+rows.join('')+'</tbody></table>'+(rows.length?'':'<div class="empty-state">暂无符合条件的数据</div>')+'</div>';}
function sourceLink(l){const url=originalNoteUrl(l);return /^https:\/\/(www\.)?xiaohongshu\.com\//.test(url)?'<a class="source-link" href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">打开原帖 ↗</a>':'<small class="muted">原帖链接缺失</small>';}
function dataRecordList(kind,rows){
 if(!rows.length)return '<div class="empty-state">没有符合条件的记录，可调整搜索或状态筛选。</div>';
 const person=n=>'<span class="person-mark" aria-hidden="true">'+esc(Array.from(n||'?')[0])+'</span><b>'+esc(n||'未记录用户')+'</b>';
 const chip=s=>'<span class="state-chip '+(['已核验成功','已完成','评论成功','已登录','已配置','可跟进','账号回读与独立接口均匹配'].includes(s)?'state-success':(['待发送','结果未知','执行器报告成功','进行中','待处理','待核验','潜在','系统自动确认中','等待自动发布','AI 自动审核中','AI 已通过 · 待发送'].includes(s)?'state-warning':(['失败','错误','未配置','已拒绝','发送前失败','未确认成功','无效'].includes(s)?'state-danger':'state-neutral')))+'">'+esc(s||'未记录')+'</span>';
 if(kind==='deliveries')return '<div class="delivery-list">'+rows.map(x=>{const l=(state.leads||[]).find(l=>l.id===x.leadId)||{};return '<article class="delivery-record"><div class="record-heading"><div class="person-line">'+person(l.name)+'</div>'+chip(executionResult(x))+'</div><div class="delivery-copy"><div><small>客户原话</small><p class="text-preview">'+esc(l.content||'原评论缺失')+'</p></div><div><small>我方回复</small><p class="text-preview">'+esc(x.content||'正文未记录')+'</p></div></div><div class="record-footer"><div class="record-meta"><span>账号：'+esc(name(x.accountId))+'</span><time>'+time(x.createdAt)+'</time></div><div class="record-actions">'+sourceLink(l)+'<button data-publication-detail="'+esc(x.id)+'">核验详情 →</button></div></div>'+(['结果未知','执行器报告成功'].includes(x.status)?'<div class="verification-note">'+(x.verificationClosedAt?'已自动读取平台评论，仍未匹配到本次回复。为避免重复触达，未再次发送。':'正在自动读取平台评论确认结果，无需手动核验。')+'</div>':'')+'</article>';}).join('')+'</div>';
 const sources=kind==='sources';
 return '<div class="record-table-scroll"><table class="record-table '+(sources?'source-table':'customer-table')+'"><colgroup><col class="col-person"><col class="col-copy"><col class="col-state"><col class="col-action"></colgroup><thead><tr>'+ (sources?['留言者 / 来源','评论原话','判断结果','操作']:['客户 / 负责人','当前需求','跟进阶段','操作']).map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+rows.map(x=>{const l=sources?x:customerSignal(x)||{};return '<tr><td><div class="person-line">'+person(x.name)+'</div><div class="record-subline">'+esc(sources?x.keyword||'未记录关键词':'负责人：'+name(x.ownerAccountId||x.tasks?.at(-1)?.accountId))+'</div><small>'+esc(sources?time(x.createdAt):(x.signals||[]).length+' 条需求信号')+'</small></td><td><p class="text-preview">'+esc(sources?x.content:l.analysis?.need||l.content||'暂无需求原文')+'</p>'+(sources?'<span class="source-kind">'+esc(x.sourceType==='comment'?'评论区留言':'其他来源')+'</span>':'')+'</td><td>'+chip(sources?x.analysis?.value||'未分析':x.stage)+'<p class="record-reason text-preview">'+esc(sources?x.analysis?.reason||'等待分析':customerAnalysisLabel(l.analysis))+'</p></td><td><div class="record-row-actions">'+(sources?'<button data-detail="'+esc(x.id)+'">查看原文 →</button>':'<button data-customer="'+esc(x.userId)+'">客户档案 →</button>')+sourceLink(l)+'</div></td></tr>';}).join('')+'</tbody></table></div>';
}
function collectionRegister(){const batches=state.collections||[];return '<section class="collection-register"><div class="register-heading"><h2>脚本采集批次 <span class="record-count">'+batches.length+'</span></h2></div><div class="batch-list">'+(batches.length?batches.slice().reverse().map(j=>'<div class="batch-row"><div class="batch-identity"><button data-collection-detail="'+esc(j.id)+'">'+esc(j.keyword)+'</button><small>'+time(j.createdAt)+'</small></div><span class="state-chip state-neutral">'+esc(j.status)+'</span><dl><div><dt>请求</dt><dd>'+(j.requests??0)+'</dd></div><div><dt>新增</dt><dd>'+(j.added??0)+'</dd></div><div><dt>重复</dt><dd>'+(j.duplicates??0)+'</dd></div></dl><button data-collection-detail="'+esc(j.id)+'">'+(j.error||j.lastAIError?'查看错误':'批次明细')+' →</button></div>').join(''):'<div class="empty-state">暂无历史采集批次，完成一次采集后会显示在这里。</div>')+'</div></section>';}
let productSearch='',productStatus='',productLimit=50;
function productDataPage(kind){
 const sources=kind==='sources',records=kind==='deliveries';
 const all=sources?(state.leads||[]):records?(state.executions||[]):(state.customers||[]);
 const text=x=>sources?x.content:records?x.content:(x.signals||[]).map(l=>l.content).join(' ');
 const status=x=>sources?(x.analysis?.value||'未分析'):records?executionResult(x):x.stage;
 const rows=all.filter(x=>(!records||(!dashboardExecutionId||x.id===dashboardExecutionId)&&(!executionScope||(state.campaigns||[]).find(c=>c.id===executionScope)?.executionIds?.includes(x.id)))&&(sources||records||!campaignScope||(x.signals||[]).some(l=>l.collectionId===campaignScope||l.collectionIds?.includes(campaignScope)))&&(!productSearch||[x.name,x.keyword,records?(state.leads||[]).find(l=>l.id===x.leadId)?.name:'',text(x)].join(' ').toLowerCase().includes(productSearch.toLowerCase()))&&(!productStatus||status(x)===productStatus));
 const heading=sources?'采集数据':records?'发布记录':'客户工作台';
 const descriptions=sources?'保留评论原话、所属笔记和采集来源。分析结论与原文分开查看。':records?'每次提交单独记录。平台核验成功、仍在核验和未确认成功分别展示。':'先看客户需求和跟进阶段，再展开原话、回复与判断依据。';
 return title(heading,descriptions)+(records&&(executionScope||dashboardExecutionId)?'<div class="scope-banner"><span>当前仅显示选定任务或记录</span><button data-page="deliveries">查看全部发布</button></div>':'')+(!sources&&!records&&campaignScope?'<div class="scope-banner"><span>当前仅显示本轮任务客户</span><button data-clear-customer-scope>查看全部客户</button></div>':'')+'<div class="product-toolbar"><form id="product-filter"><input name="query" aria-label="搜索原文或用户" placeholder="搜索用户、关键词或原文…" value="'+esc(productSearch)+'"><select name="status" aria-label="筛选状态"><option value="">全部状态</option>'+[...new Set(all.map(status))].map(s=>'<option '+(s===productStatus?'selected':'')+'>'+esc(s)+'</option>').join('')+'</select><button>筛选</button>'+(productSearch||productStatus?'<button type="button" data-reset-product-filter>重置</button>':'')+'</form><div class="toolbar-meta">'+(!sources&&!records?'<button class="primary" data-analyze-customers title="每次最多处理 30 条未分析原文">AI 分析未判断客户</button>':'')+'<span class="record-total">共 <b>'+rows.length+'</b> 条记录</span></div></div>'+dataRecordList(kind,rows.slice(0,productLimit))+(rows.length>productLimit?'<button class="load-more" data-product-more>继续显示 50 条</button>':'')+(sources?collectionRegister():'');
}
function productHome(){const xs=state.executions||[],jobs=state.campaigns||[],pending=(state.followups||[]).filter(x=>x.status==='待处理'),unresolved=xs.filter(x=>['结果未知','执行器报告成功'].includes(x.status));return title('工作台','优先处理客户回复与待确认发布。以下为当前工作空间累计数据。')+'<div class="product-summary">'+[['待跟进',pending.length,'客户新回复与到期提醒','feedback'],['结果待确认',unresolved.length,'正在自动回读核验的评论','deliveries'],['当前账号读取匹配',xs.filter(x=>x.status==='已核验成功'&&x.lastCommentVisible!==false).length,'平台已确认可见的回复','deliveries'],['采集原文',(state.leads||[]).length,'已保存的评论区原始信号','sources']].map(([label,n,hint,p])=>'<button data-page="'+p+'"><small>'+label+'</small><strong>'+n+'</strong><span>'+hint+' →</span></button>').join('')+'</div><div class="product-home"><section class="panel"><div class="panel-head"><h2>最近任务</h2><button data-page="collect">全部任务 →</button></div>'+productTable(['任务 / 目标','处理状态','已核验 / 目标','操作'],jobs.slice().sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||''))).slice(0,8).map(j=>'<tr><td><b>'+esc(j.keyword)+'</b><small>'+esc(j.goal)+'</small></td><td><span class="state-chip '+(j.status==='目标已完成'?'state-success':j.paused?'state-warning':'state-neutral')+'">'+esc(j.status)+'</span></td><td><strong>'+j.verified+'</strong> / '+(j.targetCount||'未设')+'</td><td><div class="record-row-actions"><button data-campaign-review="'+esc(j.id)+'">本轮评论</button><button data-campaign-customers="'+esc(j.id)+'">本轮客户</button></div></td></tr>'))+'</section><aside class="panel product-inbox"><div class="panel-head"><h2>需要关注</h2></div><div class="triage-list"><div class="triage-item"><div><b>'+pending.length+' 项客户跟进待办</b><small>收到客户追问或到达预约提醒时间</small></div><button data-page="feedback">查看回复 →</button></div><div class="triage-item"><div><b>'+unresolved.length+' 条发布结果仍未确认</b><small>后台自动回读核验中，不会重复重发</small></div><button data-page="deliveries">核验证据 →</button></div><div class="triage-item"><div><b>开始新一轮找客</b><small>输入目标客户描述，自动筛选并准备回复</small></div><button class="primary" data-page="collect">创建任务</button></div></div></aside></div>';}
document.addEventListener('submit',e=>{if(e.target.id!=='product-filter')return;e.preventDefault();const f=new FormData(e.target);productSearch=String(f.get('query')||'');productStatus=String(f.get('status')||'');productLimit=50;render();});
document.addEventListener('change',e=>{if(e.target.closest('#product-filter')&&e.target.name==='status'){productStatus=e.target.value;productLimit=50;render();}if(e.target.closest('#feedback-filter')&&e.target.name==='account'){feedbackAccount=e.target.value;render();}});
document.addEventListener('click',e=>{
 if(e.target.closest('[data-product-more]')){productLimit+=50;render();}
 if(e.target.closest('[data-reset-product-filter]')){productSearch='';productStatus='';productLimit=50;render();}
});

function publicationDetail(id){
 const x=(state.executions||[]).find(x=>x.id===id);if(!x)return;
 const l=(state.leads||[]).find(l=>l.id===x.leadId)||{};
 $('#detail').innerHTML='<div class="drawer-head"><div><h2>发布核验证据</h2><small>记录 ID：'+esc(x.id)+'</small></div><button class="close" data-close>关闭</button></div><div class="detail-badges">'+badge(executionResult(x))+'</div><section class="panel"><h3>目标客户原话</h3><pre>'+esc(l.content||'原文未记录')+'</pre>'+sourceLink(l)+'</section><section class="panel"><h3>我方回复正文</h3><pre>'+esc(x.content)+'</pre></section><section class="panel"><h3>核验明细</h3><dl class="evidence-list">'+[['发言账号',name(x.accountId)],['目标评论 ID',x.commentId],['平台评论 ID',x.verifiedCommentId],['提交时间',x.finishedAt||x.createdAt?time(x.finishedAt||x.createdAt):'未记录'],['自动核验次数',x.autoVerifyAttempts??0],['下次核验',x.nextVerificationAt?time(x.nextVerificationAt):'无'],['核验结束时间',x.verificationClosedAt?time(x.verificationClosedAt):'未结束'],['独立接口读取时间',x.independentReadAt?time(x.independentReadAt):'未读取'],['独立接口结果',x.independentReadError||(x.independentVisible===true?'匹配':x.independentVisible===false?'未匹配':'尚未确认')],['未确认原因',x.verificationReason||x.verificationError||'无'],['发送错误',x.error||'无']].map(([k,v])=>'<div><dt>'+esc(k)+'</dt><dd>'+esc(v??'未记录')+'</dd></div>').join('')+'</dl></section>';
 if(!$('#detail').open)$('#detail').showModal();
}

function policyWorkspace(){
 const tabs=[['rules','执行规则'],['publish','发布与账号经历'],['budget','分析预算'],['monitor','核验与巡检'],['schedule','定时任务']];
 return title('规则与自动化','集中维护筛选与回复规则、账号真实经历、AI 预算和后台巡检策略。')+'<div class="settings-layout"><nav class="settings-nav" aria-label="自动化设置">'+tabs.map(([id,label])=>'<button data-settings-tab="'+id+'" class="'+(settingsTab===id?'active':'')+'">'+label+'</button>').join('')+'</nav><div class="settings-main">'+({rules:rulesPanel,publish:workflowPanel,budget:analysisSettingsPanel,monitor:automationPanel,schedule:schedulesPanel}[settingsTab])()+'</div></div>';
}

function accountWorkspace(){
 const check=state.executor?.lastCheck;
 const loginState=check?(check.loggedIn?'最近检查已登录':check.connected?'服务已连接 · 尚未登录':'服务连接失败'):'尚未检查';
 return title('账号与登录','发布前强制按平台用户 ID 核对账号，首次扫码登录后自动绑定。')+'<div class="admin-layout"><section class="panel"><div class="panel-head"><h2>已登记运营账号</h2><span class="muted">共 '+(state.accounts||[]).length+' 个账号</span></div>'+productTable(['账号名称','运营人','平台用户 ID','状态'],(state.accounts||[]).map(a=>'<tr><td><b>'+esc(a.name)+'</b></td><td>'+esc(a.operator)+'</td><td><code>'+esc(a.platformId)+'</code></td><td>'+badge(a.status)+'</td></tr>'))+'<details><summary>＋ 手动登记新账号</summary><form id="account-form"><div class="form-grid"><label>运营人姓名<input name="operator" required placeholder="如：雨泽"></label><label>小红书平台 ID<input name="platformId" required placeholder="个人主页用户 ID"></label><label>账号显示名称<input name="name" placeholder="如：雨泽的日语日常"></label></div><div class="form-actions"><button class="primary">登记账号</button></div></form></details></section><aside class="panel admin-aside"><div class="panel-head"><h2>小红书执行器登录</h2>'+badge(loginState)+'</div><p class="field-hint">本机浏览器执行服务负责扫码登录、发送评论与回读核验。</p><div class="form-actions"><button data-exec-action="status" class="primary">检查登录状态</button><button data-exec-action="qrcode">获取登录二维码</button></div><div id="login-qr" role="status"></div>'+(check?.error?'<div class="record-error">'+esc(check.error)+'</div>':'')+'<small class="field-hint">最近检查：'+(check?.at?time(check.at):'未记录')+'</small></aside></div>';
}

function runtimeWorkspace(){
 const h=state.health||{},q=h.queues||{};
 return title('运行与诊断','查看后台处理队列、总部同步状态与本机自动备份。')+'<div class="page-actions"><button data-feedback-refresh class="primary">刷新运行状态</button><button data-page="reports">查看操作日志 →</button><button data-page="sync">总部同步设置 →</button></div><div class="admin-layout"><section class="panel"><h2>后台处理队列</h2>'+productTable(['队列名称','当前数量'],[['正在采集任务',q.collections??0],['待处理跟进',q.followups??0],...Object.entries(q.analysis||{}).map(([k,v])=>['AI 分析 · '+k,v])].map(([k,v])=>'<tr><td>'+esc(k)+'</td><td><strong>'+esc(v??0)+'</strong></td></tr>'))+'<div class="subsection-heading"><h3>本机数据库备份</h3></div>'+productTable(['备份文件名','文件大小'],(h.backups||[]).map(b=>'<tr><td><code>'+esc(b.name)+'</code></td><td>'+Math.round(b.bytes/1024)+' KB</td></tr>'))+'</section><aside class="panel admin-aside"><div class="panel-head"><h2>本机服务信息</h2>'+badge('运行中')+'</div><dl class="evidence-list"><div><dt>启动时间</dt><dd>'+(h.startedAt?time(h.startedAt):'未记录')+'</dd></div><div><dt>已运行</dt><dd>'+Math.floor((h.uptimeSeconds||0)/60)+' 分钟</dd></div><div><dt>总部同步</dt><dd>'+badge(state.reporting?.status||'尚未上报')+'</dd></div></dl>'+(state.reporting?.error?'<div class="record-error">'+esc(state.reporting.error)+'</div>':'')+'<div class="subsection-heading"><h3>统计边界说明</h3></div><p class="field-hint">仅追踪本工作台执行的评论和明确关联回复；不读取私信收件箱或账号历史其它评论。</p></aside></div>';
}

function serviceWorkspace(){
 const ai=(state.calls||[]).filter(c=>c.model===state.settings?.model).sort((a,b)=>String(b.at||'').localeCompare(String(a.at||'')))[0],tk=state.tikhub?.lastCall,ex=state.executor?.lastCheck;
 const rows=[
  ['分析与生成 (AI)',state.settings?.model||'未设置',state.settings?.hasKey,ai],
  ['TikHub 数据接口','小红书笔记与评论读取',state.tikhub?.hasKey,tk],
  ['本机小红书执行器','评论发布与回读核验',true,ex?{success:ex.connected,at:ex.at}:null]
 ];
 return title('接口与服务','接口凭证由管理员预置维护；本页只读展示配置状态与最近一次调用结果。')+'<div class="page-actions"><button data-connection-refresh class="primary">刷新状态</button><button data-page="accounts">管理账号登录 →</button><button data-page="health">查看运行诊断 →</button></div><section class="panel">'+productTable(['服务名称','用途 / 当前模型','密钥配置','最近调用结果','最近记录时间'],rows.map(([n,v,configured,last])=>'<tr><td><b>'+n+'</b></td><td><code>'+esc(v)+'</code></td><td>'+badge(configured?'已配置':'未配置')+'</td><td>'+badge(!last?'尚无记录':last.success?'最近成功':'最近失败')+'</td><td>'+(last?.at?time(last.at):'—')+'</td></tr>'))+'<p class="field-hint">说明：超过 30 分钟的调用记录仅代表历史结果，不代表此刻实时在线；刷新本页不会发起付费请求。</p></section>';
}

function executionWorkspace(){
 const pending=(state.executions||[]).filter(x=>x.status==='待发送');
 return title('发布队列','自动任务由后台按配额自动发送并回读；手动准备的评论在此核对账号后发送。')+'<div class="page-actions"><button data-page="deliveries">查看历史发布记录 →</button><button data-page="accounts">检查账号登录 →</button><button data-page="tasks">查看跟进任务记录 →</button></div><section class="panel"><div class="panel-head"><h2>待发送队列 <span class="record-count">'+pending.length+'</span></h2></div>'+productTable(['目标客户 / 回复正文','发言账号','当前状态','操作'],pending.map(x=>'<tr><td><b>'+esc(state.leads?.find(l=>l.id===x.leadId)?.name||'目标未记录')+'</b><p class="text-preview">'+esc(x.content)+'</p></td><td>'+esc(name(x.accountId))+'</td><td>'+badge(executionResult(x))+'</td><td>'+(x.autoPublish?'<small class="muted">由系统自动发送与核验</small>':'<form class="execution-send-form" data-id="'+esc(x.id)+'"><label class="check-line"><input type="checkbox" name="confirmed" required>确认已登录 '+esc(name(x.accountId))+'</label><div class="form-actions"><button class="primary">立即发送</button><button type="button" data-exec-cancel="'+esc(x.id)+'">取消</button></div></form>')+'</td></tr>'))+'<details><summary>＋ 手动准备单条回复</summary><form id="execution-prepare-form"><div class="form-grid"><label>关联跟进任务<select name="taskId" id="execution-task" required><option value="">选择任务</option>'+(state.tasks||[]).filter(t=>t.status!=='已完成').map(t=>'<option value="'+esc(t.id)+'">'+esc(state.leads?.find(l=>l.id===t.leadId)?.name||t.id)+'</option>').join('')+'</select></label><label>笔记 ID (feedId)<input name="feedId" required></label><label>目标评论 ID (commentId)<input name="commentId" required></label></div><input name="kind" type="hidden" value="reply"><label>笔记访问凭证 (xsec_token)<input name="xsecToken" required></label><label>回复正文<textarea name="content" rows="3" required maxlength="1000" placeholder="输入准备发送的评论正文…"></textarea></label><div class="form-actions"><button class="primary">保存待发回复</button></div></form></details></section>';
}

function collectionDetail(id){
 const job=(state.collections||[]).find(j=>j.id===id);if(!job)return;
 const rows=(state.leads||[]).filter(l=>l.collectionId===id||l.collectionIds?.includes(id));
 $('#detail').innerHTML='<div class="drawer-head"><div><h2>批次：'+esc(job.keyword)+'</h2><small>'+time(job.createdAt)+'</small></div><button class="close" data-close>关闭</button></div><div class="detail-badges">'+badge(job.status)+'</div><section class="panel"><p>'+esc(job.goal||'未记录任务目标')+'</p><dl class="evidence-list">'+[['请求次数',job.requests],['读取笔记',job.notes],['新增原文',job.added],['重复命中',job.duplicates],['本地跳过',job.skipped],['完成分析',job.analyzed],['分析失败',job.aiErrors],['待分析',job.pending],['错误信息',job.error||job.lastAIError||'无错误记录']].map(([k,v])=>'<div><dt>'+k+'</dt><dd>'+esc(v??'未记录')+'</dd></div>').join('')+'</dl></section><section class="panel"><h3>本批次关联原文（'+rows.length+'）</h3>'+productTable(['留言者 / 原文','判断 / 来源'],rows.map(l=>'<tr><td><b>'+esc(l.name)+'</b><p>'+esc(l.content)+'</p></td><td>'+badge(l.analysis?.value||'未分析')+'<small>'+esc(l.analysis?.reason||'尚无判断依据')+'</small>'+sourceLink(l)+'</td></tr>'))+'</section>';
 if(!$('#detail').open)$('#detail').showModal();
}

function activityWorkspace(){
 return title('操作日志','业务动作与 AI 模型调用分开记录，保留状态和耗时。')+'<div class="page-actions"><button data-page="health">← 返回运行状态</button><button data-page="sync">总部同步设置 →</button></div><section class="panel"><h2>业务动作记录</h2><div class="product-table">'+eventsTable(state.events||[])+'</div></section><section class="panel"><h2>模型调用记录</h2>'+productTable(['调用时间','场景用途','模型名称','调用结果','耗时'],(state.calls||[]).slice().reverse().map(c=>'<tr><td>'+time(c.at)+'</td><td><code>'+esc(c.scene)+'</code></td><td><code>'+esc(c.model)+'</code></td><td>'+badge(c.success?'成功':c.error||'失败')+'</td><td>'+esc(c.ms??'—')+' ms</td></tr>'))+'</section>';
}

function followupWorkspace(){
 return title('跟进记录','按客户查看已分配的跟进任务，并回填线下咨询或成交结果。')+'<div class="page-actions"><button data-page="executor">← 返回发布队列</button></div><section class="panel">'+productTable(['客户 / 原始需求','负责账号','任务状态','登记业务结果'],(state.tasks||[]).map(t=>{const l=(state.leads||[]).find(l=>l.id===t.leadId)||{};return '<tr><td><button data-detail="'+esc(l.id)+'">'+esc(l.name||'原文已缺失')+' →</button><p class="text-preview">'+esc(l.content)+'</p></td><td>'+esc(name(t.accountId))+'</td><td>'+badge(t.status)+'</td><td>'+(t.status==='已完成'?badge('已完成'):'<form class="event-form" data-task="'+esc(t.id)+'"><div class="form-grid"><label>业务进展<select name="action">'+['收到回复','有效咨询','预约试听','已成交','已拒绝'].map(a=>'<option>'+a+'</option>').join('')+'</select></label><label>关联触达<select name="relatedEventId"><option value="">可选关联</option>'+(state.events||[]).filter(e=>e.taskId===t.id&&['评论成功','私信成功'].includes(e.action)).map(e=>'<option value="'+esc(e.id)+'">'+esc(e.action)+' · '+time(e.at)+'</option>').join('')+'</select></label></div><label>沟通备注 / 证据<input name="note" required placeholder="填写客户微信号、试听时间或拒绝原因"></label><div class="form-actions"><button class="primary">保存记录</button></div></form>')+'</td></tr>';}))+'</section>';
}

function conversationWorkspace(){
 const pending=(state.followups||[]).filter(x=>x.status==='待处理'),rows=(state.feedback||[]).filter(x=>(!feedbackAccount||x.accountId===feedbackAccount)&&(!feedbackQuery||[x.content,x.targetName,...(x.replies||[]).map(r=>r.content)].join(' ').includes(feedbackQuery)));
 return title('互动收件箱','集中处理客户追问与到期跟进，查看我方评论与客户回复上下文。')+'<div class="inbox-layout"><aside class="inbox-tasks"><div class="register-heading"><h2>待跟进 <span class="record-count">'+pending.length+'</span></h2></div>'+pending.map(t=>'<article class="followup-card">'+badge('待处理')+'<h3>'+esc(t.reason||'客户跟进')+'</h3><p class="text-preview">'+esc(t.content||'跟进已到期')+'</p><small class="muted">账号：'+esc(name(t.accountId))+'</small><div class="form-actions"><button data-customer="'+esc(t.userId)+'">打开客户档案 →</button></div><details><summary>标记已处理</summary><form class="feedback-done" data-id="'+esc(t.id)+'"><input name="note" aria-label="跟进结果" placeholder="填写处理结果"><div class="form-actions"><button class="primary">完成待办</button></div></form></details></article>').join('')+(pending.length?'':empty('当前没有待办跟进事项'))+'</aside><section class="inbox-stream"><div class="product-toolbar"><form id="feedback-filter"><input name="query" aria-label="搜索互动" placeholder="搜索客户昵称或对话内容…" value="'+esc(feedbackQuery)+'"><select name="account" aria-label="发言账号"><option value="">全部账号</option>'+(state.accounts||[]).map(a=>'<option value="'+esc(a.id)+'" '+(feedbackAccount===a.id?'selected':'')+'>'+esc(a.name)+'</option>').join('')+'</select><input type="hidden" name="status" value=""><button>筛选</button></form><div class="record-actions"><span class="record-total">共 <b>'+rows.length+'</b> 组对话</span><button data-feedback-refresh>刷新</button><button class="primary" data-run-monitor>读取平台回复</button></div></div><div class="conversation-list">'+rows.map(x=>{const replies=x.replies||[],last=replies.at(-1);return '<details class="conversation-item" data-keep="conversation:'+esc(x.id)+'"><summary><span class="person-mark" aria-hidden="true">'+esc(Array.from(x.targetName||'?')[0])+'</span><span class="conversation-preview"><b>'+esc(x.targetName||'目标客户')+'</b><span class="text-preview">'+esc(last?.content||x.content||'暂无正文')+'</span></span><span class="state-chip '+(replies.length?'state-success':'state-neutral')+'">'+(replies.length?replies.length+' 条新回复':'暂无新回复')+'</span></summary><div class="conversation-body"><div class="record-meta"><span>发言账号：'+esc(x.accountName)+'</span><span>'+esc(x.status)+'</span></div><div class="message-out"><small>我方评论</small><p>'+esc(x.content)+'</p></div>'+replies.map(r=>'<div class="message-in"><b>'+esc(r.name)+'</b><p>'+esc(r.content)+'</p><small>'+time(r.at)+'</small></div>').join('')+(!replies.length?'<p class="muted">截至最近一次读取，暂未发现直接关联回复。</p>':'')+'<div class="record-footer"><small>最近读取：'+(x.lastReadAt?time(x.lastReadAt):'尚未读取')+'</small><div class="record-actions">'+sourceLink(x)+(x.status==='已核验成功'?'<button data-feedback-read="'+esc(x.id)+'">单独读取此条回复</button>':'')+'</div></div></div></details>';}).join('')+(rows.length?'':empty('没有匹配的互动对话记录'))+'</div></section></div>';
}

function labelWorkspaceForms(){
 for(const form of document.querySelectorAll('#content form')){
  for(const field of form.querySelectorAll('input,select,textarea')){
   if(field.type==='hidden'||field.closest('label'))continue;
   const label=field.previousElementSibling;
   if(label?.tagName==='LABEL'){field.id||=(form.id||'form')+'-'+field.name;label.htmlFor=field.id;}
  }
 }
}

function watchCustomerAnalysis(){
 clearTimeout(analysisPoll);
 if(page!=='customers'&&!$('#detail').open)return;
 if(!(state.analysisJobs||[]).some(j=>['排队中','分析中','等待重试'].includes(j.status)))return;
 analysisPoll=setTimeout(async()=>{
  try{
   const d=$('#detail');
   if(document.hidden||(page!=='customers'&&!d.open))return;
   await refresh();
   if(d.open&&d.querySelector('[data-analyze-customers]'))customerDetail(d.dataset.customerId);
   watchCustomerAnalysis();
  }catch(e){toast(e.message);}
 },4500);
}

// Unified event delegation
document.addEventListener('change',e=>{
 if(e.target.id==='execution-task'){
  const t=(state.tasks||[]).find(t=>t.id===e.target.value),l=(state.leads||[]).find(l=>l.id===t?.leadId),f=$('#execution-prepare-form');
  if(f)for(const [k,v] of Object.entries({feedId:l?.feedId||'',xsecToken:l?.xsecToken||'',commentId:l?.commentId||'',content:l?.comment||''}))if(f.elements[k])f.elements[k].value=v;
 }
 const form=e.target.closest('form');if(form)form.dataset.dirty='true';
});

document.addEventListener('input',e=>{
 if(e.target.id==='campaign-goal-text')goalText=e.target.value;
 const form=e.target.closest('form');if(form)form.dataset.dirty='true';
});

document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&document.body.classList.contains('nav-open')){
  document.body.classList.remove('nav-open');
  $('#nav-toggle').setAttribute('aria-expanded','false');
  $('#nav-toggle').focus();
 }
});

document.addEventListener('click',async e=>{
 if(e.target.closest('#nav-toggle')){
  const open=document.body.classList.toggle('nav-open');
  $('#nav-toggle').setAttribute('aria-expanded',String(open));
  if(open)$('#nav button.active')?.focus();
  return;
 }
 if(e.target.closest('#nav-dismiss')){
  document.body.classList.remove('nav-open');
  $('#nav-toggle').setAttribute('aria-expanded','false');
  $('#nav-toggle').focus();
  return;
 }
 const b=e.target.closest('button');if(!b)return;
 if(b.hasAttribute('data-close')){$('#detail').close();return;}
 if(b.dataset.page){
  productSearch='';productStatus='';productLimit=50;dashboardScope='';dashboardExecutionId='';campaignScope='';executionScope='';
  page=b.dataset.page;window.scrollTo(0,0);render();return;
 }
 if(b.dataset.settingsTab){settingsTab=b.dataset.settingsTab;render();return;}
 if(b.dataset.detail){detail(b.dataset.detail);return;}
 if(b.dataset.customer){customerDetail(b.dataset.customer);return;}
 if(b.dataset.customerEdit){editCustomerDetails(b.dataset.customerEdit);return;}
 if(b.dataset.publicationDetail){publicationDetail(b.dataset.publicationDetail);return;}
 if(b.dataset.collectionDetail){collectionDetail(b.dataset.collectionDetail);return;}
 if(b.dataset.openExecution){
  if($('#detail').open)$('#detail').close();
  page='executor';render();
  const sel=$('#execution-task');
  if(sel){sel.value=b.dataset.openExecution;sel.dispatchEvent(new Event('change',{bubbles:true}));}
  return;
 }
 if(b.dataset.campaignReview){
  productSearch='';productStatus='';productLimit=50;dashboardScope='';dashboardExecutionId='';
  executionScope=b.dataset.campaignReview;page='executor';window.scrollTo(0,0);render();return;
 }
 if(b.dataset.campaignCustomers){
  productSearch='';productStatus='';productLimit=50;dashboardScope='';dashboardExecutionId='';
  campaignScope=b.dataset.campaignCustomers;page='customers';window.scrollTo(0,0);render();return;
 }
 if(b.hasAttribute('data-clear-customer-scope')){campaignScope='';render();return;}
 if(b.hasAttribute('data-clear-execution-scope')){executionScope='';render();return;}

 try{
  if(b.dataset.ai){
   b.disabled=true;b.textContent='AI 处理中…';
   await api('ai',{scene:b.dataset.ai,leadId:b.dataset.id});
   await refresh();detail(b.dataset.id);toast('AI 处理完成');return;
  }
  if(b.dataset.execAction){
   b.disabled=true;const orig=b.textContent;b.textContent='正在处理…';
   const area=$('#login-qr');
   if(area)area.textContent=b.dataset.execAction==='qrcode'?'正在打开小红书并获取二维码，请稍候…':'正在检查连接与登录状态…';
   try{
    const d=await api('executor/'+b.dataset.execAction,{});
    if(b.dataset.execAction==='qrcode'){
     const img=d?.img||d?.image,areaNow=$('#login-qr');if(!areaNow)return;
     areaNow.replaceChildren();
     if(typeof img==='string'&&/^data:image\/(png|jpeg|webp);base64,/.test(img)){
      const el=document.createElement('img');el.src=img;el.style.maxWidth='200px';el.style.borderRadius='8px';
      areaNow.append(el);
      const tip=document.createElement('p');tip.className='field-hint';tip.textContent='请用小红书 App 扫码，完成后点击「检查登录状态」。';
      areaNow.append(tip);
     }else areaNow.textContent=d?.is_logged_in?'已处于登录状态，请点击「检查登录状态」刷新':'未返回二维码，请检查执行器服务';
    }else await refresh();
   }finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.dataset.execCancel){b.disabled=true;await api('executor/cancel',{id:b.dataset.execCancel});await refresh();return;}
  if(b.hasAttribute('data-run-monitor')){
   b.disabled=true;const orig=b.textContent;b.textContent='正在读取平台结果…';
   try{const r=await api('automation/run',{});await refresh();toast(r.skipped?(r.reason||'巡检已暂停或正在运行'):'检查 '+r.checked+' 条，新回复 '+r.replies+' 条');}
   finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.hasAttribute('data-workflow-run')||b.dataset.workflowRetry){
   b.disabled=true;await api(b.dataset.workflowRetry?'workflow/retry':'workflow/run',b.dataset.workflowRetry?{id:b.dataset.workflowRetry}:{});await refresh();return;
  }
  if(b.dataset.scheduleToggle||b.dataset.collectResume){
   b.disabled=true;
   if(b.dataset.collectResume)await api('collect-resume',{id:b.dataset.collectResume});
   else{const s=(state.schedules||[]).find(s=>s.id===b.dataset.scheduleToggle);await api('schedules/save',{...s,enabled:!s.enabled});}
   await refresh();return;
  }
  if(b.hasAttribute('data-feedback-refresh')||b.dataset.feedbackRead||b.hasAttribute('data-connection-refresh')){
   b.disabled=true;
   if(b.dataset.feedbackRead)await api('executor/replies',{id:b.dataset.feedbackRead});
   await refresh();return;
  }
  if(b.hasAttribute('data-report-now')){
   b.disabled=true;const r=await api('reporting/send',{});await refresh();toast(r.ok?'上报已完成':r.error);return;
  }
  if(b.dataset.customerNext){
   b.disabled=true;await api('customers/remind',{userId:b.dataset.customerNext,days:Number(b.dataset.days)});await refresh();customerDetail(b.dataset.customerNext);return;
  }
  if(b.hasAttribute('data-campaign-once')&&campaignPreview){
   b.disabled=true;await api('campaigns/start',{plan:campaignPreview,targetCount:Number($('#campaign-target').value)});campaignPreview=null;await refresh();toast('已启动查找任务');return;
  }
  if(b.hasAttribute('data-campaign-start')&&campaignPreview){
   b.disabled=true;await api('schedules/save',{plan:{...campaignPreview,targetCount:Number($('#campaign-target').value),autoAI:true,incremental:true,refreshHours:6},intervalMinutes:1440,enabled:true});campaignPreview=null;await refresh();toast('已启用每日自动查找');return;
  }
  if(b.hasAttribute('data-analyze-customers')||b.dataset.redraft){
   b.disabled=true;
   if(b.dataset.redraft){await api('executor/redraft',{id:b.dataset.redraft});await refresh();toast('已重新生成草稿');return;}
   const userId=b.dataset.user,r=await api('customers/analyze',userId?{userIds:[userId],force:b.dataset.force==='true'}:{});
   await refresh();if(userId&&$('#detail').open)customerDetail(userId);
   toast(r.queued?'已加入 '+r.queued+' 条原文到分析队列':'暂无新增待分析原文');
   watchCustomerAnalysis();return;
  }
  if(b.dataset.campaignToggle){b.disabled=true;await api('campaigns/toggle',{id:b.dataset.campaignToggle,paused:b.dataset.paused==='true'});await refresh();return;}
  if(b.dataset.campaignResume){b.disabled=true;await api('campaigns/toggle',{id:b.dataset.campaignResume,paused:false});await api('collect-resume',{id:b.dataset.campaignResume});await refresh();return;}
  if(b.hasAttribute('data-analysis-auto')){b.disabled=true;await api('analysis/config',{...state.analysisConfig,autoBacklog:!state.analysisConfig.autoBacklog});await refresh();return;}
  if(b.dataset.reprepare){b.disabled=true;await api('executor/reprepare',{id:b.dataset.reprepare});await refresh();toast('已重新生成，请审核后发送');return;}
 }catch(err){toast(err.message);b.disabled=false;}
});

document.addEventListener('submit',async e=>{
 const f=e.target;
 if(f.id==='product-filter')return;
 if(f.id==='feedback-filter'){
  e.preventDefault();const b=Object.fromEntries(new FormData(f));
  feedbackAccount=b.account||'';feedbackStatus=b.status||'';feedbackQuery=b.query||'';render();return;
 }
 e.preventDefault();
 const b=Object.fromEntries(new FormData(f));
 const btn=f.querySelector('button:not([type="button"])')||f.querySelector('button');
 if(btn)btn.disabled=true;
 try{
  if(f.id==='campaign-goal'){
   if(btn)btn.textContent='正在规划方案…';
   const r=await api('collection-plan',{goal:b.goal});
   campaignPreview=r.plan;$('#campaign-preview').innerHTML=planPreview(r.plan);
   return;
  }
  if(f.id==='account-form')await api('accounts',b);
  else if(f.id==='task-form')await api('tasks',{...b,leadId:f.dataset.id});
  else if(f.id==='review-form')await api('review',{...b,leadId:f.dataset.id});
  else if(f.classList.contains('event-form'))await api('event',{...b,taskId:f.dataset.task,eventId:crypto.randomUUID()});
  else if(f.id==='execution-prepare-form')await api('executor/prepare',b);
  else if(f.classList.contains('execution-send-form')){
   const x=(state.executions||[]).find(x=>x.id===f.dataset.id);
   await api('executor/send',{id:x.id,confirmedAccountId:b.confirmed?x.accountId:null});
  }
  else if(f.id==='reporting-form')await api('reporting/config',{...b,enabled:b.enabled==='on'});
  else if(f.id==='customer-form')await api('customers/save',{...b,userId:f.dataset.user,nextFollowAt:b.nextFollowAt?b.nextFollowAt+':00+08:00':''});
  else if(f.id==='customer-note-form')await api('customers/note',{...b,userId:f.dataset.user});
  else if(f.id==='automation-form')await api('automation/config',{...b,enabled:b.enabled==='on'});
  else if(f.id==='workflow-form')await api('workflow/config',{...b,enabled:b.enabled==='on'});
  else if(f.id==='schedule-form'){
   const plan=(state.collections||[]).find(j=>j.id===b.collectionId);
   await api('schedules/save',{plan:{...plan,incremental:b.incremental==='on',refreshHours:6},intervalMinutes:Number(b.intervalMinutes),enabled:b.enabled==='on'});
  }
  else if(f.id==='analysis-settings')await api('analysis/config',b);
  else if(f.matches('.feedback-done'))await api('feedback/finish',{id:f.dataset.id,note:b.note});
  else return;
  await refresh();
  if(f.id==='review-form')detail(f.dataset.id);
  else if(f.id==='task-form')$('#detail').close();
  else if(f.dataset.user)customerDetail(f.dataset.user);
  else if(f.matches('.feedback-done')&&$('#detail').open&&$('#detail').dataset.customerId)customerDetail($('#detail').dataset.customerId);
  toast('已保存');
 }catch(err){toast(err.message);}
 finally{if(btn){btn.disabled=false;if(f.id==='campaign-goal')btn.textContent='生成查找方案';}}
});

setInterval(async()=>{
 if(!['collect','customers','sources','deliveries','overview','executor','feedback','ai','health'].includes(page)||document.hidden||document.querySelector('dialog[open]')||document.activeElement?.matches('input,textarea,select')||document.querySelector('#content button:disabled')||document.querySelector('form[data-dirty]'))return;
 if(page==='collect'&&campaignPreview)return;
 if(document.querySelector('#content form[data-dirty], #content details[open]:not([data-keep])'))return;
 const active=(state.collections||[]).some(x=>x.status==='运行中')||(state.executions||[]).some(x=>['发送中','待发送','结果未知','执行器报告成功'].includes(x.status)&&!x.verificationClosedAt)||(state.analysisJobs||[]).some(x=>['排队中','分析中'].includes(x.status));
 if(Date.now()-Date.parse(dataUpdatedAt||0)<(active?8000:30000))return;
 try{await refresh();}catch{}
},8000);

refresh().catch(e=>toast(e.message));
