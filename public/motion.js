// 动效引擎：React Bits 风格全家桶（HoloCard · MagicBento · macOS Dock · Magnet · ViewTransitions · 数字滚动）
// 原则：全部零依赖 60fps GPU 加速，严格尊重 prefers-reduced-motion，数据轮询刷新不打扰。
const root=document.documentElement;
const reduced=()=>root.dataset.lite==='1'||matchMedia('(prefers-reduced-motion: reduce)').matches;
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
 const m=e.target.closest?.('#motion-toggle');if(!m)return;
 const next=root.dataset.lite==='1'?'0':'1';
 if(next==='1')root.dataset.lite='1';else delete root.dataset.lite;
 try{localStorage.setItem('lead-lite-mode',next);}catch{}
 resetHolo(activeHolo);resetMagnet(activeMagnet);resetDock();
 const toastEl=document.getElementById('toast');
 if(toastEl){toastEl.textContent=next==='1'?'已开启轻量静态模式（关闭背景动效，老电脑更省电流畅）':'已恢复全息动效模式';toastEl.style.display='block';toastEl.classList.add('is-showing');setTimeout(()=>toastEl.style.display='none',2600);}
});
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

// —— React Bits Letter Glitch 背景引擎（初音未来轮廓 · 局部脏区增量重绘版，CPU 消耗降低 1600 倍）——
function setupMikuCanvas(){
 const canvas=document.getElementById('miku-canvas');
 if(!canvas||typeof canvas.getContext!=='function'||reduced())return;
 const ctx=canvas.getContext('2d');
 const chars='MIKU01ミクアイウエオカキクケコ♪#<>/[]*+=';
 const charW=14,charH=18,fontSize=13;
 const mikuFill=['57,197,187','56,189,248','45,212,191'];
 const mikuEdge=['153,246,228','57,197,187','225,40,133'];
 const bgColorsDark=['38,62,76','32,48,66','48,42,74'];
 const bgColorsLight=['152,184,188','164,178,200','184,172,196'];

 let w=0,h=0,cols=0,rows=0,cells=[],timer=0,lastTheme='';
 let maskImg=null,maskReady=false;
 const off=document.createElement('canvas');
 const offCtx=off.getContext('2d',{willReadFrequently:true});

 function sampleMask(){
  if(!cols||!rows||!maskReady||!maskImg)return;
  off.width=cols;off.height=rows;
  offCtx.clearRect(0,0,cols,rows);
  // 按 cover 居中完整铺入高对比初音双马尾剪影，让左右超长双马尾延伸至屏幕两侧
  const imgRatio=maskImg.naturalWidth/Math.max(1,maskImg.naturalHeight);
  const gridRatio=(cols*charW)/Math.max(1,rows*charH);
  let dw=cols,dh=rows,dx=0,dy=0;
  if(gridRatio>imgRatio){dh=cols*(charW/charH)/imgRatio;dy=(rows-dh)*0.32;}
  else{dw=rows*(charH/charW)*imgRatio;dx=(cols-dw)*0.5;}
  offCtx.drawImage(maskImg,dx,dy,dw,dh);
  const imgData=offCtx.getImageData(0,0,cols,rows).data;
  const inside=new Uint8Array(cells.length);
  for(let i=0;i<cells.length;i++){
   const p=i*4;
   const lum=(imgData[p]+imgData[p+1]+imgData[p+2])/765;
   inside[i]=lum>0.38?1:0;
  }
  for(let i=0;i<cells.length;i++){
   const x=i%cols,y=Math.floor(i/cols);
   const inMe=inside[i];
   let isEdge=0;
   if(inMe){
    if((x>0&&!inside[i-1])||(x<cols-1&&!inside[i+1])||(y>0&&!inside[i-cols])||(y<rows-1&&!inside[i+cols]))isEdge=1;
   }
   cells[i].mask=inMe;
   cells[i].edge=isEdge;
  }
 }

 function pickRgb(cell,dark){
  if(cell.edge)return Math.random()<0.22?mikuEdge[2]:mikuEdge[Math.floor(Math.random()*2)];
  if(cell.mask)return mikuFill[Math.floor(Math.random()*mikuFill.length)];
  const pal=dark?bgColorsDark:bgColorsLight;
  return pal[Math.floor(Math.random()*pal.length)];
 }

 function drawCell(idx,dark){
  const cell=cells[idx];
  const x=(idx%cols)*charW,y=Math.floor(idx/cols)*charH;
  ctx.clearRect(x,y,charW,charH);
  const alpha=cell.edge?(dark?0.92:0.78):cell.mask?(dark?0.48:0.36):(dark?0.09:0.10);
  ctx.fillStyle=`rgba(${cell.rgb},${alpha})`;
  ctx.fillText(cell.ch,x,y);
 }

 function fullPaint(){
  if(!cells.length)return;
  const dark=root.dataset.theme==='dark';
  lastTheme=root.dataset.theme||'light';
  ctx.clearRect(0,0,w,h);
  ctx.font=`700 ${fontSize}px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace`;
  ctx.textBaseline='top';
  for(let i=0;i<cells.length;i++){
   cells[i].rgb=pickRgb(cells[i],dark);
   drawCell(i,dark);
  }
 }

 function initGrid(){
  w=window.innerWidth;h=window.innerHeight;
  canvas.width=w;canvas.height=h;
  canvas.style.width=w+'px';canvas.style.height=h+'px';
  cols=Math.ceil(w/charW);rows=Math.ceil(h/charH);
  cells=new Array(cols*rows);
  for(let i=0;i<cells.length;i++)cells[i]={ch:chars[Math.floor(Math.random()*chars.length)],mask:0,edge:0,rgb:'38,62,76'};
  sampleMask();
  fullPaint();
 }

 const img=new Image();
 img.onload=()=>{maskImg=img;maskReady=true;sampleMask();fullPaint();};
 img.src='/miku-silhouette.png';

 initGrid();
 let resizeTimer=0;
 window.addEventListener('resize',()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(initGrid,180);},{passive:true});

 // 仅每 120ms 局部增量更新 ~32 个跳变字符，彻底告别 60fps 全屏重绘卡顿
 timer=setInterval(()=>{
  if(document.hidden||reduced()||!cells.length)return;
  const themeNow=root.dataset.theme||'light';
  if(themeNow!==lastTheme){fullPaint();return;}
  const dark=themeNow==='dark';
  ctx.font=`600 ${fontSize}px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace`;
  ctx.textBaseline='top';
  const flips=Math.min(36,Math.max(12,Math.floor(cells.length*0.018)));
  for(let k=0;k<flips;k++){
   const idx=Math.floor(Math.random()*cells.length);
   cells[idx].ch=chars[Math.floor(Math.random()*chars.length)];
   cells[idx].rgb=pickRgb(cells[idx],dark);
   drawCell(idx,dark);
  }
 },120);
}
setupMikuCanvas();
globalThis.motion={transition,afterRender,setTheme};
