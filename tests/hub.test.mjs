import {sections} from '../src/sync-protocol.mjs';
import {installReporting,reportingData} from '../src/reporting.mjs';
import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,writeFileSync} from 'node:fs';import {tmpdir} from 'node:os';import path from 'node:path';
process.env.NODE_ENV='test';process.env.HUB_DATA_DIR=mkdtempSync(path.join(tmpdir(),'hub-test-'));writeFileSync(path.join(process.env.HUB_DATA_DIR,'devices.json'),JSON.stringify({device:'test',device2:'test'}));const {hub}=await import('../src/hub.mjs');

test('真实接收端：旧库恢复明确冲突且保留总部数据，新版回执可核对',async()=>{
 await new Promise(r=>hub.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+hub.address().port;
 const rows=new Map(),d={get:id=>rows.get(id)?.x,all:k=>[...rows.values()].filter(r=>r.k===k).map(r=>r.x),put:(k,x)=>{rows.set(x.id,{k,x});return x;},now:()=>new Date().toISOString()};
 try{
  const body={id:'remote-newer',deviceId:'device2',protocol:2,revision:50,data:reportingData(d)};
  const post=()=>fetch(url+'/api/ingest',{method:'POST',headers:{Authorization:'Bearer test'},body:JSON.stringify(body)});
  assert.equal((await(await post()).json()).applied,true);assert.equal((await(await post()).json()).revision,50);
  d.put('config',{id:'reporting-config',deviceId:'device2',url:url+'/api/ingest',token:'test',enabled:true});d.put('report-state',{id:'reporting-last',revision:2,hash:'restored'});d.put('lead',{id:'local-new',content:'new'});
  const r=installReporting(d);assert.equal((await r.flush()).ok,false);assert.equal(r.state().reporting.status,'恢复校验暂停');
  const remote=(await(await fetch(url+'/api/dashboard')).json()).find(x=>x.deviceId==='device2');assert.equal(remote.revision,50);assert.equal(remote.id,'remote-newer');
 }finally{await new Promise(r=>hub.close(r));}
});
test('总控制台认证、幂等和乱序版本',async()=>{await new Promise(r=>hub.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+hub.address().port,body={id:'first',deviceId:'device',revision:2,data:{events:[],accounts:[],executions:[],collections:[],calls:[],customers:[]}};const send=(b,token)=>fetch(url+'/api/ingest',{method:'POST',headers:{Authorization:'Bearer '+token},body:JSON.stringify(b)});try{assert.equal((await send(body,'wrong')).status,401);assert.equal((await send(body,'test')).status,200);await send(body,'test');await send({...body,id:'old',revision:1},'test');const rows=(await (await fetch(url+'/api/dashboard')).json()).filter(x=>x.deviceId==='device');assert.equal(rows.length,1);assert.equal(rows[0].id,'first');const patch={changes:Object.fromEntries(sections.map(k=>[k,[]])),removed:Object.fromEntries(sections.map(k=>[k,[]]))};patch.changes.accounts=[{id:'a',name:'同步账号'}];const delta={id:'delta',deviceId:'device',revision:3,mode:'delta',baseRevision:2,patch};assert.equal((await send(delta,'test')).status,200);assert.equal((await send(delta,'test')).status,200);assert.equal((await (await fetch(url+'/api/dashboard')).json()).find(x=>x.deviceId==='device').data.accounts[0].name,'同步账号');assert.equal((await send({...delta,id:'gap',revision:5,baseRevision:1},'test')).status,409);}finally{await new Promise(r=>hub.close(r));}});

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
  const otherDev=deviceId==='device'?'device2':'device';
  await send({action:'release-customer',operationId:'wrong-op',deviceId:otherDev});
  assert.equal((await send({action:'reserve-customer',operationId:'third'})).status,409);
  assert.equal((await send({action:'release-customer',operationId:winning,deviceId})).status,200);
 }finally{await new Promise(r=>hub.close(r));}
});

test('总控台接收团队集中日志、设备心跳与诊断包并支持按级别筛选',async()=>{
 await new Promise(r=>hub.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+hub.address().port;
 try{
  const unauth=await fetch(base+'/api/logs',{method:'POST',headers:{Authorization:'Bearer wrong'},body:JSON.stringify({deviceId:'device',entries:[]})});
  assert.equal(unauth.status,401);
  const res=await fetch(base+'/api/logs',{
   method:'POST',
   headers:{'Content-Type':'application/json',Authorization:'Bearer test'},
   body:JSON.stringify({
    protocol:1,deviceId:'device',deviceName:'运营1号机',version:'2.0.6',hostname:'PC-01',
    heartbeat:{xhs:{loggedIn:true,username:'小红书1号'},network:{ok:false,summary:'【异常】系统代理指向的端口已关闭'}},
    entries:[
     {at:new Date(Date.now()-120000).toISOString(),level:'info',source:'server',msg:'工作台启动'},
     {at:new Date(Date.now()-60000).toISOString(),level:'error',source:'executor',msg:'小红书二维码获取超时 HTTP 500'}
    ],
    diagnostics:{note:'扫码500诊断包'}
   })
  });
  assert.equal(res.status,200);
  const errors=await(await fetch(base+'/api/logs?device=device&level=error&q=500')).json();
  assert.equal(errors.length,1);
  assert.equal(errors[0].source,'executor');
  const devices=await(await fetch(base+'/api/devices')).json();
  const dev=devices.find(d=>d.deviceId==='device');
  assert.equal(dev.deviceName,'运营1号机');
  assert.equal(dev.errors24h,1);
  const diags=await(await fetch(base+'/api/diagnostics?device=device')).json();
  assert.equal(diags.length,1);
  assert.equal(diags[0].body.note,'扫码500诊断包');
 }finally{await new Promise(r=>hub.close(r));}
});
