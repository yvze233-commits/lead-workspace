import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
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
  rmSync(dir, {recursive: true, force: true});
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
  rmSync(dir, {recursive: true, force: true});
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

  // 正确配对码放行并返回 hubId 与 token
  const okRes = await fetch(`http://127.0.0.1:${hubPort}/api/pair`, {
   method: 'POST',
   headers: {'Content-Type': 'application/json'},
   body: JSON.stringify({code: pc.code, deviceId: 'dev-1', deviceName: '运营分机A'})
  });
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.equal(okJson.ok, true);
  assert.equal(okJson.hubId, hubId);
  assert.ok(okJson.token && okJson.token.length >= 16);

  // 连续 5 次错误配对码后，第 6 次触发 429 锁定
  for (let i = 0; i < 5; i++) {
   const bad = await fetch(`http://127.0.0.1:${hubPort}/api/pair`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({code: '000000'})
   });
   assert.equal(bad.status, 401);
  }
  const locked = await fetch(`http://127.0.0.1:${hubPort}/api/pair`, {
   method: 'POST',
   headers: {'Content-Type': 'application/json'},
   body: JSON.stringify({code: '000000'})
  });
  assert.equal(locked.status, 429);
 } finally {
  child?.kill();
  await new Promise(r => setTimeout(r, 200));
  rmSync(dir, {recursive: true, force: true});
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
  rmSync(dir, {recursive: true, force: true});
 }
});
