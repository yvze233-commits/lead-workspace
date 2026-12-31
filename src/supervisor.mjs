import {maintainWorkspace} from './maintenance.mjs';
import {ensureLocalHubSetup} from './hub-bridge.mjs';
import {spawn} from 'node:child_process';
import {restartBackoff} from './service-lifecycle.mjs';
import {startBundledExecutor} from './bundled-executor.mjs';
import {verifyRuntime} from './runtime-check.mjs';
import {DatabaseSync} from 'node:sqlite';
import {configureSqlite} from './storage-utils.mjs';
import {existsSync, mkdirSync, appendFileSync, writeFileSync, unlinkSync, readFileSync, openSync, closeSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {networkInterfaces} from 'node:os';
import {randomBytes} from 'node:crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const data = process.env.DATA_DIR || path.join(root, 'data');
const backupDir = path.join(data, 'backups');
const pidFile = path.join(data, 'supervisor.json');
const startup = new AbortController();
let child, hubChild, mihomoChild, bundled, starting, backupTimer, stopping = false;
const restartTimers=new Map();
const serverBackoff=restartBackoff(), hubBackoff=restartBackoff(), mihomoBackoff=restartBackoff();
mkdirSync(backupDir, {recursive: true});

// Claim the launcher before downloads or health checks to prevent concurrent starts.
try {
 if (existsSync(pidFile)) {
  let saved;
  try {saved = JSON.parse(readFileSync(pidFile, 'utf8'));} catch {}
  if (Number.isInteger(saved?.pid)&&saved.pid>0) {
   let alive = false;
   try {process.kill(saved.pid, 0); alive = true;} catch(error){alive=error.code==='EPERM';}
   if (alive) {
    console.log('本目录启动器已经运行或正在启动。');
    process.exit(0);
   }
  }
  unlinkSync(pidFile);
 }
 const descriptor = openSync(pidFile, 'wx');
 try {
  writeFileSync(descriptor, JSON.stringify({pid: process.pid, root, startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString()}));
 } finally {
  closeSync(descriptor);
 }
} catch (error) {
 console.error(error.code === 'EEXIST' ? '本目录启动器已经运行或正在启动。' : error.message);
 process.exit(1);
}

process.on('exit', () => {
 try {
  if (JSON.parse(readFileSync(pidFile, 'utf8')).pid === process.pid)unlinkSync(pidFile);
 } catch {}
});

function scheduleRestart(name,work,delay) {
 if(stopping||restartTimers.has(name))return;
 console.warn(`${name} 将在 ${delay/1000} 秒后自动重试`);
 restartTimers.set(name,setTimeout(async()=>{
  restartTimers.delete(name);
  if(stopping)return;
  try{await work();}catch(error){console.error(`${name} 重启失败：${error.message}`);scheduleRestart(name,work,Math.min(120000,delay*2));}
 },delay));
}

function stopChild(proc) {
 if(!proc?.pid||proc.exitCode!==null||proc.signalCode!==null)return;
 return new Promise(resolve=>{
  const finish=()=>{clearTimeout(force);clearTimeout(deadline);proc.off('exit',finish);resolve();};
  const force=setTimeout(()=>{try{proc.kill('SIGKILL');}catch{}},8500);
  const deadline=setTimeout(finish,10000);
  proc.once('exit',finish);
  const terminate=()=>{try{proc.kill();}catch{}};
  if(proc.connected)proc.send('lead:shutdown',error=>{if(error)terminate();});
  else terminate();
 });
}

async function stop(code = 0) {
 if (stopping)return;
 stopping = true;
 startup.abort();
 for(const timer of restartTimers.values())clearTimeout(timer);
 restartTimers.clear();
 clearInterval(backupTimer);
 await Promise.allSettled([stopChild(child),stopChild(hubChild),stopChild(mihomoChild),
  Promise.resolve(starting).catch(()=>null).then(()=>bundled?.stop()).catch(error=>console.warn('关闭执行器失败：'+error.message))]);
 process.exit(code);
}
for (const signal of ['SIGINT', 'SIGTERM'])process.on(signal, () => stop());

function backup() {
 const day = new Date().toLocaleDateString('en-CA', {timeZone: 'Asia/Shanghai'});
 const target = path.join(backupDir, 'leads-' + day + '.db');
 if (existsSync(target) || !existsSync(path.join(data, 'leads.db')))return;
 const db = new DatabaseSync(path.join(data, 'leads.db'));
 try {configureSqlite(db);db.exec("VACUUM INTO '" + target.replaceAll("'", "''") + "'");}
 finally {db.close();}
}

function runBackup() {
 try {backup();}
 catch (error) {try {appendFileSync(path.join(data, 'supervisor.log'), new Date().toISOString() + ' backup: ' + error.message + '\n');} catch {}}
}

let browserOpened = false;
async function openWorkspaceOnce(port) {
 if (browserOpened || process.env.LEAD_NO_OPEN === '1' || process.env.NODE_ENV === 'test' || process.platform !== 'win32') return;
 browserOpened = true;
 const url = 'http://127.0.0.1:' + port;
 for (let i = 0; i < 30; i++) {
  if (stopping) return;
  try {
   const r = await fetch(url + '/api/health', {signal: AbortSignal.timeout(1000)});
   if (r.ok) {
    spawn('cmd.exe', ['/c', 'start', '', url], {windowsHide: true, detached: true, stdio: 'ignore'}).unref();
    return;
   }
  } catch {}
  await new Promise(r => setTimeout(r, 300));
 }
}

let portBusyRetries = 0;
function startServer() {
 if(stopping)return;
 const startedAt=Date.now();
 runBackup();
 const port = Number(process.env.PORT || 8770);
 const lanEnabled=process.env.LEAD_LAN==='1';
 const bindHost=lanEnabled?(process.env.LEAD_BIND_HOST||'0.0.0.0'):(process.env.LEAD_BIND_HOST||'127.0.0.1');
 const lanHosts=lanEnabled?Object.values(networkInterfaces()).flat().filter(x=>x&&x.family==='IPv4'&&!x.internal).map(x=>x.address):[];
 const allowedHosts=lanEnabled?[...new Set([...(process.env.LEAD_ALLOWED_HOSTS||'').split(',').map(x=>x.trim()).filter(Boolean),...lanHosts])]:[];
 child = spawn(process.execPath, [path.join(root, 'src', 'server.mjs')], {
  cwd: root, stdio: ['inherit','inherit','inherit','ipc'], windowsHide: true,
  env: {...process.env, LEAD_LAN:lanEnabled?'1':'0', LEAD_BIND_HOST:bindHost, LEAD_ALLOWED_HOSTS:allowedHosts.join(','), ...(bundled?.connection?{LEAD_EXECUTOR_URL: bundled.connection.baseUrl, LEAD_EXECUTOR_TOKEN: bundled.connection.token}:{})}
 });
 openWorkspaceOnce(port).catch(() => {});
 child.once('error', error => console.error('工作台启动失败：' + error.message));
 child.once('close', code => {
  child=null;
  if(stopping)return;
  if (Date.now() - startedAt > 5000) portBusyRetries = 0;
  if (code === 98) {
   portBusyRetries++;
   if (portBusyRetries <= 5) {
    const waitMs = 500 * portBusyRetries;
    console.warn(`工作台端口暂未释放（第 ${portBusyRetries}/5 次），${waitMs}ms 后重试启动...`);
    scheduleRestart('工作台', startServer, waitMs);
    return;
   }
   console.error('工作台端口持续被外部进程占用，请先停止旧实例。');
   stop(1);
  } else if (code === 75 && !stopping) {
   portBusyRetries = 0;
   console.log('检测到局域网热更新完成，正在 1 秒内无缝重启工作台...');
   scheduleRestart('工作台',startServer,250);
  } else if (!stopping) {
   scheduleRestart('工作台',startServer,serverBackoff(startedAt));
  }
 });
}

async function ensureHubProcess() {
 if (process.env.LEAD_NO_HUB === '1' || stopping || hubChild) return;
 const hubPort = Number(process.env.HUB_PORT || 8780);
 const setup = ensureLocalHubSetup(root, {hubPort});
 if (!setup.isMaster) return;
 try {
  const r = await fetch('http://127.0.0.1:' + hubPort + '/api/dashboard', {signal: AbortSignal.timeout(1000)});
  if (r.ok || r.status === 403) return;
 } catch {}
 // 主控机的 8780 接收端口对局域网开放（仅允许带 token 的后台上报，任何非本机浏览器查看看板/日志均被 hub.mjs 403 拦截）
 const hubHost = process.env.HUB_HOST || '0.0.0.0';
 if(stopping)return;
 const startedAt=Date.now();
 hubChild = spawn(process.execPath, [path.join(root, 'src', 'hub.mjs')], {
  cwd: root, stdio: ['inherit','inherit','inherit','ipc'], windowsHide: true,
  env: {...process.env, HUB_HOST: hubHost, HUB_PORT: String(hubPort)}
 });
 hubChild.once('error',error=>console.error('总控台启动失败：'+error.message));
 hubChild.once('close', code => {
  hubChild = null;
  if (stopping) return;
  if (code === 98) {
   console.error('总控台端口持续被外部进程占用，请先停止旧主控服务。');
   stop(1);
   return;
  }
  scheduleRestart('总控台',ensureHubProcess,hubBackoff(startedAt));
 });
}

async function ensureMihomoProxy() {
 // This external configuration controls its own listeners and authentication.
 if (process.env.LEAD_MANAGE_MIHOMO !== '1' || process.env.LEAD_NO_PROXY_RELAY === '1' || stopping || mihomoChild) return;
 const setup = ensureLocalHubSetup(root, {hubPort: Number(process.env.HUB_PORT || 8780)});
 if (!setup.isMaster) return;
 const mihomoDir = path.join(root, 'runtime', 'mihomo');
 const exe = path.join(mihomoDir, process.platform === 'win32' ? 'mihomo.exe' : 'mihomo');
 const cfg = path.join(mihomoDir, 'config.yaml');
 if (!existsSync(exe) || !existsSync(cfg)) return;
 try {
  const r = await fetch('http://127.0.0.1:19490/version', {signal: AbortSignal.timeout(1000)});
  if (r.ok) return;
 } catch {}
 if(stopping)return;
 const startedAt=Date.now();
 mihomoChild = spawn(exe, ['-d', mihomoDir, '-f', cfg], {cwd: mihomoDir, stdio: 'ignore', windowsHide: true});
 console.log('主控独立沙盒代理中转已随工作台自动托管启动（端口 19443 / 19445）');
 mihomoChild.once('error',error=>console.error('代理中转启动失败：'+error.message));
 mihomoChild.once('close', () => {
  mihomoChild = null;
  if (!stopping) scheduleRestart('代理中转',ensureMihomoProxy,mihomoBackoff(startedAt));
 });
}

try {
 if(process.env.LEAD_LAN==='1'&&!process.env.LEAD_ADMIN_TOKEN){
  const tokenFile=path.join(data,'lan-admin-token.txt');
  let generated='';
  try{if(existsSync(tokenFile))generated=readFileSync(tokenFile,'utf8').trim();}catch{}
  if(!generated){generated=randomBytes(16).toString('hex');try{writeFileSync(tokenFile,generated);}catch{}}
  process.env.LEAD_ADMIN_TOKEN=generated;
  console.log('未配置 LEAD_ADMIN_TOKEN，已自动生成并持久化局域网访问密码（见 data/lan-admin-token.txt）：'+generated);
 }
 if (process.env.LEAD_XHS_ENGINE !== 'mcp') verifyRuntime(root);
 let health;
 try {
  const response = await fetch('http://127.0.0.1:' + (process.env.PORT || 8770) + '/api/health', {signal: AbortSignal.timeout(1500)});
  if (response.ok)health = await response.json();
 } catch {}
 if (health?.app === 'tikhub-leads')throw Error('工作台端口上已有实例，请先停止原工作台。');
 try { maintainWorkspace(root); } catch {}
 await ensureHubProcess();
 await ensureMihomoProxy();
 if (process.env.LEAD_XHS_ENGINE === 'mcp') {
  starting = startBundledExecutor(root, {autoDownload: true, allowFallbackPort: !process.env.LEAD_EXECUTOR_PORT, signal: startup.signal});
  bundled = await starting;
 } else {
  console.log('小红书本机持久化 Edge 执行引擎已启用（调试端口 ' + (process.env.LEAD_XHS_DEBUG_PORT || 9223) + '，与抖音 9222 独立隔离）');
 }
 if (!stopping) {
  startServer();
  backupTimer=setInterval(runBackup, 3600000).unref();
 }
} catch (error) {
 console.error(error.message);
 await stop(1);
}
