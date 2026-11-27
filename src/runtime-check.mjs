import {existsSync,readFileSync,copyFileSync,statSync} from 'node:fs';
import {createHash,randomBytes} from 'node:crypto';
import path from 'node:path';
export function verifyRuntime(root){
 const manifest = path.join(root, 'runtime-manifest.json');
 if (!existsSync(manifest)) return false;
 let rows;
 try {
  rows = JSON.parse(readFileSync(manifest, 'utf8').replace(/^\uFEFF/, ''));
 } catch {
  throw Error('运行时清单损坏，请重新解压完整包');
 }
 // Older portable packages serialized their sole runtime entry as an object.
 if (rows && !Array.isArray(rows) && typeof rows === 'object') rows = [rows];
 if (!Array.isArray(rows) || !rows.length) throw Error('运行时清单为空，请重新解压完整包');
 const runtime = path.resolve(root, 'runtime');
 const files = new Set();
 for (const row of rows) {
  if (typeof row?.path !== 'string') throw Error('运行时清单损坏，请重新解压完整包');
  const file = path.resolve(root, row.path.replaceAll('\\', '/'));
  if (!file.startsWith(runtime + path.sep) || !existsSync(file)) {
   throw Error('运行时文件缺失，请重新解压完整包：' + row.path);
  }
  if (statSync(file).size !== row.bytes || createHash('sha256').update(readFileSync(file)).digest('hex') !== String(row.sha256).toLowerCase()) {
   throw Error('运行时文件校验失败，请重新解压完整包：' + row.path);
  }
  files.add(file);
 }
 // Node is common to all editions. Legacy MCP and browser cache are verified when shipped.
 if (!files.has(path.join(runtime, 'node', 'node.exe'))) throw Error('运行时清单缺少必要组件：node/node.exe');
 return true;
}
export function connectionToken(file){
 if(!existsSync(file))return randomBytes(32).toString('hex');
 try{const value=JSON.parse(readFileSync(file,'utf8'));if(typeof value.token==='string'&&/^[a-f0-9]{64}$/i.test(value.token))return value.token;}catch{}
 // Called only after confirming the service port is free. Preserve damaged credentials.
 copyFileSync(file,file+'.invalid-'+Date.now());
 console.log('本机连接配置损坏，已备份原文件并为新服务重建凭据。');
 return randomBytes(32).toString('hex');
}
