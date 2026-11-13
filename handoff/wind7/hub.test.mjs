import {sections} from './sync-protocol.mjs';
import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,writeFileSync} from 'node:fs';import {tmpdir} from 'node:os';import path from 'node:path';
process.env.NODE_ENV='test';process.env.HUB_DATA_DIR=mkdtempSync(path.join(tmpdir(),'hub-test-'));writeFileSync(path.join(process.env.HUB_DATA_DIR,'devices.json'),JSON.stringify({device:'test',device2:'test'}));const {hub}=await import('./hub.mjs');
test('总控制台认证、幂等和乱序版本',async()=>{await new Promise(r=>hub.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+hub.address().port,body={id:'first',deviceId:'device',revision:2,data:{events:[],accounts:[],executions:[],collections:[],calls:[],customers:[]}};const send=(b,token)=>fetch(url+'/api/ingest',{method:'POST',headers:{Authorization:'Bearer '+token},body:JSON.stringify(b)});try{assert.equal((await send(body,'wrong')).status,401);assert.equal((await send(body,'test')).status,200);await send(body,'test');await send({...body,id:'old',revision:1},'test');const rows=await (await fetch(url+'/api/dashboard')).json();assert.equal(rows.length,1);assert.equal(rows[0].id,'first');const patch={changes:Object.fromEntries(sections.map(k=>[k,[]])),removed:Object.fromEntries(sections.map(k=>[k,[]]))};patch.changes.accounts=[{id:'a',name:'同步账号'}];const delta={id:'delta',deviceId:'device',revision:3,mode:'delta',baseRevision:2,patch};assert.equal((await send(delta,'test')).status,200);assert.equal((await send(delta,'test')).status,200);assert.equal((await (await fetch(url+'/api/dashboard')).json())[0].data.accounts[0].name,'同步账号');assert.equal((await send({...delta,id:'gap',revision:5,baseRevision:1},'test')).status,409);}finally{await new Promise(r=>hub.close(r));}});

test('两台设备争抢客户只能一台领取，提交占用后即使原设备也不能重复发送',async()=>{
 await new Promise(r=>hub.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+hub.address().port+'/api/ingest';
 const {writeFileSync}=await import('node:fs');
 // Both requests use the authenticated device, but separate task owners compete atomically.
 const send=b=>fetch(url,{method:'POST',headers:{Authorization:'Bearer test'},body:JSON.stringify({deviceId:'device',userId:'customer-new',accountId:'account',...b})});
 try{
  const replies=await Promise.all(['task1','task2'].map(operationId=>send({action:'reserve-customer',operationId,deviceId:operationId==='task1'?'device':'device2'})));
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,409]);
  const winning=replies[0].status===200?'task1':'task2',deviceId=winning==='task1'?'device':'device2';
  assert.equal((await send({action:'begin-contact',operationId:winning,deviceId})).status,200);
  assert.equal((await send({action:'begin-contact',operationId:winning})).status,409);
  assert.equal((await send({action:'release-customer',operationId:winning})).status,409);
  assert.equal((await send({action:'reserve-customer',operationId:'third'})).status,409);
 }finally{await new Promise(r=>hub.close(r));}
});
