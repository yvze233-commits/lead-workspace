// 局域网零依赖热更新引擎（LAN OTA Updater）
// 原则：只同步业务代码（*.mjs、public/*、启动脚本），严禁触碰 data/、hub-data/、deployment/、runtime/。
import {execFileSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {verifyHubPayload} from './hub-signing.mjs';
import {validatedReportingUrl} from './reporting-url.mjs';

const ALLOWED_ROOT_FILES = new Set([
 'package.json',
 'start.cmd',
 'stop.cmd',
 '启动总控台.cmd',
 '启动抖音浏览器.cmd',
 '启动小红书浏览器.cmd',
 // 兼容旧版根目录脚本路径
 'start-visible.cmd',
 'stop.ps1',
 'check.cmd',
 'diagnostics.cmd',
 'backup.cmd',
 'restore.cmd',
 'upgrade.cmd',
 'upgrade.ps1',
 '修复网络.cmd'
]);

const ALLOWED_SCRIPT_FILES = new Set([
 'start-visible.cmd',
 'stop.ps1',
 'check.cmd',
 'diagnostics.cmd',
 'backup.cmd',
 'restore.cmd',
 'upgrade.cmd',
 'upgrade.ps1',
 '修复网络.cmd'
]);

function sha256(buf) {
 return createHash('sha256').update(buf).digest('hex');
}

export function isAllowedUpdatePath(relPath) {
 const norm = String(relPath || '').replace(/\\/g, '/');
 if (/[<>:"|?*\u0000-\u001f]/.test(norm) || norm.includes('..')) return false;
 if (norm.split('/').some(part => !part || part.startsWith('.') || /[ .]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) return false;
 if (!norm.includes('/')) {
  if (norm.endsWith('.mjs') && !norm.endsWith('.test.mjs')) return true;
  return ALLOWED_ROOT_FILES.has(norm);
 }
 if (norm.startsWith('src/')) {
  const rest = norm.slice(4);
  if (!rest || rest.includes('/')) return false;
  return rest.endsWith('.mjs') && !rest.endsWith('.test.mjs');
 }
 if (norm.startsWith('scripts/')) {
  const rest = norm.slice(8);
  if (!rest || rest.includes('/')) return false;
  return ALLOWED_SCRIPT_FILES.has(rest);
 }
 if (norm.startsWith('public/')) {
  const rest = norm.slice(7);
  if (!rest || rest.includes('/')) return false;
  return /\.(?:html|js|css|jpg|jpeg|png|webp|svg|ico)$/i.test(rest);
 }
 return false;
}

export function buildCodeManifest(root, {log = () => {}} = {}) {
 root = realpathSync(root);
 const files = {};
 const scanDir = (dir, prefix = '') => {
  if (!existsSync(dir)) return;
  let entries = [];
  try { entries = readdirSync(dir, {withFileTypes: true}); } catch (err) {
   log('warn', 'updater', `扫描更新目录失败（${prefix || '.'}）：${err.message}`);
   return;
  }
  for (const entry of entries) {
   if (!entry.isFile()) continue;
   const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
   if (!isAllowedUpdatePath(rel)) continue;
   try {
    const full = safeUpdatePath(root, rel);
    const buf = readFileSync(full);
    files[rel] = {sha256: sha256(buf), bytes: buf.length};
   } catch (err) {
    log('warn', 'updater', `读取更新清单文件失败（${rel}）：${err.message}`);
   }
  }
 };

 scanDir(root, '');
 scanDir(path.join(root, 'src'), 'src');
 scanDir(path.join(root, 'scripts'), 'scripts');
 scanDir(path.join(root, 'public'), 'public');

 const sortedKeys = Object.keys(files).sort();
 const digestInput = sortedKeys.map(k => `${k}:${files[k].sha256}`).join('\n');
 const bundleHash = sha256(Buffer.from(digestInput)).slice(0, 12);
 let version = '2.0.6';
 try { version = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version || version; } catch {}
 return {
  version,
  bundleHash,
  fileCount: sortedKeys.length,
  files
 };
}

function safeUpdatePath(root, rel) {
 if (!isAllowedUpdatePath(rel)) throw Object.assign(Error('不允许访问的更新文件路径'), {statusCode: 403});
 const segments = rel.replace(/\\/g, '/').split('/');
 const dest = path.resolve(root, ...segments);
 const relative = path.relative(root, dest);
 if (!relative || path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') throw Object.assign(Error('非法更新路径'), {statusCode: 403});
 let current = root;
 for (const [index, segment] of segments.entries()) {
  current = path.join(current, segment);
  const stat = lstatSync(current, {throwIfNoEntry: false});
  if (stat && (stat.isSymbolicLink() || (index === segments.length - 1 ? !stat.isFile() : !stat.isDirectory()))) {
   throw Object.assign(Error(`不允许访问链接或非普通更新文件：${rel}`), {statusCode: 403});
  }
 }
 return dest;
}

export function readAllowedUpdateFile(root, relPath) {
 const full = safeUpdatePath(realpathSync(root), relPath);
 if (!existsSync(full)) throw Object.assign(Error('更新文件不存在'), {statusCode: 404});
 return readFileSync(full);
}

function clearWindowsReadonly(dest) {
 if (!existsSync(dest)) return;
 try { chmodSync(dest, 0o666); } catch {}
 if (process.platform === 'win32') {
  try { execFileSync('attrib', ['-R', dest], {windowsHide: true, stdio: 'ignore'}); } catch {}
 }
}

function busyWaitSync(ms) {
 try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {}
}

function renameWithWindowsRetry(src, dest) {
 let lastErr;
 for (let attempt = 0; attempt < 5; attempt++) {
  try {
   renameSync(src, dest);
   return;
  } catch (err) {
   lastErr = err;
   if (!['EPERM', 'EACCES', 'EBUSY'].includes(err?.code)) throw err;
   clearWindowsReadonly(dest);
   if (attempt < 4) busyWaitSync(80 * (attempt + 1));
  }
 }
 if (['EPERM', 'EACCES', 'EBUSY'].includes(lastErr?.code)) {
  clearWindowsReadonly(dest);
  copyFileSync(src, dest);
  try { unlinkSync(src); } catch {}
  return;
 }
 throw lastErr;
}

function replaceUpdateFiles(root, verified) {
 const stage = mkdtempSync(path.join(root, '.ota-'));
 const replaced = [];
 let keepBackup = false;
 try {
  const files = verified.map(({rel, buf}, index) => {
   const dest = safeUpdatePath(root, rel);
   const backup = existsSync(dest) ? path.join(stage, `${index}.bak`) : null;
   if (backup) copyFileSync(dest, backup);
   const temp = path.join(stage, `${index}.new`);
   writeFileSync(temp, buf);
   return {rel, backup, temp};
  });
  for (const file of files) {
   const dest = safeUpdatePath(root, file.rel);
   mkdirSync(path.dirname(dest), {recursive: true});
   renameWithWindowsRetry(file.temp, dest);
   replaced.push(file);
  }
 } catch (error) {
  const failures = [];
  for (const {rel, backup} of replaced.reverse()) {
   try {
    const dest = safeUpdatePath(root, rel);
    if (backup) renameWithWindowsRetry(backup, dest);
    else {
     clearWindowsReadonly(dest);
     unlinkSync(dest);
    }
   } catch (rollbackError) {failures.push(rollbackError);}
  }
  if (failures.length) {
   keepBackup = true;
   throw new AggregateError([error, ...failures], `更新回滚遇到错误，备份保存在 ${stage}`);
  }
  throw error;
 } finally {
  if (!keepBackup) rmSync(stage, {recursive: true, force: true});
 }
}

async function verifiedUpdateBytes(response, {rel, expectedHash, bytes}) {
 const hash = createHash('sha256');
 const chunks = [];
 let length = 0;
 const invalid = () => Error(`更新文件 ${rel} 校验失败，已中止更新`);
 for await (const chunk of response.body || []) {
  length += chunk.byteLength;
  if (length > bytes) throw invalid();
  chunks.push(chunk);
  hash.update(chunk);
 }
 if (length !== bytes || hash.digest('hex') !== expectedHash) throw invalid();
 return Buffer.concat(chunks, length);
}

export async function applyRemoteUpdate({root, hubBaseUrl, token, deviceId = '', publicKey, allowInsecureHttp = false, fetcher = fetch, log = () => {}}) {
 if (!hubBaseUrl || !token || !deviceId || !publicKey) throw Error('缺少设备凭证或主控机签名公钥，请重新配对后更新');
 root = realpathSync(root);
 const base = validatedReportingUrl(hubBaseUrl, {allowInsecureHttp: allowInsecureHttp || process.env.LEAD_ALLOW_INSECURE_HTTP === '1'}).href.replace(/\/+$/, '');
 const nonce = randomUUID();
 const headers = {Authorization: 'Bearer ' + token, 'X-Device-Id': deviceId, 'X-Hub-Nonce': nonce};

 const mRes = await fetcher(`${base}/api/update/manifest`, {headers, redirect: 'error', signal: AbortSignal.timeout(10000)});
 if (!mRes.ok) throw Error(`拉取主控机更新清单失败（HTTP ${mRes.status}）`);
 const remote = await mRes.json();
 if (!verifyHubPayload(publicKey, 'update-manifest', deviceId, nonce, remote)) throw Error('主控机更新清单签名校验失败');
 if (!remote.files || typeof remote.files !== 'object' || Array.isArray(remote.files) || !/^[a-f0-9]{12}$/.test(remote.bundleHash)) throw Error('主控机返回的更新清单格式无效');

 const local = buildCodeManifest(root);
 const toDownload = [];
 const paths = new Set();
 for (const [rel, meta] of Object.entries(remote.files)) {
  const canonical = rel.toLowerCase();
  if (rel.includes('\\') || paths.has(canonical) || !/^[a-f0-9]{64}$/.test(meta?.sha256 || '') || !Number.isSafeInteger(meta.bytes) || meta.bytes < 0) throw Error('主控机返回的更新文件元数据无效');
  safeUpdatePath(root, rel);
  paths.add(canonical);
  if (!local.files[rel] || local.files[rel].sha256 !== meta.sha256) {
   toDownload.push({rel, expectedHash: meta.sha256, bytes: meta.bytes});
  }
 }
 if (!toDownload.length) {
  return {ok: true, updated: 0, bundleHash: local.bundleHash, remoteHash: remote.bundleHash, files: []};
 }

 // 先全部下载到内存并校验 SHA-256，全部通过后再原子写盘，避免半截更新
 const verified = [];
 for (const item of toDownload) {
  const fRes = await fetcher(`${base}/api/update/file?path=${encodeURIComponent(item.rel)}`, {headers, redirect: 'error', signal: AbortSignal.timeout(15000)});
  if (!fRes.ok) throw Error(`下载更新文件 ${item.rel} 失败（HTTP ${fRes.status}）`);
  const buf = await verifiedUpdateBytes(fRes, item);
  verified.push({rel: item.rel, buf});
 }

 replaceUpdateFiles(root, verified);

 const after = buildCodeManifest(root);
 log('info', 'updater', `已从主控机热同步 ${verified.length} 个代码文件（指纹 #${after.bundleHash}）`, {files: verified.map(x => x.rel)});
 return {ok: true, updated: verified.length, bundleHash: after.bundleHash, remoteHash: remote.bundleHash, files: verified.map(x => x.rel)};
}
