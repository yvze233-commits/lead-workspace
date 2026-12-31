import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import net from 'node:net';

function occupiedPort(){
 return new Promise((resolve,reject)=>{
  const server=net.createServer();
  server.once('error',reject);
  server.listen(0,'127.0.0.1',()=>resolve({port:server.address().port,server}));
 });
}

test('Hub 端口被占用时返回明确退出码，不进入无限重启',async()=>{
 const root=process.cwd(), data=mkdtempSync(path.join(tmpdir(),'lead-hub-port-boundary-'));
 const {port,server:holder}=await occupiedPort();
 const child=spawn(process.execPath,[path.join(root,'src','hub.mjs')],{
  cwd:root,
  stdio:['ignore','pipe','pipe'],
  windowsHide:true,
  env:{...process.env,NODE_ENV:'production',HUB_HOST:'127.0.0.1',HUB_PORT:String(port),HUB_DATA_DIR:data}
 });
 let output='';child.stdout.on('data',chunk=>{output+=chunk});child.stderr.on('data',chunk=>{output+=chunk});
 try{
  const result=await Promise.race([
   new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal}))),
   new Promise((_,reject)=>setTimeout(()=>reject(Error('Hub 端口冲突退出超时')),5000))
  ]);
  assert.equal(result.code,98);
  assert.match(output,/总控台端口已被占用/);
 }finally{
  if(child.exitCode===null)child.kill();
  await new Promise(resolve=>holder.close(resolve));
  rmSync(data,{recursive:true,force:true});
 }
});
