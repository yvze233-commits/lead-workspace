import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {installExecutor} from '../src/executor.mjs';
import {executorPaths,startBundledExecutor} from '../src/bundled-executor.mjs';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import net from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
test('内置执行器连接优先、凭据不暴露且禁止界面覆盖',async()=>{
 const saved=new Map([['executor-config',{baseUrl:'http://127.0.0.1:9',token:'old'}]]);
 const service=installExecutor({all:()=>[],get:id=>saved.get(id),put:(_,x)=>{saved.set(x.id,x);return x;},now:()=>new Date().toISOString(),managedConnection:{baseUrl:'http://127.0.0.1:18061',token:'local-private'},fetcher:async(url,options)=>{assert.equal(url,'http://127.0.0.1:18061/api/v1/login/status');assert.equal(options.headers.Authorization,'Bearer local-private');return {ok:true,json:async()=>({success:true,data:{is_logged_in:false}})};}});
 assert.equal(service.state().executor.managed,true);assert.equal(service.state().executor.hasToken,true);assert.ok(!JSON.stringify(service.state()).includes('local-private'));
 assert.equal((await service.route('/api/executor/status',{})).connected,true);
 await assert.rejects(service.route('/api/executor/config',{baseUrl:'http://127.0.0.1:9'}),/启动器管理/);
});
test('源码开发没有内置运行时仍可启动；账号与缓存路径各自隔离',async()=>{
 const root=mkdtempSync(path.join(tmpdir(),'bundle-path-'));
 assert.equal(await startBundledExecutor(root),null);
 const p=executorPaths(root);assert.equal(p.cookies,path.join(root,'data','executor','cookies.json'));assert.ok(p.cache.startsWith(path.join(root,'runtime')));assert.ok(!p.cookies.startsWith(p.cache));
});

test('完整包运行时缺失时报告错误，不静默跳过执行器',async()=>{
 const root=mkdtempSync(path.join(tmpdir(),'bundle-incomplete-'));
 try{
  writeFileSync(path.join(root,'runtime-manifest.json'),'[]');
  await assert.rejects(startBundledExecutor(root),/运行时清单为空/);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('完整包缺少内部执行器时明确失败，源码包仍可走下载或外部执行器',async()=>{
 const root=mkdtempSync(path.join(tmpdir(),'bundle-missing-executor-'));
 try{
  const nodeFile=path.join(root,'runtime','node','node.exe');
  mkdirSync(path.dirname(nodeFile),{recursive:true});
  const bytes=Buffer.from('fixture-node');writeFileSync(nodeFile,bytes);
  writeFileSync(path.join(root,'runtime-manifest.json'),JSON.stringify([{path:'runtime/node/node.exe',bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')} ]));
  await assert.rejects(startBundledExecutor(root),/完整发行包缺少小红书执行器/);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('执行器端口冲突时保留原连接凭据，不启动其他进程', {skip:process.platform!=='win32'||process.arch!=='x64'},async()=>{
 const root=mkdtempSync(path.join(tmpdir(),'bundle-conflict-'));
 const paths=executorPaths(root);
 mkdirSync(path.dirname(paths.exe),{recursive:true});
 mkdirSync(paths.data,{recursive:true});
 writeFileSync(paths.exe,'fixture: never execute');
 writeFileSync(paths.connection,'existing-connection');
 const occupied=net.createServer();
 await new Promise(resolve=>occupied.listen(0,'127.0.0.1',resolve));
 try{
  await assert.rejects(startBundledExecutor(root,{port:occupied.address().port}),/已被占用/);
  assert.equal(readFileSync(paths.connection,'utf8'),'existing-connection');
 }finally{
  await new Promise(resolve=>occupied.close(resolve));
  rmSync(root,{recursive:true,force:true});
 }
});
