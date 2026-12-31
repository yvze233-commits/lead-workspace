import {test} from 'node:test';
import assert from 'node:assert/strict';
import {appendFileSync, mkdtempSync, mkdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import net from 'node:net';
import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';

function pickPort() {
 return new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => {
   const p = s.address().port;
   s.close(() => resolve(p));
  });
 });
}

async function waitReady(url, timeoutMs = 10000) {
 const end = Date.now() + timeoutMs;
 while (Date.now() < end) {
  try {
   const r = await fetch(url, {signal: AbortSignal.timeout(1000)});
   if (r.ok || r.status === 403) return;
  } catch {}
  await new Promise(r => setTimeout(r, 150));
 }
 throw Error('服务启动超时: ' + url);
}

test('全栈前后端 HTTP 数据交互与真实 Hub 联调验收', async () => {
 const root = process.cwd();
 const tmpData = mkdtempSync(path.join(tmpdir(), 'lead-e2e-data-'));
 const tmpHub = mkdtempSync(path.join(tmpdir(), 'lead-e2e-hub-'));
 mkdirSync(path.join(tmpData, 'logs'), {recursive: true});
 writeFileSync(path.join(tmpHub, 'devices.json'), JSON.stringify({'e2e-device': 'e2e-device-token','dev-A':'e2e-a-token','dev-B':'e2e-b-token'}));

 const localDb=new DatabaseSync(path.join(tmpData,'leads.db'));
 localDb.exec('CREATE TABLE records(id TEXT PRIMARY KEY,kind TEXT NOT NULL,body TEXT NOT NULL)');
 localDb.prepare('INSERT INTO records VALUES(?,?,?)').run('reporting-config','config',JSON.stringify({id:'reporting-config',deviceId:'e2e-device'}));
 localDb.close();

 const hubPort = await pickPort();
 const appPort = await pickPort();
 const hubBase = `http://127.0.0.1:${hubPort}`;
 const appBase = `http://127.0.0.1:${appPort}`;

 const hubProc = spawn(process.execPath, [path.join(root, 'src', 'hub.mjs')], {
  cwd: root,
  stdio: 'ignore',
  windowsHide: true,
  env: {...process.env, NODE_ENV: 'production', HUB_HOST: '127.0.0.1', HUB_PORT: String(hubPort), HUB_DATA_DIR: tmpHub}
 });
 const appProc = spawn(process.execPath, [path.join(root, 'src', 'server.mjs')], {
  cwd: root,
  stdio: 'ignore',
  windowsHide: true,
  env: {...process.env, NODE_ENV: 'production', PORT: String(appPort), DATA_DIR: tmpData, LEAD_ROLE: 'client', LEAD_BIND_HOST: '127.0.0.1', LEAD_IGNORE_DEPLOYMENT_CLIENT: '1'}
 });

 try {
  await waitReady(`${hubBase}/api/dashboard`);
  await waitReady(`${appBase}/api/health`);

  // 1. 静态前端资源全部 HTTP 200
  for (const asset of ['/?v=1', '/app.js?v=1', '/style.css', '/motion.js', '/campaign-view.js', '/insights.js', '/lead-flow.svg']) {
   const r = await fetch(appBase + asset);
   assert.equal(r.status, 200, `静态资源 ${asset} 应返回 200`);
  }

  const post = async (endpoint, body = {}) => {
   const r = await fetch(`${appBase}/api/${endpoint}`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Origin: appBase},
    body: JSON.stringify(body)
   });
   const data = await r.json().catch(() => ({}));
   return {status: r.status, data};
  };

  // 2. 初始 /api/state 结构完整，前端依赖字段齐全
  const st0 = await (await fetch(`${appBase}/api/state?v=1`)).json();
  assert.equal(st0.settings._deployment,undefined);
  assert.equal(st0._deployment,undefined);
  assert.ok(st0.metrics?.today);
  assert.equal(typeof st0.metrics.today.verifiedComments, 'number');
  assert.equal(typeof st0.metrics.today.historicalVerifiedComments, 'number');
  assert.ok(Array.isArray(st0.campaigns));
  assert.ok(Array.isArray(st0.schedules));
  assert.ok(Array.isArray(st0.hotPosts));
  assert.ok(st0.logShipping && typeof st0.logShipping === 'object');

  // 3. 保存抖音定时计划（校验 provider / incremental / refreshHours 往返一致）
  const schRes = await post('schedules/save', {
   intervalMinutes: 120,
   enabled: false,
   plan: {
    provider: 'douyin', keyword: '日语一对一网课', sort: 'general', timeFilter: '一周内',
    noteType: '不限', commentSort: 'latest_v2', pages: 1, maxNotes: 5, commentPages: 1,
    maxRequests: 10, maxAI: 10, incremental: false, refreshHours: 48, targetCount: 3
   }
  });
  assert.equal(schRes.status, 200);
  assert.equal(schRes.data.plan.provider, 'douyin');
  assert.equal(schRes.data.plan.incremental, false);
  assert.equal(schRes.data.plan.refreshHours, 48);

  // 4. 白名单、通知配置、热帖置顶（抖音链接）往返校验
  const wlBody=Buffer.from(JSON.stringify({teamAccounts:'小助手A,小助手B',ignoredUsers:'同行老王'}));
  const split=wlBody.indexOf(Buffer.from('小'))+1;
  const wlRes=await new Promise((resolve,reject)=>{
   const request=http.request(`${appBase}/api/whitelist/save?v=1`,{method:'POST',headers:{'Content-Type':'application/json',Origin:appBase}},response=>{
    const chunks=[];
    response.on('data',chunk=>chunks.push(chunk));
    response.on('error',reject);
    response.on('end',()=>{try{resolve({status:response.statusCode,data:JSON.parse(Buffer.concat(chunks).toString('utf8'))});}catch(error){reject(error);}});
   });
   request.on('error',reject);
   request.write(wlBody.subarray(0,split),()=>setTimeout(()=>request.end(wlBody.subarray(split)),25));
  });
  assert.equal(wlRes.status, 200);
  assert.deepEqual(wlRes.data.teamAccounts, ['小助手A', '小助手B']);

  const ntRes = await post('notifications/config', {enabled: true, webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=demo', desktopNotify: false});
  assert.equal(ntRes.status, 200);

  const hpRes = await post('hot-posts/pin', {url: 'https://www.douyin.com/video/7564340532664896827', title: '日语网课测评爆帖'});
  assert.equal(hpRes.status, 200);

  // 5. 配置真实 Hub 上报并触发业务数据同步 + 日志同步 + 诊断包上传
  const repCfg = await post('reporting/config', {
   url: `${hubBase}/api/ingest`,
   token: 'e2e-device-token',
   deviceName: 'E2E验收机',
   enabled: true,
   coordinationEnabled: true
  });
  if (repCfg.status === 400 && /总部同步由部署统一管理/.test(repCfg.data?.error || '')) {
   // 托管模式下自动已连接总部，跳过手动配置直接验证上报能力
  } else {
   assert.equal(repCfg.status, 200, JSON.stringify(repCfg.data));
  }

  const repFlush = await post('reporting/send', {force: true});
  assert.equal(repFlush.status, 200);
  assert.equal(repFlush.data.ok, true);

  appendFileSync(path.join(tmpData, 'logs', 'app.log'), '\n' + [
   '2026-11-22 12:00:00 e2e normal log 1',
   '2026-99-99 25:99:99 e2e bad date log',
   '2026-11-22 12:00:02 e2e normal log 2'
  ].join('\n') + '\n');
  const logFlush = await post('logs/flush', {force: true});
  assert.equal(logFlush.status, 200);
  assert.equal(logFlush.data.ok, true);

  const diagUp = await post('logs/upload-diagnostics', {});
  assert.equal(diagUp.status, 200);
  assert.equal(diagUp.data.ok, true);
  assert.equal(diagUp.data.incrementalOk, true);
  assert.ok(diagUp.data.snapshotCount >= 2);

  // 核对真实 Hub 落库结果
  const hubLogs = await (await fetch(`${hubBase}/api/logs`)).json();
  assert.ok(hubLogs.some(x => x.msg.includes('e2e normal log 2')), '非法日期后的正常日志应完整到达 Hub: ' + JSON.stringify({logFlush: logFlush.data, hubLogsCount: hubLogs.length, sample: hubLogs.slice(-3)}));
  const hubDiags = await (await fetch(`${hubBase}/api/diagnostics`)).json();
  assert.equal(hubDiags.length, 1);

  // 6. 真实 Hub 两段式协调与安全释放联调（P0-03）
  const coordPost = body => fetch(`${hubBase}/api/ingest`, {
   method: 'POST',
   headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + (body.deviceId==='dev-A'?'e2e-a-token':'e2e-b-token')},
   body: JSON.stringify(body)
  });
  assert.equal((await coordPost({action: 'reserve-customer', deviceId: 'dev-A', userId: 'cust-1', commentId: 'cm-1', operationId: 'op-1'})).status, 200);
  assert.equal((await coordPost({action: 'begin-contact', stage: 'coordinating', deviceId: 'dev-A', userId: 'cust-1', commentId: 'cm-1', operationId: 'op-1'})).status, 200);
  // 竞争设备此时应被 409 拦截
  assert.equal((await coordPost({action: 'reserve-customer', deviceId: 'dev-B', userId: 'cust-1', commentId: 'cm-1', operationId: 'op-2'})).status, 409);
  // dev-A 平台写入为 0 时安全释放
  assert.equal((await coordPost({action: 'release-customer', deviceId: 'dev-A', userId: 'cust-1', commentId: 'cm-1', operationId: 'op-1'})).status, 200);
  // 释放后 dev-B 可重新领取
  assert.equal((await coordPost({action: 'reserve-customer', deviceId: 'dev-B', userId: 'cust-1', commentId: 'cm-1', operationId: 'op-2'})).status, 200);

  // 7. 最终 /api/state 回读核对全部前后端持久化状态
  const stFinal = await (await fetch(`${appBase}/api/state`)).json();
  assert.equal(stFinal.schedules.length, 1);
  assert.equal(stFinal.schedules[0].plan.provider, 'douyin');
  assert.equal(stFinal.schedules[0].plan.refreshHours, 48);
  assert.equal(stFinal.hotPosts.some(p => p.feedId === '7564340532664896827' && p.platform === 'douyin'), true);
  assert.equal(stFinal.reporting.status, '已上报');
 } finally {
  try { appProc.kill(); } catch {}
  try { hubProc.kill(); } catch {}
 }
});
