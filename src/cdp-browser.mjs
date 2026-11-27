import {spawn} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {enableProfileSecureDns,shouldBypassLocalProxy} from './network-doctor.mjs';
import {SANDBOX_SLOTS,resolveSandboxSpec,ensureLocalProxyBridge,buildSandboxEdgeFlags,applyCdpSandboxEmulation,probeAccountProxy,proxyFingerprint} from './account-sandbox.mjs';

const browserCandidates=[
 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
 'C:/Program Files/Google/Chrome/Application/chrome.exe',
 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
];

export function findBrowser(custom) {
 if(custom&&existsSync(custom))return custom;
 return browserCandidates.find(file=>existsSync(file))||null;
}

function pickFreePort() {
 return new Promise((resolve,reject)=>{
  const listener=net.createServer();
  listener.once('error',reject);
  listener.listen({host:'127.0.0.1',port:0,exclusive:true},()=>{
   const {port}=listener.address();
   listener.close(error=>error?reject(error):resolve(port));
  });
 });
}

export class CDPClient {
 constructor(url,{label='',socketFactory=url=>new WebSocket(url)}={}) {
  this.url=url;
  this.label=label;
  this.socketFactory=socketFactory;
  this.pending=new Map();
  this.listeners=new Map();
  this.seq=0;
 }

 connect(timeoutMs=10000) {
  return new Promise((resolve,reject)=>{
   const socket=this.socketFactory(this.url);
   this.ws=socket;
   const disconnect=reason=>{
    clearTimeout(timer);
    reject(reason);
    if(this.ws===socket)this.close(reason);
   };
   const timer=setTimeout(()=>disconnect(Error(`连接${this.label}浏览器调试通道超时`)),timeoutMs);
   socket.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
   socket.addEventListener('error',()=>disconnect(Error(`无法连接${this.label}浏览器调试通道`)));
   socket.addEventListener('close',()=>disconnect(Error(`${this.label}浏览器调试通道已断开`)),{once:true});
   socket.addEventListener('message',event=>{
    if(this.ws!==socket)return;
    let message;
    try{message=JSON.parse(String(event.data));}catch{return;}
    const request=this.pending.get(message?.id);
    if(request){
     this.pending.delete(message.id);
     if(message.error)request.reject(Error(message.error.message||'CDP 调用失败'));
     else request.resolve(message.result);
    }else{
     for(const handler of this.listeners.get(message?.method)||[]){try{handler(message.params);}catch{}}
    }
   });
  });
 }

 on(method,handler) {
  if(!this.listeners.has(method))this.listeners.set(method,new Set());
  const handlers=this.listeners.get(method);
  handlers.add(handler);
  return ()=>{handlers.delete(handler);if(!handlers.size&&this.listeners.get(method)===handlers)this.listeners.delete(method);};
 }

 send(method,params={},timeoutMs=25000) {
  if(this.ws?.readyState!==1)return Promise.reject(Error(`${this.label}浏览器未连接`));
  const id=++this.seq;
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{this.pending.delete(id);reject(Error(`${this.label}浏览器指令超时: ${method}`));},timeoutMs);
   const request={resolve:value=>{clearTimeout(timer);resolve(value);},reject:error=>{clearTimeout(timer);reject(error);}};
   this.pending.set(id,request);
   try{this.ws.send(JSON.stringify({id,method,params}));}
   catch(error){this.pending.delete(id);request.reject(error);}
  });
 }

 close(reason=Error(`${this.label}浏览器调试通道已断开`)) {
  const socket=this.ws;
  this.ws=null;
  for(const request of this.pending.values())request.reject(reason);
  this.pending.clear();
  this.listeners.clear();
  try{socket?.close();}catch{}
 }
}

export function createBrowserLifecycle({root,platform,label,homepage,defaultPort,findExecutable,fetcher,doctor,log,now,pickAccount}) {
 const processes=new Map();
 const activeClients=new Set();
 const slotBusy=new Map();
 const slotPorts=new Map();
 const profileHost=new URL(homepage).hostname;
 const defaultDebugPort=()=>Number(process.env[`LEAD_${platform.toUpperCase()}_DEBUG_PORT`]||defaultPort);
 let debugPort=0;

 function readSavedPortMeta(file) {
  try{
   const saved=JSON.parse(readFileSync(file,'utf8'));
   return {port:Number(saved?.port)||0,proxyKey:String(saved?.proxyKey||''),localProxyUrl:String(saved?.localProxyUrl||'')};
  }catch{return {port:0,proxyKey:'',localProxyUrl:''};}
 }
 function savePort(port,file,proxyKey,localProxyUrl='') {
  try{mkdirSync(path.dirname(file),{recursive:true});writeFileSync(file,JSON.stringify({port,proxyKey,localProxyUrl,at:now()}));}catch{}
 }
 async function isPortAlive(port) {
  if(!port)return false;
  try{return (await fetcher(`http://127.0.0.1:${port}/json/version`,{signal:AbortSignal.timeout(1500)})).ok;}
  catch{return false;}
 }
 async function closeBrowserPort(port) {
  if(!port)return;
  let client;
  try{
   const response=await fetcher(`http://127.0.0.1:${port}/json/version`,{signal:AbortSignal.timeout(1500)});
   const metadata=response.ok?await response.json():null;
   if(metadata?.webSocketDebuggerUrl){
    client=new CDPClient(metadata.webSocketDebuggerUrl,{label});
    await client.connect(3000);
    await client.send('Browser.close',{},3000);
   }
  }catch{}finally{client?.close();}
 }
 function killOwned(slot) {
  const child=processes.get(slot);
  processes.delete(slot);
  try{child?.kill();}catch{}
 }
 async function ensureBrowser({visible,minimized,account}) {
  const spec=resolveSandboxSpec(root,platform,account);
  const isDefault=spec.slot==='default'&&!spec.account.proxyUrl;
  const fixedPort=spec.slot==='default'?defaultDebugPort():spec.basePort;
  const preferredBridgePort=fixedPort+100;
  const {port:savedPort,proxyKey,localProxyUrl:savedLocalProxy}=readSavedPortMeta(spec.portFile);
  const expectedProxyKey=proxyFingerprint(spec.account.proxyUrl);
  let localProxyUrl='';
  if(spec.account.proxyUrl){
   localProxyUrl=await ensureLocalProxyBridge(spec.account.proxyUrl,{preferredPort:preferredBridgePort});
  }
  const remember=port=>{
   slotPorts.set(spec.slot,port);
   if(isDefault)debugPort=port;
   savePort(port,spec.portFile,expectedProxyKey,localProxyUrl);
   return port;
  };
  const matchesSavedProxy=proxyKey===expectedProxyKey||(Boolean(localProxyUrl)&&proxyKey===localProxyUrl);
  const bridgeUnchanged=!localProxyUrl||!savedLocalProxy||savedLocalProxy===localProxyUrl;
  if(await isPortAlive(savedPort)){
   if(matchesSavedProxy&&bridgeUnchanged){
    slotPorts.set(spec.slot,savedPort);
    if(isDefault)debugPort=savedPort;
    if(proxyKey!==expectedProxyKey||savedLocalProxy!==localProxyUrl)savePort(savedPort,spec.portFile,expectedProxyKey,localProxyUrl);
    return savedPort;
   }
   log('warn',platform,`${label}沙箱 [${spec.slot}] 网络代理配置已变更，正在重启浏览器`);
   await closeBrowserPort(savedPort);
   killOwned(spec.slot);
   const deadline=Date.now()+3000;
   while(await isPortAlive(savedPort)){
    if(Date.now()>=deadline)throw Error(`${label}旧沙箱浏览器未退出，请关闭窗口后重试`);
    await sleep(200);
   }
  }else if(savedPort!==fixedPort&&await isPortAlive(fixedPort)&&(!proxyKey||matchesSavedProxy)){
   return remember(fixedPort);
  }
  if(spec.account.proxyUrl){
   const check=await probeAccountProxy(spec.account,{lightweight:true}).catch(error=>({ok:false,error:error.message}));
   if(!check.ok&&spec.account.strictProxy)throw Error(`${platform==='douyin'?label:''}账号「${spec.account.name||spec.slot}」专属家宽代理不可达（${check.error||'连接失败'}），已触发断连防泄露保护，阻止国内 IP 裸连发评`);
  }
  const executable=findExecutable();
  if(!executable)throw Error(`未在本机找到 Microsoft Edge 或 Chrome 浏览器，无法启动${label}执行器`);
  mkdirSync(spec.profileDir,{recursive:true});
  const networkArgs=[];
  if(localProxyUrl)networkArgs.push(...buildSandboxEdgeFlags({localProxyUrl,windowSize:spec.windowSize}));
  else{
   try{
    if(await shouldBypassLocalProxy())networkArgs.push('--no-proxy-server');
    const dnsBroken=doctor?.last?.()?.issues?.some(issue=>['DNS_POLLUTED','ADAPTER_DNS_HIJACKED','TUN_ADAPTER_LEFT'].includes(issue.code));
    if((dnsBroken||process.env.LEAD_SECURE_DNS==='1')&&enableProfileSecureDns(spec.profileDir))log('warn',platform,`检测到 DNS 异常，已为${label}浏览器启用安全 DNS（阿里/腾讯 DoH）`);
   }catch{}
  }
  if(networkArgs.length)log('info',platform,`${label}浏览器 [${spec.slot}] 启动参数：`+networkArgs.join(' '));
  const tryPort=async port=>{
   killOwned(spec.slot);
   const args=[`--remote-debugging-port=${port}`,`--user-data-dir=${spec.profileDir}`,'--no-first-run','--no-default-browser-check','--disable-blink-features=AutomationControlled',...networkArgs,
    ...(visible?[`--window-size=${spec.windowSize||'1536,864'}`,...(minimized?['--window-position=-3200,-3200']:['--new-window']),homepage]:['--headless=new','about:blank'])];
   const child=spawn(executable,args,{stdio:'ignore',windowsHide:false,detached:true});
   processes.set(spec.slot,child);
   let launchError;
   const forget=()=>{if(processes.get(spec.slot)===child)processes.delete(spec.slot);};
   child.once?.('error',error=>{launchError=error;forget();});
   child.once?.('exit',forget);
   child.unref();
   const deadline=Date.now()+15000;
   while(Date.now()<deadline){
    if(launchError)throw launchError;
    if(await isPortAlive(port))return remember(port);
    await sleep(300);
   }
   if(processes.get(spec.slot)===child)killOwned(spec.slot);
   return 0;
  };
  const initialPort=fixedPort&&!(await isPortAlive(fixedPort))?fixedPort:await pickFreePort();
  const started=await tryPort(initialPort)||await tryPort(await pickFreePort());
  if(!started)throw Error(`${label} Edge 浏览器启动超时，请先双击项目目录的「启动${label}浏览器.cmd」后重试`);
  return started;
 }

 async function getPageTarget(port) {
  const origin=`http://127.0.0.1:${port}/json`;
  const pages=(await (await fetcher(origin+'/list',{signal:AbortSignal.timeout(4000)})).json()).filter(target=>target.type==='page'&&target.webSocketDebuggerUrl);
  const page=pages.find(target=>String(target.url).startsWith('https://'+profileHost+'/'))||pages.find(target=>/^(about:blank|chrome:\/\/newtab|edge:\/\/newtab)/.test(target.url||''))||pages[0];
  if(page)return page.webSocketDebuggerUrl;
  const created=await (await fetcher(origin+'/new?'+homepage,{method:'PUT',signal:AbortSignal.timeout(4000)})).json();
  if(!created?.webSocketDebuggerUrl)throw Error(`无法打开${label}浏览器标签页`);
  return created.webSocketDebuggerUrl;
 }

 async function withPage(work,{visible=true,waitIdleMs=25000,minimized=true,account=null}={}) {
  const effective=pickAccount(account);
  const slot=resolveSandboxSpec(root,platform,effective).slot;
  const deadline=Date.now()+waitIdleMs;
  while(slotBusy.get(slot)){
   if(Date.now()>=deadline)throw Error(`${label}浏览器正在执行其他任务，请稍后重试`);
   await sleep(400);
  }
  slotBusy.set(slot,true);
  let client;
  try{
   const port=await ensureBrowser({visible,minimized,account:effective});
   client=new CDPClient(await getPageTarget(port),{label});
   activeClients.add(client);
   await client.connect();
   await client.send('Page.enable');
   await client.send('Network.enable',platform==='xhs'?{maxPostDataSize:65536}:{});
   await client.send('Emulation.setFocusEmulationEnabled',{enabled:true}).catch(()=>{});
   if(effective)await applyCdpSandboxEmulation(client,effective);
   return await work(client);
  }finally{client?.close();activeClients.delete(client);slotBusy.delete(slot);}
 }

 function setWindowVisibility({visible=true,account=null}={}) {
  return withPage(async client=>{
   const windowId=(await client.send('Browser.getWindowForTarget').catch(()=>null))?.windowId;
   if(Number.isInteger(windowId)){
    await client.send('Browser.setWindowBounds',{windowId,bounds:{windowState:'normal'}}).catch(()=>{});
    const bounds=visible?{left:80,top:40,width:1360,height:860}:{left:-3200,top:-3200,width:platform==='xhs'?1440:1536,height:platform==='xhs'?900:864};
    await client.send('Browser.setWindowBounds',{windowId,bounds:{...bounds,windowState:'normal'}}).catch(()=>{});
   }
   if(visible)await client.send('Page.bringToFront').catch(()=>{});
   return {ok:true,visible,windowId:windowId??null};
  },{visible:true,minimized:!visible,account});
 }

 function close() {
  for(const client of activeClients)client.close();
  for(const slot of processes.keys())killOwned(slot);
  slotPorts.clear();
  debugPort=0;
 }
 async function closeAll() {
  const ports=new Set(SANDBOX_SLOTS.map(({id:slot})=>{
   const spec=resolveSandboxSpec(root,platform,{slot});
   return readSavedPortMeta(spec.portFile).port||(slot==='default'?defaultDebugPort():spec.basePort);
  }));
  await Promise.all([...ports].map(closeBrowserPort));
  close();
 }
 return {withPage,setWindowVisibility,close,closeAll,isPortAlive,readSavedPort:file=>readSavedPortMeta(file).port,currentPort:slot=>slot?(slotPorts.get(slot)||0):(debugPort||[...slotPorts.values()].find(Boolean)||0)};
}
