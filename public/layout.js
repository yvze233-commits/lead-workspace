function navIcon(key){const paths={overview:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',collect:'M12 3v12m-5-5 5 5 5-5 M4 16v5h16v-5',leads:'M4 5h16v15H4z M8 3v4m8-4v4 M8 11h8m-8 4h5',tasks:'M8 4h12v17H4V4h4m0-1h8v4H8z M8 12l2 2 5-5',executor:'m3 4 18 8-18 8 4-8-4-8zm4 8h14',reports:'M4 3v18h17 M8 17v-5m5 5V7m5 10v-8',accounts:'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M4 21v-3a8 5 0 0 1 16 0v3',ai:'M4 7h16M4 17h16 M8 4v6m8 4v6'};return `<span class="nav-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[key]}"></path></svg></span>`}
function foldContents(form,start,end,label){const children=[...form.children],a=children.indexOf(start),b=end?children.indexOf(end):children.length;if(a<0)return;const d=document.createElement('details'),summary=document.createElement('summary');summary.textContent=label;d.append(summary);start.before(d);children.slice(a,b).forEach(x=>d.append(x));return d}
function polishLayout(){
 const nav=$('#nav');const g=document.createElement('div');g.className='nav-group';g.textContent='工作空间';nav.prepend(g);const settings=document.createElement('div');settings.className='nav-group';settings.textContent='管理';nav.querySelector('[data-page="accounts"]')?.before(settings);
 const content=$('#content');content.dataset.page=page;
 for(const table of content.querySelectorAll('table')){const wrap=document.createElement('div');wrap.className='table-wrap';table.before(wrap);wrap.append(table)}
 if(page==='overview'){const flow=document.createElement('div');flow.className='flow';flow.innerHTML=[['collect','01','采集新线索'],['leads','02','筛选与判断'],['tasks','03','安排跟进'],['executor','04','执行评论']].map(([p,n,t])=>`<button data-page="${p}"><em>${n}</em>${t} ↗</button>`).join('');content.querySelector('.title').after(flow)}
 if(page==='collect'){
  const config=$('#tikhub-form'),outer=config.parentElement,section=config.nextElementSibling;config.remove();const plan=$('#plan-form'),form=$('#collect-form');outer.className='collection-layout';outer.replaceChildren(plan,form);
  const strip=document.createElement('div');strip.className='setup-strip';strip.innerHTML=`<div><b>采集连接</b> <span>TikHub ${state.tikhub?.hasKey?'已配置':'待配置'} · AI ${state.settings.hasKey?'已配置':'待配置'}</span></div><button data-page="ai">管理接口 →</button>`;outer.before(strip);
  plan.insertAdjacentHTML('afterbegin','<div class="eyebrow">AI ASSISTANT</div>');form.insertAdjacentHTML('afterbegin','<div class="eyebrow">COLLECTION PLAN</div>');
  const start=form.querySelector('[name="noteType"]')?.closest('.split');const end=form.querySelector('[name="includeAuthors"]')?.closest('label');if(start&&end)foldContents(form,start,end,'高级设置 · 笔记类型、采集页数与调用上限');
  plan.querySelector('p').textContent='描述需求，AI 会将建议填入右侧计划。你也可以直接手动填写。';updateEstimate();
 }
 if(page==='ai'){
  content.querySelector('h1').textContent='AI 与接口设置';content.querySelector('.title p').textContent='集中管理数据来源、分析模型与业务知识。';
  const panel=document.createElement('form');panel.id='tikhub-form';panel.className='panel';panel.innerHTML=`<h2>数据来源 · TikHub</h2><div class="split"><div><label>API Key</label><input type="password" name="apiKey" autocomplete="new-password" placeholder="${state.tikhub?.hasKey?'已配置，留空保留':'填入购买的 TikHub API Key'}"></div><div><label>连接状态</label><span class="pill">${state.tikhub?.hasKey?'密钥已保存':'尚未配置'}</span><p>用于按关键词获取小红书笔记与评论。</p></div></div><button class="primary">保存数据接口</button>`;content.querySelector('#ai-form').before(panel);
 }
 if(page==='executor'){
  const form=$('#executor-config-form');const heading=form.querySelector('h2');heading.textContent='账号连接';const first=form.querySelector('label'),end=form.querySelector('.row');foldContents(form,first,end,'连接设置 · 服务地址与认证');
  const notice=content.querySelector('.notice');notice.textContent='先连接本机服务并扫码登录，再选择跟进任务准备评论。发送前核对账号与正文。';
  const prep=$('#execution-prepare-form');const firstId=prep.querySelector('[name="feedId"]').previousElementSibling;const endId=prep.querySelector('[name="content"]').previousElementSibling;const technical=foldContents(prep,firstId,endId,'目标信息 · 笔记ID与评论定位参数');prep.addEventListener('invalid',()=>technical.open=true,true);
 }
 for(const f of content.querySelectorAll('form')){for(const el of f.querySelectorAll('input,textarea,select')){if(!el.id)el.id=f.id+'-'+(el.name||Math.random().toString(36).slice(2));const prev=el.previousElementSibling;if(prev?.tagName==='LABEL'&&!prev.contains(el))prev.htmlFor=el.id}}
}
