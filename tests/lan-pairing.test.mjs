import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import dgram from 'node:dgram';
import {pairWithHub} from '../src/lan-pairing.mjs';
import {hubKeyFingerprint,hubPublicKey,loadHubSigningKey} from '../src/hub-signing.mjs';
import {detectWorkspaceRole, createHubBridge} from '../src/hub-bridge.mjs';

function makeTmp(prefix) {
 return mkdtempSync(path.join(tmpdir(), prefix));
}

async function waitForHealth(url, timeoutMs = 8000) {
 const deadline = Date.now() + timeoutMs;
 while (Date.now() < deadline) {
  try {
   const r = await fetch(url, {signal: AbortSignal.timeout(800)});
   if (r.ok || r.status === 403) return true;
  } catch {}
  await new Promise(r => setTimeout(r, 150));
 }
 throw new Error('等待服务就绪超时：' + url);
}

test('deployment/role.json 物理锁定主控机与运营分机角色', () => {
 const dir = makeTmp('lead-role-');
 try {
  mkdirSync(path.join(dir, 'deployment'), {recursive: true});
  mkdirSync(path.join(dir, 'hub-data'), {recursive: true});
  writeFileSync(path.join(dir, 'deployment', 'role.json'), JSON.stringify({role: 'client'}));
  assert.equal(detectWorkspaceRole(dir), 'client', '分机包即使存在 hub-data 也必须锁死为 client');

  writeFileSync(path.join(dir, 'deployment', 'role.json'), JSON.stringify({role: 'master'}));
  writeFileSync(path.join(dir, 'deployment', 'client.json'), JSON.stringify({url: 'http://192.168.1.2:8780/api/ingest'}));
  assert.equal(detectWorkspaceRole(dir), 'master', '主控包即使存在 client.json 也必须锁死为 master');
 } finally {
  rmSync(dir, {recursive: true, force: true, maxRetries: 8, retryDelay: 150});
 }
});

test('6 位配对码支持默认 24 小时、长期有效与一键关闭', () => {
 const dir = makeTmp('lead-paircode-');
 try {
  mkdirSync(path.join(dir, 'deployment'), {recursive: true});
  writeFileSync(path.join(dir, 'deployment', 'role.json'), JSON.stringify({role: 'master'}));
  const bridge = createHubBridge({root: dir, now: () => new Date().toISOString()});
  assert.equal(bridge.isMaster(), true);

  const pc = bridge.getPairCode();
  assert.match(pc.code, /^\d{6}$/);
  assert.equal(pc.active, true);
  assert.equal(pc.neverExpires, false);
  const ttlMs = Date.parse(pc.expiresAt) - Date.parse(pc.createdAt);
  assert.ok(ttlMs >= 23.5 * 3600000 && ttlMs <= 24.5 * 3600000, '默认有效期应为 24 小时');

  const perm = bridge.rotatePairCode({ttlHours: 0});
  assert.match(perm.code, /^\d{6}$/);
  assert.equal(perm.neverExpires, true);
  assert.equal(perm.expiresAt, '');

  const closed = bridge.closePairCode();
  assert.equal(closed.active, false);
  assert.equal(closed.code, '');
 } finally {
  rmSync(dir, {recursive: true, force: true, maxRetries: 8, retryDelay: 150});
 }
});

test('hub.mjs /api/pair 端到端配对校验与防暴力破解锁定', async () => {
 const dir = makeTmp('lead-hubpair-');
 const hubPort = 18890 + Math.floor(Math.random() * 500);
 let child;
 try {
  mkdirSync(path.join(dir, 'deployment'), {recursive: true});
  writeFileSync(path.join(dir, 'deployment', 'role.json'), JSON.stringify({role: 'master'}));
  const bridge = createHubBridge({root: dir, now: () => new Date().toISOString()});
  const pc = bridge.rotatePairCode({ttlHours: 24});
  const hubId = bridge.ensureHubId();

  child = spawn(process.execPath, [path.resolve('src/hub.mjs')], {
   cwd: dir,
   env: {...process.env, HUB_PORT: String(hubPort), HUB_HOST: '127.0.0.1', HUB_DATA_DIR: path.join(dir, 'hub-data')},
   stdio: 'ignore'
  });
  await waitForHealth(`http://127.0.0.1:${hubPort}/api/dashboard`);

  const base=`http://127.0.0.1:${hubPort}`;
  const fingerprint=hubKeyFingerprint(hubPublicKey(loadHubSigningKey(path.join(dir,'hub-data'))));
  const pair=(deviceId,code=pc.code,extra={})=>pairWithHub({base,deviceId,deviceName:'运营分机',code,fingerprint,...extra});
  let sent=0;
  await assert.rejects(pair('bad-fingerprint',pc.code,{fingerprint:'0'.repeat(64),fetcher:(url,opts)=>{
   if(opts.method==='POST')sent++;
   return fetch(url,opts);
  }}),/指纹或签名不匹配/);
  assert.equal(sent,0);
  const one=await pair('dev-1',pc.code,{fetcher:(url,opts)=>{
   if(opts.method==='POST'){
    assert.ok(JSON.parse(opts.body).sealed);
    assert.equal(Object.hasOwn(JSON.parse(opts.body),'code'),false);
   }
   return fetch(url,opts);
  }});
  const two=await pair('dev-2');
  assert.equal(one.hubId,hubId);
  assert.match(one.token,/^[0-9a-f]{64}$/);
  assert.notEqual(one.token,two.token);
  await assert.rejects(pair('dev-1'), {statusCode:409});
  assert.equal((await pair('dev-1',pc.code,{previousToken:one.token})).token,one.token);
  const badCode=pc.code==='000000'?'000001':'000000';
  for(let i=0;i<5;i++)await assert.rejects(pair('dev-1',badCode), {statusCode:401});
  await assert.rejects(pair('dev-1',badCode), {statusCode:429});
 } finally {
  child?.kill();
  await new Promise(r => setTimeout(r, 200));
  rmSync(dir, {recursive: true, force: true, maxRetries: 8, retryDelay: 150});
 }
});

test('运营分机调用主控管理接口强制返回 403', async () => {
 const dir = makeTmp('lead-client403-');
 const port = 18990 + Math.floor(Math.random() * 500);
 let child;
 try {
  mkdirSync(path.join(dir, 'deployment'), {recursive: true});
  writeFileSync(path.join(dir, 'deployment', 'role.json'), JSON.stringify({role: 'client'}));
  child = spawn(process.execPath, [path.resolve('src/server.mjs')], {
   cwd: dir,
   env: {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(port),
    DATA_DIR: path.join(dir, 'data'),
    LEAD_ROLE: 'client',
    LEAD_LAN_DISABLED: '1',
    LEAD_XHS_ENGINE: 'mcp',
    LEAD_IGNORE_DEPLOYMENT_CLIENT: '1'
   },
   stdio: 'ignore'
  });
  await waitForHealth(`http://127.0.0.1:${port}/api/health`);

  for (const endpoint of ['/api/hub/pair-code', '/api/hub/scan-lan', '/api/hub/shared-config', '/api/hub/prune-offline']) {
   const r = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({})
   });
   assert.equal(r.status, 403, `${endpoint} 在分机模式下必须返回 403`);
  }
 } finally {
  child?.kill();
  await new Promise(r => setTimeout(r, 200));
  rmSync(dir, {recursive: true, force: true, maxRetries: 8, retryDelay: 150});
 }
});

test('P0-09 分机收到匹配 hubId 的 UDP 地址提示后保留已配对的地址',async()=>{
 const freePort=async()=>{
  const listener=createServer().listen(0,'127.0.0.1');
  await once(listener,'listening');
  const port=listener.address().port;
  await new Promise(resolve=>listener.close(resolve));
  return port;
 };
 const dir=makeTmp('lead-beacon-'),hubDir=path.join(dir,'hub-data');
 const sender=dgram.createSocket('udp4');
 let master,client;
 try{
  mkdirSync(hubDir);
  const code='123456',hubId='fixture-hub';
  writeFileSync(path.join(hubDir,'hub-id.json'),JSON.stringify({hubId}));
  writeFileSync(path.join(hubDir,'pair-code.json'),JSON.stringify({enabled:true,code}));
  const fingerprint=hubKeyFingerprint(hubPublicKey(loadHubSigningKey(hubDir)));
  const hubPort=await freePort(),appPort=await freePort();
  const udpProbe=dgram.createSocket('udp4');
  udpProbe.bind(0,'127.0.0.1');await once(udpProbe,'listening');
  const udpPort=udpProbe.address().port;
  await new Promise(resolve=>udpProbe.close(resolve));
  const env={...process.env,NODE_ENV:'production',HUB_DATA_DIR:hubDir,HUB_PORT:String(hubPort),LEAD_IGNORE_DEPLOYMENT_CLIENT:'1'};
  const base=`http://127.0.0.1:${appPort}`;
  master=spawn(process.execPath,[path.resolve('src/hub.mjs')],{env:{...env,HUB_HOST:'127.0.0.1'},stdio:'ignore'});
  client=spawn(process.execPath,[path.resolve('src/server.mjs')],{env:{...env,PORT:String(appPort),DATA_DIR:path.join(dir,'data'),LEAD_ROLE:'client',LEAD_LAN:'0',LEAD_NO_LAN_DISCOVERY:'0',LEAD_LAN_DISCOVERY_PORT:String(udpPort)},stdio:'ignore'});
  await Promise.all([waitForHealth(base+'/api/health'),waitForHealth(`http://127.0.0.1:${hubPort}/api/dashboard`)]);
  const response=await fetch(base+'/api/lan/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code,hubIp:'127.0.0.1',hubPort,hubFingerprint:fingerprint})});
  assert.equal(response.status,200,await response.text());
  const beaconPort=hubPort===8781?8782:8781;
  const packet=Buffer.from(JSON.stringify({app:'lead-workspace-lan-v1',type:'hub-beacon',hubId,hubName:'fixture discovery',hubPort:beaconPort}));
  await new Promise((resolve,reject)=>sender.send(packet,udpPort,'127.0.0.1',error=>error?reject(error):resolve()));
  const deadline=Date.now()+3000;
  let state;
  while(Date.now()<deadline){
   state=await (await fetch(base+'/api/state')).json();
   if(state.lan?.discoveredHubs.some(hub=>hub.port===beaconPort))break;
   await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.ok(state.lan.discoveredHubs.some(hub=>hub.port===beaconPort));
  assert.equal(state.reporting.url,`http://127.0.0.1:${hubPort}/api/ingest`);
  assert.equal(state.reporting.logUrl,`http://127.0.0.1:${hubPort}/api/logs`);
  assert.equal(state.reporting.paired,true);
 }finally{
  try{sender.close();}catch{}
  await Promise.all([master,client].filter(proc=>proc&&proc.exitCode===null&&proc.signalCode===null).map(proc=>{
   const exits=once(proc,'exit');proc.kill();return exits;
  }));
  rmSync(dir,{recursive:true,force:true});
 }
});
