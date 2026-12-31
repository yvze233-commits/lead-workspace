import {spawn, execFile, execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {verifyRuntime, connectionToken} from './runtime-check.mjs';
import {appendBoundedLog} from './maintenance.mjs';
import {directEnv} from './network-doctor.mjs';

const executorVersion = 'v2.7.4';
const executorDownloadUrl = 'https://github.com/xpzouying/xiaohongshu-mcp/releases/download/' + executorVersion + '/xiaohongshu-mcp-windows-amd64.exe';
const executorSha256 = '19e8b13418bb6e618951fcc0e8296abaab69688fbdc0a1320b68491d2292885e';

export function executorPaths(root) {
 const data = path.join(root, 'data', 'executor');
 return {
  data,
  exe: path.join(root, 'runtime', 'executor', 'xiaohongshu-mcp.exe'),
  cache: path.join(root, 'runtime', 'browser-cache'),
  cookies: path.join(data, 'cookies.json'),
  temp: path.join(data, 'tmp'),
  connection: path.join(data, 'connection.json')
 };
}

function findInstalledExecutor() {
 const configured = process.env.LEAD_XIAOHONGSHU_MCP_PATH?.trim();
 if (configured) {
  if (!path.isAbsolute(configured) || !existsSync(configured)) {
   throw Error('LEAD_XIAOHONGSHU_MCP_PATH 必须指向现有执行器的绝对路径');
  }
  return configured;
 }
 try {
  const output = execFileSync('where.exe', ['xiaohongshu-mcp.exe', 'xiaohongshu-mcp-windows-amd64.exe'], {
   encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']
  });
  return output.split(/\r?\n/).find(file => file && existsSync(file)) || null;
 } catch {
  return null;
 }
}

async function downloadExecutor(target, signal) {
 mkdirSync(path.dirname(target), {recursive: true});
 const temporary = target + '.download-' + process.pid;
 try {
  console.log('正在下载官方 xiaohongshu-mcp ' + executorVersion + '，首次安装后会保存在本项目中。');
  const downloadSignal = signal ? AbortSignal.any([AbortSignal.timeout(300000), signal]) : AbortSignal.timeout(300000);
  const response = await fetch(executorDownloadUrl, {signal: downloadSignal});
  if (!response.ok)throw Error('HTTP ' + response.status);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== executorSha256) {
   throw Error('SHA-256 校验失败');
  }
  writeFileSync(temporary, bytes, {mode: 0o700});
  renameSync(temporary, target);
 } catch (error) {
  throw Error('小红书执行器下载失败，请检查网络后重新启动，或安装完整发布包。' + error.message);
 } finally {
  if (existsSync(temporary))unlinkSync(temporary);
 }
}

async function pickFreePort() {
 return new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once('error', reject);
  probe.listen({host: '127.0.0.1', port: 0, exclusive: true}, () => {
   const addr = probe.address();
   probe.close(() => resolve(addr.port));
  });
 });
}

export async function startBundledExecutor(root, {port = Number(process.env.LEAD_EXECUTOR_PORT || 18060), autoDownload = false, allowFallbackPort = false, signal} = {}) {
 const paths = executorPaths(root);
 // A source checkout has no runtime-manifest.json and may download/use an external MCP.
 // Once a manifest exists, treat the directory as a complete package and fail closed on
 // any missing or damaged runtime instead of silently falling back to a different service.
 const packaged = existsSync(path.join(root, 'runtime-manifest.json'));
 const bundled = packaged && verifyRuntime(root) &&
  existsSync(path.join(paths.cache, 'xiaohongshu-mcp', 'browser', '148.0.7778.215', 'browser', 'chrome.exe'));
 let executable = existsSync(paths.exe) ? paths.exe : null;
 const configured = process.env.LEAD_XIAOHONGSHU_MCP_PATH?.trim();
 if (!executable && configured) {
  if (!path.isAbsolute(configured) || !existsSync(configured))throw Error('LEAD_XIAOHONGSHU_MCP_PATH 必须指向现有执行器的绝对路径');
  executable = configured;
 }
 if (packaged && !executable)throw Error('完整发行包缺少小红书执行器，请重新解压完整包');
 if (!executable && autoDownload && process.platform === 'win32')executable = findInstalledExecutor();
 if (!executable && !autoDownload)return null;
 if (process.platform !== 'win32' || process.arch !== 'x64')throw Error('小红书执行器仅支持 Windows x64');
 if (!Number.isInteger(port) || port < 1024 || port > 65535)throw Error('执行器端口无效');

 try {
  await new Promise((resolve, reject) => {
   const probe = net.createServer();
   probe.once('error', () => reject(Error('执行器端口 ' + port + ' 已被占用，请先关闭旧执行服务或旧工作台')));
   probe.listen({host: '127.0.0.1', port, exclusive: true}, () => probe.close(resolve));
  });
 } catch (error) {
  if (!allowFallbackPort)throw error;
  const fallback = await pickFreePort();
  console.log('执行器默认端口 ' + port + ' 已被占用，已自动切换至空闲端口 ' + fallback);
  port = fallback;
 }
 if (!executable) {
  await downloadExecutor(paths.exe, signal);
  executable = paths.exe;
 }

 mkdirSync(paths.temp, {recursive: true});
 const token = connectionToken(paths.connection);
 const connection = {baseUrl: 'http://127.0.0.1:' + port, token};
 writeFileSync(paths.connection, JSON.stringify(connection), {mode: 0o600});
 const log = path.join(paths.data, 'service.log');
 const cleanEnv = await directEnv(process.env).catch(() => ({...process.env}));
 const noProxy = [cleanEnv.NO_PROXY, cleanEnv.no_proxy, '127.0.0.1,localhost,xiaohongshu.com,.xiaohongshu.com,xhscdn.com,.xhscdn.com,rednotecdn.com,.rednotecdn.com'].filter(Boolean).join(',');
 let child, timer, stopping = false, launchError, stopPromise;
 const nextDelay=restartBackoff();

 function launch() {
  if(stopping)return;
  const startedAt=Date.now();
  launchError = null;
  const visible = process.env.LEAD_BROWSER_VISIBLE === '1';
  child = spawn(executable, ['-headless=' + (visible ? 'false' : 'true'), '-port', '127.0.0.1:' + port], {
   cwd: paths.data, windowsHide: !visible, stdio: ['ignore', 'pipe', 'pipe'],
   env: {...cleanEnv, NO_PROXY: noProxy, no_proxy: noProxy, LOCALAPPDATA: paths.cache, COOKIES_PATH: paths.cookies, TEMP: paths.temp, TMP: paths.temp, AUTH_TOKEN: token}
  });
  for (const stream of [child.stdout, child.stderr]) {
   stream.on('data', chunk => {
    try {appendBoundedLog(log, chunk);}
    catch (error) {console.error('执行器日志无法写入：' + error.code);}
   });
  }
  child.once('error', error => {launchError = error;});
  child.once('close', () => {
   child = null;
   if (!stopping)timer = setTimeout(launch, nextDelay(startedAt));
  });
 }

 const onAbort=()=>{stop().catch(error=>console.warn('关闭执行器失败：'+error.message));};
 function stop() {
  if(stopPromise)return stopPromise;
  stopping = true;
  signal?.removeEventListener('abort',onAbort);
  clearTimeout(timer);
  const proc=child;
  stopPromise=proc?.pid?new Promise(resolve=>execFile('taskkill',['/PID',String(proc.pid),'/T','/F'],{windowsHide:true,timeout:8000},()=>resolve())):Promise.resolve();
  return stopPromise;
 }

 signal?.throwIfAborted();
 signal?.addEventListener('abort', onAbort, {once: true});
 launch();
 try {
  // Source installs let the upstream service download Chromium on first launch.
  const deadline = Date.now() + (bundled ? 20000 : 300000);
  while (Date.now() < deadline) {
   signal?.throwIfAborted();
   if (launchError)throw launchError;
   try {
    const response = await fetch(connection.baseUrl + '/health', {signal: AbortSignal.timeout(1500)});
    if (response.ok) {
     console.log('小红书 MCP 执行服务已启动：' + connection.baseUrl);
     return {connection, stop};
    }
   } catch {}
   await new Promise(resolve => setTimeout(resolve, 300));
  }
  throw Error('小红书执行器启动超时，请查看 data/executor/service.log');
 } catch (error) {
  await stop();
  throw error;
 }
}
import {restartBackoff} from './service-lifecycle.mjs';
