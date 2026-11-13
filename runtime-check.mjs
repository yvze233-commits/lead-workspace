import {existsSync,readFileSync,copyFileSync,statSync} from 'node:fs';
import {createHash,randomBytes} from 'node:crypto';
import path from 'node:path';
export function verifyRuntime(root){
 const manifest=path.join(root,'runtime-manifest.json');if(!existsSync(manifest))return false;
 let rows;try{rows=JSON.parse(readFileSync(manifest,'utf8').replace(/^\uFEFF/,''));}catch{throw Error('运行时清单损坏，请重新解压完整包');}
 if(!Array.isArray(rows)||!rows.length)throw Error('运行时清单为空，请重新解压完整包');
 const required=['node/node.exe','executor/xiaohongshu-mcp.exe','browser-cache/xiaohongshu-mcp/browser/148.0.7778.215/browser/chrome.exe'];
 const prefix=path.resolve(root,'runtime')+path.sep;
 for(const r of rows){const file=path.resolve(root,r.path);if(!file.startsWith(prefix)||!existsSync(file))throw Error('运行时文件缺失，请重新解压完整包：'+r.path);if(statSync(file).size!==r.bytes||createHash('sha256').update(readFileSync(file)).digest('hex')!==String(r.sha256).toLowerCase())throw Error('运行时文件校验失败，请重新解压完整包：'+r.path);}
 for(const name of required)if(!rows.some(r=>path.resolve(root,r.path)===path.join(root,'runtime',...name.split('/'))))throw Error('运行时清单缺少必要组件：'+name);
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
