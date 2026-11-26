import {maintainWorkspace} from './maintenance.mjs';
import {ensureLocalHubSetup} from './hub-bridge.mjs';
import {spawn} from 'node:child_process';
import {startBundledExecutor} from './bundled-executor.mjs';
import {DatabaseSync} from 'node:sqlite';
import {existsSync, mkdirSync, appendFileSync, writeFileSync, unlinkSync, readFileSync, openSync, closeSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {networkInterfaces} from 'node:os';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const data = path.join(root, 'data');
const backupDir = path.join(data, 'backups');
const pidFile = path.join(data, 'supervisor.json');
const startup = new AbortController();
let child, hubChild, bundled, starting, restartTimer, stopping = false;
mkdirSync(backupDir, {recursive: true});

// Claim the launcher before downloads or health checks to prevent concurrent starts.
try {
 if (existsSync(pidFile)) {
  let saved;
  try {saved = JSON.parse(readFileSync(pidFile, 'utf8'));} catch {}
  if (Number.isInteger(saved?.pid)) {
   let alive = false;
   try {process.kill(saved.pid, 0); alive = true;} catch {}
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

async function stop(code = 0) {
 if (stopping)return;
 stopping = true;
 startup.abort();
 clearTimeout(restartTimer);
 child?.kill();
 hubChild?.kill();
 await starting?.catch(() => {});
 await bundled?.stop();
 process.exit(code);
}
for (const signal of ['SIGINT', 'SIGTERM'])process.on(signal, () => stop());

function backup() {
 const day = new Date().toLocaleDateString('en-CA', {timeZone: 'Asia/Shanghai'});
 const target = path.join(backupDir, 'leads-' + day + '.db');
 if (existsSync(target) || !existsSync(path.join(data, 'leads.db')))return;
 const db = new DatabaseSync(path.join(data, 'leads.db'));
 try {db.exec("VACUUM INTO '" + target.replaceAll("'", "''") + "'");}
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

function startServer() {
 runBackup();
 const port = Number(process.env.PORT || 8770);
 const lanHosts=Object.values(networkInterfaces()).flat().filter(x=>x&&x.family==='IPv4'&&!x.internal).map(x=>x.address);
 const lanEnabled=process.env.LEAD_LAN==='1';
 const bindHost=lanEnabled?(process.env.LEAD_BIND_HOST||'0.0.0.0'):(process.env.LEAD_BIND_HOST||'127.0.0.1');
 const allowedHosts=[...new Set([...(process.env.LEAD_ALLOWED_HOSTS||'').split(',').map(x=>x.trim()).filter(Boolean),...lanHosts])];
 child = spawn(process.execPath, [path.join(root, 'src', 'server.mjs')], {
  cwd: root, stdio: 'inherit', windowsHide: true,
  env: {...process.env, LEAD_LAN:lanEnabled?'1':'0', LEAD_BIND_HOST:bindHost, LEAD_ALLOWED_HOSTS:allowedHosts.join(','), ...(bundled?.connection?{LEAD_EXECUTOR_URL: bundled.connection.baseUrl, LEAD_EXECUTOR_TOKEN: bundled.connection.token}:{})}
 });
 openWorkspaceOnce(port).catch(() => {});
 child.once('error', error => {console.error('工作台启动失败：' + error.message); stop(1);});
 child.once('exit', code => {
  if (code === 98) {
   console.error('工作台端口已占用，请先停止旧实例。');
   stop(1);
  } else if (code === 75 && !stopping) {
   console.log('检测到局域网热更新完成，正在 1 秒内无缝重启工作台...');
   restartTimer = setTimeout(startServer, 250);
  } else if (!stopping) {
   restartTimer = setTimeout(startServer, 5000);
  }
 });
}

async function ensureHubProcess() {
 if (process.env.LEAD_NO_HUB === '1' || stopping) return;
 const hubPort = Number(process.env.HUB_PORT || 8780);
 const setup = ensureLocalHubSetup(root, {hubPort});
 if (!setup.isMaster) return;
 try {
  const r = await fetch('http://127.0.0.1:' + hubPort + '/api/dashboard', {signal: AbortSignal.timeout(1000)});
  if (r.ok || r.status === 403) return;
 } catch {}
 // 主控机的 8780 接收端口对局域网开放（仅允许带 token 的后台上报，任何非本机浏览器查看看板/日志均被 hub.mjs 403 拦截）
 const hubHost = process.env.HUB_HOST || '0.0.0.0';
 hubChild = spawn(process.execPath, [path.join(root, 'src', 'hub.mjs')], {
  cwd: root, stdio: 'inherit', windowsHide: true,
  env: {...process.env, HUB_HOST: hubHost, HUB_PORT: String(hubPort)}
 });
 hubChild.once('exit', () => {
  hubChild = null;
  if (!stopping) setTimeout(() => ensureHubProcess().catch(() => {}), 5000).unref();
 });
}

try {
 let health;
 try {
  const response = await fetch('http://127.0.0.1:' + (process.env.PORT || 8770) + '/api/health', {signal: AbortSignal.timeout(1500)});
  if (response.ok)health = await response.json();
 } catch {}
 if (health?.app === 'tikhub-leads')throw Error('工作台端口上已有实例，请先停止原工作台。');
 try { maintainWorkspace(root); } catch {}
 await ensureHubProcess();
 if (process.env.LEAD_XHS_ENGINE === 'mcp') {
  starting = startBundledExecutor(root, {autoDownload: true, allowFallbackPort: !process.env.LEAD_EXECUTOR_PORT, signal: startup.signal});
  bundled = await starting;
 } else {
  console.log('小红书本机持久化 Edge 执行引擎已启用（调试端口 ' + (process.env.LEAD_XHS_DEBUG_PORT || 9223) + '，与抖音 9222 独立隔离）');
 }
 if (!stopping) {
  startServer();
  setInterval(runBackup, 3600000).unref();
 }
} catch (error) {
 console.error(error.message);
 await stop(1);
}
