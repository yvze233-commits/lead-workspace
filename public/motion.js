// 动效引擎：页面编排 · 视图过渡 · 抽屉 · 数字滚动 · 主题切换
// 原则：只在「进入」时编排入场，数据轮询刷新时保持静止，仅对变化的数字做补间。
const root=document.documentElement;
const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
const EASE_OUT=t=>t===1?1:1-Math.pow(2,-10*t);
const counts=new Map();
let lastKey='',enterTimer=0;

function transition(update,type='page'){
 if(typeof document.startViewTransition!=='function'||reduced()){update();return;}
 root.dataset.vt=type;
 const t=document.startViewTransition(update);
 t.finished.finally(()=>{if(root.dataset.vt===type)delete root.dataset.vt;});
}

function stagger(content){
 let i=0;
 for(const el of content.children){if(el.classList.contains('title'))continue;el.style.setProperty('--i',Math.min(i++,8));}
 const lists='tbody,.task-list,.delivery-list,.batch-list,.conversation-list,.rules-grid,.product-summary,.data-kpi-ribbon,.kpi-strip,.chart-grid,.campaign-workbench,.funnel,.donut-legend,.inbox-tasks,.list-card,.mc-hero-ribbon,.mc-kpi-4,.mc-ops-deck,.mc-bento-grid,.mc-device-grid,.mc-log-terminal,.preset-grid';
 for(const list of content.querySelectorAll(lists))[...list.children].forEach((c,j)=>c.style.setProperty('--j',Math.min(j,14)));
}

function countUp(scope,key,entering){
 scope.querySelectorAll('[data-count]').forEach((el,idx)=>{
  const id=key+'|'+idx,to=Number(el.dataset.count);
  if(!Number.isFinite(to))return;
  const prev=counts.get(id);counts.set(id,to);
  const from=entering?0:(prev??to);
  if(from===to||reduced()){el.textContent=String(to);return;}
  if(!entering){el.classList.remove('is-ticking');void el.offsetWidth;el.classList.add('is-ticking');}
  const start=performance.now(),dur=entering?820:560;
  el.textContent=String(from);
  const step=now=>{
   if(!el.isConnected)return;
   const p=Math.min(1,(now-start)/dur);
   el.textContent=String(Math.round(from+(to-from)*EASE_OUT(p)));
   if(p<1)requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
 });
}

function afterRender(content,key){
 const entering=key!==lastKey;lastKey=key;
 content.classList.remove('is-entering');
 if(entering&&!reduced()){
  stagger(content);void content.offsetWidth;content.classList.add('is-entering');
  clearTimeout(enterTimer);enterTimer=setTimeout(()=>content.classList.remove('is-entering'),1600);
 }
 countUp(content,key,entering);
}

// —— 抽屉：滑入 / 滑出 / 内容切换 ——
function setupDrawer(){
 const d=document.getElementById('detail');if(!d||typeof HTMLDialogElement==='undefined')return;
 const nativeClose=HTMLDialogElement.prototype.close,nativeShow=HTMLDialogElement.prototype.showModal;
 let closing=0,lastHead='',openTimer=0;
 const choreograph=()=>{
  [...d.children].forEach((c,k)=>c.style.setProperty('--k',Math.min(k,8)));
  d.classList.remove('is-opening');void d.offsetWidth;d.classList.add('is-opening');
  clearTimeout(openTimer);openTimer=setTimeout(()=>d.classList.remove('is-opening'),900);
 };
 d.showModal=function(){
  if(closing){clearTimeout(closing);closing=0;d.classList.remove('is-closing');}
  if(!d.open)nativeShow.call(d);
  lastHead=d.querySelector('h2')?.textContent||'';
  if(!reduced())choreograph();
 };
 d.close=function(v){
  if(!d.open||closing)return;
  if(reduced()){nativeClose.call(d,v);return;}
  d.classList.add('is-closing');
  closing=setTimeout(()=>{closing=0;d.classList.remove('is-closing','is-opening');nativeClose.call(d,v);},260);
 };
 d.addEventListener('cancel',e=>{e.preventDefault();d.close();});
 d.addEventListener('click',e=>{
  if(e.target!==d)return;
  const r=d.getBoundingClientRect();
  if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close();
 });
 // 抽屉内切换到另一份档案时重放入场（轮询刷新同一份档案时不打扰）
 new MutationObserver(()=>{
  if(!d.open||closing)return;
  const head=d.querySelector('h2')?.textContent||'';
  if(head!==lastHead){lastHead=head;if(!reduced()){d.scrollTop=0;choreograph();}}
 }).observe(d,{childList:true});
}

// —— 主题：圆形揭幕 ——
function setTheme(next){
 root.dataset.theme=next;
 try{localStorage.setItem('lead-theme',next);}catch{}
 document.querySelector('meta[name="theme-color"]')?.setAttribute('content',next==='dark'?'#09090b':'#f5f7fb');
}
document.addEventListener('click',e=>{
 const b=e.target.closest?.('#theme-toggle');if(!b)return;
 const next=root.dataset.theme==='dark'?'light':'dark';
 if(typeof document.startViewTransition!=='function'||reduced()){setTheme(next);return;}
 const r=b.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
 const radius=Math.hypot(Math.max(x,innerWidth-x),Math.max(y,innerHeight-y));
 root.dataset.vt='theme';
 const t=document.startViewTransition(()=>setTheme(next));
 t.ready.then(()=>root.animate({clipPath:[`circle(0px at ${x}px ${y}px)`,`circle(${radius}px at ${x}px ${y}px)`]},{duration:640,easing:'cubic-bezier(.65,0,.35,1)',pseudoElement:'::view-transition-new(root)'}));
 t.finished.finally(()=>{if(root.dataset.vt==='theme')delete root.dataset.vt;});
});

// —— 卡片聚光 + Aceternity 3D 微倾：rAF 节流 ——
let pending=null,activeTilt=null;
document.addEventListener('pointermove',e=>{
 if(pending)return;
 pending=e;
 requestAnimationFrame(()=>{
  const ev=pending;pending=null;
  const card=ev.target.closest?.('.spot');
  if(card){
   const r=card.getBoundingClientRect();
   const x=ev.clientX-r.left,y=ev.clientY-r.top;
   card.style.setProperty('--mx',`${x}px`);
   card.style.setProperty('--my',`${y}px`);
  }
  const tilt=ev.target.closest?.('.tilt-card');
  if(activeTilt&&activeTilt!==tilt){
   activeTilt.style.setProperty('--rx','0deg');
   activeTilt.style.setProperty('--ry','0deg');
   activeTilt=null;
  }
  if(tilt&&!reduced()){
   activeTilt=tilt;
   const r=tilt.getBoundingClientRect();
   const px=(ev.clientX-r.left)/Math.max(1,r.width)-0.5;
   const py=(ev.clientY-r.top)/Math.max(1,r.height)-0.5;
   tilt.style.setProperty('--ry',`${(px*5.5).toFixed(2)}deg`);
   tilt.style.setProperty('--rx',`${(-py*5.5).toFixed(2)}deg`);
  }
 });
},{passive:true});
document.addEventListener('pointerleave',()=>{
 if(activeTilt){
  activeTilt.style.setProperty('--rx','0deg');
  activeTilt.style.setProperty('--ry','0deg');
  activeTilt=null;
 }
},true);

// —— 按钮按压涟漪（主按钮）——
document.addEventListener('pointerdown',e=>{
 const b=e.target.closest?.('button.primary');if(!b||b.disabled||reduced())return;
 const r=b.getBoundingClientRect(),s=document.createElement('span');
 s.className='ripple';s.style.left=e.clientX-r.left+'px';s.style.top=e.clientY-r.top+'px';
 b.append(s);s.addEventListener('animationend',()=>s.remove(),{once:true});
});

setupDrawer();
globalThis.motion={transition,afterRender,setTheme};
