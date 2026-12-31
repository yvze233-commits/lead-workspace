import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {createHubBridge} from '../src/hub-bridge.mjs';
import {hubPublicKey, loadHubSigningKey, verifyHubPayload} from '../src/hub-signing.mjs';
import {sections} from '../src/sync-protocol.mjs';
import {installReporting,reportingData} from '../src/reporting.mjs';
import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,writeFileSync} from 'node:fs';import {tmpdir} from 'node:os';import path from 'node:path';
process.env.NODE_ENV='test';process.env.HUB_DATA_DIR=mkdtempSync(path.join(tmpdir(),'hub-test-'));writeFileSync(path.join(process.env.HUB_DATA_DIR,'devices.json'),JSON.stringify({device:'test',device2:'second-token',_deployment:'legacy-token'}));const dbPath=path.join(process.env.HUB_DATA_DIR,'hub.db');
const seeded=new DatabaseSync(dbPath);
seeded.exec('CREATE TABLE devices(id TEXT PRIMARY KEY,revision INTEGER,body TEXT,receivedAt TEXT)');
seeded.prepare('INSERT INTO devices VALUES(?,?,?,?)').run('legacy-invalid',1,'{"data":',new Date().toISOString());
seeded.close();
const {hub}=await import('../src/hub.mjs');

test('真实接收端：旧库恢复明确冲突且保留总部数据，新版回执可核对',async()=>{
 await new Promise(r=>hub.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+hub.address().port;
 const rows=new Map(),d={get:id=>rows.get(id)?.x,all:k=>[...rows.values()].filter(r=>r.k===k).map(r=>r.x),put:(k,x)=>{rows.set(x.id,{k,x});return x;},now:()=>new Date().toISOString()};
 try{
  const body={id:'remote-newer',deviceId:'device2',protocol:2,hash:'a'.repeat(64),revision:50,data:reportingData(d)};
  const post=()=>fetch(url+'/api/ingest',{method:'POST',headers:{Authorization:'Bearer second-token'},body:JSON.stringify(body)});
  assert.equal((await(await post()).json()).applied,true);assert.equal((await(await post()).json()).revision,50);
  d.put('config',{id:'reporting-config',deviceId:'device2',url:url+'/api/ingest',token:'second-token',enabled:true});d.put('report-state',{id:'reporting-last',revision:2,hash:'restored'});d.put('lead',{id:'local-new',content:'new'});
  const r=installReporting(d);assert.equal((await r.flush()).ok,false);assert.equal(r.state().reporting.status,'恢复校验暂停');
  const remote=(await(await fetch(url+'/api/dashboard')).json()).find(x=>x.deviceId==='device2');assert.equal(remote.revision,50);assert.equal(remote.id,'remote-newer');
 }finally{await new Promise(r=>hub.close(r));}
});
test('总控制台认证、幂等和乱序版本',async()=>{await new Promise(r=>hub.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+hub.address().port,body={id:'first',deviceId:'device',revision:2,protocol:2,hash:'a'.repeat(64),data:{events:[],accounts:[],executions:[],collections:[],calls:[],customers:[]}};const send=(b,token)=>fetch(url+'/api/ingest',{method:'POST',headers:{Authorization:'Bearer '+token},body:JSON.stringify(b)});try{assert.equal((await send(body,'wrong')).status,401);assert.equal((await send(body,'test')).status,200);await send(body,'test');await send({...body,id:'old',revision:1},'test');const rows=(await (await fetch(url+'/api/dashboard')).json()).filter(x=>x.deviceId==='device');assert.equal(rows.length,1);assert.equal(rows[0].id,'first');const patch={changes:Object.fromEntries(sections.map(k=>[k,[]])),removed:Object.fromEntries(sections.map(k=>[k,[]]))};patch.changes.accounts=[{id:'a',name:'同步账号'}];const delta={id:'delta',deviceId:'device',protocol:2,revision:3,mode:'delta',baseRevision:2,hash:'b'.repeat(64),patch};assert.equal((await send(delta,'test')).status,200);assert.equal((await send(delta,'test')).status,200);assert.equal((await (await fetch(url+'/api/dashboard')).json()).find(x=>x.deviceId==='device').data.accounts[0].name,'同步账号');assert.equal((await send({...delta,id:'gap',revision:5,baseRevision:1},'test')).status,409);const malformed=await send({id:'malformed-delta',deviceId:'device',protocol:2,revision:4,mode:'delta',patch:{}},'test');assert.equal(malformed.status,400);assert.equal((await malformed.json()).error,'上报格式无效');const invalidRemoved={...delta,id:'invalid-removed',revision:4,baseRevision:3,hash:'c'.repeat(64),patch:{...patch,removed:{...patch.removed,accounts:[42]}}};const invalidResponse=await send(invalidRemoved,'test');assert.equal(invalidResponse.status,409);assert.equal((await invalidResponse.json()).error,'增量格式无效');assert.equal((await send({...body,id:'unknown-mode',revision:6,mode:'future'},'test')).status,400);const tampered=await send({...delta,hash:'c'.repeat(64)},'test');assert.equal(tampered.status,409);assert.equal((await tampered.json()).code,'revision_conflict');}finally{await new Promise(r=>hub.close(r));}});

test('两台设备争抢客户只能一台领取，提交占用后即使原设备也不能重复发送',async()=>{
 await new Promise(r=>hub.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+hub.address().port+'/api/ingest';
 const send=b=>fetch(url,{method:'POST',headers:{Authorization:'Bearer '+(b.deviceId==='device2'?'second-token':'test')},body:JSON.stringify({deviceId:'device',userId:'customer-new',accountId:'account',...b})});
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

test('P0-12 共享凭证拒绝，远程指令和客户锁绑定设备，管理写操作校验请求来源',async()=>{
 await new Promise(resolve=>hub.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+hub.address().port;
 const db=new DatabaseSync(dbPath);
 const at=new Date().toISOString(),id='fixture-command';
 const get=(route,headers={})=>fetch(base+route,{headers});
 const post=(route,body,headers={})=>fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
 try{
  db.prepare('INSERT INTO remote_commands(id,deviceId,action,payload,status,result,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?,?)').run(id,'device2','inspect-state','{}','pending',null,at,at);
   const expired='fixture-expired',past=new Date(Date.now()-1000).toISOString();
   db.prepare('INSERT INTO remote_commands(id,deviceId,action,payload,status,result,createdAt,updatedAt,expiresAt) VALUES(?,?,?,?,?,?,?,?,?)').run(expired,'device2','inspect-state','{}','pending',null,at,at,past);
   assert.equal((await get('/api/dashboard?v=1')).status,200);
  const nonce=randomUUID(),commandUrl='/api/remote-commands?deviceId=device2';
  assert.equal((await get(commandUrl,{Authorization:'Bearer legacy-token','X-Hub-Nonce':nonce})).status,401);
  assert.equal((await get(commandUrl,{Authorization:'Bearer test','X-Hub-Nonce':nonce})).status,401);
  assert.equal((await get(commandUrl,{'X-Hub-Nonce':nonce})).status,401);
  const response=await get(commandUrl,{Authorization:'Bearer second-token','X-Hub-Nonce':nonce});
  const payload=await response.json();
  const publicKey=hubPublicKey(loadHubSigningKey(process.env.HUB_DATA_DIR));
  assert.equal(verifyHubPayload(publicKey,'remote-commands','device2',nonce,payload),true);
  assert.equal(verifyHubPayload(publicKey,'remote-commands','device2',randomUUID(),payload),false);
  assert.equal(payload.commands[0].id,id);
   assert.equal(payload.commands.length,1);
   assert.equal(db.prepare('SELECT status FROM remote_commands WHERE id=?').get(expired).status,'timeout');
  assert.equal((await post('/api/remote-commands/result',{id,deviceId:'device2'},{Authorization:'Bearer test'})).status,401);
  assert.equal((await post('/api/remote-commands/result',{id,deviceId:'device'},{Authorization:'Bearer test'})).status,404);
  assert.equal(db.prepare('SELECT status FROM remote_commands WHERE id=?').get(id).status,'running');
  assert.equal((await post('/api/remote-commands/result',{id,deviceId:'device2'},{Authorization:'Bearer second-token'})).status,200);
  const lock={userId:'scoped-lock',operationId:'fixture-operation',deviceId:'device2'};
  assert.equal((await post('/api/ingest',{...lock,action:'reserve-customer'},{Authorization:'Bearer second-token'})).status,200);
  assert.equal((await post('/api/ingest',{...lock,action:'release-customer'},{Authorization:'Bearer test'})).status,401);
  assert.equal(db.prepare('SELECT deviceId FROM customer_owners WHERE userId=?').get(lock.userId).deviceId,'device2');

  for(const route of ['/api/shared-config','/api/proxy-relays/save','/api/proxy-relays/delete']){
   assert.equal((await post(route,{},{Origin:'https://other.example'})).status,400);
   assert.equal((await post(route,{}, {'Sec-Fetch-Site':'same-site'})).status,400);
   assert.equal((await post(route,{}, {'Content-Type':'text/plain'})).status,400);
  }
  process.env.HUB_ADMIN_TOKEN='fixture-admin-token';
  const forwarded={'X-Forwarded-For':'10.0.0.10'};
  assert.equal((await get('/api/logs?key=fixture-admin-token',forwarded)).status,403);
  assert.equal((await get('/api/logs',{...forwarded,Authorization:'Bearer fixture-admin-token'})).status,200);
  assert.equal((await post('/api/shared-config',{teamAccounts:['有效账号']},{Origin:base})).status,200);
 }finally{
  delete process.env.HUB_ADMIN_TOKEN;
  db.close();await new Promise(resolve=>hub.close(resolve));
 }
});

test('P1-03 离线分机的指令在调用超时后持久化为 timeout',async()=>{
 const root=mkdtempSync(path.join(tmpdir(),'hub-timeout-'));
 const deviceId=`offline-${randomUUID()}`;
 const bridge=createHubBridge({root,dataDir:root,get:()=>({role:'master'}),now:()=>new Date().toISOString()});
 const db=new DatabaseSync(dbPath,{readOnly:true});
 try{
  await assert.rejects(bridge.dispatchRemoteCommand({deviceId,action:'inspect-state',timeoutMs:25}),/等待分机响应超时/);
  const command=db.prepare('SELECT status,expiresAt FROM remote_commands WHERE deviceId=?').get(deviceId);
  assert.equal(command.status,'timeout');
  assert.ok(Date.parse(command.expiresAt)<=Date.now());
 }finally{db.close();bridge.close();}
});

test('P0-16 超长 JSON 仍可解析，HTTP 与主控状态兼容已截断的历史数据',async()=>{
 await new Promise(resolve=>hub.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+hub.address().port;
 const db=new DatabaseSync(dbPath),at=new Date().toISOString();
 try{
  const broken='{"preview":';
  db.prepare('INSERT INTO logs(deviceId,at,receivedAt,msg,extra) VALUES(?,?,?,?,?)').run('legacy-invalid',at,at,'old',broken);
  db.prepare('INSERT INTO heartbeats(deviceId,receivedAt,body) VALUES(?,?,?)').run('legacy-invalid',at,broken);
  db.prepare('INSERT INTO diagnostics(deviceId,receivedAt,body) VALUES(?,?,?)').run('legacy-invalid',at,broken);
  const extra='汉'.repeat(4000),heartbeat='汉'.repeat(20000),diagnostics='汉'.repeat(700000);
  const response=await fetch(base+'/api/logs',{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify({
   deviceId:'device',deviceName:'有效设备',entries:[{msg:'oversized',extra}],heartbeat:{heartbeat},diagnostics:{diagnostics}
  })});
  assert.equal(response.status,200);
  const read=async route=>{const r=await fetch(base+route);assert.equal(r.status,200);return r.json();};
  const logs=await read('/api/logs');
  assert.deepEqual(logs.find(row=>row.msg==='old').extra,{});
  assert.equal(logs.find(row=>row.msg==='oversized').extra.truncated,true);
  for(const route of ['/api/devices','/api/diagnostics']){
   const rows=await read(route);
   assert.deepEqual(rows.find(row=>row.deviceId==='legacy-invalid').body,{});
   assert.equal(rows.find(row=>row.deviceId==='device').body.truncated,true);
  }
  assert.ok(!(await read('/api/dashboard')).some(row=>row.deviceId==='legacy-invalid'));
  const bridge=createHubBridge({root:process.cwd(),dataDir:process.env.HUB_DATA_DIR,now:()=>at});
  const state=bridge.state();
  assert.ok(state.devices.some(row=>row.deviceId==='legacy-invalid'));
  assert.equal(state.recentLogs.find(row=>row.msg==='old').extra.truncated,undefined);
  assert.ok(!state.clientConfigTemplate.includes('legacy-token'));
  assert.ok(!Object.hasOwn(JSON.parse(state.clientConfigTemplate),'token'));
 }finally{db.close();await new Promise(resolve=>hub.close(resolve));}
});

test('P0-17 客户/评论双锁和设备快照关联写入在失败时整体回滚',async()=>{
 await new Promise(resolve=>hub.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+hub.address().port;
 const db=new DatabaseSync(dbPath);
 const ingest=body=>fetch(base+'/api/ingest',{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify({deviceId:'device',...body})});
 try{
  db.exec("CREATE TRIGGER stop_second_lock BEFORE INSERT ON customer_owners WHEN NEW.userId='comment:rollback-check' BEGIN SELECT RAISE(ABORT,'fixture lock failure'); END");
  assert.equal((await ingest({action:'reserve-customer',userId:'rollback-user',commentId:'rollback-check',operationId:'r1'})).status,400);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM customer_owners WHERE userId IN (?,?)').get('rollback-user','comment:rollback-check').c,0);
  db.exec("CREATE TRIGGER stop_roster BEFORE INSERT ON team_accounts WHEN NEW.platformId='fail-roster' BEGIN SELECT RAISE(ABORT,'fixture roster failure'); END");
  const old=db.prepare('SELECT revision FROM devices WHERE id=?').get('device').revision;
  const data={events:[],accounts:[{platformId:'fail-roster'}],executions:[{id:'lock-sync',target:{userId:'rollback-sync'},status:'已核验成功'}],collections:[],calls:[],customers:[]};
  assert.equal((await ingest({id:'rollback-snapshot',revision:old+1,data})).status,400);
  assert.equal(db.prepare('SELECT revision FROM devices WHERE id=?').get('device').revision,old);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM customer_owners WHERE userId=?').get('rollback-sync').c,0);
 }finally{
  db.exec('DROP TRIGGER IF EXISTS stop_second_lock; DROP TRIGGER IF EXISTS stop_roster');
  db.close();await new Promise(resolve=>hub.close(resolve));
 }
});
