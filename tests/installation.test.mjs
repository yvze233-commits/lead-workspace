import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import http from 'node:http';
process.env.NODE_ENV='test';process.env.DATA_DIR=mkdtempSync(path.join(tmpdir(),'leads-install-'));
const {server}=await import('../src/server.mjs');
test('新电脑空库、静态资源、管理员初始化、密钥隐藏和安全边界',async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const port=server.address().port,base='http://127.0.0.1:'+port;
 try{
  for(const asset of ['/','/app.js','/style.css','/campaign-view.js','/insights.js','/motion.js','/logo.webp','/miku-hero.webp','/miku-silhouette.webp','/lead-flow.svg']){
   const r=await fetch(base+asset),image=asset.endsWith('.webp'),etag=r.headers.get('etag');
   assert.equal(r.status,200,asset);
   assert.equal(r.headers.get('cache-control'),image?'private, max-age=3600':'private, no-cache');
   assert.match(etag,/^"[A-Za-z0-9_-]+"$/);
   const bytes=Buffer.from(await r.arrayBuffer());
   assert.ok(bytes.length>10);
   if(image){assert.equal(r.headers.get('content-type'),'image/webp');assert.equal(bytes.toString('ascii',8,12),'WEBP');}
   const cached=await fetch(base+asset,{headers:{'If-None-Match':'"unmatched", W/'+etag}});
   assert.equal(cached.status,304,asset);
   assert.equal(cached.headers.get('etag'),etag);
   assert.equal(await cached.text(),'');
  }
  const head=await fetch(base+'/logo.webp',{method:'HEAD'});
  assert.equal(head.status,200);
  assert.ok(Number(head.headers.get('content-length'))>10);
  assert.equal(await head.text(),'');
  const beforeResponse=await fetch(base+'/api/state',{headers:{'If-None-Match':'*'}});
  assert.equal(beforeResponse.headers.get('cache-control'),'no-store');
  assert.equal(beforeResponse.headers.get('etag'),null);
  const before=await beforeResponse.json();assert.equal(before.leads.length,0);assert.equal(before.accounts.length,0);assert.equal(before.settings.hasKey,false);
  const file=path.join(process.env.DATA_DIR,'setup-test.json');
  writeFileSync(file,JSON.stringify({ai:{baseUrl:'http://127.0.0.1:9',model:'fixture-model',apiKey:'fixture-ai-secret'},tikhub:{apiKey:'fixture-tk-secret'},account:{operator:'试用验收',name:'测试账号',platformId:'fixture-account'}}));
  const run=()=>promisify(execFile)(process.execPath,['src/admin-setup.mjs',file],{env:{...process.env,PORT:String(port)}});
  await run();await run(); // retry initialization must not create a duplicate account
  const r=await fetch(base+'/api/state'),text=await r.text(),s=JSON.parse(text);
  assert.equal(s.accounts.length,1);assert.equal(s.workflow.enabled,true);assert.equal(s.workflow.accountId,s.accounts[0].id);assert.equal(s.tikhub.hasKey,true);assert.equal(s.settings.hasKey,true);assert.ok(!text.includes('fixture-ai-secret'));assert.ok(!text.includes('fixture-tk-secret'));
  await fetch(base+'/api/leads',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({userId:'fixture-user',sourceId:'fixture-source',content:'保留数据'})});
  writeFileSync(file,JSON.stringify({ai:{apiKey:'rotated-fixture-key'}}));
  await promisify(execFile)(process.execPath,['src/admin-setup.mjs',file,'--maintain'],{env:{...process.env,PORT:String(port)}});
  const after=await(await fetch(base+'/api/state')).json();assert.equal(after.leads.length,1);assert.equal(after.accounts.length,1);assert.equal(after.settings.model,'fixture-model');assert.equal(after.settings.apiKey,undefined);
  assert.equal((await fetch(base+'/data/leads.db')).status,404);
  assert.equal((await fetch(base+'/deployment/client.json')).status,404);
  const forged=await new Promise((resolve,reject)=>{const req=http.get(base+'/api/state',{headers:{Host:'attacker.example'}},res=>{res.resume();resolve(res.statusCode);});req.on('error',reject);});assert.equal(forged,400);
  assert.equal((await fetch(base+'/api/settings',{method:'POST',body:'{}'})).status,400);
  assert.equal((await(await fetch(base+'/api/health')).json()).app,'tikhub-leads');
 }finally{await new Promise(r=>server.close(r));}
});
