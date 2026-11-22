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

// —— React Bits 初音未来全息舞台背景引擎（LightRays + LineWaves + Particles + Ribbons + ClickSpark）——
function setupMikuCanvas(){
 const canvas=document.getElementById('miku-canvas');
 if(!canvas||typeof canvas.getContext!=='function'||reduced())return;
 const ctx=canvas.getContext('2d');
 let w=0,h=0,dpr=1,mx=-9999,my=-9999,targetMx=0.5,curMx=0.5;
 const sparks=[],trail=[],particles=[];

 function resize(){
  dpr=Math.min(window.devicePixelRatio||1,2);
  w=window.innerWidth;h=window.innerHeight;
  canvas.width=Math.floor(w*dpr);canvas.height=Math.floor(h*dpr);
  canvas.style.width=w+'px';canvas.style.height=h+'px';
  ctx.setTransform(dpr,0,0,dpr,0,0);
  if(!particles.length){
   const n=Math.min(40,Math.max(22,Math.floor(w/38)));
   for(let i=0;i<n;i++){
    particles.push({
     x:Math.random()*w,y:Math.random()*h,
     vx:(Math.random()-0.5)*0.34,vy:-0.12-Math.random()*0.26,
     r:1.4+Math.random()*2.1,
     color:i%4===0?'#e12885':i%2===0?'#39c5bb':'#38bdf8',
     phase:Math.random()*Math.PI*2
    });
   }
  }
 }
 resize();
 window.addEventListener('resize',resize,{passive:true});

 window.addEventListener('pointermove',e=>{
  mx=e.clientX;my=e.clientY;
  targetMx=w?mx/w:0.5;
  trail.push({x:mx,y:my,born:performance.now()});
  if(trail.length>18)trail.shift();
 },{passive:true});

 window.addEventListener('pointerdown',e=>{
  const now=performance.now(),count=9;
  for(let i=0;i<count;i++){
   const ang=(Math.PI*2*i)/count+(Math.random()-0.5)*0.28;
   sparks.push({
    x:e.clientX,y:e.clientY,ang,
    speed:2.2+Math.random()*2.8,
    len:7+Math.random()*7,
    born:now,life:420,
    color:i%3===0?'#e12885':i%2===0?'#39c5bb':'#38bdf8'
   });
  }
 },{passive:true});

 function draw(t){
  requestAnimationFrame(draw);
  if(document.hidden)return;
  const dark=root.dataset.theme==='dark';
  ctx.clearRect(0,0,w,h);
  curMx+=(targetMx-curMx)*0.05;

  // 1. React Bits Light Rays（初音舞台顶部体积光束，随鼠标微摆）
  const rayAlpha=dark?0.13:0.085;
  const rays=[
   {x:w*(0.18+(curMx-0.5)*0.12),spread:w*0.22,c:`rgba(57,197,187,${rayAlpha})`},
   {x:w*(0.52+(curMx-0.5)*0.18),spread:w*0.26,c:`rgba(56,189,248,${rayAlpha*0.85})`},
   {x:w*(0.84+(curMx-0.5)*0.10),spread:w*0.22,c:`rgba(225,40,133,${rayAlpha*0.85})`}
  ];
  for(const ray of rays){
   const g=ctx.createLinearGradient(ray.x,0,ray.x+(curMx-0.5)*140,h*0.72);
   g.addColorStop(0,ray.c);
   g.addColorStop(1,'rgba(0,0,0,0)');
   ctx.fillStyle=g;
   ctx.beginPath();
   ctx.moveTo(ray.x-ray.spread*0.24,0);
   ctx.lineTo(ray.x+ray.spread*0.24,0);
   ctx.lineTo(ray.x+ray.spread+(curMx-0.5)*140,h*0.72);
   ctx.lineTo(ray.x-ray.spread+(curMx-0.5)*140,h*0.72);
   ctx.closePath();
   ctx.fill();
  }

  // 2. React Bits Line Waves（Vocaloid 电子声波丝带）
  const waveAlpha=dark?0.22:0.15;
  const waves=[
   {amp:18,freq:0.0042,speed:0.0011,yOff:h-78,c:`rgba(57,197,187,${waveAlpha})`,lw:1.5},
   {amp:13,freq:0.0065,speed:0.0016,yOff:h-58,c:`rgba(56,189,248,${waveAlpha*0.85})`,lw:1.2},
   {amp:11,freq:0.0051,speed:-0.0013,yOff:h-42,c:`rgba(225,40,133,${waveAlpha*0.78})`,lw:1.1}
  ];
  for(const wv of waves){
   ctx.beginPath();
   ctx.strokeStyle=wv.c;
   ctx.lineWidth=wv.lw;
   for(let x=0;x<=w;x+=18){
    const y=wv.yOff+Math.sin(x*wv.freq+t*wv.speed)*wv.amp+Math.cos(x*wv.freq*0.5-t*wv.speed*0.7)*(wv.amp*0.45);
    if(x===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);
   }
   ctx.stroke();
  }

  // 3. React Bits Particles（初音菱形星尘粒子 + 光标连线）
  for(const p of particles){
   p.x+=p.vx;p.y+=p.vy;
   if(p.y<-12){p.y=h+12;p.x=Math.random()*w;}
   if(p.x<-12)p.x=w+12;if(p.x>w+12)p.x=-12;
   const dist=Math.hypot(p.x-mx,p.y-my);
   if(dist<150&&dist>1){
    ctx.strokeStyle=dark?`rgba(57,197,187,${(1-dist/150)*0.28})`:`rgba(13,148,136,${(1-dist/150)*0.22})`;
    ctx.lineWidth=0.9;
    ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(mx,my);ctx.stroke();
   }
   const pulse=0.45+0.45*Math.sin(t*0.0022+p.phase);
   ctx.save();
   ctx.translate(p.x,p.y);
   ctx.rotate(Math.PI/4);
   ctx.globalAlpha=(dark?0.58:0.42)*pulse;
   ctx.fillStyle=p.color;
   ctx.fillRect(-p.r/2,-p.r/2,p.r,p.r);
   ctx.restore();
  }

  // 4. React Bits Ribbons（应援光丝带鼠标尾迹）
  while(trail.length&&t-trail[0].born>260)trail.shift();
  if(trail.length>2){
   for(let i=1;i<trail.length;i++){
    const a=trail[i-1],b=trail[i],age=1-(t-b.born)/260;
    if(age<=0)continue;
    ctx.strokeStyle=i%2?`rgba(57,197,187,${age*(dark?0.42:0.30)})`:`rgba(225,40,133,${age*(dark?0.34:0.24)})`;
    ctx.lineWidth=age*2.4;
    ctx.lineCap='round';
    ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();
   }
  }

  // 5. React Bits ClickSpark（点击初音电光星花）
  for(let i=sparks.length-1;i>=0;i--){
   const s=sparks[i],prog=(t-s.born)/s.life;
   if(prog>=1){sparks.splice(i,1);continue;}
   const ease=1-Math.pow(1-prog,3);
   const r1=ease*s.speed*16,r2=r1+s.len*(1-prog);
   ctx.strokeStyle=s.color;
   ctx.globalAlpha=1-prog;
   ctx.lineWidth=1.8*(1-prog*0.5);
   ctx.lineCap='round';
   ctx.beginPath();
   ctx.moveTo(s.x+Math.cos(s.ang)*r1,s.y+Math.sin(s.ang)*r1);
   ctx.lineTo(s.x+Math.cos(s.ang)*r2,s.y+Math.sin(s.ang)*r2);
   ctx.stroke();
   ctx.globalAlpha=1;
  }
 }
 requestAnimationFrame(draw);
}
setupMikuCanvas();
globalThis.motion={transition,afterRender,setTheme};
