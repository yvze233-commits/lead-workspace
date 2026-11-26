// 局域网零依赖热更新引擎（LAN OTA Updater）
// 原则：只同步业务代码（*.mjs、public/*、启动脚本），严禁触碰 data/、hub-data/、deployment/、runtime/。
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, renameSync, chmodSync, unlinkSync} from 'node:fs';
import path from 'node:path';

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
 const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
 if (!norm || norm.includes('..') || norm.startsWith('.') || norm.includes('\0')) return false;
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

export function buildCodeManifest(root) {
 const files = {};
 const scanDir = (dir, prefix = '') => {
  if (!existsSync(dir)) return;
  try {
   for (const entry of readdirSync(dir, {withFileTypes: true})) {
    if (!entry.isFile()) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (!isAllowedUpdatePath(rel)) continue;
    const full = path.join(dir, entry.name);
    const buf = readFileSync(full);
    files[rel] = {sha256: sha256(buf), bytes: buf.length};
   }
  } catch {}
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

export function readAllowedUpdateFile(root, relPath) {
 const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
 if (!isAllowedUpdatePath(norm)) throw Object.assign(Error('不允许访问的更新文件路径'), {statusCode: 403});
 const full = path.resolve(root, norm);
 const rootResolved = path.resolve(root);
 if (!full.startsWith(rootResolved + path.sep)) throw Object.assign(Error('非法路径'), {statusCode: 403});
 if (!existsSync(full) || !statSync(full).isFile()) throw Object.assign(Error('更新文件不存在'), {statusCode: 404});
 return readFileSync(full);
}

export async function applyRemoteUpdate({root, hubBaseUrl, token, deviceId = '', fetcher = fetch, log = () => {}}) {
 const base = String(hubBaseUrl || '').replace(/\/+$/, '');
 if (!base) throw Error('尚未连接主控机，无法检查更新');
 const headers = {};
 if (token) headers.Authorization = 'Bearer ' + token;
 if (deviceId) headers['X-Device-Id'] = deviceId;

 const mRes = await fetcher(`${base}/api/update/manifest`, {headers, signal: AbortSignal.timeout(10000)});
 if (!mRes.ok) throw Error(`拉取主控机更新清单失败（HTTP ${mRes.status}）`);
 const remote = await mRes.json();
 if (!remote?.files || !remote?.bundleHash) throw Error('主控机返回的更新清单格式无效');

 const local = buildCodeManifest(root);
 const toDownload = [];
 for (const [rel, meta] of Object.entries(remote.files)) {
  if (!isAllowedUpdatePath(rel)) continue;
  if (!local.files[rel] || local.files[rel].sha256 !== meta.sha256) {
   toDownload.push({rel, expectedHash: meta.sha256});
  }
 }
 if (!toDownload.length) {
  return {ok: true, updated: 0, bundleHash: local.bundleHash, remoteHash: remote.bundleHash, files: []};
 }

 // 先全部下载到内存并校验 SHA-256，全部通过后再原子写盘，避免半截更新
 const verified = [];
 for (const item of toDownload) {
  const fRes = await fetcher(`${base}/api/update/file?path=${encodeURIComponent(item.rel)}`, {headers, signal: AbortSignal.timeout(15000)});
  if (!fRes.ok) throw Error(`下载更新文件 ${item.rel} 失败（HTTP ${fRes.status}）`);
  const buf = Buffer.from(await fRes.arrayBuffer());
  const actualHash = sha256(buf);
  if (actualHash !== item.expectedHash) throw Error(`更新文件 ${item.rel} 校验失败，已中止更新`);
  verified.push({rel: item.rel, buf});
 }

 for (const {rel, buf} of verified) {
  const dest = path.resolve(root, rel);
  mkdirSync(path.dirname(dest), {recursive: true});
  const tmp = dest + '.ota.tmp';
  writeFileSync(tmp, buf);
  try {
   renameSync(tmp, dest);
  } catch {
   try { if (process.platform === 'win32') execFileSync('attrib', ['-R', '-S', '-H', dest], {windowsHide: true, timeout: 3000}); } catch {}
   try { chmodSync(dest, 0o666); } catch {}
   try {
    writeFileSync(dest, buf);
   } catch {
    try { unlinkSync(dest); } catch {}
    renameSync(tmp, dest);
   }
   try { if (existsSync(tmp)) unlinkSync(tmp); } catch {}
  }
 }

 const after = buildCodeManifest(root);
 log('info', 'updater', `已从主控机热同步 ${verified.length} 个代码文件（指纹 #${after.bundleHash}）`, {files: verified.map(x => x.rel)});
 return {ok: true, updated: verified.length, bundleHash: after.bundleHash, remoteHash: remote.bundleHash, files: verified.map(x => x.rel)};
}
