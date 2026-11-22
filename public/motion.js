// 动效引擎：React Bits 风格全家桶（HoloCard · MagicBento · macOS Dock · Magnet · ViewTransitions · 数字滚动）
// 原则：全部零依赖 60fps GPU 加速，严格尊重 prefers-reduced-motion，数据轮询刷新不打扰。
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

// —— React Bits 全家桶交互控制器（HoloCard + MagicBento 跨卡感应 + macOS Dock 波浪放大 + Magnet 磁吸）——
let pendingMove=null,activeHolo=null,activeMagnet=null,lastBentoCards=[];

function resetHolo(el){
 if(!el)return;
 el.style.setProperty('--rx','0deg');
 el.style.setProperty('--ry','0deg');
 el.style.setProperty('--holo-op','0');
}
function resetMagnet(el){
 if(!el)return;
 el.style.setProperty('--mag-x','0px');
 el.style.setProperty('--mag-y','0px');
}
function resetDock(){
 const dock=document.getElementById('sidebar');
 if(!dock)return;
 dock.querySelectorAll('.nav-item,.workspace-create,.theme-toggle,.workspace-brand').forEach(el=>{
  el.style.removeProperty('--dock-scale');
  el.style.removeProperty('--dock-lift');
 });
}

document.addEventListener('pointermove',e=>{
 if(pendingMove)return;
 pendingMove=e;
 requestAnimationFrame(()=>{
  const ev=pendingMove;pendingMove=null;
  if(reduced())return;
  const cx=ev.clientX,cy=ev.clientY;

  // 1. Spotlight 聚光追踪
  const spot=ev.target.closest?.('.spot');
  if(spot){
   const r=spot.getBoundingClientRect();
   spot.style.setProperty('--mx',`${cx-r.left}px`);
   spot.style.setProperty('--my',`${cy-r.top}px`);
  }

  // 2. React Bits HoloCard 全息彩虹折射 + 3D 透视倾斜
  const holo=ev.target.closest?.('.holo-card');
  if(activeHolo&&activeHolo!==holo){resetHolo(activeHolo);activeHolo=null;}
  if(holo){
   activeHolo=holo;
   const r=holo.getBoundingClientRect();
   const px=Math.max(0,Math.min(1,(cx-r.left)/Math.max(1,r.width)));
   const py=Math.max(0,Math.min(1,(cy-r.top)/Math.max(1,r.height)));
   holo.style.setProperty('--px',`${(px*100).toFixed(1)}%`);
   holo.style.setProperty('--py',`${(py*100).toFixed(1)}%`);
   holo.style.setProperty('--bg-x',`${(20+px*60).toFixed(1)}%`);
   holo.style.setProperty('--bg-y',`${(20+py*60).toFixed(1)}%`);
   holo.style.setProperty('--ry',`${((px-0.5)*10).toFixed(2)}deg`);
   holo.style.setProperty('--rx',`${((0.5-py)*10).toFixed(2)}deg`);
   holo.style.setProperty('--holo-op','1');
  }

  // 3. React Bits MagicBento 跨卡片全局边框感应光
  const bento=ev.target.closest?.('.mc-kpi-4,.mc-ops-deck,.mc-hero-ribbon,.split');
  if(bento){
   const cards=[...bento.querySelectorAll('.spot,.mc-kpi-card,.panel')];
   for(const prev of lastBentoCards)if(!cards.includes(prev))prev.style.setProperty('--bop','0');
   lastBentoCards=cards;
   for(const c of cards){
    const r=c.getBoundingClientRect();
    const dx=Math.max(r.left-cx,0,cx-r.right),dy=Math.max(r.top-cy,0,cy-r.bottom);
    const dist=Math.hypot(dx,dy);
    const intensity=Math.max(0,1-dist/240);
    c.style.setProperty('--bmx',`${(cx-r.left).toFixed(1)}px`);
    c.style.setProperty('--bmy',`${(cy-r.top).toFixed(1)}px`);
    c.style.setProperty('--bop',intensity.toFixed(3));
   }
  }else if(lastBentoCards.length){
   for(const prev of lastBentoCards)prev.style.setProperty('--bop','0');
   lastBentoCards=[];
  }

  // 4. React Bits macOS Dock 波浪邻近放大（桌面端底部 Dock）
  const dock=innerWidth>=860?ev.target.closest?.('#sidebar'):null;
  if(dock){
   const items=dock.querySelectorAll('.nav-item,.workspace-create,.theme-toggle,.workspace-brand');
   items.forEach(item=>{
    const r=item.getBoundingClientRect();
    const dist=Math.abs(cx-(r.left+r.width/2));
    const g=Math.exp(-(dist*dist)/(2*76*76));
    const scale=1+0.15*g;
    const lift=-7.5*g;
    item.style.setProperty('--dock-scale',scale.toFixed(3));
    item.style.setProperty('--dock-lift',`${lift.toFixed(1)}px`);
   });
  }else{
   resetDock();
  }

  // 5. React Bits Magnet 磁吸按钮
  const mag=ev.target.closest?.('.magnet-btn');
  if(activeMagnet&&activeMagnet!==mag){resetMagnet(activeMagnet);activeMagnet=null;}
  if(mag&&!mag.disabled){
   activeMagnet=mag;
   const r=mag.getBoundingClientRect();
   const mx=((cx-(r.left+r.width/2))/Math.max(1,r.width))*8;
   const my=((cy-(r.top+r.height/2))/Math.max(1,r.height))*6;
   mag.style.setProperty('--mag-x',`${mx.toFixed(1)}px`);
   mag.style.setProperty('--mag-y',`${my.toFixed(1)}px`);
  }
 });
},{passive:true});

document.addEventListener('pointerleave',()=>{
 resetHolo(activeHolo);activeHolo=null;
 resetMagnet(activeMagnet);activeMagnet=null;
 for(const c of lastBentoCards)c.style.setProperty('--bop','0');
 lastBentoCards=[];
 resetDock();
},true);

// —— 点击光波（MagicBento Click Wave + 主按钮涟漪）——
document.addEventListener('pointerdown',e=>{
 if(reduced())return;
 const target=e.target.closest?.('button.primary,.mc-kpi-card,.holo-card');
 if(!target||target.disabled)return;
 const r=target.getBoundingClientRect(),s=document.createElement('span');
 s.className=target.matches('button.primary')?'ripple':'bento-wave';
 s.style.left=e.clientX-r.left+'px';s.style.top=e.clientY-r.top+'px';
 target.append(s);s.addEventListener('animationend',()=>s.remove(),{once:true});
});

setupDrawer();
globalThis.motion={transition,afterRender,setTheme};
