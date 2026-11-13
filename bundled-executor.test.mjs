import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installExecutor} from './executor.mjs';
import {executorPaths,startBundledExecutor} from './bundled-executor.mjs';
import {mkdtempSync} from 'node:fs';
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
