import {maintainWorkspace} from './maintenance.mjs';
// Keeps the local server alive and creates a daily online SQLite backup.
import {spawn} from 'node:child_process';
import {startBundledExecutor} from './bundled-executor.mjs';
import {DatabaseSync} from 'node:sqlite';
import {existsSync,mkdirSync,appendFileSync,writeFileSync,unlinkSync,readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url)),data=path.join(root,'data'),dir=path.join(data,'backups');mkdirSync(dir,{recursive:true});let child,stopping=false;
try{
 const response=await fetch('http://127.0.0.1:'+(process.env.PORT||8770)+'/api/health',{signal:AbortSignal.timeout(1500)});
 if(response.ok){const health=await response.json();if(health.app==='tikhub-leads'){const same=health.workspace===root&&health.version===JSON.parse(readFileSync(path.join(root,'package.json'),'utf8')).version;console.log(same?'本目录工作台已经运行。':'端口上运行着其他目录或旧版工作台，请先停止旧实例，再启动本目录。');process.exit(same?0:1);}}
}catch{}
maintainWorkspace(root);
let bundled;
try{bundled=await startBundledExecutor(root);}catch(e){console.error(e.message);process.exit(1);}
const pidFile=path.join(data,'supervisor.json');
writeFileSync(pidFile,JSON.stringify({pid:process.pid,root}));
const childEnv={...process.env,...(bundled?{LEAD_EXECUTOR_URL:bundled.connection.baseUrl,LEAD_EXECUTOR_TOKEN:bundled.connection.token}:{})};
async function stop(code=0){if(stopping)return;stopping=true;child?.kill();await bundled?.stop();try{unlinkSync(pidFile);}catch{}process.exit(code);}
function backup(){const day=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'}),target=path.join(dir,'leads-'+day+'.db');if(existsSync(target)||!existsSync(path.join(data,'leads.db')))return;const db=new DatabaseSync(path.join(data,'leads.db'));try{db.exec("VACUUM INTO '"+target.replaceAll("'","''")+"'");}finally{db.close();}}
function start(){try{backup();}catch(e){appendFileSync(path.join(data,'supervisor.log'),new Date().toISOString()+' backup: '+e.message+'\n');}child=spawn(process.execPath,[path.join(root,'server.mjs')],{cwd:root,stdio:'inherit',windowsHide:true,env:childEnv});child.on('exit',code=>{if(code===98){console.error('端口已占用，请关闭重复启动器或检查端口设置。');stop(1);return;}if(!stopping)setTimeout(start,5000);});}
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>stop());
setInterval(()=>{try{backup();}catch{}},3600000).unref();start();
