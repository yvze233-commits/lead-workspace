export function campaignWorkspace({state,esc,time,title,preview}){
 const cards=state.campaigns||[],q=state.analysisConfig||{},leads=state.leads||[],xs=state.executions||[],es=state.events||[];
 const limitLabel=q.dailyLimit===0?'不限':(q.dailyLimit??200);
 const remainLabel=q.dailyLimit===0?'不限':(q.remainingToday??Math.max(0,(q.dailyLimit??200)-(q.usedToday||0)));
 const usedPct=q.dailyLimit?Math.min(100,Math.round((q.usedToday||0)/q.dailyLimit*100)):18;
 const totalLeads=leads.length,analyzed=leads.filter(l=>l.analysis).length,unanalysed=totalLeads-analyzed;
 const highIntent=leads.filter(l=>l.analysis?.value==='可跟进'&&['高','中'].includes(l.analysis?.intent)).length;
 const verified=xs.filter(x=>x.status==='已核验成功').length;
 const replied=new Set(es.filter(e=>e.action==='收到回复').map(e=>e.responderUserId||leads.find(l=>l.id===e.leadId)?.userId).filter(Boolean)).size;

 // Ant Design 5.x Chart Palette
 const demandCounts=[
  ['寻找机构',leads.filter(l=>l.analysis?.demandType==='寻找机构').length,'#1677ff'],
  ['比较课程',leads.filter(l=>l.analysis?.demandType==='比较课程').length,'#722ed1'],
  ['费用试听',leads.filter(l=>l.analysis?.demandType==='费用试听').length,'#eb2f96'],
  ['学习方法',leads.filter(l=>l.analysis?.demandType==='学习方法').length,'#faad14'],
  ['待AI分析',unanalysed,'#52c41a']
 ];
 const sumDemand=Math.max(1,demandCounts.reduce((s,[,n])=>s+n,0));
 let deg=0;
 const conic=demandCounts.map(([,n,c])=>{const start=deg;deg+=Math.round(n/sumDemand*360);return `${c} ${start}deg ${deg}deg`;}).join(', ');

 const dayKey=d=>new Date(d).toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
 const days=Array.from({length:7},(_,i)=>{
  const d=new Date(Date.now()-(6-i)*86400000),k=dayKey(d);
  const lCount=leads.filter(l=>dayKey(l.createdAt)===k).length;
  const vCount=xs.filter(x=>x.status==='已核验成功'&&dayKey(x.finishedAt||x.createdAt)===k).length;
  return {label:d.toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric'}),l:lCount,v:vCount};
 });
 const maxDay=Math.max(4,...days.map(d=>Math.max(d.l,d.v)));
 const pts=days.map((d,i)=>`${20+i*44},${86-Math.round(d.l/maxDay*64)}`).join(' ');
 const areaPts=`20,86 ${pts} ${20+6*44},86`;

 return title('找客户 · 任务进度','查找评论区的意向客户，自动回复并核验发布结果。')+`
 <div class="bento-analytics">
  <div class="bento-card bento-funnel">
   <div class="bento-head"><span>全链路获客转化漏斗</span><span class="state-chip state-info">${totalLeads} 信号</span></div>
   <div class="funnel-bars">
    ${[
     ['采集评论信号',totalLeads,100,'#1677ff'],
     ['已完成AI分析',analyzed,totalLeads?Math.round(analyzed/totalLeads*100):0,'#722ed1'],
     ['中高意向买家',highIntent,totalLeads?Math.round(highIntent/totalLeads*100):0,'#eb2f96'],
     ['核验成功触达',verified,totalLeads?Math.round(verified/totalLeads*100):0,'#52c41a'],
     ['收到客户回复',replied,totalLeads?Math.round(replied/totalLeads*100):0,'#faad14']
    ].map(([label,val,pct,color])=>`<div class="funnel-row"><div class="funnel-label"><span>${label}</span><b>${val} <small>(${pct}%)</small></b></div><div class="funnel-track"><i style="--w:${Math.max(pct,val?8:2)}%;--c:${color}"></i></div></div>`).join('')}
   </div>
  </div>
  <div class="bento-card bento-donut">
   <div class="bento-head"><span>线索需求分布</span><button type="button" class="btn-link" data-page="customers">查看客户池 →</button></div>
   <div class="donut-wrap">
    <div class="donut-ring" style="background:conic-gradient(${totalLeads?conic:'#f0f0f0 0deg 360deg'})"><div class="donut-hole"><strong>${totalLeads}</strong><small>总线索</small></div></div>
    <div class="donut-legend">${demandCounts.map(([k,n,c])=>`<div class="legend-item"><span class="legend-dot" style="background:${c}"></span><span>${k}</span><b>${n}</b></div>`).join('')}</div>
   </div>
  </div>
  <div class="bento-card bento-spark">
   <div class="bento-head"><span>近 7 日信号与触达趋势</span><span class="spark-legend"><i></i>新增信号 <em class="v-dot"></em>核验触达</span></div>
   <svg class="spark-svg" viewBox="0 0 304 110" aria-label="近7日趋势图">
    <defs><linearGradient id="sparkGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#1677ff" stop-opacity="0.22"></stop><stop offset="100%" stop-color="#1677ff" stop-opacity="0.0"></stop></linearGradient></defs>
    <line x1="16" y1="22" x2="288" y2="22" stroke="#f0f0f0" stroke-dasharray="3 3"></line>
    <line x1="16" y1="54" x2="288" y2="54" stroke="#f0f0f0" stroke-dasharray="3 3"></line>
    <line x1="16" y1="86" x2="288" y2="86" stroke="#d9d9d9"></line>
    <polygon points="${areaPts}" fill="url(#sparkGrad)" class="svg-area-anim"></polygon>
    <polyline points="${pts}" fill="none" stroke="#1677ff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="svg-line-anim"></polyline>
    ${days.map((d,i)=>{const x=20+i*44,y=86-Math.round(d.l/maxDay*64),vh=Math.round(d.v/maxDay*64);return `<rect x="${x+5}" y="${86-vh}" width="7" height="${vh}" rx="2" fill="#52c41a" opacity="0.85"></rect><circle cx="${x}" cy="${y}" r="3.5" fill="#ffffff" stroke="#1677ff" stroke-width="2" class="svg-dot-anim"></circle><text x="${x}" y="103" text-anchor="middle" fill="#8c8c8c" font-size="10">${d.label}</text><text x="${x}" y="${Math.max(12,y-7)}" text-anchor="middle" fill="#1677ff" font-size="10" font-weight="600">${d.l||''}</text>`;}).join('')}
   </svg>
  </div>
 </div>
 <div class="campaign-workbench"><section class="panel campaign-compose"><div class="panel-head"><h2>新建找客任务</h2><span class="muted">AI 自动规划高转化搜索词并过滤水词</span></div><form id="campaign-goal" class="compose-bar"><div class="compose-input"><label for="campaign-goal-text" class="sr-only">目标客户描述</label><textarea id="campaign-goal-text" name="goal" rows="2" required maxlength="2000" placeholder="描述你想寻找的目标客户画像，例如：找最近在问日语网课价格、求推荐一对一私教或对比机构的零基础学员…"></textarea></div><div class="compose-submit"><button class="primary">生成查找方案</button></div></form><div id="campaign-preview">${preview}</div></section>
 <aside class="panel campaign-budget"><div class="panel-head"><h2>AI 分析队列额度</h2><button type="button" class="btn-xs" data-analysis-auto>${q.autoBacklog?'自动处理：开启':'自动处理：暂停'}</button></div><div class="gauge-row"><svg class="radial-gauge" viewBox="0 0 64 64"><circle cx="32" cy="32" r="26" fill="none" stroke="#f0f0f0" stroke-width="6"></circle><circle cx="32" cy="32" r="26" fill="none" stroke="#1677ff" stroke-width="6" stroke-linecap="round" stroke-dasharray="163" stroke-dashoffset="${Math.round(163*(1-usedPct/100))}" transform="rotate(-90 32 32)" class="gauge-ring-anim"></circle><text x="32" y="36" text-anchor="middle" font-size="12" font-weight="600" fill="rgba(0,0,0,0.88)">${usedPct}%</text></svg><div class="budget-strip"><div><small>待分析</small><strong>${q.unanalysed??q.backlog??0}</strong></div><div><small>待复核</small><strong>${q.reanalysis||0}</strong></div><div><small>今日已用</small><strong>${q.usedToday||0}<span class="stat-sub">/${limitLabel}</span></strong></div><div><small>剩余额度</small><strong>${remainLabel}</strong></div></div></div></aside></div>
 <section class="panel"><div class="panel-head"><h2>任务执行队列 <span class="record-count">${cards.length}</span></h2><span class="muted">展开“运行明细”查看请求耗用与核验漏斗</span></div><div class="task-list">${cards.length?cards.slice().sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||''))).map(c=>taskResult(c,{esc,time})).join(''):'<div class="empty-state">尚未创建找客任务，在上方输入目标客户描述即可开始。</div>'}</div></section>
 <section class="panel schedule-strip"><div class="panel-head"><h2>每日定时查找 <span class="record-count">${(state.schedules||[]).length}</span></h2></div>${(state.schedules||[]).map(s=>`<div class="action-line"><div><b>${esc(s.plan.goal||s.plan.keyword)}</b><p>${esc(s.plan.keyword)} · 每 ${s.intervalMinutes/60} 小时 · ${s.enabled?'下次 '+time(s.nextRunAt):'已暂停'} · 每轮目标 ${s.plan.targetCount||5} 条</p></div><button data-schedule-toggle="${esc(s.id)}">${s.enabled?'暂停查找':'继续查找'}</button></div>`).join('')||'<div class="empty-state">暂未设置每日自动查找计划</div>'}</section>`;
}
function taskResult(c,{esc,time}){
 const verified=Number(c.verified)||0,target=Number(c.targetCount)||0,percent=target?Math.min(100,Math.round(verified/target*100)):0;
 const metrics=[['发现用户',c.customerCount],['可跟进',c.valuable],['待发送',c.review],['收到回复',c.replied]];
 const evidence=[['读取笔记',c.notes],['读取评论',c.readComments],['分析完成',c.analyzed],['排除原文',c.excluded],['新增原文',c.newSourceCount??c.sourceCount],['重复命中',c.repeatedSourceCount],['数据请求',c.requests],['待分析',c.pending],['核验中',c.verifying],['未确认',c.unresolved],['发送失败',c.failed],['有效咨询',c.consulting]];
 return `<article class="task-result"><div class="task-result-main"><div class="task-identity"><div class="task-meta"><span class="state-chip ${c.paused?'state-paused':c.collectionStatus==='运行中'?'state-live':''}">${esc(c.status||'未记录')}</span><h3>${esc(c.keyword||'未命名任务')}</h3><time>${time(c.createdAt)}</time></div><p class="text-preview">${esc(c.goal)}</p></div><dl class="task-metrics">${metrics.map(([k,v])=>`<div><dt>${k}</dt><dd>${v??'—'}</dd></div>`).join('')}</dl><div class="task-progress"><div><strong>${verified}</strong><span> / ${target||'未设'} 已核验</span><small>${target?Math.max(0,target-verified)+' 条待完成':'历史任务'}</small></div><progress max="100" value="${percent}" aria-label="评论目标完成进度"></progress></div><div class="record-actions"><button data-campaign-customers="${esc(c.id)}">客户</button><button class="primary" data-campaign-review="${esc(c.id)}">评论 →</button></div></div><details class="task-more" data-keep="task:${esc(c.id)}"><summary>运行明细${(c.issues||[]).length?' · '+c.issues.length+' 项异常':''}</summary><p>${esc(c.goal)}</p><dl class="task-evidence">${evidence.map(([k,v])=>`<div><dt>${k}</dt><dd>${v??'未记录'}</dd></div>`).join('')}</dl>${(c.issues||[]).map(x=>`<p class="record-error">${esc(x)}</p>`).join('')}${(c.exclusionReasons||[]).map(r=>`<div class="exclusion-row"><span>${esc(r.name)}</span><p>${esc(r.reason)}</p><button data-customer="${esc(r.userId)}">查看依据</button></div>`).join('')}<div class="record-actions"><button data-campaign-toggle="${esc(c.id)}" data-paused="${!c.paused}">${c.paused?'继续后续处理':'暂停任务'}</button>${['已中断','部分完成','失败','已停止'].includes(c.collectionStatus)?`<button data-campaign-resume="${esc(c.id)}">从断点继续采集</button>`:''}</div></details></article>`;
}
