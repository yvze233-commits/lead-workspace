import {spawn,execFile} from 'node:child_process';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {verifyRuntime,connectionToken} from './runtime-check.mjs';
import {appendBoundedLog} from './maintenance.mjs';

export function executorPaths(root){
 const data=path.join(root,'data','executor');
 return {data,exe:path.join(root,'runtime','executor','xiaohongshu-mcp.exe'),cache:path.join(root,'runtime','browser-cache'),cookies:path.join(data,'cookies.json'),temp:path.join(data,'tmp'),connection:path.join(data,'connection.json')};
}
export async function startBundledExecutor(root,{port=Number(process.env.LEAD_EXECUTOR_PORT||18060)}={}){
 const p=executorPaths(root);
 if(!existsSync(p.exe))return null; // source-only development remains supported
 if(!verifyRuntime(root))throw Error('完整包缺少运行时清单，请重新解压完整包');
 if(process.platform!=='win32'||process.arch!=='x64')throw Error('内置执行器仅支持 Windows x64');
 if(!Number.isInteger(port)||port<1024||port>65535)throw Error('执行器端口无效');
 const browser=path.join(p.cache,'xiaohongshu-mcp','browser','148.0.7778.215','browser','chrome.exe');
 if(!existsSync(browser))throw Error('内置浏览器文件不完整，请重新解压完整包');
 await new Promise((resolve,reject)=>{const probe=net.createServer();probe.once('error',()=>reject(Error('执行器端口 '+port+' 已被占用，请先关闭旧版执行服务或旧工作台')));probe.listen({host:'127.0.0.1',port,exclusive:true},()=>probe.close(resolve));});
 mkdirSync(p.temp,{recursive:true});
 const token=connectionToken(p.connection);
 const connection={baseUrl:'http://127.0.0.1:'+port,token};
 writeFileSync(p.connection,JSON.stringify(connection),{mode:0o600});
 const log=path.join(p.data,'service.log');
 let child,timer,stopping=false,launchError;
 function launch(){
  child=spawn(p.exe,['-headless='+(process.env.LEAD_BROWSER_VISIBLE==='1'?'false':'true'),'-port','127.0.0.1:'+port],{cwd:p.data,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,LOCALAPPDATA:p.cache,COOKIES_PATH:p.cookies,TEMP:p.temp,TMP:p.temp,AUTH_TOKEN:token}});
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{try{appendBoundedLog(log,chunk);}catch(e){console.error('执行器日志无法写入，请检查磁盘空间：'+e.code);}});
  child.once('error',e=>{launchError=e;});
  child.once('exit',()=>{if(!stopping)timer=setTimeout(launch,5000);});
 }
 async function stop(){stopping=true;clearTimeout(timer);if(child?.pid){await new Promise(resolve=>execFile('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true},()=>resolve()));}}
 launch();
 try{
  const deadline=Date.now()+20000;
  while(Date.now()<deadline){
   if(launchError)throw launchError;
   try{const r=await fetch(connection.baseUrl+'/health',{signal:AbortSignal.timeout(1500)});if(r.ok){console.log('内置无头浏览器执行服务已启动：'+connection.baseUrl);return {connection,stop};}}catch{}
   await new Promise(r=>setTimeout(r,300));
  }
  throw Error('内置执行器启动超时，请查看 data/executor/service.log');
 }catch(e){await stop();throw e;}
}
