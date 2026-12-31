import {insightData,demandType} from './insights.js';
import {campaignWorkspace} from './campaign-view.js';
import {afterRender,transition,toggleLiteMode} from './motion.js';
let state={},page='overview',query='',filter='',leadView='all';
let hubLogFilter={device:'',level:'',source:'',q:'',rangeMs:86400000},hubFilteredLogs=null,lanScanPeers=null;
function formatPairCode(code){const s=String(code||'').replace(/\D/g,'');return s.length===6?s.slice(0,3)+' - '+s.slice(3):s||'------';}
function formatPairExpiry(pc){
 if(!pc||!pc.active||!pc.code)return '当前未开放接入';
 if(pc.neverExpires||!pc.expiresAt)return '长期有效（可随时刷新或关闭）';
 const leftMs=Date.parse(pc.expiresAt)-Date.now();
 if(leftMs<=0)return '已过期，请点击刷新';
 const hrs=Math.floor(leftMs/3600000),mins=Math.ceil((leftMs%3600000)/60000);
 return hrs>=24?`剩余约 ${Math.round(hrs/24)} 天`:hrs>=1?`剩余约 ${hrs} 小时`:`剩余约 ${Math.max(1,mins)} 分钟`;
}
function lanPairCardHtml({compact=false}={}){
 const hubs=state.lan?.discoveredHubs||[];
 const primary=hubs[0]||null;
 const rep=state.reporting||{};
 const defaultPort=primary?.port||8780;
 const statusText=primary?`局域网地址提示（请向管理员核对）：${primary.hubName||'团队主控台'}（${primary.ip}:${defaultPort}）`:'暂未自动发现主控机（请确认在同一 Wi-Fi / 局域网，或手动输入主控机 IP）';
 return `<section class="panel spot beam-card lan-pair-banner${compact?' is-compact':''}">
  <div class="panel-head">
   <div><h2>接入团队主控机</h2><p>${esc(statusText)}</p></div>
   <div class="form-actions"><button type="button" class="mc-mini-btn is-ghost" data-probe-lan>重新扫描局域网</button></div>
  </div>
  <form id="lan-pair-form" class="lan-pair-form">
   <label>6 位接入配对码<input name="code" required maxlength="10" inputmode="numeric" placeholder="向管理员索取 6 位数字" autocomplete="off"></label>
   <label>本机设备名<input name="deviceName" value="${esc(rep.deviceName||'')}" placeholder="如：小李运营机"></label>
   <label>主控机局域网 IP<input name="hubIp" required value="${esc(primary?.ip||'')}" placeholder="填写管理员确认的地址"></label>
   <label>主控机端口<input name="hubPort" type="number" min="1" max="65535" value="${esc(defaultPort)}" required></label>
   <label>主控机签名指纹（选填）<input name="hubFingerprint" maxlength="95" placeholder="选填：可留空或从管理员处复制签名指纹" autocomplete="off"></label>
   <label class="check-line"><input name="newDevice" type="checkbox">原凭证丢失时，以新设备身份接入</label>
   <div class="lan-pair-submit"><button class="primary">一键接入主控机</button></div>
  </form>
 </section>`;
}
const $=s=>document.querySelector(s);
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function safeHttpUrl(value){
 if(typeof value!=='string')return '';
 try{const u=new URL(value);return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password?u.href:'';}catch{return '';}
}
function qrImageUrl(value){
 if(typeof value!=='string')return '';
 const trimmed=value.trim();
 const match=/^(data:image\/(?:png|jpeg|jpg|webp|gif);base64,)([\s\S]+)$/i.exec(trimmed);
 if(!match)return '';
 const payload=match[2].replace(/\s+/g,'');
 return /^[A-Za-z0-9+/]+={0,2}$/.test(payload)?match[1]+payload:'';
}
function hotPostLink(value){
 const url=safeHttpUrl(value);
 return url?'<a class="source-link" href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">原帖 ↗</a>':'';
}
const labels={
 overview:'一体化总控台',
 collect:'获客任务',
 hotposts:'热帖持续蹲守池',
 seeding:'自营帖双簧控评',
 sources:'采集原文',
 customers:'客户工作台',
 deliveries:'发布记录',
 feedback:'互动收件箱',
 team:'团队与日志中心',
 automation:'规则与自动化',
 accounts:'账号与扫码',
 executor:'待发队列',
 health:'运行与备份',
 ai:'接口状态',
 sync:'总部同步',
 leads:'采集原文',
 tasks:'跟进登记',
 reports:'调用日志'
};

try{
 const savedPage=sessionStorage.getItem('lead-page');
 if(Object.hasOwn(labels,savedPage))page=savedPage;
}catch{}

function selectPage(next){
 page=next;
 try{sessionStorage.setItem('lead-page',page);}catch{}
}

async function api(url,body){
 const r=await fetch('/api/'+url,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const d=await r.json().catch(()=>null);
 if(!r.ok)throw Error(d?.error||`请求失败（HTTP ${r.status}）`);
 if(d===null)throw Error('服务响应不是有效的 JSON');
 return d;
}

let toastTimer=0;
function toast(t){
 const el=$('#toast');if(!el)return;
 el.textContent=t;
 el.style.display='block';
 el.classList.remove('is-hiding');
 void el.offsetWidth;
 el.classList.add('is-showing');
 clearTimeout(toastTimer);
 toastTimer=setTimeout(()=>{
  el.classList.remove('is-showing');
  el.classList.add('is-hiding');
  setTimeout(()=>{if(el.classList.contains('is-hiding')){el.style.display='none';el.classList.remove('is-hiding');}},280);
 },3400);
}

let refreshInFlight=null,dataUpdatedAt='';
function refresh({background=false}={}){
 if(background&&refreshInFlight)return refreshInFlight;
 const request=api('state').then(next=>{
  if(refreshInFlight!==request)return refreshInFlight;
  state=next;
  dataUpdatedAt=new Date().toISOString();
  if(!background||canRenderBackground())render();
  else watchCustomerAnalysis();
 },error=>{
  if(refreshInFlight!==request)return refreshInFlight;
  throw error;
 }).finally(()=>{if(refreshInFlight===request)refreshInFlight=null;});
 refreshInFlight=request;
 return request;
}

function canRenderBackground(){
 return !document.hidden&&!document.querySelector('dialog[open], #content button:disabled, #content form[data-dirty], #content details[open]:not([data-keep])')
  &&!document.activeElement?.matches('input,textarea,select')&&!((page==='collect'||page==='overview')&&campaignPreview);
}

const name=id=>(state.accounts||[]).find(a=>a.id===id)?.name||'未分配';
const today=x=>new Date(x).toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'})===new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
const time=x=>x?new Date(x).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'—';
const objectArray=value=>Array.isArray(value)?value.filter(x=>x&&typeof x==='object'):[];
const visualEmpty=(message,hint='')=>`<div class="empty-state empty-state-visual"><img src="/lead-flow.svg" alt="" loading="lazy"><div><b>${esc(message)}</b>${hint?`<small>${esc(hint)}</small>`:''}</div></div>`;
const empty=t=>visualEmpty(t,'有新信号后，这里会自动出现可处理的记录');

function statusTone(s){
 const v=String(s||'');
 if(/已核验成功|已完成|评论成功|已登录|已配置|可跟进|最近成功|均匹配|已连接|成功|通过|已启用|开启|在线|运行中/.test(v))return 'state-success';
 if(/待发送|结果未知|执行器报告成功|进行中|待处理|待核验|自动确认中|自动审核中|尚未登录|待验证|潜在|部分完成|等待|暂停/.test(v))return 'state-warning';
 if(/失败|错误|未配置|已拒绝|未通过|未确认成功|未匹配|已中断|无效/.test(v))return 'state-danger';
 return 'state-neutral';
}
const badge=s=>`<span class="state-chip ${statusTone(s)}">${esc(s||'未记录')}</span>`;
const isMasterConsole=()=>state.hub?.isMaster!==false;

function sheetTabsFor(currentPage){
 const master=isMasterConsole();
 if(currentPage==='overview')return '';
 const groups=[
  [['collect','AI 找客任务'],['hotposts','热帖持续蹲守池'],['seeding','自营帖双簧控评'],['sources','采集原文库']],
  [['customers','客户工作台'],['feedback','互动收件箱'],['deliveries','发布记录'],['executor','待发队列'],['tasks','线下转化']],
  master?[['team','团队与日志中心'],['sync','本机上报配置'],['reports','本机调用明细']]:[['sync','本机上报配置'],['reports','本机调用明细']],
  [['automation','自动化策略'],['accounts','账号与扫码'],['ai','AI 模型配置'],['health','运行诊断']]
 ];
 const normalized=currentPage==='leads'?'sources':currentPage;
 const g=groups.find(list=>list.some(([k])=>k===normalized));
 if(!g)return '';
 return '<div class="sheet-tabs" role="tablist">'+g.map(([k,label])=>`<button type="button" data-page="${k}" class="sheet-tab ${normalized===k?'active':''}">${label}</button>`).join('')+'</div>';
}

function setupNotice(){
 const missing=[];
 const cc=state.collectorConfig||{provider:'auto'};
 const xhsReady=!!state.executor?.lastCheck?.loggedIn||(state.accounts||[]).some(a=>a.status==='已验证登录'&&a.platform!=='douyin');
 const dyReady=!!state.douyin?.lastCheck?.loggedIn;
 if(!state.settings?.hasKey||!state.settings?.model)missing.push('AI 模型');
 if(cc.provider==='douyin'){
  if(!dyReady)missing.push('抖音扫码');
 }else if(cc.provider==='executor'){
  if(!xhsReady)missing.push('小红书扫码');
 }else if(cc.provider==='tikhub'){
  if(!state.tikhub?.hasKey)missing.push('TikHub 密钥');
 }else{
  if(!state.tikhub?.hasKey&&!xhsReady&&!dyReady)missing.push('平台扫码');
 }
 if(!state.workflow?.enabled||!state.workflow?.accountId)missing.push('自动发布');
 if(!missing.length)return '<div class="header-status-ok"><span class="live-dot"></span><span>服务已就绪</span></div>';
 return `<button type="button" class="setup-trigger" data-page="accounts" title="待配置：${esc(missing.join('、'))}"><span class="warn-dot"></span><span><b>${missing.length}</b> 项待就绪</span><small>${esc(missing.slice(0,2).join(' · '))}</small><span class="setup-arrow">→</span></button>`;
}

const title=(t,p)=>`<div class="title"><div class="sheet-header-left"><h1>${t}</h1>${sheetTabsFor(page)}</div><div class="sheet-header-right">${setupNotice()}</div><p class="sr-only">${p}</p></div>`;

function eventsTable(events){
 const rows=objectArray(events);
 return rows.length?`<table><thead><tr><th>时间</th><th>账号</th><th>动作</th><th>备注 / 来源</th></tr></thead><tbody>${rows.slice().reverse().map(e=>`<tr><td class="cell-mono">${time(e.at)}</td><td>${esc(name(e.accountId))}</td><td>${badge(e.action)}</td><td>${esc(e.note)} <small>${esc(e.source)}</small></td></tr>`).join('')}</tbody></table>`:empty('暂无操作事件');
}

let campaignScope='',executionScope='',goalText='',dashboardScope='',dashboardExecutionId='';
let feedbackAccount='',feedbackQuery='',feedbackStatus='';
let settingsTab='publish',campaignPreview=null,analysisPoll;

function render(){
 renderNavigation();
 const crumb=$('#crumb');if(crumb)crumb.textContent=labels[page]||'工作台';
 const stamp=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',weekday:'short'}).format(new Date());
 const headerBadge=document.querySelector('header .badge');
 if(headerBadge)headerBadge.textContent=stamp;
 const content=$('#content');
 const direct={
  overview:masterConsolePage,
  collect:campaignPage,
  hotposts:hotPostsWorkspace,
  seeding:seedingWorkspace,
  sources:()=>productDataPage('sources'),
  leads:()=>productDataPage('sources'),
  customers:()=>productDataPage('customers'),
  deliveries:()=>productDataPage('deliveries'),
  feedback:conversationWorkspace,
  team:teamWorkspace,
  automation:policyWorkspace,
  accounts:accountWorkspace,
  executor:()=>executionScope||dashboardExecutionId?productDataPage('deliveries'):executionWorkspace(),
  health:runtimeWorkspace,
  ai:serviceWorkspace,
  reports:activityWorkspace,
  tasks:followupWorkspace,
  sync:reportingPage
 };
 const samePage=content.dataset.page===page;
 const scrollSelectors=['.sheet-header-left','.subtab-bar','.product-table','.table-wrap','.record-table-scroll','.net-issue-list','.mc-log-terminal'];
 const scroll=samePage?scrollSelectors.map(selector=>[selector,[...content.querySelectorAll(selector)].map(el=>[el.scrollLeft,el.scrollTop])]):[];
 const details=samePage?new Map([...content.querySelectorAll('details[data-keep]')].map(el=>[el.dataset.keep,el.open])):new Map();
 const scrollRoot=document.scrollingElement;
 const scrollTop=scrollRoot?.scrollTop||0;
 const qr=samePage?[...content.querySelectorAll('[data-pending-qr]')]:[];
 content.dataset.page=page;
 if(Object.hasOwn(direct,page)){
  const html=direct[page]();
  if(qr.length){
   const next=document.createElement('template');next.innerHTML=html;
   for(const box of qr)next.content.querySelector('#'+box.id)?.replaceWith(box);
   content.replaceChildren(next.content);
  }else content.innerHTML=html;
  for(const el of content.querySelectorAll('details[data-keep]'))if(details.has(el.dataset.keep))el.open=details.get(el.dataset.keep);
  for(const [selector,positions] of scroll)content.querySelectorAll(selector).forEach((el,index)=>{
   const position=positions[index];if(position){el.scrollLeft=position[0];el.scrollTop=position[1];}
  });
  if(samePage&&scrollRoot&&scrollRoot.scrollTop!==scrollTop)scrollRoot.scrollTop=scrollTop;
  if((page==='collect'||page==='overview')&&$('#campaign-goal-text'))$('#campaign-goal-text').value=goalText;
  labelWorkspaceForms();
  afterRender(content,page+':'+(page==='automation'?settingsTab:''));
  watchCustomerAnalysis();
  return;
 }
 content.innerHTML=title('页面不存在','请从左侧导航选择工作区。');
}

function navIcon(key){
 const svgs={
  overview:'<rect x="3" y="3" width="8" height="8" rx="2.5" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="1.75"/><rect x="13" y="3" width="8" height="5" rx="2" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="1.75"/><rect x="13" y="10" width="8" height="11" rx="2.5" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="1.75"/><rect x="3" y="13" width="8" height="8" rx="2.5" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="1.75"/>',
  collect:'<circle cx="11" cy="11" r="7" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-width="1.75"/><path d="M11 7.5l1.1 2.4 2.4 1.1-2.4 1.1L11 14.5l-1.1-2.4-2.4-1.1 2.4-1.1L11 7.5z" fill="currentColor"/><path d="M20.5 20.5l-4.2-4.2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  customers:'<path d="M4 6.5A3.5 3.5 0 0 1 7.5 3h9A3.5 3.5 0 0 1 20 6.5v6A3.5 3.5 0 0 1 16.5 16H11l-4.5 4v-4H7.5A3.5 3.5 0 0 1 4 12.5v-6z" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/><circle cx="9.2" cy="9.5" r="1.15" fill="currentColor"/><circle cx="12.5" cy="9.5" r="1.15" fill="currentColor"/><circle cx="15.8" cy="9.5" r="1.15" fill="currentColor"/>',
  team:'<rect x="3" y="4" width="7.5" height="6.5" rx="2" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="1.75"/><rect x="13.5" y="4" width="7.5" height="6.5" rx="2" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="1.75"/><rect x="8.25" y="13.5" width="7.5" height="6.5" rx="2" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="1.75"/><path d="M6.75 10.5v1.5h10.5v-1.5M12 12v1.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
  deliveries:'<path d="M4 5h16v11H8l-4 4V5z" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/>',
  automation:'<path d="M4 7h16M4 17h16" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/><circle cx="9" cy="7" r="2.8" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="1.75"/><circle cx="15.5" cy="17" r="2.8" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="1.75"/>'
 };
 return `<span class="nav-icon"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${svgs[key]||svgs.customers}</svg></span>`;
}

function renderNavigation(){
 const master=isMasterConsole();
 const pendingFollowups=(state.followups||[]).filter(x=>x.status==='待处理').length;
 const onlineDevs=Math.max(1,Number(state.hub?.totals?.devicesOnline||0));
 const brandTag=document.querySelector('.workspace-brand .brand-copy span');
 if(brandTag)brandTag.textContent=master?'一体化总控':'客户运营';
 const navItems=[
  ['overview',master?'一体化总控台':'运营工作台',master?'全局 · 扫码 · 热帖 · 团队':'扫码 · 找客 · 热帖 · 追问',['overview'],pendingFollowups],
  ['collect','找客与热帖','AI 搜客 · 爆帖 · 双簧',['collect','hotposts','seeding','sources','leads'],(state.campaigns||[]).length+(state.hotPosts||[]).length+(state.seedingPlans||[]).filter(p=>p.status==='进行中').length],
  ['customers','客户与追问','买方台账与互动收件箱',['customers','feedback','deliveries','executor','tasks'],pendingFollowups||(state.customers||[]).length],
  ...(master?[['team','团队与日志','多机汇总 · 防撞 · 报错流',['team','sync','reports'],onlineDevs]]:[]),
  ['automation','底座与设置','账号 · 网络修复 · AI',master?['automation','accounts','ai','health']:['automation','accounts','ai','health','sync','reports'],0]
 ];
 const nav=$('#nav');
 const navScrollTop=nav?.scrollTop||0;
 nav.innerHTML='<section class="nav-section"><div class="nav-group">工作空间</div>'+navItems.map(([key,label,sub,matches,count])=>{
  const active=matches.includes(page);
  return '<button data-page="'+key+'" title="'+label+'" '+(active?'aria-current="page"':'')+' class="nav-item '+(active?'active':'')+'">'+navIcon(key)+'<span class="nav-copy"><span class="nav-label">'+label+'</span><small>'+sub+'</small></span>'+(count?'<span class="nav-count">'+count+'</span>':'')+'</button>';
 }).join('')+'</section>';
 nav.scrollTop=navScrollTop;
 const rail=$('#rail-status');
 if(rail){
  const ex=state.executor?.lastCheck,hasVerifiedAcc=(state.accounts||[]).some(a=>a.status==='已验证登录'&&a.platform!=='douyin');
  const execOk=!!ex?.loggedIn||(hasVerifiedAcc&&ex?.connected!==false);
  const dy=state.douyin?.lastCheck,dyOk=!!dy?.loggedIn;
  const cc=state.collectorConfig||{provider:'auto'};
  const collectOk=cc.provider==='douyin'?dyOk:cc.provider==='executor'?execOk:cc.provider==='tikhub'?!!state.tikhub?.hasKey:(!!state.tikhub?.hasKey||execOk);
  const items=[
   ['AI 引擎',!!(state.settings?.hasKey&&state.settings?.model),state.settings?.hasKey&&state.settings?.model?'就绪':'待配'],
   ['小红书执行器',execOk,execOk?'就绪':ex?.connected?'待扫码':'待配'],
   ['抖音 Edge',dyOk,dyOk?'已登录':'待登录'],
   ['采集通道',collectOk,collectOk?(cc.provider==='douyin'?'抖音 Edge':state.tikhub?.hasKey&&cc.provider!=='executor'?'TikHub':'小红书'):'待配']
  ];
  rail.innerHTML='<div class="rail-card"><div class="rail-head"><span>运行底座</span><button type="button" class="link" data-page="ai">状态 →</button></div>'+items.map(([k,ok,label])=>`<div class="rail-row"><span class="dot ${ok?'ok':'warn'}"></span><span>${k}</span><small>${label}</small></div>`).join('')+'</div>';
 }
 $('#nav').querySelectorAll('[data-page]').forEach(b=>b.addEventListener('click',()=>{
  document.body.classList.remove('nav-open');
  $('#nav-toggle')?.setAttribute('aria-expanded','false');
 }));
}

function customerSignal(c){
 const order=objectArray(c?.signals).sort((a,b)=>(b.sourcePublishedAt||b.createdAt||'').localeCompare(a.sourcePublishedAt||a.createdAt||''));
 return order.find(l=>l.analysis)||order[0];
}

function customerAnalysisStatus(c){
 const signals=objectArray(c?.signals),jobs=objectArray(state.analysisJobs).filter(j=>signals.some(l=>l.id===j.leadId));
 const job=jobs.find(j=>j.status==='分析中')||jobs.find(j=>j.status==='排队中')||jobs.find(j=>j.status!=='已完成');
 return job?job.status+(job.error?' · '+job.error:''):'';
}

function customerAnalysisLabel(a){
 if(a?.value==='待复核')return '证据不足 · 待复核';
 return a?[a.intent==='未知'?'意向未知':a.intent+'意向',a.value].filter(Boolean).join(' · '):'尚未分析';
}

function originalNoteUrl(row){
 const lead=(state.leads||[]).find(l=>l.id===row.leadId)||(state.leads||[]).filter(l=>l.feedId===row.feedId&&l.xsecToken).sort((a,b)=>(b.lastSeenAt||b.createdAt||'').localeCompare(a.lastSeenAt||a.createdAt||''))[0];
 if(row.platform==='douyin'||lead?.platform==='douyin'||/^https:\/\/(www\.)?douyin\.com\//.test(row.url||'')){
  const id=row.feedId||lead?.feedId;
  return id?'https://www.douyin.com/video/'+encodeURIComponent(id):(row.url||'');
 }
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
 const pref=state.collectorConfig?.provider||'auto';
 const activeLabel=pref==='douyin'?'抖音 · 本机 Edge（0 费用）':pref==='executor'||(pref==='auto'&&!state.tikhub?.hasKey)?'小红书执行器（0 费用）':'TikHub 接口';
 return '<section class="notice plan-preview-card"><div class="panel-head"><h3>方案预览：'+esc(p.keyword)+'</h3><span class="muted">范围：'+esc(p.timeFilter)+' · 最多 '+esc(p.maxRequests)+' 请求 / 首批 '+esc(p.maxAI)+' AI · 默认通道：'+activeLabel+'</span></div><p>'+esc(p.rationale)+'</p><div class="row"><label for="campaign-target">每轮目标（0 不限）</label><input id="campaign-target" type="number" min="0" max="200" value="10" style="width:82px;flex:0 0 auto"><label for="campaign-provider">采集平台与通道</label><select id="campaign-provider" style="width:195px;flex:0 0 auto"><option value="auto"'+(pref==='auto'?' selected':'')+'>小红书 · 自动通道</option><option value="executor"'+(pref==='executor'?' selected':'')+'>小红书 · 本机执行器（0 费用）</option><option value="douyin"'+(pref==='douyin'?' selected':'')+'>抖音 · 本机 Edge（0 费用）</option><option value="tikhub"'+(pref==='tikhub'?' selected':'')+'>小红书 · TikHub 接口</option></select><button class="primary" data-campaign-once>启动本次任务</button><button data-campaign-start>设为每日自动查找</button></div></section>';
}

function detail(id){
 const l=(state.leads||[]).find(x=>x.id===id);if(!l)return;
 const task=(state.tasks||[]).find(t=>t.userId===l.userId&&!['已完成','已取消'].includes(t.status));
 const isDyLead=l.platform==='douyin'||/^https?:\/\/(www\.)?douyin\.com\//.test(l.url||'');
 $('#detail').innerHTML=`<div class="drawer-head"><div><h2>${esc(l.name)} · 原始留言</h2><small>${esc(l.userId)} · ${time(l.createdAt)}</small></div><button class="close" data-close>关闭</button></div><div class="detail-badges"><span class="plat-tag ${isDyLead?'is-dy':'is-xhs'}">${isDyLead?'抖音':'小红书'}</span> ${badge(l.status)} ${badge(l.analysis?.value||'待分析')}</div><section class="panel"><h3>评论原话</h3><pre>${esc(l.content)}</pre><p class="muted">${esc(l.context||'无原帖背景')}</p>${safeHttpUrl(originalNoteUrl(l))?`<a href="${esc(safeHttpUrl(originalNoteUrl(l)))}" target="_blank" rel="noopener noreferrer">${isDyLead?'打开抖音视频 ↗':'打开小红书原帖 ↗'}</a>`:''}</section><section class="panel"><div class="panel-head"><h3>AI 意向判断</h3></div>${l.analysis?`<div class="analysis-grid">${Object.entries({identity:'人群身份',need:'需求摘要',value:'线索价值',intent:'意向强度',evidence:'原文证据',reason:'判断依据'}).map(([k,label])=>`<div class="analysis-field"><small>${label}</small><b>${esc(l.analysis[k]||'待补充')}</b></div>`).join('')}</div>`:'<p class="muted">尚未分析</p>'}<div class="form-actions">${[['classify','分析线索'],['comment','生成评论草稿'],['draft','生成私信草稿'],['summary','总结需求']].map(([s,n])=>`<button data-ai="${s}" data-id="${esc(id)}">${n}</button>`).join('')}</div></section>${l.comment?`<section class="panel"><h3>公开评论草稿</h3><pre>${esc(l.comment)}</pre></section>`:''}${l.draft?`<section class="panel"><h3>私信草稿</h3><pre>${esc(l.draft)}</pre></section>`:''}${l.summary?`<section class="panel"><h3>需求总结</h3><pre>${esc(l.summary)}</pre></section>`:''}<section class="panel"><h3>人工修正意向</h3><form id="review-form" class="row" data-id="${esc(id)}"><select name="intent" aria-label="人工修正意向">${['高','中','低','无','未知'].map(x=>`<option ${l.analysis?.intent===x?'selected':''}>${x}</option>`).join('')}</select><input name="reason" placeholder="填写修正原因" required><button>保存修正</button></form></section><section class="panel"><h3>跟进任务</h3>${task?`<div class="action-line"><div><b>负责账号：${esc(name(task.accountId))}</b></div><button type="button" class="primary" data-open-execution="${esc(task.id)}">去待发队列 →</button></div>`:`<form id="task-form" class="row" data-id="${esc(id)}"><select name="accountId" aria-label="选择跟进账号" required><option value="">选择跟进账号</option>${(state.accounts||[]).map(a=>`<option value="${esc(a.id)}">${esc(a.operator)} / ${esc(a.name)}</option>`).join('')}</select><button class="primary">分配任务</button></form>`}</section>`;
 $('#detail').setAttribute('aria-label','线索详情');
 if(!$('#detail').open)$('#detail').showModal();
}

function customerDetail(userId){
 const c=(state.customers||[]).find(c=>c.userId===userId);if(!c)return;
 const signals=objectArray(c.signals),events=objectArray(c.events),notes=objectArray(c.notes),tasks=objectArray(c.tasks);
 const latest=customerSignal({...c,signals}),a=latest?.analysis,executions=objectArray(state.executions).filter(x=>signals.some(l=>l.id===x.leadId)),pending=objectArray(state.followups).filter(t=>t.userId===userId&&t.status==='待处理');
 const timeline=[...events.map(e=>({at:e.at,title:e.action==='收到回复'?c.name+' · 收到回复':e.action,text:e.note,source:e.source,account:e.accountId})),...notes.map(n=>({at:n.at,title:'跟进备注',text:n.text,source:'运营记录'}))].sort((a,b)=>String(b.at||'').localeCompare(String(a.at||'')));
 $('#detail').dataset.customerId=userId;
 const workflowJobs=objectArray(state.workflow?.jobs);
 $('#detail').innerHTML=`<div class="drawer-head"><div><h2>${esc(c.name)}</h2><small>ID：${esc(c.userId)} · 负责人：${esc(name(c.ownerAccountId||tasks.at(-1)?.accountId))}</small></div><button class="close" data-close>关闭</button></div><div class="detail-badges">${badge(c.stage)} <span class="state-chip state-neutral">${esc(customerAnalysisLabel(a))}</span></div><section class="panel"><div class="panel-head"><h3>意向与需求（${esc(demandType(c))}）</h3><button class="primary" data-analyze-customers data-user="${esc(userId)}" data-force="${!!a}">${a?'重新分析':'AI 分析'}</button></div>${customerAnalysisStatus({...c,signals})?'<p role="status" class="muted">'+esc(customerAnalysisStatus({...c,signals}))+'</p>':''}<p><b>需求：</b>${esc(a?.need||latest?.content||'等待分析')}</p><p><b>依据：</b>${esc(a?.reason||'暂未分析')}</p>${a?.evidence?`<blockquote>${esc(a.evidence)}</blockquote>`:''}<small>分析：${latest?.analyzedAt?time(latest.analyzedAt):'尚未分析'} · 发布：${latest?.sourcePublishedAt?time(latest.sourcePublishedAt):'未知'}</small>${analysisHistory({...c,signals})}</section><section class="panel"><h3>跟进操作</h3>${workflowJobs.filter(j=>j.userId===userId&&j.error).map(j=>`<p class="record-error">自动处理：${esc(j.status)} · ${esc(j.error)}</p>`).join('')}${pending.map(t=>`<form class="feedback-done row" data-id="${esc(t.id)}"><input name="note" placeholder="补充处理结果"><button class="primary">完成待办：${esc(t.reason)}</button></form>`).join('')}<div class="form-actions"><button data-customer-next="${esc(userId)}" data-days="1">明天提醒</button><button data-customer-next="${esc(userId)}" data-days="3">3 天后提醒</button><button data-customer-edit="${esc(userId)}">编辑阶段 / 备注</button>${executions.some(x=>x.status==='待发送')?'<button data-page="executor" data-close>查看待发评论 →</button>':''}</div><small class="field-hint">${c.nextFollowAt?'下次提醒：'+time(c.nextFollowAt):'未设置提醒'}</small></section><section class="panel"><h3>互动记录（${timeline.length}）</h3>${timeline.map(e=>`<div class="timeline-item"><div class="row"><b>${esc(e.title)}</b>${e.account?`<span class="muted">${esc(name(e.account))}</span>`:''}<small>${time(e.at)}</small></div><pre>${esc(e.text||'无正文')}</pre><small>${esc(e.source||'')}</small></div>`).join('')||'<p class="muted">暂无互动记录</p>'}</section><details><summary>原始留言（${signals.length} 条）</summary>${signals.map(l=>`<div class="timeline-item"><p class="muted">${esc(l.context||'')}</p><pre>${esc(l.content)}</pre><div class="row">${safeHttpUrl(originalNoteUrl(l))?`<a href="${esc(safeHttpUrl(originalNoteUrl(l)))}" target="_blank" rel="noopener">打开原帖 ↗</a>`:''}<small>发布：${l.sourcePublishedAt?time(l.sourcePublishedAt):'未知'}</small></div></div>`).join('')}</details>`;
 if(!$('#detail').open)$('#detail').showModal();
 watchCustomerAnalysis();
}

function editCustomerDetails(userId){
 const c=(state.customers||[]).find(c=>c.userId===userId),d=$('#detail');if(!c)return;
 const tags=Array.isArray(c.tags)?c.tags.filter(x=>x!==null&&x!==undefined):[],notes=objectArray(c.notes);
 d.innerHTML=`<div class="drawer-head"><div><h2>${esc(c.name)} · 编辑档案</h2><small>${esc(c.userId)}</small></div><button class="close" data-close>关闭</button></div><section class="panel"><form id="customer-form" data-user="${esc(userId)}"><div class="form-grid"><label>客户阶段<select name="stage">${['待判断','可跟进','已触达','已回复','有效咨询','预约试听','已成交','已流失','已拒绝'].map(x=>`<option ${x===c.stage?'selected':''}>${x}</option>`).join('')}</select></label><label>负责账号<select name="ownerAccountId"><option value="">未指定</option>${(state.accounts||[]).map(a=>`<option value="${esc(a.id)}" ${a.id===c.ownerAccountId?'selected':''}>${esc(a.name)}</option>`).join('')}</select></label></div><label>标签（逗号分隔）<input name="tags" value="${esc(tags.join(','))}"></label><label>下次跟进时间<input name="nextFollowAt" type="datetime-local" value="${c.nextFollowAt?new Date(Date.parse(c.nextFollowAt)+8*3600000).toISOString().slice(0,16):''}"></label><label>流失原因<input name="lostReason" value="${esc(c.lostReason||'')}"></label><div class="form-actions"><button class="primary">保存档案</button><button type="button" data-customer="${esc(userId)}">返回</button></div></form></section><section class="panel"><h3>跟进备注</h3><form id="customer-note-form" data-user="${esc(userId)}"><textarea name="text" rows="2" required maxlength="4000" placeholder="输入跟进备注…"></textarea><div class="form-actions"><button>添加备注</button></div></form>${notes.slice().reverse().map(n=>`<div class="timeline-item"><p>${esc(n.text)}</p><small>${time(n.at)}</small></div>`).join('')}</section>`;
 if(!d.open)d.showModal();
}

function analysisHistory(c){
 const signals=objectArray(c?.signals),rows=objectArray(state.analysisHistory).filter(h=>signals.some(l=>l.id===h.leadId));
 return rows.length?'<details><summary>历史判断（'+rows.length+' 次）</summary>'+rows.slice().reverse().map(h=>{const a=h.analysis||{};return '<p class="muted">'+time(h.analyzedAt||h.replacedAt)+' · '+esc(a.intent||'未知')+' · '+esc(a.value||'未记录')+'<br>'+esc(a.reason||'暂无判断依据')+'</p>';}).join('')+'</details>':'';
}

function reportingPage(){
 const c=state.reporting||{},up=state.updater||{};
 const pairBlock=isMasterConsole()?'':lanPairCardHtml();
 const otaStatus=up.pendingRestart?'新版本已下载，等待当前任务空闲后自动重启生效':up.lastUpdatedAt?'已同步至主控最新版（#'+(up.bundleHash||'')+' · '+time(up.lastUpdatedAt)+'）':'当前代码指纹 #'+(up.bundleHash||'—')+(up.remoteRelease?.bundleHash&&up.remoteRelease.bundleHash!==up.bundleHash?' · 发现主控新版本 #'+up.remoteRelease.bundleHash:'');
 return title('数据上报','本机独立运营，总控制台仅接收增量同步；配对后支持已验签的代码更新。主控机地址变更时，请重新确认并配对。')+pairBlock+'<div class="split"><form id="reporting-form" class="panel spot"><h2>总部同步配置</h2><div class="form-grid"><label>本机设备名<input name="deviceName" required value="'+esc(c.deviceName||'')+'"></label><label>接收地址<input name="url" type="url" required value="'+esc(c.url||'')+'"></label></div><label>设备凭证<input type="password" name="token" autocomplete="new-password" placeholder="留空保留原凭证"></label><label class="check-line"><input type="checkbox" name="enabled" '+(c.enabled?'checked':'')+'>启用每 30 秒自动增量上报</label><div class="form-actions"><button class="primary">保存配置</button></div></form><section class="panel spot"><div class="panel-head"><h2>同步与热更新状态</h2>'+badge(c.status||'未同步')+'</div><dl class="evidence-list"><div><dt>当前状态</dt><dd>'+esc(c.status||'尚未上报')+'</dd></div><div><dt>最近成功</dt><dd>'+(c.sentAt?time(c.sentAt):'尚无记录')+'</dd></div><div><dt>局域网热更新</dt><dd>'+esc(otaStatus)+'</dd></div>'+(c.error?'<div><dt>错误信息</dt><dd class="text-danger">'+esc(c.error)+'</dd></div>':'')+'</dl><div class="form-actions"><button data-report-now class="primary">立即上报</button>'+(isMasterConsole()?'':'<button type="button" data-check-update>立即拉取主控更新</button>')+'</div></section></div>';
}

function automationPanel(){
 const a=state.automation||{exceptions:[]},nf=state.notifications||{enabled:true,desktopNotify:true,webhookUrl:'',effectiveWebhookUrl:'',usingSharedWebhook:false,recentSent:[]};
 const notifyCard=`<section class="panel spot" style="margin-top:14px"><div class="panel-head"><div><h2>客户追问实时提醒（抓黄金 5 分钟转化）</h2><p>一旦巡检发现客户在我们评论下追问（如“求指路/哪位老师”），立即推送到企微/飞书/钉钉群并弹出桌面提醒</p></div>${badge(nf.effectiveWebhookUrl?'群机器人已就绪':nf.desktopNotify?'桌面提醒已开':'未配置')}</div>${nf.usingSharedWebhook?`<p class="field-hint">当前已自动继承总控台统一下发的团队群机器人 Webhook。</p>`:''}<form id="notification-form"><label>企业微信 / 飞书 / 钉钉群机器人 Webhook 地址（留空则使用总控台全局配置或仅桌面提醒）<input name="webhookUrl" type="url" placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=... 或飞书/钉钉 hook 地址" value="${esc(nf.webhookUrl||'')}"></label><div class="row"><label class="check-line"><input type="checkbox" name="enabled" ${nf.enabled!==false?'checked':''}>启用新追问实时推送</label><label class="check-line"><input type="checkbox" name="desktopNotify" ${nf.desktopNotify!==false?'checked':''}>同时触发本机 Windows 桌面弹窗与提示音</label></div><div class="form-actions"><button class="primary">保存提醒设置</button><button type="button" data-test-webhook>发送测试提醒</button></div></form>${(nf.recentSent||[]).length?`<div class="subsection-heading"><h3>最近推送记录</h3></div>`+(nf.recentSent||[]).slice(0,5).map(r=>`<div class="action-line"><div><b>${esc(r.customerName)}</b>：${esc(r.replyContent)} <small>${time(r.at)}</small></div>${badge(r.webhookOk?'群推送成功':r.error?'失败':'桌面提醒')}</div>`).join(''):''}</section>`;
 return '<section class="panel spot"><div class="panel-head"><div><h2>回复自动巡检</h2><p>自动回收已发布评论下的客户新回复</p></div>'+badge(a.enabled?'已启用':'已暂停')+'</div><form id="automation-form"><label class="check-line"><input type="checkbox" name="enabled" '+(a.enabled?'checked':'')+'>启用已核验评论的回复自动巡检</label><details class="advanced-fold"><summary>高级巡检频率（每 '+esc(a.intervalMinutes||10)+' 分钟 · 每次 '+esc(a.maxPerRun||3)+' 条 · 回看 '+esc(a.lookbackDays||7)+' 天）</summary><div class="form-grid"><label>巡检间隔（分钟）<input name="intervalMinutes" type="number" min="2" max="1440" value="'+esc(a.intervalMinutes||10)+'"></label><label>每轮最多检查条数<input name="maxPerRun" type="number" min="1" max="20" value="'+esc(a.maxPerRun||3)+'"></label><label>回看天数范围<input name="lookbackDays" type="number" min="1" max="30" value="'+esc(a.lookbackDays||7)+'"></label></div></details><div class="form-actions"><button class="primary">保存设置</button><button type="button" data-run-monitor>立即读取一次</button></div></form><div class="subsection-heading"><h3>最近巡检：'+(a.lastRun?time(a.lastRun.at)+'（检查 '+esc(a.lastRun.checked)+' / 新回复 '+esc(a.lastRun.replies)+' / 异常 '+esc(a.lastRun.errors)+'）':'尚未执行')+'</h3></div>'+((a.exceptions||[]).length?(a.exceptions||[]).map(x=>'<div class="record-error"><b>'+esc(name(x.accountId))+'</b> · '+esc(x.error)+'（下次：'+(x.nextAttemptAt?time(x.nextAttemptAt):'已结束')+'）</div>').join(''):'<div class="empty-state">无巡检异常</div>')+'</section>'+notifyCard;
}

function workflowPanel(){
 const w=state.workflow||{jobs:[]},cc=state.collectorConfig||{provider:'auto',minDelaySec:3,maxDelaySec:7};
 const paceStatus=!w.enabled?'自动发布已暂停':w.activeHoursEnabled&&w.inActiveHours===false?'当前处于静默时段 · 等待活跃窗口':w.nextPublishAt?'拟人冷却中 · 下次预计 '+time(w.nextPublishAt):'就绪 · 采完筛选后自动错峰发送';
 const paceSummary=(w.maxIntervalSeconds>0?`${esc(w.minIntervalSeconds)}–${esc(w.maxIntervalSeconds)}s 随机间隔`:'立即发送')+' · 同帖限 '+(w.maxCommentsPerFeed===0?'不限':(w.maxCommentsPerFeed??1)+' 条')+(w.activeHoursEnabled?` · ${String(w.activeStartHour??9).padStart(2,'0')}:00–${String(w.activeEndHour??22).padStart(2,'0')}:00`:' · 全天')+' · 每日上限 '+(w.dailyDraftLimit===0?'不限':(w.dailyDraftLimit??30)+' 条');
 const modeCards=[
  ['safe','安全养号（推荐）','同帖限 1 条 · 60–150s 拟人间隔 · 09:00–22:00 活跃'],
  ['balanced','高效获客','同帖限 2 条 · 30–75s 错峰间隔 · 08:00–23:00 活跃'],
  ['fast','极速联调','同帖不限 · 立即发送 · 适合测试验证流程']
 ];
 return `<section class="panel spot"><div class="panel-head"><div><h2>一键运行模式</h2><p>点击预设直接下发采集、发布节奏并自动开启回复巡检，无需手动逐项填数字</p></div>${badge(w.enabled?'自动运行中':'待开启')}</div><div class="preset-grid">${modeCards.map(([id,t,d])=>`<button type="button" class="preset-card" data-apply-preset="${id}"><b>${t}</b><span>${d}</span></button>`).join('')}</div></section><div class="split"><section class="panel spot"><div class="panel-head"><div><h2>自动发布与贴题回复</h2><p>${esc(paceStatus)}</p></div>${badge(w.enabled?'已开启':'已暂停')}</div><form id="workflow-form"><label class="check-line"><input type="checkbox" name="enabled" ${w.enabled?'checked':''}>启用自动生成与发布</label><label>默认跟进账号<select name="accountId"><option value="">请选择账号</option>${(state.accounts||[]).map(a=>`<option value="${esc(a.id)}" ${w.accountId===a.id?'selected':''}>${esc(a.name)}</option>`).join('')}</select></label><details class="advanced-fold"><summary>可选：账号背景素材（${w.commentExperience?'已填写 · 仅偶发参考':'留空 · 完全顺着用户评论自然回复'}）</summary><label>背景参考（留空更自然，不会每条出现重复词）<textarea name="commentExperience" maxlength="300" rows="3" placeholder="可留空。如需补充，建议只写宽泛学习体验，避免写死单一学校名导致每条重复">${esc(w.commentExperience||'')}</textarea></label></details><details class="advanced-fold"><summary>高级节奏与限额（${esc(paceSummary)}）</summary><div class="form-grid"><label>同账号单帖最多评论数（0 不限，推荐 1）<input name="maxCommentsPerFeed" type="number" min="0" max="20" value="${esc(w.maxCommentsPerFeed??1)}"></label><label>每日自动草稿上限（0 不限）<input name="dailyDraftLimit" type="number" min="0" max="200" value="${esc(w.dailyDraftLimit??30)}"></label><label>最小发送间隔（秒）<input name="minIntervalSeconds" type="number" min="0" max="3600" value="${esc(w.minIntervalSeconds??0)}"></label><label>最大发送间隔（秒）<input name="maxIntervalSeconds" type="number" min="0" max="3600" value="${esc(w.maxIntervalSeconds??0)}"></label></div><label class="check-line"><input type="checkbox" name="activeHoursEnabled" ${w.activeHoursEnabled?'checked':''}>仅在活跃时间段自动发送（北京时间）</label><div class="form-grid"><label>开始小时（0–23）<input name="activeStartHour" type="number" min="0" max="23" value="${esc(w.activeStartHour??9)}"></label><label>结束小时（0–23）<input name="activeEndHour" type="number" min="0" max="23" value="${esc(w.activeEndHour??22)}"></label></div></details><div class="form-actions"><button class="primary">保存发布策略</button><button type="button" data-workflow-run>立即处理</button><button type="button" data-page="executor">待发队列 →</button></div></form></section><section class="panel spot"><div class="panel-head"><div><h2>数据采集通道</h2><p>支持小红书执行器与抖音本机 Edge 0 费用采集</p></div>${badge(cc.provider==='douyin'?'抖音 Edge':cc.provider==='executor'?'小红书执行器':cc.provider==='tikhub'?'TikHub 接口':'自动切换')}</div><form id="collector-config-form"><label>默认采集方式<select name="provider"><option value="auto" ${cc.provider==='auto'?'selected':''}>小红书 · 自动（优先 TikHub，未配切执行器）</option><option value="executor" ${cc.provider==='executor'?'selected':''}>小红书 · 本机执行器采集（0 数据费）</option><option value="douyin" ${cc.provider==='douyin'?'selected':''}>抖音 · 本机 Edge 采集（0 数据费）</option><option value="tikhub" ${cc.provider==='tikhub'?'selected':''}>小红书 · 仅 TikHub 接口</option></select></label><details class="advanced-fold"><summary>高级防风控停顿（每篇间隔 ${esc(cc.minDelaySec??3)}–${esc(cc.maxDelaySec??7)} 秒）</summary><div class="form-grid"><label>单篇最小停顿（秒）<input name="minDelaySec" type="number" min="0" max="60" value="${esc(cc.minDelaySec??3)}"></label><label>单篇最大停顿（秒）<input name="maxDelaySec" type="number" min="0" max="120" value="${esc(cc.maxDelaySec??7)}"></label></div></details><div class="form-actions"><button class="primary">保存采集通道</button></div></form></section></div>`;
}

function hotPostsCardHtml(){
 const hp=state.hotPosts||[],hpc=state.hotPostsConfig||{enabled:true,intervalMinutes:30,maxPostsPerRun:3,minBuyers:1,languageFilter:'all'};
 const langLabel=l=>l==='ja'?'日语':l==='ko'?'韩语':'日韩通用';
 return `<section class="panel spot" style="margin-bottom:14px"><div class="panel-head"><div><h2>全团队共享热帖蹲守池（${hp.length} 篇）</h2><p>任意同事提交或系统发现的高转化爆帖，自动通过主控台全团队互通共享；单账号守 1–2 条红线，全团队错峰吃满不同买方不撞车</p></div><div class="form-actions"><button type="button" class="primary" data-hot-poll-all>立即巡检热帖新评论</button></div></div><form id="hot-post-pin-form"><div class="form-grid"><label>小红书笔记链接（含 xsec_token）或抖音视频链接/ID<input name="url" required placeholder="粘贴 https://www.xiaohongshu.com/explore/... 或 https://www.douyin.com/video/..."></label><label>备注标题（可选）<input name="title" placeholder="如：2026 日语/韩语网课避雷爆帖"></label><label>热帖语种<select name="language"><option value="">自动识别语种</option><option value="ja">日语</option><option value="ko">韩语</option><option value="all">通用</option></select></label><label>全团队单帖总上限（0 不限）<input name="maxTeamComments" type="number" min="0" max="50" value="6"></label></div><div class="form-actions"><button class="primary">＋ 加入并共享给全团队</button></div></form><details class="advanced-fold"><summary>蹲守频率与本机认领语种（每 ${esc(hpc.intervalMinutes||30)} 分钟 · 单轮 ${esc(hpc.maxPostsPerRun||3)} 篇 · 本机认领：${langLabel(hpc.languageFilter||'all')}）</summary><form id="hot-posts-config-form"><div class="form-grid"><label>巡检间隔（分钟）<input name="intervalMinutes" type="number" min="5" max="1440" value="${esc(hpc.intervalMinutes||30)}"></label><label>每轮最多巡检篇数<input name="maxPostsPerRun" type="number" min="1" max="20" value="${esc(hpc.maxPostsPerRun||3)}"></label><label>自动入池买方数门槛（1–10）<input name="minBuyers" type="number" min="1" max="10" value="${esc(hpc.minBuyers||1)}"></label><label>本机自动认领语种<select name="languageFilter"><option value="all" ${(hpc.languageFilter||'all')==='all'?'selected':''}>日韩全部认领</option><option value="ja" ${hpc.languageFilter==='ja'?'selected':''}>仅认领日语热帖</option><option value="ko" ${hpc.languageFilter==='ko'?'selected':''}>仅认领韩语热帖</option></select></label></div><label class="check-line"><input type="checkbox" name="enabled" ${hpc.enabled!==false?'checked':''}>启用后台自动错峰蹲守热帖</label><div class="form-actions"><button class="primary">保存蹲守策略</button></div></form></details>${productTable(['热帖标题 / 来源','团队进度 / 产出','最近巡检 / 新增评论','操作'],hp.slice(0,30).map(p=>`<tr><td><b>${esc(p.title)}</b> ${p.shared?badge('团队共享'):''} ${p.pinned?badge('手动置顶'):''} ${p.teamFull?badge('已吃满'):''} ${p.muted?badge('已暂停'):''}<br><small><span class="plat-tag ${p.platform==='douyin'?'is-dy':'is-xhs'}">${p.platform==='douyin'?'抖音':'小红书'}</span> · ${langLabel(p.language)} ${p.submittedBy?'· 由 '+esc(p.submittedBy)+' 提交':''} · 累计 ${esc(p.totalComments)} 条评论</small></td><td class="cell-mono"><b>全团队 ${esc(p.teamCommentCount||0)} / ${esc(p.maxTeamComments||'不限')}</b><br><small>本机 ${esc(p.buyerCount)} 买方 / ${esc(p.replyCount)} 追问</small></td><td>${p.lastPolledAt?time(p.lastPolledAt)+'（+'+esc(p.lastNewLeads)+' / 累计 +'+esc(p.totalNewLeads)+'）':'尚未单独刷新'}${p.lastError?`<div class="record-error">${esc(p.lastError)}</div>`:''}</td><td><div class="record-row-actions"><button type="button" data-hot-poll="${esc(p.feedId)}">刷最新评论</button><button type="button" data-hot-mute="${esc(p.feedId)}" data-muted="${!p.muted}">${p.muted?'恢复':'暂停'}</button>${hotPostLink(p.url)}</div></td></tr>`))}</section>`;
}

function schedulesPanel(){
 return `<section class="panel spot"><div class="panel-head"><div><h2>定时采集计划</h2><p>按平台与自定义复查周期定时自动找客，重启不漏轮</p></div></div><form id="schedule-form"><div class="form-grid"><label>复用采集批次<select name="collectionId" required>${(state.collections||[]).length?(state.collections||[]).map(j=>`<option value="${esc(j.id)}">[${j.provider==='douyin'?'抖音':'小红书'}] ${esc(j.keyword)} · ${esc(j.maxRequests)} 请求 / ${esc(j.maxAI)} AI</option>`).join(''):'<option value="">暂无可选采集批次</option>'}</select></label><label>执行间隔（分钟，≥30）<input name="intervalMinutes" type="number" min="30" max="10080" value="1440"></label><label>重复笔记复查间隔（小时，1–168）<input name="refreshHours" type="number" min="1" max="168" value="6"></label></div><div class="row"><label class="check-line"><input name="incremental" type="checkbox" checked>启用增量去重（跳过复查周期内已扫过的帖子）</label><label class="check-line"><input type="checkbox" name="enabled">启用定时任务</label></div><div class="form-actions"><button class="primary">保存定时策略</button></div></form>${(state.schedules||[]).length?(state.schedules||[]).map(s=>`<div class="action-line"><div><span class="plat-tag ${s.plan?.provider==='douyin'?'is-dy':'is-xhs'}">${s.plan?.provider==='douyin'?'抖音':'小红书'}</span> <b>${esc(s.plan.keyword)}</b> ${badge(s.enabled?'已启用':'已暂停')} <small>${s.plan?.incremental?`增量 ${esc(s.plan?.refreshHours||6)}h`:'全量'} · 下次：${time(s.nextRunAt)}</small></div><button data-schedule-toggle="${esc(s.id)}">${s.enabled?'暂停':'启用'}</button></div>`).join(''):'<div class="empty-state">暂无定时采集计划</div>'}<div class="subsection-heading"><h3>可恢复采集</h3></div>${(state.collections||[]).filter(j=>['已中断','部分完成','失败','已停止'].includes(j.status)&&j.requests<j.maxRequests).map(j=>`<div class="action-line"><div><span class="plat-tag ${j.provider==='douyin'?'is-dy':'is-xhs'}">${j.provider==='douyin'?'抖音':'小红书'}</span> <b>${esc(j.keyword)}</b> ${badge(j.status)}</div><button data-collect-resume="${esc(j.id)}">恢复采集</button></div>`).join('')||'<div class="empty-state">无中断待恢复批次</div>'}</section>`;
}

function analysisSettingsPanel(){
 const c=state.analysisConfig||{};
 return `<section class="panel spot"><div class="panel-head"><h2>AI 队列与预算</h2><span class="muted">今日已用 ${esc(c.usedToday||0)} / ${c.dailyLimit===0?'不限':c.dailyLimit??200}</span></div><form id="analysis-settings"><div class="form-grid"><label>并发分析数（1–5）<input name="concurrency" type="number" min="1" max="5" value="${esc(c.concurrency||2)}"></label><label>每日分类上限（0 不限）<input name="dailyLimit" type="number" min="0" max="2000" value="${esc(c.dailyLimit??200)}"></label></div><div class="form-actions"><button class="primary">保存队列配置</button></div></form></section>`;
}

function rulesPanel(){
 return `<section class="panel spot"><div class="panel-head"><h2>当前执行规则</h2><span class="muted">全链路安全与风控契约</span></div><div class="rules-grid"><div class="rule-card"><b>01 · 筛选对象与预筛</b><p>仅回复评论区非作者留言；0 评论笔记、纯表情、打卡水词、求免费资料及二手转课在入库时本地直接过滤，0 消耗 AI 额度。</p></div><div class="rule-card"><b>02 · 意向与新鲜度优先</b><p>要求潜在学员/家长身份、中高意向、寻找机构/比较课程/费用试听且命中选课信号词；按意向强度与评论发布新鲜度优先派单。</p></div><div class="rule-card"><b>03 · 关键词职责分离</b><p>搜索关键词负责定位选课/避雷笔记；意向词负责筛选真实买家留言；禁用词负责拦截我方推销话术。</p></div><div class="rule-card"><b>04 · 回复人设（90字内）</b><p>已找到靠谱老师的过来人学员口吻，自然顺着对方痛点留白引发追问；账号背景素材可留空避免重复词，仅在问“怎么开始”时给一句入门建议。</p></div><div class="rule-card"><b>05 · 正文拦截红线</b><p>拦截“推给你/推荐给你/需要的话”、微信号、私聊、二维码、主页引流及未确认的学校/考级/时长/价格；同账号近期近似重复自动拦截。</p></div><div class="rule-card"><b>06 · 自动发布与回读核验</b><p>发送前核对浏览器登录 ID 与任务账号一致；提交后立即读取评论核验（未匹配时 15s、30s 重试，三次未确认记为未确认成功，绝不重发）。</p></div></div></section>`;
}
function productTable(headers,rows){return '<div class="product-table"><table><thead><tr>'+headers.map(x=>'<th>'+esc(x)+'</th>').join('')+'</tr></thead><tbody>'+rows.join('')+'</tbody></table>'+(rows.length?'':visualEmpty('暂无符合条件的数据','调整筛选条件，或先发起一个找客任务'))+'</div>';}
function sourceLink(l){const url=safeHttpUrl(originalNoteUrl(l));if(/^https:\/\/(www\.)?douyin\.com\//.test(url))return '<a class="source-link" href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">抖音视频 ↗</a>';return /^https:\/\/(www\.)?xiaohongshu\.com\//.test(url)?'<a class="source-link" href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">原帖 ↗</a>':'<small class="muted">原帖链接缺失</small>';}
function platTag(item){const isDy=item?.platform==='douyin'||/^https?:\/\/(www\.)?douyin\.com\//.test(item?.url||'');return `<span class="plat-tag ${isDy?'is-dy':'is-xhs'}">${isDy?'抖音':'小红书'}</span>`;}
function dataRecordList(kind,rows){
 if(!rows.length)return visualEmpty('没有符合条件的记录','换一个关键词，或先从主控台发起找客任务');
 const person=n=>'<span class="person-mark" aria-hidden="true">'+esc(Array.from(n||'?')[0])+'</span><b>'+esc(n||'未记录用户')+'</b>';
 const chip=s=>'<span class="state-chip '+(['已核验成功','已完成','评论成功','已登录','已配置','可跟进','账号回读与独立接口均匹配','本轮客户均已跟进','目标已完成','已触达','已回复'].includes(s)?'state-success':(['待发送','结果未知','执行器报告成功','进行中','待处理','待核验','潜在','系统自动确认中','等待自动发布','AI 自动审核中','AI 已通过 · 待发送','采集已停止','已暂停'].includes(s)?'state-warning':(['失败','错误','未配置','已拒绝','发送前失败','未确认成功','无效','采集失败'].includes(s)?'state-danger':'state-neutral')))+'">'+esc(s||'未记录')+'</span>';
 if(kind==='deliveries')return '<div class="delivery-list">'+rows.map(x=>{const l=(state.leads||[]).find(l=>l.id===x.leadId)||{};return '<article class="delivery-record"><div class="record-heading"><div class="person-line">'+person(l.name)+' '+platTag(x.platform?x:l)+'</div>'+chip(executionResult(x))+'</div><div class="delivery-copy"><div><small>客户原话</small><p class="text-preview">'+esc(l.content||'原评论缺失')+'</p></div><div><small>我方回复</small><p class="text-preview">'+esc(x.content||'正文未记录')+'</p></div></div><div class="record-footer"><div class="record-meta"><span>'+esc(name(x.accountId))+'</span><time>'+time(x.createdAt)+'</time></div><div class="record-actions">'+sourceLink(l)+'<button data-publication-detail="'+esc(x.id)+'">核验详情 →</button></div></div>'+(['结果未知','执行器报告成功'].includes(x.status)?'<div class="verification-note">'+(x.verificationClosedAt?'已自动读取平台评论，仍未匹配到本次回复。为避免重复触达，未再次发送。':'正在自动读取平台评论确认结果，无需手动核验。')+'</div>':'')+'</article>';}).join('')+'</div>';
 const sources=kind==='sources';
 return '<div class="record-table-scroll"><table class="record-table '+(sources?'source-table':'customer-table')+'"><colgroup><col class="col-person"><col class="col-copy"><col class="col-state"><col class="col-action"></colgroup><thead><tr>'+ (sources?['留言者 / 来源','评论原话','判断结果','操作']:['客户 / 负责人','当前需求','跟进阶段','操作']).map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+rows.map(x=>{const l=sources?x:customerSignal(x)||{};return '<tr><td><div class="person-line">'+person(x.name)+' '+platTag(l)+'</div><div class="record-subline">'+esc(sources?x.keyword||'未记录关键词':name(x.ownerAccountId||x.tasks?.at(-1)?.accountId))+' · '+esc(sources?time(x.createdAt):(x.signals||[]).length+' 条信号')+'</div></td><td><p class="text-preview">'+esc(sources?x.content:l.analysis?.need||l.content||'暂无需求原文')+'</p>'+(sources?'<span class="source-kind">'+esc(x.sourceType==='comment'?'评论区留言':'其他来源')+'</span>':'')+'</td><td>'+chip(sources?x.analysis?.value||'未分析':x.stage)+'<p class="record-reason text-preview">'+esc(sources?x.analysis?.reason||'等待分析':customerAnalysisLabel(l.analysis))+'</p></td><td><div class="record-row-actions">'+(sources?'<button data-detail="'+esc(x.id)+'">详情</button>':'<button data-customer="'+esc(x.userId)+'">档案</button>')+sourceLink(l)+'</div></td></tr>';}).join('')+'</tbody></table></div>';
}
function collectionRegister(){const batches=state.collections||[];return '<section class="collection-register"><div class="register-heading"><h2>脚本采集批次 <span class="record-count">'+batches.length+'</span></h2></div><div class="batch-list">'+(batches.length?batches.slice().reverse().map(j=>'<div class="batch-row"><div class="batch-identity"><button data-collection-detail="'+esc(j.id)+'">'+esc(j.keyword)+'</button><small>'+time(j.createdAt)+'</small></div><span class="state-chip state-neutral">'+esc(j.status)+'</span><dl><div><dt>请求</dt><dd>'+(j.requests??0)+'</dd></div><div><dt>新增</dt><dd>'+(j.added??0)+'</dd></div><div><dt>重复</dt><dd>'+(j.duplicates??0)+'</dd></div></dl><button data-collection-detail="'+esc(j.id)+'">'+(j.error||j.lastAIError?'错误':'明细')+' →</button></div>').join(''):'<div class="empty-state">暂无采集批次</div>')+'</div></section>';}
let productSearch='',productStatus='',productLimit=50;
function productDataPage(kind){
 const sources=kind==='sources',records=kind==='deliveries';
 const all=sources?(state.leads||[]):records?(state.executions||[]):(state.customers||[]);
 const text=x=>sources?x.content:records?x.content:(x.signals||[]).map(l=>l.content).join(' ');
 const status=x=>sources?(x.analysis?.value||'未分析'):records?executionResult(x):x.stage;
 const rows=all.filter(x=>(!records||(!dashboardExecutionId||x.id===dashboardExecutionId)&&(!executionScope||(state.campaigns||[]).find(c=>c.id===executionScope)?.executionIds?.includes(x.id)))&&(sources||records||!campaignScope||(x.signals||[]).some(l=>l.collectionId===campaignScope||l.collectionIds?.includes(campaignScope)))&&(!productSearch||[x.name,x.keyword,records?(state.leads||[]).find(l=>l.id===x.leadId)?.name:'',text(x)].join(' ').toLowerCase().includes(productSearch.toLowerCase()))&&(!productStatus||status(x)===productStatus));
 const heading=sources?'采集数据':records?'发布记录':'客户工作台';
 const descriptions=sources?'保留评论原话、所属笔记和采集来源。':records?'每次提交单独记录。':'先看客户需求和跟进阶段。';
 const kpis=sources?[
  ['累计原文信号',all.length,'var(--ink)'],
  ['可跟进高价值',all.filter(l=>l.analysis?.value==='可跟进').length,'var(--rose)'],
  ['待 AI 分析',all.filter(l=>!l.analysis).length,'var(--amber)'],
  ['已排除水词/非目标',all.filter(l=>l.analysis?.value==='无效').length,'var(--muted)']
 ]:records?[
  ['累计提交评论',all.length,'var(--ink)'],
  ['平台核验成功',all.filter(x=>x.status==='已核验成功').length,'var(--sage)'],
  ['自动回读核验中',all.filter(x=>['结果未知','执行器报告成功'].includes(x.status)&&!x.verificationClosedAt).length,'var(--amber)'],
  ['待发送草稿',all.filter(x=>x.status==='待发送').length,'var(--rose)']
 ]:[
  ['去重客户总数',all.length,'var(--ink)'],
  ['高意向可跟进',all.filter(c=>customerSignal(c)?.analysis?.value==='可跟进').length,'var(--rose)'],
  ['已触达 / 已回复',all.filter(c=>['已触达','已回复','有效咨询','预约试听','已成交'].includes(c.stage)).length,'var(--sage)'],
  ['待 AI 判断',all.filter(c=>!customerSignal(c)?.analysis).length,'var(--amber)']
 ];
 const totalKpi=Math.max(1,all.length);
 const ribbon='<div class="data-kpi-ribbon">'+kpis.map(([k,v,c])=>'<div class="kpi-tile spot" style="--tile-color:'+c+'"><div class="kpi-top"><span>'+k+'</span><strong data-count="'+v+'">'+v+'</strong></div><div class="kpi-bar"><i style="width:'+Math.min(100,Math.max(v?10:3,Math.round(v/totalKpi*100)))+'%;background:'+c+'"></i></div></div>').join('')+'</div>';
 return title(heading,descriptions)+ribbon+(records&&(executionScope||dashboardExecutionId)?'<div class="scope-banner"><span>当前仅显示选定任务或记录</span><button data-page="deliveries">查看全部发布</button></div>':'')+(!sources&&!records&&campaignScope?'<div class="scope-banner"><span>当前仅显示本轮任务客户</span><button data-clear-customer-scope>查看全部客户</button></div>':'')+'<div class="product-toolbar"><form id="product-filter"><input name="query" aria-label="搜索原文或用户" placeholder="搜索昵称、关键词或原话…" value="'+esc(productSearch)+'"><select name="status" aria-label="筛选状态"><option value="">全部状态</option>'+[...new Set(all.map(status))].map(s=>'<option '+(s===productStatus?'selected':'')+'>'+esc(s)+'</option>').join('')+'</select><button>筛选</button>'+(productSearch||productStatus?'<button type="button" data-reset-product-filter>重置</button>':'')+'</form><div class="toolbar-meta">'+(!sources&&!records?'<button class="primary" data-analyze-customers>分析未判断客户</button>':'')+'<span class="record-total">共 <b>'+rows.length+'</b> 条</span></div></div>'+dataRecordList(kind,rows.slice(0,productLimit))+(rows.length>productLimit?'<button class="load-more" data-product-more>继续显示 50 条</button>':'')+(sources?collectionRegister():'');
}
document.addEventListener('submit',e=>{if(e.target.id!=='product-filter')return;e.preventDefault();const f=new FormData(e.target);productSearch=String(f.get('query')||'');productStatus=String(f.get('status')||'');productLimit=50;render();});
document.addEventListener('change',e=>{if(e.target.closest('#product-filter')&&e.target.name==='status'){productStatus=e.target.value;productLimit=50;render();}if(e.target.closest('#feedback-filter')&&e.target.name==='account'){feedbackAccount=e.target.value;render();}});
document.addEventListener('click',e=>{
 if(e.target.closest('[data-product-more]')){productLimit+=50;render();}
 if(e.target.closest('[data-reset-product-filter]')){productSearch='';productStatus='';productLimit=50;render();}
});

function formatNetworkBadge(net){
 if(!net)return '待体检';
 if(!net.ok)return '发现异常';
 return (net.issues||[]).length?'直连可达':'网络正常';
}

function cleanNetDetail(raw){
 const s=String(raw||'').replace(/（公共 DNS：[^）]+）/g,'');
 const parts=s.split('。');
 if(parts[0]&&parts[0].includes('→')&&parts[0].length>68){
  const doms=parts[0].split('；');
  parts[0]=doms.slice(0,2).join('；')+(doms.length>2?` 等 ${doms.length} 个域名`:'');
 }
 return parts.join('。');
}

function renderNetworkStatus(net){
 const issues=net?.issues||[];
 if(!issues.length){
  return net
   ?'<div class="mc-status-line"><span>直连与 DoH 加密解析</span><small>无 Clash 残留代理 / 无 198.18 污染</small></div>'
   :'<div class="mc-status-line"><span>扫码前网络自检</span><small>专治 Clash 残留代理或 DNS 500 报错</small></div>';
 }
 return '<div class="net-issue-list">'+issues.map(i=>{
  const clean=cleanNetDetail(i.detail);
  return `<div class="net-issue-card ${i.level==='warn'?'is-warn':''}" title="${esc(clean)}"><b>${esc(i.title)}</b><p>${esc(clean)}</p></div>`;
 }).join('')+'</div>';
}

function formatLogExtraSummary(extra){
 if(!extra||typeof extra!=='object')return '';
 const tags=[];
 if(extra.customerName)tags.push('客户：'+extra.customerName);
 if(extra.accountName)tags.push('账号：'+extra.accountName);
 if(extra.platform)tags.push('平台：'+(extra.platform==='douyin'?'抖音':'小红书'));
 if(extra.customerComment)tags.push('原话：'+String(extra.customerComment).slice(0,40));
 if(extra.replyContent||extra.content)tags.push('正文：'+String(extra.replyContent||extra.content).slice(0,45));
 if(extra.evidence)tags.push('证据：'+String(extra.evidence).slice(0,36));
 return tags.join(' · ');
}

function renderLogRows(logs,max=30,compact=false){
 const list=(logs||[]).slice(0,max);
 if(!list.length)return '<div class="empty-state">暂无匹配的日志记录</div>';
 return `<div class="mc-log-terminal ${compact?'is-compact':''}">`+list.map((r,idx)=>{
  const lv=String(r.level||'info').toLowerCase();
  const lvCls=lv==='error'||lv==='fatal'?'mc-lv-error':lv==='warn'?'mc-lv-warn':'mc-lv-info';
  const summary=formatLogExtraSummary(r.extra);
  const keepKey='log:'+esc(r.id||idx);
  const extraHtml=r.extra?`<details class="mc-log-extra" data-keep="${esc(keepKey)}" style="margin-top:4px;padding:6px 10px"><summary style="font-size:11.5px;color:var(--muted)">${esc(summary||'查看完整上下文与原始字段')} ▾</summary><pre style="margin:6px 0 0;font-size:11.5px;max-height:220px;overflow:auto">${esc(JSON.stringify(r.extra,null,2))}</pre></details>`:'';
  if(compact){
   return `<div class="mc-log-row is-compact"><div class="mc-log-meta"><span class="mc-lv ${lvCls}">${esc(lv)}</span><span class="mc-log-src">[${esc(r.source||'app')}]</span><span class="mc-log-dev" title="${esc(r.deviceName||r.deviceId||'本机')}">${esc(r.deviceName||r.deviceId||'本机')}</span><span class="mc-log-time">${esc(time(r.at))}</span></div><div class="mc-log-msg">${esc(r.msg||'')}${extraHtml}</div></div>`;
  }
  return `<div class="mc-log-row"><span class="mc-log-time">${esc(time(r.at))}</span><span class="mc-log-dev" title="${esc(r.deviceName||r.deviceId||'本机')}">${esc(r.deviceName||r.deviceId||'本机')}</span><span class="mc-lv ${lvCls}">${esc(lv)}</span><span class="mc-log-src">[${esc(r.source||'app')}]</span><span class="mc-log-msg">${esc(r.msg||'')}${extraHtml}</span></div>`;
 }).join('')+'</div>';
}

function hotPostsWorkspace(){
 return title('热帖持续蹲守池','自动把产出买方或收到追问的爆款选课帖纳入蹲守池，定时只刷最新评论抢首评。')+hotPostsCardHtml();
}

function seedingWorkspace(){
 const plans=state.seedingPlans||[];
 const tpls=state.seedingTemplates||[];
 const accs=state.accounts||[];
 return title('自营帖多账号双簧控评','粘贴自营小红书或抖音帖子链接，系统自动分配不同独立沙箱账号，按 4 步双簧漏斗随机错峰 3–15 分钟接力盖楼。')+`
  <section class="panel spot" style="margin-bottom:14px">
   <div class="panel-head"><div><h2>发起新的自营帖双簧控评</h2><p>自动避开同分钟扎堆，Step 1 发出后自动拿到评论 ID，后续步骤精准接力到 1 楼楼中楼（内置冲鸭合规红线校验）。</p></div></div>
   <form id="seeding-create-form" class="form-grid" style="margin-top:10px">
    <label style="grid-column:1/-1"><span>自营帖子链接（小红书笔记或抖音视频链接）</span><input name="url" required placeholder="https://www.xiaohongshu.com/explore/... 或 https://www.douyin.com/video/..."></label>
    <label><span>双簧剧本模板</span><select name="templateId">${tpls.map(t=>`<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select></label>
    <label><span>备注标题（可选）</span><input name="title" placeholder="例如：东京留子零基础过N2分享帖"></label>
    <div class="form-actions" style="grid-column:1/-1"><button class="primary" type="submit">启动错峰双簧控评</button><span class="muted">当前已登记可用账号：小红书 ${accs.filter(a=>a.platform!=='douyin'&&a.enabled!==false).length} 个 · 抖音 ${accs.filter(a=>a.platform==='douyin'&&a.enabled!==false).length} 个</span></div>
   </form>
  </section>
  <section class="panel">
   <div class="panel-head"><div><h2>双簧控评执行队列（${plans.length}）</h2><p>后台每 20 秒自动检查到期步骤串行发送，也可手动点「立即发送」跳过等待。</p></div></div>
   ${plans.length?plans.map(p=>`
    <div class="card" style="margin-top:12px;padding:14px;border:1px solid var(--line);border-radius:12px">
     <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
      <div><b>${esc(p.title)}</b> <span class="badge">${p.platform==='douyin'?'抖音':'小红书'}</span> <span class="badge">${esc(p.templateName)}</span> <span class="badge">${esc(p.paused?'已暂停':p.status)}</span></div>
      <div class="form-actions">
       ${p.status==='进行中'?`<button type="button" data-seeding-pause="${esc(p.id)}" data-paused="${p.paused?'false':'true'}">${p.paused?'继续执行':'暂停'}</button><button type="button" data-seeding-cancel="${esc(p.id)}">取消计划</button>`:''}
      </div>
     </div>
     <div class="muted" style="font-size:12px;margin:4px 0 10px;word-break:break-all">${esc(p.url)}</div>
     <div style="display:grid;gap:8px">
      ${(p.steps||[]).map(st=>`
       <div style="padding:10px;border-radius:8px;background:var(--surface-2,rgba(0,0,0,.03));display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
        <div style="flex:1;min-width:240px">
         <div style="font-size:12.5px"><b>第 ${esc(st.index)} 步 · ${esc(st.roleLabel)}</b> · 执行账号：<b>${esc(st.accountName)}</b>（${esc(st.accountSlot||'default')}）· ${st.replyToStep>0?`回复第 ${esc(st.replyToStep)} 步楼中楼`:'发主帖 1 楼'} · 计划时间：${esc(time(st.scheduledAt))}</div>
         <div style="margin-top:4px">${esc(st.content)}</div>
         ${st.error?`<div style="color:var(--danger,#d93025);font-size:12px;margin-top:4px">失败原因：${esc(st.error)}</div>`:''}
         ${st.commentId?`<div class="muted" style="font-size:11.5px;margin-top:2px">回执评论 ID：${esc(st.commentId)}</div>`:''}
        </div>
        <div style="display:flex;align-items:center;gap:8px">
         <span class="badge">${esc(st.status)}</span>
         ${['待执行','失败'].includes(st.status)&&p.status==='进行中'?`<button type="button" data-seeding-run="${esc(p.id)}" data-step="${esc(st.index)}">立即发送</button>`:''}
        </div>
       </div>
      `).join('')}
     </div>
    </div>
   `).join(''):'<p class="muted" style="margin-top:10px">暂无双簧控评计划。在上方粘贴一篇自营帖链接即可自动排班错峰盖楼。</p>'}
  </section>
 `;
}

function masterConsolePage(){
 const xs=state.executions||[],jobs=state.campaigns||[],custs=state.customers||[],hp=state.hotPosts||[];
 const pending=(state.followups||[]).filter(x=>x.status==='待处理');
 const totalReplies=(state.events||[]).filter(e=>e.action==='收到回复').length;
 const verified=xs.filter(x=>x.status==='已核验成功'&&x.lastCommentVisible!==false).length;
 const pendingExecs=xs.filter(x=>['待发送','发送中'].includes(x.status)).length;
 const unresolved=xs.filter(x=>['结果未知','执行器报告成功'].includes(x.status)&&!x.verificationClosedAt).length;
 const valuableCusts=custs.filter(c=>customerSignal(c)?.analysis?.value==='可跟进').length;
 const hub=state.hub||{devices:[],totals:{},sharedConfig:{},recentLogs:[],diagnostics:[],lockedCount:0};
 const devs=hub.devices||[];
 const onlineDevs=Math.max(1,Number(hub.totals?.devicesOnline||devs.filter(d=>d.online).length||1));
 const totalDevs=Math.max(1,Number(hub.totals?.devicesTotal||devs.length||1));
 const errors24h=Number(hub.totals?.errors24h||0);
 const wl=state.whitelist||{teamAccounts:[],ignoredUsers:[],syncedAccounts:[],syncedContactedCount:0,sharedConfig:{}};
 const teamAccCount=(state.accounts||[]).length+(wl.teamAccounts||[]).length+(wl.syncedAccounts||[]).length;
 const lockedCount=Math.max(Number(hub.lockedCount||0),Number(wl.syncedContactedCount||0));
 const protectedTotal=teamAccCount+(wl.ignoredUsers||[]).length+lockedCount;

 const check=state.executor?.lastCheck;
 const xhsOk=!!check?.loggedIn||(state.accounts||[]).some(a=>a.status==='已验证登录'&&a.platform!=='douyin');
 const xhsLabel=check?.loggedIn?('已登录 · '+(check.username||'小红书')):check?.connected?'待扫码登录':'未连接';
 const dy=state.douyin?.lastCheck;
 const dyLabel=dy?.loggedIn?('已登录 · '+(dy.username||'抖音')):dy?.connected?'已打开 · 待扫码':'待扫码登录';
 const net=state.network;
 const netState=formatNetworkBadge(net);
 const netSummary=renderNetworkStatus(net);
 const s=state.settings||{},w=state.workflow||{jobs:[]},nf=state.notifications||{enabled:true,desktopNotify:true};
 const paceText=!w.enabled?'自动发布已暂停':(w.maxIntervalSeconds>0?`${esc(w.minIntervalSeconds)}–${esc(w.maxIntervalSeconds)}s 拟人间隔`:'极速立即发送');

 const master=isMasterConsole();
 const kpiIcons=[
  '<svg viewBox="0 0 24 24" fill="none"><path d="M12 2.8l7.5 3.4v5.3c0 4.8-3.1 8.6-7.5 9.8-4.4-1.2-7.5-5-7.5-9.8V6.2L12 2.8z" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/><path d="M8.8 12.1l2.2 2.2 4.4-4.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  '<svg viewBox="0 0 24 24" fill="none"><circle cx="9.5" cy="7.5" r="3.5" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="1.75"/><path d="M3.5 19.5c0-3 2.7-5 6-5s6 2 6 5" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/><path d="M18.2 7.5l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8.8-1.9z" fill="currentColor"/></svg>',
  '<svg viewBox="0 0 24 24" fill="none"><path d="M4.5 6.5A3 3 0 0 1 7.5 3.5h9a3 3 0 0 1 3 3v6.5a3 3 0 0 1-3 3H11l-4 3.5V16h-.5a2 2 0 0 1-2-2V6.5z" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/><path d="M8.5 9.5h7M8.5 12.5h4.5" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/></svg>',
  '<svg viewBox="0 0 24 24" fill="none"><rect x="3" y="4" width="18" height="12" rx="2.8" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="1.75"/><path d="M8.5 20h7M12 16v4" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/><circle cx="12" cy="10" r="2" fill="currentColor"/></svg>'
 ];
 const sparkPaths=[
  'M2 22 C 18 19, 26 12, 42 14 C 58 16, 68 6, 86 8 C 98 9, 108 3, 118 4',
  'M2 24 C 20 20, 32 18, 48 11 C 64 4, 78 13, 94 7 C 106 3, 112 5, 118 2',
  'M2 18 C 16 22, 30 14, 46 16 C 62 18, 76 8, 92 10 C 104 12, 110 5, 118 6',
  'M2 20 C 18 15, 34 17, 50 12 C 66 7, 82 11, 98 6 C 108 4, 113 4, 118 3'
 ];
 const kpiTiles=[
  ['平台已核验评论',verified,`待发 ${pendingExecs} · 核验中 ${unresolved}`,'deliveries','#10b981',0],
  ['高意向可跟进买方',valuableCusts,`去重客户库 ${custs.length} 人`,'customers','#f43f5e',1],
  ['待处理客户追问',pending.length,`累计收到追问 ${totalReplies} 条`,'feedback','#f59e0b',2],
  master?['在线设备 / 蹲守热帖',`${onlineDevs}/${totalDevs} · ${hp.length}`,`24h 错误 ${errors24h} · 防撞保护 ${protectedTotal}`,'team','#6366f1',3]:['持续蹲守热帖',hp.length,`累计原文 ${(state.leads||[]).length} · 防撞 ${protectedTotal}`,'hotposts','#6366f1',3]
 ];
 const heroRibbon='<div class="mc-kpi-4">'+kpiTiles.map(([label,val,sub,targetPage,accent,idx])=>{
  const isNum=typeof val==='number';
  return `<button type="button" class="mc-kpi-card spot holo-card" data-page="${targetPage}" style="--mc-accent:${accent}">
   <span class="holo-foil" aria-hidden="true"></span><span class="holo-glare" aria-hidden="true"></span>
   <div class="mc-kpi-top">
    <span class="mc-kpi-ico" aria-hidden="true">${kpiIcons[idx]}</span>
    <span class="mc-kpi-label">${label}</span>
    <span class="setup-arrow">↗</span>
   </div>
   <div class="mc-kpi-mid">
    <strong class="mc-kpi-val"${isNum?` data-count="${val}"`:''}>${esc(val)}</strong>
    <svg class="mc-spark" viewBox="0 0 120 28" preserveAspectRatio="none" aria-hidden="true"><path d="${sparkPaths[idx]}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
   </div>
   <div class="mc-kpi-sub"><span>${esc(sub)}</span></div>
  </button>`;
 }).join('')+'</div>';

 const activePreset=!w.enabled?'paused':w.maxIntervalSeconds>=120?'safe':w.maxIntervalSeconds>0?'balanced':'fast';
 const readyBar=`<section class="mc-ready-bar" aria-label="运行就绪状态">
  <div class="mc-ready-items">
   <div class="mc-ready-item">
    <span class="dot ${xhsOk?'ok':'warn'}"></span>
    <div class="mc-ready-meta"><small>小红书</small><b>${esc(check?.loggedIn?(check.username||'已登录'):xhsOk?'已绑定':'待扫码')}</b></div>
    <button type="button" class="mc-mini-btn" data-exec-action="qrcode">扫码</button>
    <button type="button" class="mc-mini-btn is-ghost" data-exec-action="status">检测</button>
   </div>
   <div class="mc-ready-item">
    <span class="dot ${dy?.loggedIn?'ok':'warn'}"></span>
    <div class="mc-ready-meta"><small>抖音 Edge</small><b>${esc(dy?.loggedIn?(dy.username||'已登录'):'待扫码')}</b></div>
    <button type="button" class="mc-mini-btn" data-douyin-action="open">扫码</button>
    <button type="button" class="mc-mini-btn is-ghost" data-douyin-action="status">检测</button>
   </div>
   <div class="mc-ready-item">
    <span class="dot ${w.enabled?'ok':'warn'}"></span>
    <div class="mc-ready-meta"><small>发布节奏</small><b>${esc(paceText)}</b></div>
    <div class="mc-seg-group" role="group" aria-label="运行模式">
     <button type="button" class="mc-seg ${activePreset==='safe'?'is-on':''}" data-apply-preset="safe" title="60-150s 拟人间隔">养号</button>
     <button type="button" class="mc-seg ${activePreset==='balanced'?'is-on':''}" data-apply-preset="balanced" title="30-75s 高效间隔">高效</button>
     <button type="button" class="mc-seg ${activePreset==='fast'?'is-on':''}" data-apply-preset="fast" title="0等待立即发送">极速</button>
    </div>
   </div>
   <div class="mc-ready-item">
    <span class="dot ${net?.ok===false?'warn':'ok'}"></span>
    <div class="mc-ready-meta"><small>网络与防撞</small><b>${esc(netState)} · ${protectedTotal} 项</b></div>
    <button type="button" class="mc-mini-btn is-ghost" data-network-action="diagnose">体检</button>
    <button type="button" class="mc-mini-btn is-ghost" data-workflow-run>跑队列</button>
   </div>
  </div>
  <div class="mc-drawer">
   <div id="login-qr" role="status"></div>
   <div id="douyin-status" role="status"></div>
   <div id="network-status" style="display:none">${netSummary}</div>
  </div>
 </section>`;

 const quickGoals=[
  ['日语零基础报班','寻找想报日语零基础入门网课或发音纠音班的准学员，排除求免费资料和同行'],
  ['日语一对一私教','寻找正在对比日语一对一私教、询问课时价格或大班踩坑想换老师的买方'],
  ['JLPT 考级冲刺','寻找备考 JLPT N3/N2/N1 想报冲刺班或保过督学课的考生'],
  ['韩语零基础报班','寻找想报韩语零基础四十音入门、收音连音纠音网课的准学员，排除求免费资料和同行'],
  ['韩语一对一私教','寻找正在对比韩语一对一私教、询问课时价格或大班踩坑想换老师的买方'],
  ['TOPIK 考级 / 留学','寻找备考韩语 TOPIK 考级冲刺、延世体系或赴韩留学培训课程的学生及家长']
 ];
 const isPairedClient=!master&&!!state.reporting?.paired;
 const syncStamp=state.reporting?.sentAt?time(state.reporting.sentAt)+' 同步':'等待首次同步';
 const heroPillHtml=master
  ?`<div class="aurora-eyebrow"><span class="live-dot"></span><span>主控指挥舱 · ${onlineDevs}/${totalDevs} 台设备在线</span></div>`
  :(isPairedClient
   ?`<button type="button" class="aurora-eyebrow is-clickable" data-report-now title="点击立即手动同步本机数据到主控机"><span class="live-dot"></span><span>已连主控 · ${esc(syncStamp)} · 点此同步</span></button>`
   :`<div class="aurora-eyebrow"><span class="live-dot"></span><span>独立运营工作台 · 双平台持久化引擎</span></div>`);
 const auroraHero=`<section class="aurora-hero miku-holo holo-card spot beam-card">
  <span class="miku-art" aria-hidden="true"></span>
  <span class="holo-foil miku-foil" aria-hidden="true"></span>
  <span class="holo-glare miku-glare" aria-hidden="true"></span>
  <div class="aurora-mesh" aria-hidden="true"><i></i><i></i></div>
  <div class="aurora-head">
   ${heroPillHtml}
   <div class="aurora-head-actions">${setupNotice()}<button type="button" class="aurora-link" data-page="collect">全部任务 (${jobs.length}) →</button></div>
  </div>
  <div class="aurora-title">
   <h2 class="shiny-text">发起 AI 找客任务</h2>
   <p>支持日语与韩语全链路获客，自动采集评论区、筛掉同行水军，精准锁定高意向买方</p>
  </div>
  <form id="campaign-goal" class="aurora-composer">
   <div class="aurora-input-wrap">
    <svg class="aurora-search-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
    <input id="campaign-goal-text" name="goal" required maxlength="2000" placeholder="描述你想找的客户，如：寻找正在咨询日语/韩语一对一网课、比价或避雷的真实买方…" value="${esc(goalText)}">
    <button class="primary aurora-go magnet-btn star-btn">生成查找方案 <span class="kbd">↵</span></button>
   </div>
   <div class="aurora-chips">${quickGoals.map(([label,g])=>`<button type="button" class="chip aurora-chip" data-goal-example="${esc(g)}">${esc(label)}</button>`).join('')}</div>
  </form>
  <div id="campaign-preview">${campaignPreview?planPreview(campaignPreview):''}</div>
  ${readyBar}
 </section>`;

 const recentCampaigns=`<section class="panel spot mc-panel">
  <div class="panel-head"><div><h2>最近任务</h2><p>实时采集、AI 判客与评论核验进度</p></div><div class="form-actions"><button type="button" data-page="collect">全部 (${jobs.length}) →</button></div></div>
  ${productTable(['关键词 / 目标','状态','进度','操作'],jobs.slice().sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||''))).slice(0,6).map(j=>{
   const pct=j.targetCount?Math.min(100,Math.round(((j.verified??0)/j.targetCount)*100)):(j.verified?100:0);
   return `<tr><td><b>${esc(j.keyword)}</b><p class="text-preview">${esc(j.goal)}</p></td><td><span class="state-chip ${j.status==='目标已完成'?'state-success':j.paused?'state-warning':'state-neutral'}">${esc(j.status)}</span></td><td class="cell-mono"><div class="mc-prog"><span><strong>${esc(j.verified??0)}</strong> / ${esc(j.targetCount||'不限')}</span><i class="mc-prog-bar"><b style="width:${pct}%"></b></i></div></td><td><div class="record-row-actions"><button type="button" data-campaign-toggle="${esc(j.id)}" data-paused="${!j.paused}">${j.paused?'继续':'暂停'}</button><button type="button" data-campaign-review="${esc(j.id)}">评论</button><button type="button" data-campaign-customers="${esc(j.id)}">客户</button></div></td></tr>`;
  }))}
 </section>`;

 const feedbackRows=(state.feedback||[]).filter(x=>(x.replies||[]).length>0).slice(0,4);
 const inboxCard=`<section class="panel spot mc-panel">
  <div class="panel-head"><div><h2>客户新追问</h2><p>评论下收到新回复自动置顶提醒</p></div><div class="form-actions"><button type="button" data-run-monitor>读新回复</button><button type="button" class="link" data-page="feedback">收件箱 (${pending.length}) →</button></div></div>
  ${pending.length?pending.slice(0,4).map(t=>`<article class="followup-card"><div class="row"><b>${esc(t.reason||'收到客户新回复')}</b>${badge('待跟进')}<small style="margin-left:auto">${esc(name(t.accountId))}</small></div><p class="text-preview">${esc(t.content||'客户已回复，请尽快跟进')}</p><form class="feedback-done row" data-id="${esc(t.id)}"><input name="note" placeholder="记录沟通结果或微信号…"><button class="primary">完成</button><button type="button" data-customer="${esc(t.userId)}">档案</button></form></article>`).join(''):(feedbackRows.length?feedbackRows.map(x=>{const last=(x.replies||[]).at(-1);return `<div class="action-line"><div><b>${esc(x.targetName||'客户')}</b>：${esc(last?.content||x.content||'')} <small>${time(last?.at||x.lastReadAt)}</small></div><button type="button" data-page="feedback">查看 →</button></div>`;}).join(''):'<div class="empty-state"><b>暂无待处理的客户追问</b><small>系统自动巡检已发评论下的新回复，有追问将立刻弹窗提醒</small></div>')}
 </section>`;

 const logRate=Number(hub.totals?.logUploadRate??state.logShipping?.successRate??100);
 const displayDevs=devs.length?devs:[{
  deviceId:'local',
  deviceName:state.reporting?.deviceName||'本机总控工作站',
  online:true,
  receivedAt:new Date().toISOString(),
  xhs:{loggedIn:xhsOk,username:check?.username||''},
  douyin:{loggedIn:!!dy?.loggedIn,username:dy?.username||''},
  network:{ok:net?.ok!==false},
  logUploadRate:Number(state.logShipping?.successRate??100),
  errors24h:0
 }];
 let savedMcTab='';try{savedMcTab=sessionStorage.getItem?.('lead-mc-subtab')||'';}catch{}
 const mcSubTab=savedMcTab||(master?'team':'hotposts');
 const hotTabBody=`<form id="hot-post-pin-form" class="row" style="margin-bottom:10px">
   <input name="url" required placeholder="粘贴小红书笔记链接或抖音视频链接加入蹲守…">
   <button>加入蹲守</button>
  </form>
  ${hp.length?hp.slice(0,4).map(p=>`<div class="mc-compact-row"><div class="mc-compact-main"><b>${esc(p.title)}</b><small>${p.platform==='douyin'?'抖音':'小红书'} · ${esc(p.buyerCount||0)} 买方 / ${esc(p.replyCount||0)} 追问 · ${p.lastPolledAt?time(p.lastPolledAt):'待刷新'}</small></div><div class="mc-compact-ops"><button type="button" class="mc-mini-btn" data-hot-poll="${esc(p.feedId)}">刷新</button>${hotPostLink(p.url)}</div></div>`).join(''):'<div class="empty-state"><b>暂无蹲守热帖</b><small>粘贴爆款帖链接，定时刷最新评论抢首评</small></div>'}`;
 const teamTabBody=master?`<div class="mc-device-grid">
   ${displayDevs.slice(0,4).map(d=>`<div class="mc-device-row"><div><span class="online-pulse ${d.online?'is-on':''}"></span><b>${esc(d.deviceName||d.hostname||d.deviceId)}</b></div><div class="mc-device-meta">${badge(d.xhs?.loggedIn?'小红书在线':'小红书未登')}${badge(d.douyin?.loggedIn?'抖音在线':'抖音未登')}${d.errors24h?`<span class="state-chip state-danger">${esc(d.errors24h)} 错误</span>`:''}</div></div>`).join('')}
  </div>
  <div style="margin-top:10px">${renderLogRows(hub.recentLogs||[],6,true)}</div>`:`${productTable(['目标客户','回复正文','状态'],xs.slice(-5).reverse().map(x=>{const l=(state.leads||[]).find(l=>l.id===x.leadId)||{};return `<tr><td><b>${esc(l.name||'客户')}</b></td><td><p class="text-preview">${esc(x.content||'')}</p></td><td>${badge(executionResult(x))}</td></tr>`;}))}`;

 const rightMonitorCard=`<section class="panel spot mc-panel">
  <div class="panel-head">
   <div class="mc-seg-group" role="tablist">
    <button type="button" class="mc-seg ${mcSubTab==='team'?'is-on':''}" data-mc-subtab="team">${master?`设备与日志 (${onlineDevs}/${totalDevs})`:`最新发评 (${xs.length})`}</button>
    <button type="button" class="mc-seg ${mcSubTab==='hotposts'?'is-on':''}" data-mc-subtab="hotposts">热帖蹲守 (${hp.length})</button>
   </div>
   <div class="form-actions">${mcSubTab==='hotposts'?'<button type="button" class="link" data-page="hotposts">管理热帖 →</button>':`<button type="button" class="link" data-page="${master?'team':'deliveries'}">${master?'日志中心 →':'全部记录 →'}</button>`}</div>
  </div>
  ${mcSubTab==='hotposts'?hotTabBody:teamTabBody}
 </section>`;

 const clientPairBanner=(!master&&!state.reporting?.paired)?lanPairCardHtml({compact:true}):'';
 return `<h1 class="sr-only">${master?'总控台':'工作台'}</h1>`+clientPairBanner+auroraHero+heroRibbon+`<div class="mc-ops-deck"><div class="mc-ops-col">${recentCampaigns}</div><div class="mc-ops-col">${inboxCard}${rightMonitorCard}</div></div>`;
}

function teamWorkspace(){
 if(!isMasterConsole()){
  return title('运营工作台','当前为员工分机模式')+'<div class="empty-state"><b>当前为员工分机工作台</b><small>团队汇总数据、全局配置下发与集中日志仅在管理员主控机可见</small></div>';
 }
 const hub=state.hub||{devices:[],totals:{},sharedConfig:{},recentLogs:[],diagnostics:[],lockedCount:0,lanIps:[],clientConfigTemplate:''};
 const devs=hub.devices||[];
 const sh=hub.sharedConfig||{teamAccounts:[],ignoredUsers:[],peerKeywords:[],webhookUrl:''};
 const wl=state.whitelist||{teamAccounts:[],ignoredUsers:[],syncedAccounts:[],syncedContactedCount:0};
 const logsToRender=hubFilteredLogs!==null?hubFilteredLogs:(hub.recentLogs||[]);
 const t=hub.totals||{};
 const onlineCount=Math.max(1,Number(t.devicesOnline||devs.filter(d=>d.online).length||1));
 const totalDevs=Math.max(1,Number(t.devicesTotal||devs.length||1));
 const totalVerified=Math.max(Number(t.verifiedComments||0),(state.executions||[]).filter(x=>x.status==='已核验成功').length);
 const totalReplies=Math.max(Number(t.replies||0),(state.events||[]).filter(e=>e.action==='收到回复').length);
 const totalValuable=Math.max(Number(t.valuable||0),(state.leads||[]).filter(l=>l.analysis?.value==='可跟进').length);
 const lockedCount=Math.max(Number(hub.lockedCount||0),Number(wl.syncedContactedCount||0));

 const teamLogRate=Number(t.logUploadRate??state.logShipping?.successRate??100);
 const kpis=[
  ['在线团队设备',`${onlineCount} / ${totalDevs}`,'每 30 秒自动同步心跳与日志','var(--sage)'],
  ['日志完整性校验',`${teamLogRate}%`,'精确字节偏移 + 轮转续传（0 漏传）','var(--sage)'],
  ['团队已核验评论',totalVerified,'各运营电脑平台回读核验汇总','var(--ink)'],
  ['团队收到追问',totalReplies,'评论区客户回问累计汇总','var(--amber)'],
  ['团队高意向买方',totalValuable,'AI 核实原话证据的可跟进买方','var(--rose)'],
  ['跨电脑防撞客户锁',lockedCount,`24h 团队错误 ${Number(t.errors24h||0)} 条`,'var(--ink)']
 ];
 const hero='<div class="mc-hero-ribbon">'+kpis.map(([k,v,sub,c])=>`<div class="mc-kpi-card spot" style="--mc-accent:${c}"><div class="mc-kpi-head"><span>${k}</span></div><strong class="mc-kpi-val">${esc(v)}</strong><div class="mc-kpi-sub"><span>${esc(sub)}</span></div></div>`).join('')+'</div>';

 const localHash=hub.localManifest?.bundleHash||'';
 const pushedRel=sh.updateRelease||null;
 const pushLabel=pushedRel&&pushedRel.bundleHash===localHash?`已推送最新 (#${localHash})`:`推送更新到所有分机 (#${localHash||'—'})`;
 const devTable=`<section class="panel spot">
  <div class="panel-head"><div><h2>团队运营电脑与产出矩阵</h2><p>汇总所有接入电脑的小红书/抖音登录状态、日志完整性校验、网络体检与业务产出；支持一键将本机最新代码热推送给所有分机（30 秒内自动生效）</p></div><div class="form-actions"><button type="button" class="primary magnet-btn star-btn" data-push-update>${esc(pushLabel)}</button><button type="button" data-flush-all-sync>立即同步本机数据与日志</button><button type="button" data-upload-diagnostics>上传本机诊断包</button>${devs.some(d=>!d.online)?'<button type="button" data-prune-offline-devices>清理离线设备</button>':''}</div></div>
  <div class="record-table-scroll">${productTable(['设备 / 心跳','日志完整度','双平台账号','网络体检','累计产出','24h 异常'],(devs.length?devs:[{
   deviceId:'local',deviceName:state.reporting?.deviceName||'本机总控工作站',hostname:'本机',version:state.version||'',online:true,receivedAt:new Date().toISOString(),
   logUploadRate:Number(state.logShipping?.successRate??100),logs24h:(hub.recentLogs||[]).length,
   xhs:state.executor?.lastCheck,douyin:state.douyin?.lastCheck,network:state.network?{ok:state.network.ok,summary:state.network.ok?'网络正常':'发现异常'}:null,
   stats:{verified:totalVerified,replies:totalReplies,valuable:totalValuable},errors24h:0,warns24h:0
  }]).map(d=>`<tr>
   <td><div class="dev-name-line"><span class="online-pulse ${d.online?'is-on':''}"></span><b>${esc(d.deviceName)}</b></div><small>${esc(d.hostname||'—')} · v${esc(d.version||'2.0')} · ${d.receivedAt?time(d.receivedAt):'—'}</small></td>
   <td>${badge((d.logUploadRate??100)+'% 完整')}<br><small>24h ${esc(d.logs24h||0)} 条${d.logStats?.lastSeq?` · #${esc(d.logStats.lastSeq)}`:''}</small></td>
   <td><div class="dev-plat-stack"><span class="plat-tag is-xhs">小红书</span> ${badge(d.xhs?.loggedIn?(d.xhs.username||'已登录'):'未登录')} <button type="button" class="link" data-remote-qr="${esc(d.deviceId)}" data-remote-plat="xhs" data-remote-name="${esc(d.deviceName)}">远程扫码</button></div><div class="dev-plat-stack"><span class="plat-tag is-dy">抖音</span> ${badge(d.douyin?.loggedIn?(d.douyin.username||'已登录'):'未登录')} <button type="button" class="link" data-remote-qr="${esc(d.deviceId)}" data-remote-plat="douyin" data-remote-name="${esc(d.deviceName)}">远程扫码</button></div>${d.xhs?.error||d.douyin?.error?`<div class="record-error">${esc(d.xhs?.error||d.douyin?.error)}</div>`:''}</td>
   <td><span title="${esc(cleanNetDetail(d.network?.summary||''))}">${badge(d.network?.ok===false?'发现异常':d.network?.ok===true?'直连正常':'待体检')}</span><br><small class="net-brief" title="${esc(cleanNetDetail(d.network?.summary||''))}">${esc(d.network?.ok===false?'需排查代理':/代理|TUN/i.test(d.network?.summary||'')?'规则模式可达':'网络畅通')}</small></td>
   <td class="cell-mono"><b>${esc(d.stats?.verified??0)}</b> 评 / <b>${esc(d.stats?.replies??0)}</b> 追问<br><small>高意向 ${esc(d.stats?.valuable??0)} 人</small></td>
   <td class="cell-mono">${d.errors24h?`<span class="state-chip state-danger">${esc(d.errors24h)} 错误</span>`:badge('0 错误')}<br><small>${esc(d.warns24h||0)} 警告</small></td>
  </tr>`))}</div>
  <div id="remote-qr-box" role="status"></div>
 </section>`;

 const autoTeamAccs=hub.autoTeamAccounts||[];
 const autoAccHtml=autoTeamAccs.length
  ?`<div class="auto-whitelist-box"><small>已自动收录全团队已登录验证账号（${autoTeamAccs.length} 个 · 换号或离线仍永久保留在自动防撞白名单中，无需手动填写）：</small><div class="chips" style="margin-top:6px">${autoTeamAccs.slice(0,24).map(a=>`<span class="state-chip state-success">${a.platform==='douyin'?'抖音':'小红书'} · ${esc(a.name||a.platformId)}${a.deviceName?' ('+esc(a.deviceName)+')':''}</span>`).join('')}</div></div>`
  :`<p class="field-hint">同事在电脑上扫码登录小红书或抖音后，系统会自动将账号收录到全团队白名单并广播下发，下方仅需补填手机小号。</p>`;
 const sharedAndJoin=`<div class="split">
  <section class="panel spot">
   <div class="panel-head"><div><h2>全团队统一下发配置</h2><p>防撞白名单、同行词与追问群机器人，保存后所有分机自动拉取同步</p></div>${badge('全局广播')}</div>
   ${autoAccHtml}
   <form id="hub-shared-form">
    <div class="form-grid">
     <label>补充手动白名单（仅填未在电脑登录的手机小号昵称或 ID；已登录号均已自动收录）
      <textarea name="teamAccounts" rows="3" placeholder="每行或逗号分隔，如：&#10;手机小号昵称1&#10;手机小号昵称2">${esc((sh.teamAccounts?.length?sh.teamAccounts:wl.teamAccounts||[]).join('\n'))}</textarea>
     </label>
     <label>免打扰客户白名单（已加微老学员、合作博主昵称或 ID，全团队永不触达）
      <textarea name="ignoredUsers" rows="3" placeholder="每行或逗号分隔，如：&#10;老学员昵称&#10;合作博主ID">${esc((sh.ignoredUsers?.length?sh.ignoredUsers:wl.ignoredUsers||[]).join('\n'))}</textarea>
     </label>
    </div>
    <div class="form-grid">
     <label>全局补充同行黑名单词（昵称或简介命中直接按同行排除）
      <textarea name="peerKeywords" rows="2" placeholder="如：日语教研组、XX日语学院">${esc((sh.peerKeywords||[]).join('\n'))}</textarea>
     </label>
     <label>全团队客户追问群机器人 Webhook（企微 / 飞书 / 钉钉群机器人地址）
      <input name="webhookUrl" type="url" placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..." value="${esc(sh.webhookUrl||state.notifications?.webhookUrl||'')}">
     </label>
    </div>
    <div class="form-actions">
     <button class="primary">保存并下发全团队</button>
     <button type="button" data-test-webhook>测试群机器人推送</button>
    </div>
   </form>
  </section>

  <section class="panel spot beam-card">
   <div class="panel-head"><div><h2>局域网自动配对与发现</h2><p>将主控机地址和 6 位接入码发给分机即可一键接入；已配对分机在主控机 DHCP 换 IP 后将自动验签热切换。</p></div>${badge((hub.lanIps||[]).length?'局域网 IP：'+hub.lanIps[0]:'本机回环')}</div>
   <div class="pair-code-card holo-card">
    <span class="holo-foil" aria-hidden="true"></span><span class="holo-glare" aria-hidden="true"></span>
    <div class="pair-code-main">
     <small>当前 6 位接入配对码</small>
     <strong class="pair-code-display${hub.pairCode?.active?'':' is-off'}">${esc(hub.pairCode?.active?formatPairCode(hub.pairCode.code):'已关闭接入')}</strong>
     <span class="muted">${esc(formatPairExpiry(hub.pairCode))}</span>
    </div>
    <div class="pair-code-actions">
     ${hub.pairCode?.active?'<button type="button" class="primary magnet-btn star-btn" data-copy-pair-code>复制配对码</button>':''}
     <button type="button" data-pair-rotate="24">换新码 (24h)</button>
     <button type="button" data-pair-rotate="168">7 天有效</button>
     <button type="button" data-pair-rotate="0">长期有效</button>
     ${hub.pairCode?.active?'<button type="button" data-pair-close>关闭接入</button>':''}
    </div>
   </div>
   <p class="field-hint">主控机签名指纹 <code>${esc(hub.hubFingerprint||"")}</code></p>
   <div class="form-actions" style="margin-top:12px">
    <button type="button" class="primary magnet-btn star-btn" data-scan-lan>扫描局域网已开项目的电脑</button>
    <button type="button" data-page="sync">本机上报设置 →</button>
   </div>
   ${lanScanPeers!==null?`<div class="lan-peer-list">${lanScanPeers.length?lanScanPeers.map(p=>`<div class="action-line"><div><b>${esc(p.deviceName||p.hostname||p.ip)}</b> <small class="cell-mono">${esc(p.ip)}:${esc(p.port||8770)}</small></div><div>${badge(p.role==='master'?'主控机':p.paired?'已接入本机':'待配对分机')}</div></div>`).join(''):'<div class="empty-state">暂未扫描到同局域网内其他开启本项目的电脑</div>'}</div>`:''}
   <details class="advanced-fold" style="margin-top:12px">
    <summary>查看或复制分机接入信息</summary>
    <p class="field-hint">将下方地址和指纹发给分机，分机在「总部同步」填写后输入配对码。</p>
    <pre class="mc-code-box" id="client-config-box">${esc(hub.clientConfigTemplate||'')}</pre>
    <div class="form-actions"><button type="button" data-copy-client-config>复制分机接入信息</button></div>
   </details>
   ${(hub.diagnostics||[]).length?`<div class="subsection-heading"><h3>最近收到的诊断快照（${hub.diagnostics.length} 份）</h3></div>`+(hub.diagnostics||[]).slice(0,4).map(d=>`<div class="action-line"><div><b>${esc(d.deviceName)}</b> · <small>${time(d.receivedAt)}</small></div><span class="muted">${esc(d.note||'系统诊断快照')}</span></div>`).join(''):''}
  </section>
 </div>`;

 const logCenter=`<section class="panel spot">
  <div class="panel-head"><div><h2>全团队集中日志与报错排查中心</h2><p>实时汇总各电脑的执行器、抖音 Edge、网络体检、评论发送与采集日志（已自动脱敏密钥）</p></div><span class="record-total">当前显示 <b>${logsToRender.length}</b> 条</span></div>
  <form id="hub-log-filter" class="log-filter-bar">
   <select name="device" aria-label="筛选设备">
    <option value="">全部设备</option>
    ${devs.map(d=>`<option value="${esc(d.deviceId)}" ${hubLogFilter.device===d.deviceId?'selected':''}>${esc(d.deviceName||d.deviceId)}</option>`).join('')}
   </select>
   <select name="level" aria-label="日志级别">
    <option value="" ${!hubLogFilter.level?'selected':''}>全部级别</option>
    <option value="warn" ${hubLogFilter.level==='warn'?'selected':''}>警告及以上 (WARN+)</option>
    <option value="error" ${hubLogFilter.level==='error'?'selected':''}>仅错误 (ERROR)</option>
   </select>
   <select name="source" aria-label="模块来源">
    <option value="">全部模块</option>
    ${['executor','douyin','network','send','collect','analysis','server','supervisor'].map(s=>`<option value="${s}" ${hubLogFilter.source===s?'selected':''}>${s}</option>`).join('')}
   </select>
   <input name="q" aria-label="搜索日志关键词" placeholder="搜索二维码 / 500 / 超时 / 防撞…" value="${esc(hubLogFilter.q||'')}">
   <button class="primary">查询日志</button>
   <button type="button" data-reset-hub-logs>重置</button>
  </form>
  ${renderLogRows(logsToRender,120)}
 </section>`;

 return title('团队与日志中心','全团队设备健康监控、防撞车白名单统一广播与集中报错排查。')+hero+devTable+sharedAndJoin+logCenter;
}

function publicationDetail(id){
 const x=(state.executions||[]).find(x=>x.id===id);if(!x)return;
 const l=(state.leads||[]).find(l=>l.id===x.leadId)||{};
 $('#detail').innerHTML='<div class="drawer-head"><div><h2>发布核验证据</h2><small>ID：'+esc(x.id)+'</small></div><button class="close" data-close>关闭</button></div><div class="detail-badges">'+badge(executionResult(x))+'</div><section class="panel"><h3>客户原话</h3><pre>'+esc(l.content||'原文未记录')+'</pre>'+sourceLink(l)+'</section><section class="panel"><h3>我方回复</h3><pre>'+esc(x.content)+'</pre></section><section class="panel"><h3>核验参数</h3><dl class="evidence-list">'+[['发言账号',name(x.accountId)],['目标评论 ID',x.commentId],['平台评论 ID',x.verifiedCommentId],['提交时间',x.finishedAt||x.createdAt?time(x.finishedAt||x.createdAt):'未记录'],['自动核验次数',x.autoVerifyAttempts??0],['下次核验',x.nextVerificationAt?time(x.nextVerificationAt):'无'],['核验结束时间',x.verificationClosedAt?time(x.verificationClosedAt):'未结束'],['独立接口结果',x.independentReadError||(x.independentVisible===true?'匹配':x.independentVisible===false?'未匹配':'尚未确认')],['未确认原因',x.verificationReason||x.verificationError||'无'],['发送错误',x.error||'无']].map(([k,v])=>'<div><dt>'+esc(k)+'</dt><dd>'+esc(v??'未记录')+'</dd></div>').join('')+'</dl></section>';
 if(!$('#detail').open)$('#detail').showModal();
}

let editingAccountId='';

function policyWorkspace(){
 const tabs=[['publish','核心策略'],['accounts','多账号沙箱与日韩IP/人设'],['monitor','回复巡检'],['budget','AI 预算'],['schedule','定时采集'],['rules','当前执行规则']];
 return title('系统设置','常用策略一键配置，高级参数按需展开。')+'<div class="subtab-bar" role="tablist" aria-label="自动化设置">'+tabs.map(([id,label])=>'<button data-settings-tab="'+id+'" class="'+(settingsTab===id?'active':'')+'">'+label+'</button>').join('')+'</div><div class="settings-main">'+({rules:rulesPanel,publish:workflowPanel,accounts:accountWorkspace,budget:analysisSettingsPanel,monitor:automationPanel,schedule:schedulesPanel}[settingsTab]||workflowPanel)()+'</div>';
}

function maskProxyDisplay(url){
 const s=String(url||'').trim();
 if(!s)return '本机国内直连';
 return s.replace(/(\/\/[^:/@]+:)([^@]+)(@)/,'$1***$3');
}

function accountWorkspace(){
 const check=state.executor?.lastCheck;
 const loginState=check?(check.loggedIn?'已扫码登录':check.connected?'已连接 · 待扫码':'执行器未连接'):'尚未检查';
 const dy=state.douyin?.lastCheck;
 const dyState=dy?.loggedIn?'已登录':dy?.connected?'已打开 · 待扫码':'未启动';
 const net=state.network;
 const netState=formatNetworkBadge(net);
 const netHtml=renderNetworkStatus(net);
 const wl=state.whitelist||{teamAccounts:[],ignoredUsers:[],syncedAccounts:[],syncedContactedCount:0};
 const syncedTags=(wl.syncedAccounts||[]).map(a=>esc(a.name||a.platformId)).filter(Boolean);
 const editAcc=(state.accounts||[]).find(a=>a.id===editingAccountId)||null;
 const slotLabel=s=>s==='slot-1'?'独立沙箱 1 号':s==='slot-2'?'独立沙箱 2 号':s==='slot-3'?'独立沙箱 3 号':'主槽位（默认）';
 const langLabel=l=>l==='ja'?'🇯🇵 日语专属':l==='ko'?'🇰🇷 韩语专属':'🌐 智能通用';
 const personaLabel=p=>p==='overseas_senior'?'✈️ 留学前辈 (日韩IP)':p==='teacher'?'👩‍🏫 专业老师/教研':'🎓 普通在读学员';

 const sandboxForm=`<section class="panel spot" style="margin-top:14px">
  <div class="panel-head"><div><h2>${editAcc?`正在编辑账号：${esc(editAcc.name)}`:'新增 / 配置独立沙箱账号（日韩家宽 IP + 专属人设）'}</h2><p>每个沙箱槽位拥有独立的浏览器目录、Cookie、端口、WebRTC 防泄露与东京/首尔时区指纹；发评时按线索语种自动匹配账号并轮流发言</p></div>${editAcc?'<button type="button" data-account-edit-cancel>取消编辑</button>':badge('多号物理隔离')}</div>
  <form id="account-sandbox-form">
   <input type="hidden" name="id" value="${esc(editAcc?.id||'')}">
   <div class="form-grid">
    <label>所属平台<select name="platform">
     <option value="xiaohongshu" ${editAcc?.platform!=='douyin'?'selected':''}>小红书</option>
     <option value="douyin" ${editAcc?.platform==='douyin'?'selected':''}>抖音</option>
    </select></label>
    <label>独立沙箱槽位（物理隔离环境）<select name="slot">
     <option value="default" ${(!editAcc?.slot||editAcc?.slot==='default')?'selected':''}>主槽位（默认环境）</option>
     <option value="slot-1" ${editAcc?.slot==='slot-1'?'selected':''}>独立沙箱 1 号（端口 19230/31 · 1536×864）</option>
     <option value="slot-2" ${editAcc?.slot==='slot-2'?'selected':''}>独立沙箱 2 号（端口 19232/33 · 1366×768）</option>
     <option value="slot-3" ${editAcc?.slot==='slot-3'?'selected':''}>独立沙箱 3 号（端口 19234/35 · 1600×900）</option>
    </select></label>
    <label>账号备注名称<input name="name" required value="${esc(editAcc?.name||'')}" placeholder="如：首尔学姐韩语号-1 / 东京日语号-2"></label>
    <label>负责语种自动路由<select name="language">
     <option value="all" ${(!editAcc?.language||editAcc?.language==='all')?'selected':''}>🌐 智能通用（日语/韩语均接）</option>
     <option value="ko" ${editAcc?.language==='ko'?'selected':''}>🇰🇷 韩语线索专属（配合韩国 IP）</option>
     <option value="ja" ${editAcc?.language==='ja'?'selected':''}>🇯🇵 日语线索专属（配合日本 IP）</option>
    </select></label>
    <label>专属评论人设<select name="persona">
     <option value="student" ${(!editAcc?.persona||editAcc?.persona==='student')?'selected':''}>🎓 普通在读学员（分享选课避坑，暗指老师靠谱）</option>
     <option value="overseas_senior" ${editAcc?.persona==='overseas_senior'?'selected':''}>✈️ 在日/在韩留学前辈（顶着日韩 IP 回看国内打基础经历）</option>
     <option value="teacher" ${editAcc?.persona==='teacher'?'selected':''}>👩‍🏫 专业老师 / 教研顾问（不装学生，一针见血专业诊断引流）</option>
    </select></label>
    <label>目标时区与语言指纹<select name="region">
     <option value="auto" ${(!editAcc?.region||editAcc?.region==='auto')?'selected':''}>自动按代理与语种对齐</option>
     <option value="JP" ${editAcc?.region==='JP'?'selected':''}>🇯🇵 日本东京 (Asia/Tokyo · ja-JP)</option>
     <option value="KR" ${editAcc?.region==='KR'?'selected':''}>🇰🇷 韩国首尔 (Asia/Seoul · ko-KR)</option>
     <option value="CN" ${editAcc?.region==='CN'?'selected':''}>🇨🇳 中国大陆 (Asia/Shanghai · zh-CN)</option>
    </select></label>
   </div>
   <div class="form-grid">
    <label>日本/韩国家宽代理地址（支持 SOCKS5 / HTTP 带账号密码，留空则为本机直连）
     <input name="proxyUrl" value="${esc(editAcc?.proxyUrl||'')}" placeholder="如：socks5://user:pass@日本或韩国家宽IP:1080 或 http://user:pass@ip:8080">
    </label>
    <label>运营人 / 平台用户 ID（扫码后自动回填，可留空）
     <div class="row"><input name="operator" value="${esc(editAcc?.operator||'本机运营')}" placeholder="运营人" style="width:120px"><input name="platformId" value="${esc(editAcc?.platformId||'')}" placeholder="扫码后自动识别平台 ID"></div>
    </label>
   </div>
   <label class="check-line"><input type="checkbox" name="strictProxy" ${(editAcc?editAcc.strictProxy!==false:true)?'checked':''}>启用家宽断连防泄露熔断（配置了代理但代理不通时，严禁裸连发评，防止暴露国内真实 IP）</label>
   <label>该账号专属人设背景 / 亲历细节（分号隔开；留空则使用全局默认亲历）
    <textarea name="personaBio" rows="2" maxlength="300" placeholder="如：在首尔延世语学院读4级；出国前跟国内一位专门带发音和TOPIK的老师把收音连音打得很牢，省了半年语学院学费">${esc(editAcc?.personaBio||'')}</textarea>
   </label>
   <div class="form-actions">
    <button class="primary">${editAcc?'保存修改':'保存并创建沙箱账号'}</button>
    <button type="button" data-test-form-proxy>检测上方填写的代理出口 IP 属地</button>
   </div>
  </form>
 </section>`;

 const wlSection=`<section class="panel spot" style="margin-top:14px"><div class="panel-head"><div><h2>团队防撞车与白名单</h2><p>防止团队账号 1 评完后账号 2 又扫到重复评论，或误评团队自己人的号</p></div>${badge('四重防撞已开启')}</div><p class="field-hint">已自动纳入本机绑定账号 ${state.accounts?.length||0} 个、总控台同步团队账号 ${syncedTags.length} 个（${esc(syncedTags.slice(0,6).join('、')||'连接总控台后自动同步')}）、跨电脑已触达客户锁 ${esc(wl.syncedContactedCount||0)} 人。只要目标评论下已出现团队任一账号回复，或总部已锁该客户，系统会自动跳过不重复评论。</p><form id="whitelist-form"><div class="form-grid"><label>团队自有账号白名单（每行或逗号分隔填写昵称或平台 ID，含手机上手动用的小号）<textarea name="teamAccounts" rows="3" placeholder="如：雨泽的日语日常&#10;小葵学日语">${esc((wl.teamAccounts||[]).join('\n'))}</textarea></label><label>免打扰客户白名单（已加微老学员、合作博主等的昵称或 ID，永不触达）<textarea name="ignoredUsers" rows="3" placeholder="如：已报名学员昵称&#10;合作博主ID">${esc((wl.ignoredUsers||[]).join('\n'))}</textarea></label></div><div class="form-actions"><button class="primary">保存防撞车白名单</button></div></form></section>`;

 const accRows=(state.accounts||[]).map(a=>{
  const pc=a.lastProxyCheck;
  const proxyInfo=a.proxyUrl
   ?`<div><code>${esc(maskProxyDisplay(a.proxyUrl))}</code></div>`+(pc?(pc.ok?`<small style="color:var(--mint-ink,#0d9488)">✓ ${esc(pc.countryCode||pc.country)} · ${esc(pc.ip)} (${esc(pc.latencyMs||0)}ms)</small>`:`<small class="text-danger">✗ ${esc(pc.error||'代理不通')}</small>`):'<small class="muted">尚未测速</small>')
   :'<small class="muted">本机国内直连</small>';
  return `<tr>
   <td><b>${esc(a.name)}</b> <div>${badge(a.platform==='douyin'?'抖音':'小红书')} <small class="muted">${esc(a.operator||'本机运营')} · <code>${esc(String(a.platformId||'').slice(0,18))}</code></small></div></td>
   <td><div><b>${esc(slotLabel(a.slot))}</b></div><small>${esc(langLabel(a.language))}</small></td>
   <td><div><b>${esc(personaLabel(a.persona))}</b></div><p class="text-preview">${esc(a.personaBio||'使用默认亲历模板')}</p></td>
   <td>${proxyInfo}</td>
   <td>${badge(a.status||'已登记')}</td>
   <td><div class="form-actions">
    <button type="button" class="primary" data-account-sandbox="${esc(a.id)}">打开沙箱扫码</button>
    <button type="button" data-account-show="${esc(a.id)}">拉回桌面介入</button>
    <button type="button" data-account-hide="${esc(a.id)}">藏回后台</button>
    ${a.proxyUrl?`<button type="button" data-account-probe="${esc(a.id)}">测 IP 属地</button>`:''}
    <button type="button" data-account-edit="${esc(a.id)}">配置人设/IP</button>
    <button type="button" data-account-delete="${esc(a.id)}">删除</button>
   </div></td>
  </tr>`;
 });

 const pm=state.proxyManager||{subscriptions:[],regions:[],slots:{xhs:{},douyin:{}}};
 const pmRegionOpts=(sel)=>'<option value="">-- 请选择落地位置 --</option>'+(pm.regions||[]).map(r=>`<option value="${esc(r.id)}" ${sel===r.id?'selected':''}>${esc(r.label)}（共 ${r.total} 节点${r.tested?` · 小红书干净 ${r.xhsClean} / 抖音干净 ${r.douyinClean}`:''}）</option>`).join('');
 const pmSlotSummary=(label,slot,plat)=>{
  const eg=slot?.egress?`${slot.egress.ip}（${slot.egress.country||''} ${slot.egress.city||''} · ${slot.egress.isp||''}）`:'尚未测出';
  const statusTag=slot?.meltdown?badge('已熔断防泄露'):(slot?.activeNode?badge('已锁定干净节点'):badge('未分配'));
  return `<div style="padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--surface-2,transparent)">
   <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
    <strong>${esc(label)}（中转端口 :${esc(slot?.port||'')}）</strong>${statusTag}
   </div>
   <div style="margin-top:6px;font-size:13px;color:var(--muted)">
    落地位置：<b>${esc(slot?.regionLabel||'未选择')}</b> ｜ 锁定节点：<code>${esc(slot?.activeNode||'REJECT 阻断中')}</code> ｜ 干净备选：<b>${esc(slot?.cleanCount??0)}</b><br>
    实测出口：${esc(eg)}
   </div>
   ${slot?.meltdownReason?`<div class="record-error" style="margin-top:6px">${esc(slot.meltdownReason)}</div>`:''}
   <div class="form-actions" style="margin-top:8px">
    <select data-proxy-select="${plat}" style="min-width:240px">${pmRegionOpts(slot?.region||'')}</select>
    <button type="button" class="primary" data-proxy-assign="${plat}">切换位置并体检</button>
    <button type="button" data-proxy-rotate="${plat}">换同地区干净 IP</button>
   </div>
  </div>`;
 };
 const pmSection=`<section class="panel" style="margin-bottom:16px">
  <div class="panel-head">
   <div>
    <h2>沙盒代理与防拉黑选区中心</h2>
    <p>只需粘贴机场订阅并选择落地位置；系统自动做无 Cookie 双平台防拉黑体检（识别证书劫持、小红书 461、抖音滑块），兜底强制 REJECT 熔断绝不泄露真实 IP。</p>
   </div>
   ${badge(pm.totalNodes?`已解析 ${pm.totalNodes} 节点`:'未配置订阅')}
  </div>
  <div style="display:grid;gap:12px">
   <label>机场订阅地址（支持多行主/备订阅，自动过滤流量/到期信息节点）
    <textarea id="proxy-subs-input" rows="2" placeholder="https://你的机场订阅地址（每行一条）">${esc((pm.subscriptions||[]).join('\n'))}</textarea>
   </label>
   <div class="form-actions">
    <button type="button" class="primary" data-proxy-sync-subs>解析并同步订阅</button>
    <button type="button" data-proxy-clear-bl>清空拉黑冷却（小红书 ${pm.blacklistCounts?.xhs||0} / 抖音 ${pm.blacklistCounts?.douyin||0}）</button>
   </div>
   <div style="display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(320px,1fr))">
    ${pmSlotSummary('小红书沙盒代理',pm.slots?.xhs,'xhs')}
    ${pmSlotSummary('抖音沙盒代理',pm.slots?.douyin,'douyin')}
   </div>
   ${(pm.regions||[]).length?`<details class="advanced-fold"><summary>查看各地区节点防拉黑体检明细（${pm.regions.length} 个地区）</summary><div style="margin-top:8px;display:grid;gap:6px">${pm.regions.map(r=>`<div style="font-size:13px;padding:6px 8px;border:1px solid var(--line);border-radius:8px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><span><b>${esc(r.label)}</b> · 共 ${r.total} 节点 · ${r.tested?`小红书干净 <b>${r.xhsClean}</b> / 抖音干净 <b>${r.douyinClean}</b>（证书劫持 ${r.certHijack} · 平台拉黑 ${r.xhsBlocked+r.douyinBlocked}）`:'尚未体检'}</span><button type="button" data-proxy-probe-region="${esc(r.id)}">体检此地区</button></div>`).join('')}</div></details>`:''}
  </div>
 </section>`;

 return title('多账号沙箱 · 日韩家宽 IP 与专属人设矩阵','支持单机挂载 2–3 个小红书/抖音账号，按槽位物理隔离 Cookie 与浏览器指纹，独立绑定日本/韩国家宽代理、东京/首尔时区及专属人设（学员/留学前辈/专业老师）。')+pmSection+'<div class="admin-layout"><div>'+productTable(['账号 / 平台','沙箱槽位 / 语种','人设定位','日韩家宽代理 / 出口属地','状态','操作'],accRows)+sandboxForm+'<details class="advanced-fold"><summary>备用：快速手动登记账号 ID</summary><form id="account-form"><div class="form-grid"><label>运营人<input name="operator" required placeholder="如：雨泽"></label><label>平台用户 ID<input name="platformId" required placeholder="小红书 / 抖音 ID"></label><label>显示名称<input name="name" placeholder="如：雨泽的日语日常"></label></div><div class="form-actions"><button class="primary">登记账号</button></div></form></details>'+wlSection+'</div><div style="display:grid;gap:14px"><aside class="panel admin-aside spot" style="margin:0"><div class="panel-head"><h2>小红书主槽位扫码</h2>'+badge(loginState)+'</div><div class="form-actions"><button data-exec-action="qrcode" class="primary">获取小红书二维码</button><button data-exec-action="status">检查登录</button></div><div id="login-qr" role="status"></div>'+(check?.error?'<div class="record-error">'+esc(check.error)+'</div>':'')+'<small class="field-hint">最近检查：'+(check?.at?time(check.at):'未记录')+'</small></aside><aside class="panel admin-aside spot" style="margin:0"><div class="panel-head"><div><h2>抖音主槽位扫码</h2><p>主槽位或各独立沙箱槽位点击「打开沙箱扫码」均可直接网页内扫码</p></div>'+badge(dyState)+'</div><div class="form-actions"><button data-douyin-action="open" class="primary">获取抖音登录二维码</button><button data-douyin-action="status">检查登录</button></div><div id="douyin-status" role="status"></div>'+(dy?.error?'<div class="record-error">'+esc(dy.error)+'</div>':'')+'<small class="field-hint">账号：'+esc(dy?.username||'未登录')+' · 最近检查：'+(dy?.at?time(dy.at):'未记录')+'</small></aside><aside class="panel admin-aside spot" style="margin:0"><div class="panel-head"><div><h2>扫码网络体检与修复</h2><p>专治开过 Clash/代理后 DNS 污染、二维码加载 500 或空白</p></div>'+badge(netState)+'</div><div class="form-actions"><button type="button" data-network-action="repair" class="primary">一键修复代理与 DNS</button><button type="button" data-network-action="diagnose">重新体检</button></div><div id="network-status">'+netHtml+'</div></aside></div></div>';
}

function runtimeWorkspace(){
 const h=state.health||{},q=h.queues||{},ls=state.logShipping||{};
 return title('运行与诊断','队列、同步及备份状态。')+'<div class="admin-layout"><div><div class="register-heading"><h2>处理队列</h2><div class="form-actions"><button data-page="reports">调用日志 →</button><button data-page="sync">总部同步 →</button><button type="button" data-upload-diagnostics>上传诊断日志到总部</button><button data-feedback-refresh>刷新状态</button></div></div>'+productTable(['队列名称','当前数量'],[['正在采集任务',q.collections??0],['待处理跟进',q.followups??0],...Object.entries(q.analysis||{}).map(([k,v])=>['AI 分析 · '+k,v])].map(([k,v])=>'<tr><td>'+esc(k)+'</td><td class="cell-mono"><strong>'+esc(v??0)+'</strong></td></tr>'))+'<div class="register-heading"><h2>数据库备份</h2></div>'+productTable(['备份文件名','大小'],(h.backups||[]).map(b=>'<tr><td><code>'+esc(b.name)+'</code></td><td class="cell-mono">'+Math.round(b.bytes/1024)+' KB</td></tr>'))+'</div><aside class="panel admin-aside spot"><div class="panel-head"><h2>本机服务</h2>'+badge('在线')+'</div><dl class="evidence-list"><div><dt>启动时间</dt><dd>'+(h.startedAt?time(h.startedAt):'未记录')+'</dd></div><div><dt>已运行</dt><dd>'+Math.floor((h.uptimeSeconds||0)/60)+' 分钟</dd></div><div><dt>总部同步</dt><dd>'+badge(state.reporting?.status||'尚未上报')+'</dd></div><div><dt>日志上报</dt><dd>'+(ls.lastSentAt?time(ls.lastSentAt):'等待上报')+'</dd></div></dl>'+(state.reporting?.error?'<div class="record-error">'+esc(state.reporting.error)+'</div>':'')+(ls.lastError?'<div class="record-error">日志上报：'+esc(ls.lastError)+'</div>':'')+'</aside></div>';
}

function serviceWorkspace(){
 const ai=(state.calls||[]).filter(c=>c.model===state.settings?.model).sort((a,b)=>String(b.at||'').localeCompare(String(a.at||'')))[0],tk=state.tikhub?.lastCall,ex=state.executor?.lastCheck;
 const s=state.settings||{};
 const execStatus=ex?(ex.loggedIn?'已扫码登录':ex.connected?'已连接 · 待扫码':'未连接'):'尚未检查';
 const rows=[
  ['AI 模型服务',s.model||'未设置',s.hasKey?'已配置':'未配置',ai],
  ['TikHub 采集接口','小红书笔记与评论读取',state.tikhub?.hasKey?'已配置':'未配置',tk],
  ['小红书本机执行器','采集、发布与回读核验',execStatus,ex?{success:ex.connected,at:ex.at}:null]
 ];
 const aiPresets=[
  ['deepseek','DeepSeek（推荐）','https://api.deepseek.com/v1','deepseek-chat'],
  ['qwen','通义千问','https://dashscope.aliyuncs.com/compatible-mode/v1','qwen-plus'],
  ['zhipu','智谱 GLM','https://open.bigmodel.cn/api/paas/v4','glm-4-flash'],
  ['openai','OpenAI / 中转','https://api.openai.com/v1','gpt-4o-mini']
 ];
 return title('接口与服务','配置 AI 模型、查看各通道连接与最近调用状态。')+productTable(['服务名称','用途 / 模型','连接 / 配置状态','最近调用','记录时间'],rows.map(([n,v,configured,last])=>'<tr><td><b>'+n+'</b></td><td><code>'+esc(v)+'</code></td><td>'+badge(configured)+'</td><td>'+badge(!last?'尚无记录':last.success?'最近成功':'最近失败')+'</td><td class="cell-mono">'+(last?.at?time(last.at):'—')+'</td></tr>'))+`<section class="panel spot"><div class="panel-head"><div><h2>AI 模型服务器配置</h2><p>支持任意 OpenAI 兼容接口（DeepSeek / 通义千问 / 智谱 / 中转站）</p></div>${badge(s.hasKey&&s.model?'已配置':'待配置')}</div><div class="chips" style="margin-bottom:12px">${aiPresets.map(([,label,url,model])=>`<button type="button" class="chip" data-ai-preset-url="${esc(url)}" data-ai-preset-model="${esc(model)}">快捷填入：${label}</button>`).join('')}</div><form id="ai-settings-form"><div class="form-grid"><label>接口地址 (Base URL)<input name="baseUrl" type="url" required placeholder="https://api.deepseek.com/v1" value="${esc(s.baseUrl||'https://api.deepseek.com/v1')}"></label><label>模型名称 (Model)<input name="model" required placeholder="如：deepseek-chat" value="${esc(s.model||'')}"></label><label>API Key<input name="apiKey" type="password" autocomplete="new-password" placeholder="${s.hasKey?'已配置，留空保持原密钥':'粘贴你的 API Key (sk-...)'}"></label></div><details class="advanced-fold"><summary>业务判断背景（用于辅助 AI 精准筛选目标客户）</summary><label>业务与课程说明<textarea name="business" rows="6" placeholder="填写业务范围、目标人群与排除人群">${esc(s.business||'')}</textarea></label></details><div class="form-actions"><button class="primary">保存 AI 模型配置</button><button type="button" data-connection-refresh>刷新状态</button></div></form></section><details class="advanced-fold"><summary>可选：配置 TikHub 数据接口（当前已支持本机执行器 0 费用采集，不买 TikHub 可留空）</summary><form id="tikhub-settings-form"><label>TikHub API Key<input name="apiKey" type="password" autocomplete="new-password" placeholder="${state.tikhub?.hasKey?'已配置，留空保持原密钥':'如购买了 TikHub，粘贴 Key'}"></label><div class="form-actions"><button>保存 TikHub 密钥</button></div></form></details>`;
}

function executionWorkspace(){
 const pending=(state.executions||[]).filter(x=>['待发送','发送中'].includes(x.status));
 const w=state.workflow||{jobs:[]};
 const jobs=(w.jobs||[]).filter(j=>!['已触达','已跳过','已取消'].includes(j.status));
 const valuableCount=(state.leads||[]).filter(l=>l.analysis?.value==='可跟进').length;
 const autoBanner=!w.enabled&&valuableCount?`<div class="notice"><span>已筛选出 <b>${valuableCount}</b> 条可跟进客户，当前「自动生成与发布」尚未开启，因此不会自动生成和发送评论。</span><div class="form-actions"><button type="button" class="primary" data-enable-workflow>立即开启自动生成并发布</button><button type="button" data-page="automation">配置发布节奏</button></div></div>`:w.nextPublishAt?`<div class="notice"><span>拟人发布冷却中：为防风控，每轮间隔 ${esc(w.minIntervalSeconds)}–${esc(w.maxIntervalSeconds)} 秒逐条发送，下次预计发送时间 <b>${time(w.nextPublishAt)}</b>。</span><button type="button" data-page="automation">调整间隔</button></div>`:'';
 const jobsBlock=jobs.length?`<div class="register-heading"><h2>自动生成队列 <span class="record-count">${jobs.length}</span></h2><button type="button" data-workflow-run>立即处理一轮</button></div>`+productTable(['目标客户 / 原话','当前进度','说明 / 原因','操作'],jobs.slice(0,30).map(j=>{const l=(state.leads||[]).find(x=>x.id===j.leadId)||{};return `<tr><td><b>${esc(l.name||j.userId)}</b><p class="text-preview">${esc(l.content||'')}</p></td><td>${badge(j.status)}</td><td><small>${esc(j.error||'正常排队中')}</small></td><td>${['失败','等待重试','预算暂停','发送前失败'].includes(j.status)?`<button data-workflow-retry="${esc(j.id)}">重试</button>`:'—'}</td></tr>`;})):'';
 return title('发布队列','待发送评论队列；人工手动发送不受自动任务目标数上限限制。')+autoBanner+productTable(['目标客户 / 回复正文','账号','状态 / 进度','操作'],pending.map(x=>'<tr><td><b>'+esc(state.leads?.find(l=>l.id===x.leadId)?.name||'目标未记录')+'</b><p class="text-preview">'+esc(x.content)+'</p></td><td>'+esc(name(x.accountId))+'</td><td>'+badge(x.status==='发送中'?'正在发送…':executionResult(x))+(x.nextSendAt?`<div class="muted">下次尝试：${time(x.nextSendAt)}</div>`:'')+(x.error?`<div class="muted" style="color:var(--rose-ink)">${esc(x.error)}</div>`:'')+'</td><td>'+(x.status==='发送中'?'<small class="muted">浏览器执行中</small>':x.autoPublish?'<button type="button" data-exec-cancel="'+esc(x.id)+'">取消</button>':'<form class="execution-send-form row" data-id="'+esc(x.id)+'"><label class="check-line"><input type="checkbox" name="confirmed" required>确认 '+esc(name(x.accountId))+'</label><button class="primary">发送</button><button type="button" data-exec-cancel="'+esc(x.id)+'">取消</button></form>')+'</td></tr>'))+jobsBlock+'<details class="advanced-fold"><summary>调试补录：手动准备单条回复（正常由执行器自动采集填充，无需手填）</summary><form id="execution-prepare-form"><div class="form-grid"><label>跟进任务<select name="taskId" id="execution-task" required><option value="">选择任务</option>'+(state.tasks||[]).filter(t=>t.status!=='已完成').map(t=>'<option value="'+esc(t.id)+'">'+esc(state.leads?.find(l=>l.id===t.leadId)?.name||t.id)+'</option>').join('')+'</select></label><label>笔记 ID<input name="feedId" required></label><label>目标评论 ID<input name="commentId" required></label></div><input name="kind" type="hidden" value="reply"><label>访问参数 (xsec_token)<input name="xsecToken" required></label><label>回复正文<textarea name="content" rows="2" required maxlength="1000"></textarea></label><div class="form-actions"><button class="primary">保存待发回复</button></div></form></details>';
}

function collectionDetail(id){
 const job=(state.collections||[]).find(j=>j.id===id);if(!job)return;
 const rows=(state.leads||[]).filter(l=>l.collectionId===id||l.collectionIds?.includes(id));
 $('#detail').innerHTML='<div class="drawer-head"><div><h2>批次：'+esc(job.keyword)+'</h2><small>'+time(job.createdAt)+'</small></div><button class="close" data-close>关闭</button></div><div class="detail-badges">'+badge(job.status)+'</div><section class="panel"><dl class="evidence-list">'+[['请求次数',job.requests],['读取笔记',job.notes],['新增原文',job.added],['重复命中',job.duplicates],['本地跳过',job.skipped],['完成分析',job.analyzed],['待分析',job.pending],['错误信息',job.error||job.lastAIError||'无']].map(([k,v])=>'<div><dt>'+k+'</dt><dd>'+esc(v??'未记录')+'</dd></div>').join('')+'</dl></section><section class="panel"><h3>批次原文（'+rows.length+'）</h3>'+productTable(['留言者 / 原文','判断 / 来源'],rows.map(l=>'<tr><td><b>'+esc(l.name)+'</b><p>'+esc(l.content)+'</p></td><td>'+badge(l.analysis?.value||'未分析')+'<small>'+esc(l.analysis?.reason||'')+'</small>'+sourceLink(l)+'</td></tr>'))+'</section>';
 if(!$('#detail').open)$('#detail').showModal();
}

function activityWorkspace(){
 return title('操作日志','业务事件与模型调用明细。')+'<div class="register-heading"><h2>业务事件</h2></div><div class="product-table">'+eventsTable(state.events||[])+'</div><div class="register-heading"><h2>模型调用</h2></div>'+productTable(['时间','场景','模型','结果','耗时'],(state.calls||[]).slice().reverse().map(c=>'<tr><td class="cell-mono">'+time(c.at)+'</td><td><code>'+esc(c.scene)+'</code></td><td><code>'+esc(c.model)+'</code></td><td>'+badge(c.success?'成功':c.error||'失败')+'</td><td class="cell-mono">'+esc(c.ms??'—')+' ms</td></tr>'));
}

function followupWorkspace(){
 const touchedTaskIds=new Set([...(state.executions||[]).filter(x=>!['待发送','已取消','发送前失败'].includes(x.status)).map(x=>x.taskId),...(state.events||[]).map(e=>e.taskId)]);
 const rows=(state.tasks||[]).filter(t=>touchedTaskIds.has(t.id)||t.source!=='自动分配');
 return title('跟进记录','评论发布与客户回复均由执行器自动读取，此处仅展示已触达客户，用于补记微信/电话等站外转化结果。')+'<div class="notice"><span>小红书上的评论成功与客户回复会由本机执行器自动巡检并写入客户档案，无需手动登记；仅当客户加微信/预约试听/成交后再来此处补记。</span><button type="button" data-run-monitor>立即自动读取平台回复</button></div>'+productTable(['客户 / 需求','负责人','状态','登记站外转化'],rows.map(t=>{const l=(state.leads||[]).find(l=>l.id===t.leadId)||{};return '<tr><td><button data-detail="'+esc(l.id)+'">'+esc(l.name||'原文已缺失')+' →</button><p class="text-preview">'+esc(l.content)+'</p></td><td>'+esc(name(t.accountId))+'</td><td>'+badge(t.status)+'</td><td>'+(t.status==='已完成'?badge('已完成'):'<form class="event-form row" data-task="'+esc(t.id)+'"><select name="action" style="width:110px">'+['有效咨询','预约试听','已成交','已拒绝','收到回复'].map(a=>'<option>'+a+'</option>').join('')+'</select><select name="relatedEventId" style="width:140px"><option value="">关联触达</option>'+(state.events||[]).filter(e=>e.taskId===t.id&&['评论成功','私信成功'].includes(e.action)).map(e=>'<option value="'+esc(e.id)+'">'+esc(e.action)+' · '+time(e.at)+'</option>').join('')+'</select><input name="note" required placeholder="填写站外沟通结果或微信号"><button class="primary">保存</button></form>')+'</td></tr>';}));
}

function conversationWorkspace(){
 const search=feedbackQuery.toLowerCase();
 const pending=(state.followups||[]).filter(x=>x.status==='待处理'),rows=(state.feedback||[]).filter(x=>(!feedbackAccount||x.accountId===feedbackAccount)&&(!search||[x.content,x.targetName,...(x.replies||[]).map(r=>r.content)].join(' ').toLowerCase().includes(search)));
 return title('互动收件箱','客户回复与到期跟进。')+'<div class="inbox-layout"><aside class="inbox-tasks"><div class="register-heading"><h2>待办跟进 <span class="record-count">'+pending.length+'</span></h2></div>'+pending.map(t=>'<article class="followup-card spot"><div class="row"><b>'+esc(t.reason||'跟进')+'</b><small>'+esc(name(t.accountId))+'</small></div><p class="text-preview">'+esc(t.content||'跟进已到期')+'</p><div class="form-actions"><button data-customer="'+esc(t.userId)+'">客户档案 →</button></div><details><summary>完成待办</summary><form class="feedback-done row" data-id="'+esc(t.id)+'"><input name="note" aria-label="跟进结果" placeholder="处理结果"><button class="primary">完成</button></form></details></article>').join('')+(pending.length?'':empty('无待办事项'))+'</aside><section class="inbox-stream"><div class="product-toolbar"><form id="feedback-filter"><input name="query" aria-label="搜索互动" placeholder="搜索客户或对话…" value="'+esc(feedbackQuery)+'"><select name="account" aria-label="发言账号"><option value="">全部账号</option>'+(state.accounts||[]).map(a=>'<option value="'+esc(a.id)+'" '+(feedbackAccount===a.id?'selected':'')+'>'+esc(a.name)+'</option>').join('')+'</select><input type="hidden" name="status" value=""><button>筛选</button></form><div class="record-actions"><span class="record-total">共 <b>'+rows.length+'</b> 组</span><button data-feedback-refresh>刷新</button><button class="primary" data-run-monitor>读取平台回复</button></div></div><div class="conversation-list">'+rows.map(x=>{const replies=x.replies||[],last=replies.at(-1);return '<details class="conversation-item" data-keep="conversation:'+esc(x.id)+'"><summary><span class="person-mark" aria-hidden="true">'+esc(Array.from(x.targetName||'?')[0])+'</span><span class="conversation-preview"><b>'+esc(x.targetName||'目标客户')+'</b><span class="text-preview">'+esc(last?.content||x.content||'暂无正文')+'</span></span><span class="state-chip '+(replies.length?'state-success':'state-neutral')+'">'+(replies.length?replies.length+' 条回复':'暂无新回复')+'</span></summary><div class="conversation-body"><div class="record-meta"><span>账号：'+esc(x.accountName)+'</span><span>'+esc(x.status)+'</span></div><div class="message-out"><small>我方评论</small><p>'+esc(x.content)+'</p></div>'+replies.map(r=>'<div class="message-in"><b>'+esc(r.name)+'</b><p>'+esc(r.content)+'</p><small>'+time(r.at)+'</small></div>').join('')+(!replies.length?'<p class="muted">暂未发现直接关联回复</p>':'')+'<div class="record-footer"><small>最近读取：'+(x.lastReadAt?time(x.lastReadAt):'尚未读取')+'</small><div class="record-actions">'+sourceLink(x)+(x.status==='已核验成功'?'<button data-feedback-read="'+esc(x.id)+'">读取此条回复</button>':'')+'</div></div></div></details>';}).join('')+(rows.length?'':empty('暂无互动对话'))+'</div></section></div>';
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

const navRun=fn=>transition(fn,'page');
const tabRun=fn=>transition(fn,'tab');
function customerDrawer(){
 const drawer=$('#detail');
 return drawer.open&&!drawer.classList.contains('is-closing')&&drawer.querySelector('[data-analyze-customers]')?drawer:null;
}
const shouldWatchAnalysis=()=>!document.hidden&&(page==='customers'||customerDrawer())
 &&(state.analysisJobs||[]).some(j=>['排队中','分析中','等待重试'].includes(j.status));

function watchCustomerAnalysis(delay=4500){
 if(!shouldWatchAnalysis()){
  clearTimeout(analysisPoll);analysisPoll=undefined;return;
 }
 if(analysisPoll!==undefined)return;
 analysisPoll=setTimeout(async()=>{
  analysisPoll=undefined;
  if(!shouldWatchAnalysis())return;
  try{
   await refresh({background:true});
   const drawer=customerDrawer();
   if(!document.hidden&&drawer&&!drawer.querySelector('form[data-dirty], button:disabled, input:focus, textarea:focus, select:focus')){
    const scrollTop=drawer.scrollTop;
    customerDetail(drawer.dataset.customerId);
    drawer.scrollTop=scrollTop;
   }
  }catch(e){toast(e.message);}
  finally{watchCustomerAnalysis();}
 },delay);
}
document.addEventListener('visibilitychange',()=>watchCustomerAnalysis(0));
$('#detail').addEventListener('close',()=>watchCustomerAnalysis());
document.addEventListener('reset',e=>{delete e.target.dataset.dirty;});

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
  $('#nav-toggle')?.setAttribute('aria-expanded','false');
  $('#nav-toggle')?.focus();
 }
 if((e.metaKey||e.ctrlKey)&&e.key==='Enter'&&e.target.id==='campaign-goal-text'){
  e.preventDefault();
  $('#campaign-goal')?.requestSubmit?.();
 }
});

document.addEventListener('click',async e=>{
 if(e.target.closest('#nav-toggle')){
  const open=document.body.classList.toggle('nav-open');
  $('#nav-toggle')?.setAttribute('aria-expanded',String(open));
  if(open)$('#nav button.active')?.focus();
  return;
 }
 if(e.target.closest('#nav-dismiss')){
  document.body.classList.remove('nav-open');
  $('#nav-toggle')?.setAttribute('aria-expanded','false');
  $('#nav-toggle')?.focus();
  return;
 }
 const b=e.target.closest('button');if(!b)return;
 if(b.id==='motion-toggle'){toast(toggleLiteMode()?'已开启轻量静态模式（关闭背景动效，老电脑更省电流畅）':'已恢复全息动效模式');return;}
 if(b.hasAttribute('data-close')){$('#detail').close();return;}
 if(b.dataset.aiPresetUrl){
  const f=$('#ai-settings-form');
  if(f){
   if(f.elements.baseUrl)f.elements.baseUrl.value=b.dataset.aiPresetUrl;
   if(f.elements.model)f.elements.model.value=b.dataset.aiPresetModel||'';
   f.dataset.dirty='true';
   f.elements.apiKey?.focus?.();
   toast('已填入接口地址和推荐模型，粘贴 API Key 后点击保存');
  }
  return;
 }
 if(b.dataset.goalExample){
  goalText=b.dataset.goalExample;
  const input=$('#campaign-goal-text');
  if(input){input.value=goalText;input.focus();}
  return;
 }
 if(b.dataset.page){
  const sameTab=b.classList.contains('sheet-tab');
  productSearch='';productStatus='';productLimit=50;dashboardScope='';dashboardExecutionId='';campaignScope='';executionScope='';
  selectPage(b.dataset.page);window.scrollTo(0,0);
  (sameTab?tabRun:navRun)(()=>{
   render();
   if(b.hasAttribute('data-focus-composer'))$('#campaign-goal-text')?.focus();
  });
  return;
 }
 if(b.dataset.settingsTab){settingsTab=b.dataset.settingsTab;tabRun(render);return;}
 if(b.dataset.detail){detail(b.dataset.detail);return;}
 if(b.dataset.customer){customerDetail(b.dataset.customer);return;}
 if(b.dataset.customerEdit){editCustomerDetails(b.dataset.customerEdit);return;}
 if(b.dataset.publicationDetail){publicationDetail(b.dataset.publicationDetail);return;}
 if(b.dataset.collectionDetail){collectionDetail(b.dataset.collectionDetail);return;}
 if(b.dataset.openExecution){
  if($('#detail').open)$('#detail').close();
  selectPage('executor');render();
  const sel=$('#execution-task');
  if(sel){sel.value=b.dataset.openExecution;sel.dispatchEvent(new Event('change',{bubbles:true}));}
  return;
 }
 if(b.dataset.campaignReview){
  productSearch='';productStatus='';productLimit=50;dashboardScope='';dashboardExecutionId='';
  executionScope=b.dataset.campaignReview;selectPage('executor');window.scrollTo(0,0);render();return;
 }
 if(b.dataset.campaignCustomers){
  productSearch='';productStatus='';productLimit=50;dashboardScope='';dashboardExecutionId='';
  campaignScope=b.dataset.campaignCustomers;selectPage('customers');window.scrollTo(0,0);render();return;
 }
 if(b.hasAttribute('data-clear-customer-scope')){campaignScope='';render();return;}
 if(b.hasAttribute('data-clear-execution-scope')){executionScope='';render();return;}

 try{
  if(b.dataset.ai){
   const original=b.textContent;
   b.disabled=true;b.textContent='处理中…';
   try{
    await api('ai',{scene:b.dataset.ai,leadId:b.dataset.id});
    await refresh();detail(b.dataset.id);toast('AI 处理完成');
   }finally{b.disabled=false;b.textContent=original;}
   return;
  }
  if(b.dataset.douyinAction){
   b.disabled=true;const orig=b.textContent;const isOpen=b.dataset.douyinAction==='open';
   b.textContent=isOpen?'获取二维码中…':'检查中…';
   const started=Date.now();
   const renderDyProgress=()=>{
    const box=$('#douyin-status');if(!box)return;
    delete box.dataset.pendingQr;
    const sec=Math.floor((Date.now()-started)/1000);
    const pct=isOpen?(sec<3?25:sec<7?62:88):(sec<2?40:80);
    const label=isOpen?(sec<3?'正在启动本机 Edge 浏览器…':sec<7?'正在打开抖音并提取登录二维码…':'正在截取高清二维码…'):'正在读取抖音登录状态…';
    box.innerHTML=`<div class="qr-progress"><div class="qr-progress-head"><span>${label}</span><small class="cell-mono">已用 ${sec}s</small></div><div class="qr-progress-track"><i style="width:${pct}%"></i></div></div>`;
   };
   renderDyProgress();
   const timer=setInterval(renderDyProgress,1000);
   try{
    const d=await api('douyin/'+b.dataset.douyinAction,{});
    clearInterval(timer);
    const qr=qrImageUrl(d?.qrImage);
    if(isOpen&&qr){
     const boxNow=$('#douyin-status');
     if(boxNow){
      boxNow.replaceChildren();
      const img=document.createElement('img');img.src=qr;img.style.maxWidth='100%';img.style.borderRadius='10px';img.style.marginTop='10px';img.style.border='1px solid var(--line)';
      const tip=document.createElement('p');tip.className='field-hint';tip.textContent='请用抖音 App 扫码登录，手机确认后点击「检查登录」。';
      boxNow.append(img,tip);
      boxNow.dataset.pendingQr='';
     }
     toast('抖音二维码已就绪，请扫码登录');
    }else{
     await refresh();
     toast(d?.loggedIn?'抖音已登录：'+(d.username||'已就绪'):'抖音尚未登录，请先获取二维码扫码');
    }
   }catch(err){
    clearInterval(timer);
    const boxNow=$('#douyin-status');
    if(boxNow)boxNow.innerHTML=`<div class="record-error">${esc(err.message)}</div>`;
    toast(err.message);
   }finally{clearInterval(timer);b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.dataset.execAction){
   b.disabled=true;const orig=b.textContent;b.textContent=b.dataset.execAction==='qrcode'?'获取中…':'检查中…';
   const isQr=b.dataset.execAction==='qrcode';
   const started=Date.now();
   const stages=isQr?[
    [0,18,'正在连接本机执行器…'],
    [3,44,'正在启动内置浏览器并打开小红书登录页…'],
    [10,72,'正在等待页面渲染二维码图片…'],
    [25,90,'网络加载稍慢，仍在等待二维码返回…']
   ]:[
    [0,25,'正在连接本机执行器…'],
    [4,62,'正在读取小红书当前登录状态…'],
    [14,88,'仍在等待页面响应，请稍候…']
   ];
   const renderProgress=()=>{
    const area=$('#login-qr');if(!area)return;
    delete area.dataset.pendingQr;
    const sec=Math.floor((Date.now()-started)/1000);
    let pct=stages[0][1],label=stages[0][2];
    for(const [at,p,text] of stages)if(sec>=at){pct=p;label=text;}
    area.innerHTML=`<div class="qr-progress"><div class="qr-progress-head"><span>${label}</span><small class="cell-mono">已用 ${sec}s / 最长 75s</small></div><div class="qr-progress-track"><i style="width:${pct}%"></i></div></div>`;
   };
   renderProgress();
   const timer=setInterval(renderProgress,1000);
   try{
    const d=await api('executor/'+b.dataset.execAction,{});
    clearInterval(timer);
    if(isQr){
     const img=qrImageUrl(d?.img||d?.image),areaNow=$('#login-qr');if(!areaNow)return;
     areaNow.replaceChildren();
     if(img){
      const el=document.createElement('img');el.src=img;el.style.maxWidth='190px';el.style.borderRadius='10px';el.style.marginTop='10px';
      const tip=document.createElement('p');tip.className='field-hint';tip.textContent='请使用小红书 App 扫码登录，手机确认后点击「检查登录」。';
      areaNow.append(el,tip);
      areaNow.dataset.pendingQr='';
      toast('二维码已就绪，请扫码登录');
     }else areaNow.innerHTML=`<p class="field-hint">${d?.is_logged_in?'当前已处于登录状态，点击「检查登录」即可同步账号。':'未返回二维码，请点击重试。'}</p>`;
    }else{await refresh();toast('登录状态已更新');}
   }catch(err){
    clearInterval(timer);
    const areaNow=$('#login-qr');
    if(areaNow)areaNow.innerHTML=`<div class="record-error">${esc(err.message)}</div>`;
    toast(err.message);
   }finally{clearInterval(timer);b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.dataset.networkAction){
   b.disabled=true;const orig=b.textContent;b.textContent=b.dataset.networkAction==='repair'?'正在修复…':'正在体检…';
   try{
    const res=await api('network/'+b.dataset.networkAction,{});
    await refresh();
    const actions=(res.actions||[]).map(a=>a.action).join('；');
    toast(actions?'已执行：'+actions:(res.ok||res.report?.ok?'网络正常，未发现代理或 DNS 异常':'已更新体检结果，请按提示处理'));
   }catch(err){toast(err.message);}
   finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.hasAttribute('data-upload-diagnostics')){
   b.disabled=true;const orig=b.textContent;b.textContent='正在上传…';
   try{
    const r=await api('logs/upload-diagnostics',{});
    await refresh();
    const snap=r.snapshotCount??r.sent??0;
    toast(r.incrementalOk===false?`诊断包已上传（快照 ${snap} 条）；持续日志仍在积压${r.incrementalError?'：'+r.incrementalError:''}`:`诊断包已上传（快照 ${snap} 条，增量日志已同步）`);
   }
   catch(err){toast(err.message);}
   finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.hasAttribute('data-test-webhook')){
   b.disabled=true;const orig=b.textContent;b.textContent='发送中…';
   try{
    const input=$('#notification-form input[name="webhookUrl"]')||$('#hub-shared-form input[name="webhookUrl"]');
    await api('notifications/test',{webhookUrl:input?.value||''});
    toast('测试提醒已发送，请查看企微/飞书/钉钉群或桌面弹窗');
   }catch(err){toast(err.message);}
   finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.hasAttribute('data-copy-client-config')){
   const txt=state.hub?.clientConfigTemplate||'';
   if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(txt);
   toast('已复制队友电脑 client.json 接入配置，粘贴到队友电脑 deployment/client.json 即可');
   return;
  }
  if(b.hasAttribute('data-copy-pair-code')){
   const code=state.hub?.pairCode?.code||'';
   if(!code){toast('当前未开放配对码');return;}
   if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(code);
   toast('已复制 6 位配对码：'+formatPairCode(code));
   return;
  }
  if(b.dataset.pairRotate!==undefined){
   b.disabled=true;
   try{
    const ttlHours=Number(b.dataset.pairRotate);
    const r=await api('hub/pair-code',{ttlHours});
    await refresh();
    toast('已生成新配对码：'+formatPairCode(r.code)+'（'+(ttlHours===0?'长期有效':ttlHours+' 小时有效')+'）');
   }catch(err){toast(err.message);}
   finally{b.disabled=false;}
   return;
  }
  if(b.hasAttribute('data-pair-close')){
   b.disabled=true;
   try{
    await api('hub/pair-code',{action:'close'});
    await refresh();
    toast('已关闭新分机接入（已配对分机不受影响）');
   }catch(err){toast(err.message);}
   finally{b.disabled=false;}
   return;
  }
  if(b.hasAttribute('data-scan-lan')){
   b.disabled=true;const orig=b.textContent;b.textContent='扫描局域网中…';
   try{
    const r=await api('hub/scan-lan',{});
    lanScanPeers=r.peers||[];
    render();
    toast(lanScanPeers.length?`扫描到 ${lanScanPeers.length} 台同局域网设备`:'暂未扫描到其他开启本项目的电脑');
   }catch(err){toast(err.message);}
   finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.hasAttribute('data-probe-lan')){
   b.disabled=true;const orig=b.textContent;b.textContent='扫描中…';
   try{
    await api('lan/probe',{});
    await new Promise(r=>setTimeout(r,900));
    await refresh();
    const hubs=state.lan?.discoveredHubs||[];
    toast(hubs.length?`已发现主控机：${hubs[0].ip}:${hubs[0].port}`:'暂未发现局域网主控机，可手动填入主控机 IP');
   }catch(err){toast(err.message);}
   finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.dataset.mcSubtab){
  try{sessionStorage.setItem?.('lead-mc-subtab',b.dataset.mcSubtab);}catch{}
  render();
  return;
 }
 if(b.hasAttribute('data-prune-offline-devices')){
  b.disabled=true;
  try{
   const r=await api('hub/prune-offline',{});
   toast(r.removed?`已清理 ${r.removed} 台离线设备`:'当前没有需要清理的离线设备');
   await refresh();
  }catch(err){toast(err.message);}
  finally{b.disabled=false;}
  return;
 }
 if(b.dataset.remoteQr){
  b.disabled=true;const orig=b.textContent;b.textContent='拉取二维码…';
  const devId=b.dataset.remoteQr,plat=b.dataset.remotePlat,devName=b.dataset.remoteName||'分机';
  const box=$('#remote-qr-box');
  if(box)box.innerHTML=`<div class="notice"><span>正在向分机「${esc(devName)}」下发远程拉起${plat==='douyin'?'抖音':'小红书'}登录二维码指令（约需 5–12 秒）…</span></div>`;
  try{
   const act=plat==='douyin'?'douyin-qrcode':'xhs-qrcode';
   const res=await api('hub/remote-command',{deviceId:devId,action:act,timeoutMs:28000});
   const r=res.result||{};
   await refresh();
   const freshBox=$('#remote-qr-box');
   if(r.is_logged_in||r.loggedIn){
    if(freshBox){
     delete freshBox.dataset.pendingQr;
     freshBox.innerHTML=`<div class="notice"><span>分机「${esc(devName)}」的${plat==='douyin'?'抖音':'小红书'}已处于登录状态（账号：<b>${esc(r.username||r.platformId||'已登录')}</b>）</span></div>`;
    }
    toast(`分机「${devName}」已登录：${r.username||'已就绪'}`);
   }else{
    const img=qrImageUrl(r.img||r.qrImage);
    if(!img)throw Error('分机未返回有效的登录二维码');
    if(freshBox&&img){
     freshBox.innerHTML=`<div class="qr-card" style="margin-top:12px"><h3>分机「${esc(devName)}」· ${plat==='douyin'?'抖音':'小红书'}远程扫码登录</h3><img src="${esc(img)}" alt="分机远程登录二维码" style="max-width:240px;border-radius:12px"><p>请直接用手机 ${plat==='douyin'?'抖音':'小红书'} App 扫描上方二维码，扫完点下方按钮确认登录态</p><div class="form-actions"><button type="button" class="primary" data-remote-check="${esc(devId)}" data-remote-plat="${esc(plat)}" data-remote-name="${esc(devName)}">我已扫码 · 远程确认分机登录状态</button></div></div>`;
     freshBox.dataset.pendingQr='';
    }
    toast(`已获取分机「${devName}」的登录二维码，请直接用手机扫码`);
   }
  }catch(err){
   const freshBox=$('#remote-qr-box');
   if(freshBox){
    delete freshBox.dataset.pendingQr;
    freshBox.innerHTML=`<div class="record-error">远程拉取二维码失败：${esc(err.message)}</div>`;
   }
   toast('远程扫码失败：'+err.message);
  }finally{b.disabled=false;b.textContent=orig;}
  return;
 }
 if(b.dataset.remoteCheck){
  b.disabled=true;const orig=b.textContent;b.textContent='远程核验登录中…';
  const devId=b.dataset.remoteCheck,plat=b.dataset.remotePlat,devName=b.dataset.remoteName||'分机';
  try{
   const act=plat==='douyin'?'douyin-status':'xhs-status';
   const res=await api('hub/remote-command',{deviceId:devId,action:act,timeoutMs:20000});
   const r=res.result||{};
   if(r.loggedIn||r.is_logged_in){
    const freshBox=$('#remote-qr-box');
    if(freshBox)delete freshBox.dataset.pendingQr;
   }
   await refresh();
   if(r.loggedIn||r.is_logged_in){
    toast(`分机「${devName}」登录验证成功：${r.username||r.platformId||'已登录'}`);
   }else{
    toast(`分机「${devName}」尚未检测到登录，请确认手机上已点击确认登录`);
   }
  }catch(err){toast('远程核验失败：'+err.message);}
  finally{b.disabled=false;b.textContent=orig;}
  return;
 }
 if(b.hasAttribute('data-push-update')){
  b.disabled=true;const orig=b.textContent;b.textContent='发布热更新中…';
  try{
   const res=await api('hub/push-update',{note:'主控台一键推送'});
   await refresh();
   const rel=res.release||{};
   toast(`已发布局域网热更新 #${rel.bundleHash||''}（${rel.fileCount||0} 个文件），所有在线分机将在 30 秒内自动同步并在空闲时无感重启`);
  }catch(err){toast('推送更新失败：'+err.message);}
  finally{b.disabled=false;b.textContent=orig;}
  return;
 }
 if(b.hasAttribute('data-check-update')){
  b.disabled=true;const orig=b.textContent;b.textContent='检查并拉取中…';
  try{
   const res=await api('update/check',{});
   await refresh();
   if(res.restarting)toast(`已同步 ${res.updated||0} 个更新文件，工作台将在 1 秒内无感重启生效…`);
   else if(res.pendingRestart)toast(`已下载 ${res.updated||0} 个更新文件，当前有任务运行中，任务空闲后将自动重启生效`);
   else if(res.skipped)toast(res.reason||'当前已是最新版本');
   else toast('当前已是主控机最新版本');
  }catch(err){toast('检查更新失败：'+err.message);}
  finally{b.disabled=false;b.textContent=orig;}
  return;
 }
 if(b.hasAttribute('data-flush-all-sync')){
   b.disabled=true;const orig=b.textContent;b.textContent='同步中…';
   try{
    const rep=await api('reporting/send',{force:true}).catch(e=>({ok:false,error:e.message}));
    const lg=await api('logs/flush',{}).catch(e=>({ok:false,error:e.message}));
    await refresh();
    const repMsg=rep?.busy?'业务数据正在同步':rep?.ok?'业务数据同步成功':'业务数据失败：'+(rep?.error||'未知错误');
    const lgMsg=lg?.busy?'运行日志正在同步':lg?.ok?'运行日志同步成功':'运行日志失败：'+(lg?.error||'未知错误');
    toast(`${repMsg}；${lgMsg}`);
   }finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.hasAttribute('data-reset-hub-logs')){
   hubLogFilter={device:'',level:'',source:'',q:'',rangeMs:86400000};
   hubFilteredLogs=null;
   render();
   return;
  }
  if(b.hasAttribute('data-hot-poll-all')||b.dataset.hotPoll){
   b.disabled=true;const orig=b.textContent;b.textContent='正在刷评论…';
   try{
    const r=await api('hot-posts/poll',{feedId:b.dataset.hotPoll||''});
    await refresh();
    toast(r.skipped?(r.reason||'未执行'):`已刷新 ${r.checked} 篇热帖，发现 ${r.added} 条新评论`);
   }catch(err){toast(err.message);}
   finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.dataset.hotMute){
   b.disabled=true;
   await api('hot-posts/toggle',{feedId:b.dataset.hotMute,muted:b.dataset.muted==='true'});
   await refresh();
   return;
  }
  if(b.dataset.seedingRun){
   b.disabled=true;const orig=b.textContent;b.textContent='发送中…';
   try{await api('seeding/run-step',{planId:b.dataset.seedingRun,stepIndex:Number(b.dataset.step)});await refresh();toast('双簧控评步骤已发送');}
   catch(err){toast(err.message);}
   finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.dataset.seedingPause){
   b.disabled=true;
   await api('seeding/toggle-pause',{id:b.dataset.seedingPause,paused:b.dataset.paused==='true'});
   await refresh();
   return;
  }
  if(b.dataset.seedingCancel){
   b.disabled=true;
   await api('seeding/cancel',{id:b.dataset.seedingCancel});
   await refresh();
   toast('已取消该双簧控评计划');
   return;
  }
  if(b.dataset.execCancel){b.disabled=true;await api('executor/cancel',{id:b.dataset.execCancel});await refresh();return;}
  if(b.hasAttribute('data-run-monitor')){
   b.disabled=true;const orig=b.textContent;b.textContent='读取中…';
   try{const r=await api('automation/run',{});await refresh();toast(r.skipped?(r.reason||'巡检未执行'):'检查 '+r.checked+' 条，新回复 '+r.replies+' 条');}
   finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.dataset.applyPreset){
   b.disabled=true;
   const presets={
    safe:{collector:{provider:'executor',minDelaySec:4,maxDelaySec:8},workflow:{dailyDraftLimit:0,maxCommentsPerFeed:1,minIntervalSeconds:60,maxIntervalSeconds:150,activeHoursEnabled:true,activeStartHour:9,activeEndHour:22}},
    balanced:{collector:{provider:'auto',minDelaySec:2,maxDelaySec:5},workflow:{dailyDraftLimit:0,maxCommentsPerFeed:2,minIntervalSeconds:30,maxIntervalSeconds:75,activeHoursEnabled:true,activeStartHour:8,activeEndHour:23}},
    fast:{collector:{provider:'auto',minDelaySec:1,maxDelaySec:2},workflow:{dailyDraftLimit:0,maxCommentsPerFeed:0,minIntervalSeconds:0,maxIntervalSeconds:0,activeHoursEnabled:false,activeStartHour:0,activeEndHour:23}}
   };
   const p=presets[b.dataset.applyPreset];
   if(p){
    await api('collector/config',p.collector);
    const w=state.workflow||{},a=state.automation||{};
    const accountId=w.accountId||(state.accounts||[])[0]?.id||'';
    await api('workflow/config',{enabled:!!accountId,accountId,commentExperience:w.commentExperience||'',...p.workflow});
    await api('automation/config',{enabled:true,intervalMinutes:a.intervalMinutes||10,maxPerRun:a.maxPerRun||3,lookbackDays:a.lookbackDays||7});
    if(accountId)await api('workflow/run',{});
    await refresh();toast(accountId?'已应用推荐模式并开启自动发布与回复巡检':'已应用推荐模式，扫码绑定账号后即可自动发布');
   }
   return;
  }
  if(b.hasAttribute('data-enable-workflow')){
   b.disabled=true;
   const w=state.workflow||{},accountId=w.accountId||(state.accounts||[])[0]?.id||'';
   if(!accountId){toast('请先在「账号与扫码」扫码登录并绑定小红书账号');b.disabled=false;return;}
   await api('workflow/config',{...w,enabled:true,accountId});
   await api('workflow/run',{});
   await refresh();toast('已开启自动生成并发布，系统正在处理可跟进客户');
   return;
  }
  if(b.dataset.campaignUnlimited){b.disabled=true;await api('campaigns/target',{id:b.dataset.campaignUnlimited,targetCount:0});await refresh();toast('已解除本轮评论名额上限');return;}
  if(b.dataset.campaignRetryFailed){
   b.disabled=true;
   try{
    const r=await api('workflow/retry-failed',{campaignId:b.dataset.campaignRetryFailed});
    await refresh();
    toast(`已清除失败告警并重新排队 ${r.retried||1} 条评论任务`);
   }catch(err){toast('重试失败：'+err.message);}
   finally{b.disabled=false;}
   return;
  }
  if(b.dataset.campaignExtend){
   b.disabled=true;
   try{
    await api('collect-extend',{id:b.dataset.campaignExtend});
    await refresh();
    toast('已启动扩采，正在继续读取更多笔记与评论');
   }catch(err){toast('扩采失败：'+err.message);}
   finally{b.disabled=false;}
   return;
  }
  if(b.hasAttribute('data-workflow-run')||b.dataset.workflowRetry){
   b.disabled=true;await api(b.dataset.workflowRetry?'workflow/retry':'workflow/run',b.dataset.workflowRetry?{id:b.dataset.workflowRetry}:{});await refresh();return;
  }
  if(b.dataset.scheduleToggle||b.dataset.collectResume){
   b.disabled=true;
   if(b.dataset.collectResume)await api('collect-resume',{id:b.dataset.collectResume});
   else{
    const schedule=(state.schedules||[]).find(s=>s.id===b.dataset.scheduleToggle);
    if(!schedule)throw Error('该定时任务已不存在，请刷新后重试');
    await api('schedules/save',{...schedule,enabled:!schedule.enabled});
   }
   await refresh();return;
  }
  if(b.hasAttribute('data-feedback-refresh')||b.dataset.feedbackRead||b.hasAttribute('data-connection-refresh')){
   b.disabled=true;
   if(b.dataset.feedbackRead)await api('executor/replies',{id:b.dataset.feedbackRead});
   await refresh();return;
  }
  if(b.hasAttribute('data-report-now')){
   b.disabled=true;const orig=b.textContent;
   try{
    const r=await api('reporting/send',{});
    await refresh();
    toast(r.ok?'上报已完成':r.busy?'正在上报中，请稍候':(r.error||'上报失败'));
   }catch(err){toast('上报失败：'+err.message);}
   finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.dataset.customerNext){
   b.disabled=true;await api('customers/remind',{userId:b.dataset.customerNext,days:Number(b.dataset.days)});await refresh();customerDetail(b.dataset.customerNext);return;
  }
  if(b.hasAttribute('data-campaign-once')&&campaignPreview){
   b.disabled=true;const r=await api('campaigns/start',{plan:campaignPreview,provider:$('#campaign-provider')?.value||'auto',targetCount:Number($('#campaign-target').value)});campaignPreview=null;await refresh();toast(r.queued?'当前平台正忙，任务已加入自动排队，前序完成后立即开跑':'已启动查找任务');return;
  }
  if(b.hasAttribute('data-campaign-start')&&campaignPreview){
   b.disabled=true;await api('schedules/save',{plan:{...campaignPreview,provider:$('#campaign-provider')?.value||'auto',targetCount:Number($('#campaign-target').value),autoAI:true,incremental:true,refreshHours:6},intervalMinutes:1440,enabled:true});campaignPreview=null;await refresh();toast('已启用每日自动查找');return;
  }
  if(b.hasAttribute('data-analyze-customers')||b.dataset.redraft){
   b.disabled=true;
   if(b.dataset.redraft){await api('executor/redraft',{id:b.dataset.redraft});await refresh();toast('已更新草稿');return;}
   const userId=b.dataset.user,r=await api('customers/analyze',userId?{userIds:[userId],force:b.dataset.force==='true'}:{});
   await refresh();if(userId&&$('#detail').open)customerDetail(userId);
   toast(r.queued?'已入队 '+r.queued+' 条原文':'暂无新增待分析原文');
   watchCustomerAnalysis();return;
  }
  if(b.dataset.campaignToggle){b.disabled=true;const paused=b.dataset.paused==='true';const r=await api('campaigns/toggle',{id:b.dataset.campaignToggle,paused});await refresh();toast(paused?'任务已暂停':r.queued?'已加入自动排队，前序完成后继续采集':'任务已继续');return;}
  if(b.dataset.campaignResume){b.disabled=true;const r=await api('campaigns/toggle',{id:b.dataset.campaignResume,paused:false,resume:true});await refresh();toast(r.queued?'当前平台正忙，已加入排队等待继续采集':'已从断点继续采集');return;}
  if(b.hasAttribute('data-analysis-auto')){b.disabled=true;await api('analysis/config',{...state.analysisConfig,autoBacklog:!state.analysisConfig.autoBacklog});await refresh();return;}
  if(b.dataset.reprepare){b.disabled=true;await api('executor/reprepare',{id:b.dataset.reprepare});await refresh();toast('已重新生成');return;}
  if(b.dataset.accountEdit){
   editingAccountId=b.dataset.accountEdit;
   render();
   document.getElementById('account-sandbox-form')?.scrollIntoView({behavior:'smooth',block:'center'});
   return;
  }
  if(b.hasAttribute('data-account-edit-cancel')){
   editingAccountId='';
   render();
   return;
  }
  if(b.dataset.accountDelete){
   b.disabled=true;
   await api('accounts/delete',{id:b.dataset.accountDelete});
   if(editingAccountId===b.dataset.accountDelete)editingAccountId='';
   await refresh();
   toast('已删除该账号配置');
   return;
  }
  if(b.dataset.accountProbe||b.hasAttribute('data-test-form-proxy')){
   b.disabled=true;const orig=b.textContent;b.textContent='检测出口 IP 中…';
   try{
    const formEl=document.getElementById('account-sandbox-form');
    const payload=b.dataset.accountProbe
     ?{id:b.dataset.accountProbe}
     :{proxyUrl:formEl?.querySelector('[name="proxyUrl"]')?.value||'',region:formEl?.querySelector('[name="region"]')?.value||'auto',language:formEl?.querySelector('[name="language"]')?.value||'all'};
    const res=await api('accounts/probe-proxy',payload);
    await refresh();
    if(res.ok){
     toast(`出口检测通过：${res.countryCode||res.country} · ${res.ip}（延迟 ${res.latencyMs||0}ms · 时区 ${res.timezone||'Asia/Shanghai'}）`);
    }else{
     toast('代理出口检测失败：'+(res.error||'连接超时'));
    }
   }finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.dataset.proxySyncSubs!==undefined){
   const raw=$('#proxy-subs-input')?.value||'';
   b.disabled=true;const orig=b.textContent;b.textContent='解析订阅中…';
   try{
    const res=await api('proxy/subscriptions',{subscriptions:raw});
    await refresh();
    toast(`已解析订阅，共识别 ${res.state?.totalNodes||0} 个有效节点`);
   }finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.dataset.proxyAssign){
   const plat=b.dataset.proxyAssign;
   const regionId=document.querySelector(`[data-proxy-select="${plat}"]`)?.value||'';
   if(!regionId){toast('请先选择一个落地位置');return;}
   b.disabled=true;const orig=b.textContent;b.textContent='防拉黑体检并切换中…';
   try{
    const res=await api('proxy/assign',{platform:plat,regionId,autoProbe:true});
    await refresh();
    const slot=res.state?.slots?.[plat];
    toast(slot?.meltdown?`警告：${slot.meltdownReason}`:`已切换到 ${slot?.regionLabel||regionId}，锁定干净节点「${slot?.activeNode||'无'}」`);
   }finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.dataset.proxyRotate){
   const plat=b.dataset.proxyRotate;
   b.disabled=true;const orig=b.textContent;b.textContent='切换干净 IP 中…';
   try{
    const res=await api('proxy/rotate',{platform:plat,blacklistCurrent:false});
    await refresh();
    toast(res.meltdown?res.meltdownReason:`已切换至同地区干净节点「${res.activeNode}」`);
   }finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.dataset.proxyProbeRegion){
   const regionId=b.dataset.proxyProbeRegion;
   b.disabled=true;const orig=b.textContent;b.textContent='体检中…';
   try{
    const res=await api('proxy/probe',{regionId});
    await refresh();
    toast(`已完成该地区 ${res.tested||0} 个节点的双平台防拉黑体检`);
   }finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.dataset.proxyClearBl!==undefined){
   b.disabled=true;const orig=b.textContent;b.textContent='清空中…';
   try{
    await api('proxy/blacklist/clear',{platform:'all'});
    await refresh();
    toast('已清空小红书与抖音的 24h 节点拉黑冷却记录');
   }finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.dataset.accountShow||b.dataset.accountHide){
   const isShow=Boolean(b.dataset.accountShow);
   const accId=b.dataset.accountShow||b.dataset.accountHide;
   b.disabled=true;const orig=b.textContent;b.textContent=isShow?'拉回中…':'隐藏中…';
   try{
    await api(isShow?'accounts/show-sandbox':'accounts/hide-sandbox',{id:accId});
    toast(isShow?'已把该账号的后台沙箱窗口拉回主屏幕正中央，可直接人工过验证码':'已把该账号沙箱窗口隐藏回屏幕外后台运行');
   }finally{b.disabled=false;b.textContent=orig;}
   return;
  }
  if(b.dataset.accountSandbox){
   b.disabled=true;const orig=b.textContent;b.textContent='启动沙箱中…';
   try{
    const res=await api('accounts/open-sandbox',{id:b.dataset.accountSandbox});
    await refresh();
    if(res.is_logged_in||res.loggedIn){
     toast(`沙箱浏览器已就绪，账号「${res.username||res.account?.name||'已登录'}」已自动识别绑定`);
    }else{
     const qrBox=res.platform==='douyin'?$('#douyin-status'):$('#login-qr');
     const img=qrImageUrl(res.img||res.qrImage);
     if(qrBox&&img){
      qrBox.innerHTML=`<div class="qr-card"><img src="${esc(img)}" alt="沙箱扫码二维码"><p>请用${res.platform==='douyin'?'抖音':'小红书'} App 扫码（也在弹出的独立沙箱 Edge 窗口中同步显示）</p></div>`;
      qrBox.dataset.pendingQr='';
     }
     toast(img?'请使用二维码登录该账号的沙箱':'请在该账号的独立沙箱窗口内完成登录');
    }
   }finally{b.disabled=false;b.textContent=orig;}
   return;
  }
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
 const btn=f.querySelector('button:not([type="button"]):not(.chip)')||f.querySelector('button.primary');
 if(btn)btn.disabled=true;
 try{
  if(f.id==='campaign-goal'){
   if(btn)btn.textContent='规划中…';
   const r=await api('collection-plan',{goal:b.goal});
   campaignPreview=r.plan;$('#campaign-preview').innerHTML=planPreview(r.plan);
   delete f.dataset.dirty;
   return;
  }
  if(f.id==='account-form')await api('accounts',b);
  else if(f.id==='account-sandbox-form'){
   await api('accounts/save',{...b,strictProxy:b.strictProxy==='on'});
   editingAccountId='';
   delete f.dataset.dirty;
   await refresh();
   toast('账号沙箱、日韩家宽代理与专属人设已保存');
   return;
  }
  else if(f.id==='whitelist-form'){await api('whitelist/save',b);toast('防撞车白名单已保存');}
  else if(f.id==='hub-shared-form'){
   await api('hub/shared-config',b);
   await api('whitelist/save',{teamAccounts:b.teamAccounts,ignoredUsers:b.ignoredUsers});
   if(b.webhookUrl)await api('notifications/config',{webhookUrl:b.webhookUrl,enabled:true,desktopNotify:state.notifications?.desktopNotify!==false});
   delete f.dataset.dirty;
   await refresh();
   toast('全团队白名单、同行词与群机器人已保存并广播下发');
   return;
  }
  else if(f.id==='hub-log-filter'){
   hubLogFilter={...hubLogFilter,device:b.device||'',level:b.level||'',source:b.source||'',q:b.q||''};
   const r=await api('hub/logs',hubLogFilter);
   hubFilteredLogs=r.logs||[];
   render();
   return;
  }
  else if(f.id==='task-form')await api('tasks',{...b,leadId:f.dataset.id});
  else if(f.id==='review-form')await api('review',{...b,leadId:f.dataset.id});
  else if(f.classList.contains('event-form'))await api('event',{...b,taskId:f.dataset.task,eventId:crypto.randomUUID()});
  else if(f.id==='execution-prepare-form')await api('executor/prepare',b);
  else if(f.classList.contains('execution-send-form')){
   const x=(state.executions||[]).find(x=>x.id===f.dataset.id);
   if(!x)throw Error('该发布记录已不存在，请刷新后重试');
   await api('executor/send',{id:x.id,confirmedAccountId:b.confirmed?x.accountId:null});
  }
  else if(f.id==='reporting-form')await api('reporting/config',{...b,enabled:b.enabled==='on'});
  else if(f.id==='lan-pair-form'){
   const r=await api('lan/pair',{code:b.code,hubIp:b.hubIp,hubPort:Number(b.hubPort||8780),hubFingerprint:b.hubFingerprint,deviceName:b.deviceName,newDevice:b.newDevice==='on'});
   delete f.dataset.dirty;
   await refresh();
   toast(`已接入主控机（${r.url}）`);
   return;
  }
  else if(f.id==='customer-form')await api('customers/save',{...b,userId:f.dataset.user,nextFollowAt:b.nextFollowAt?b.nextFollowAt+':00+08:00':''});
  else if(f.id==='customer-note-form')await api('customers/note',{...b,userId:f.dataset.user});
  else if(f.id==='automation-form')await api('automation/config',{...b,enabled:b.enabled==='on'});
  else if(f.id==='notification-form'){await api('notifications/config',{...b,enabled:b.enabled==='on',desktopNotify:b.desktopNotify==='on'});toast('客户追问提醒设置已保存');}
  else if(f.id==='hot-post-pin-form'){await api('hot-posts/pin',b);f.reset();toast('已加入高转化热帖蹲守池');}
  else if(f.id==='hot-posts-config-form'){await api('hot-posts/config',{...b,enabled:b.enabled==='on'});toast('热帖蹲守策略已保存');}
  else if(f.id==='seeding-create-form'){await api('seeding/create',b);f.reset();toast('已创建自营帖双簧控评计划，系统将按错峰时间表自动盖楼');}
  else if(f.id==='workflow-form')await api('workflow/config',{...b,enabled:b.enabled==='on',activeHoursEnabled:b.activeHoursEnabled==='on'});
  else if(f.id==='collector-config-form')await api('collector/config',b);
  else if(f.id==='ai-settings-form')await api('settings',b);
  else if(f.id==='tikhub-settings-form')await api('tikhub/config',b);
  else if(f.id==='schedule-form'){
   const plan=(state.collections||[]).find(j=>j.id===b.collectionId);
   if(!plan)throw Error('该采集任务已不存在，请刷新后重试');
   await api('schedules/save',{plan:{...plan,incremental:b.incremental==='on',refreshHours:Number(b.refreshHours||plan.refreshHours||6)},intervalMinutes:Number(b.intervalMinutes),enabled:b.enabled==='on'});
  }
  else if(f.id==='analysis-settings')await api('analysis/config',b);
  else if(f.matches('.feedback-done'))await api('feedback/finish',{id:f.dataset.id,note:b.note});
  else return;
  delete f.dataset.dirty;
  await refresh();
  if(f.id==='review-form')detail(f.dataset.id);
  else if(f.id==='task-form')$('#detail').close();
  else if(f.dataset.user)customerDetail(f.dataset.user);
  else if(f.matches('.feedback-done')&&$('#detail').open&&$('#detail').dataset.customerId)customerDetail($('#detail').dataset.customerId);
  toast('已保存');
 }catch(err){toast(err.message);}
 finally{if(btn){btn.disabled=false;if(f.id==='campaign-goal')btn.innerHTML='生成查找方案 <span class="kbd">↵</span>';}}
});

setInterval(async()=>{
 if(!['collect','customers','sources','leads','deliveries','overview','team','hotposts','seeding','executor','feedback','ai','health'].includes(page)||document.hidden||document.querySelector('dialog[open]'))return;
 const active=(state.collections||[]).some(x=>x.status==='运行中')||(state.executions||[]).some(x=>['发送中','待发送','结果未知','执行器报告成功'].includes(x.status)&&!x.verificationClosedAt)||(state.analysisJobs||[]).some(x=>['排队中','分析中'].includes(x.status));
 if(dataUpdatedAt&&Date.now()-Date.parse(dataUpdatedAt)<(active?8000:30000))return;
 try{await refresh({background:true});}catch{}
},8000);

refresh().catch(e=>toast(e.message));
