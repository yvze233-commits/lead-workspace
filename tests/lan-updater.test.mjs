import test from 'node:test';
import assert from 'node:assert/strict';
import fs, {existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {generateKeyPairSync} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {isAllowedUpdatePath, buildCodeManifest, applyRemoteUpdate, readAllowedUpdateFile} from '../src/lan-updater.mjs';
import {hubPublicKey,loadHubSigningKey,signHubPayload} from '../src/hub-signing.mjs';
import {createHubBridge} from '../src/hub-bridge.mjs';

function makeTmp(prefix) {
 return mkdtempSync(path.join(tmpdir(), prefix));
}

function pickPort() {
 return new Promise((resolve,reject)=>{
  const listener=createServer();
  listener.once('error',reject);
  listener.listen(0,'127.0.0.1',()=>{
   const {port}=listener.address();
   listener.close(error=>error?reject(error):resolve(port));
  });
 });
}

async function waitForHealth(url, headers, timeoutMs = 8000) {
 const deadline = Date.now() + timeoutMs;
 while (Date.now() < deadline) {
  try {
   const r = await fetch(url, {headers,signal: AbortSignal.timeout(800)});
   if (r.ok || r.status === 400) return true;
  } catch {}
  await new Promise(r => setTimeout(r, 150));
 }
 throw new Error('等待总控服务就绪超时：' + url);
}

test('isAllowedUpdatePath 严格隔离业务代码与本地隐私/配置目录', () => {
 assert.equal(isAllowedUpdatePath('server.mjs'), true);
 assert.equal(isAllowedUpdatePath('lan-updater.mjs'), true);
 assert.equal(isAllowedUpdatePath('public/app.js'), true);
 assert.equal(isAllowedUpdatePath('public/index.html'), true);
 assert.equal(isAllowedUpdatePath('public/logo.jpg'), true);
 assert.equal(isAllowedUpdatePath('start.cmd'), true);
 assert.equal(isAllowedUpdatePath('package.json'), true);

 // 严禁同步测试文件、数据目录、角色锁、运行环境与路径穿越
 assert.equal(isAllowedUpdatePath('lan-updater.test.mjs'), false);
 assert.equal(isAllowedUpdatePath('data/leads.db'), false);
 assert.equal(isAllowedUpdatePath('hub-data/devices.json'), false);
 assert.equal(isAllowedUpdatePath('deployment/role.json'), false);
 assert.equal(isAllowedUpdatePath('deployment/client.json'), false);
 assert.equal(isAllowedUpdatePath('runtime/node/node.exe'), false);
 assert.equal(isAllowedUpdatePath('../secret.mjs'), false);
 assert.equal(isAllowedUpdatePath('public/nested/evil.js'), false);
 assert.equal(isAllowedUpdatePath('.env'), false);
 for(const rel of ['C:module.mjs','C:\\module.mjs','src/file.mjs:stream','/src/module.mjs','src/CON.mjs','src/file?.mjs','public/.hidden.js']){
  assert.equal(isAllowedUpdatePath(rel),false,rel);
 }
});

test('P0-09/10 OTA 拒绝无效签名、旧清单和链接路径，写盘失败时恢复全部文件',async t=>{
 const master=makeTmp('lead-ota-signed-'),client=makeTmp('lead-ota-rollback-');
 const key=generateKeyPairSync('ed25519').privateKey,deviceId='rollback-test';
 try{
  for(const file of ['first.mjs','new-file.mjs','second.mjs'])writeFileSync(path.join(master,file),'// updated '+file);
  for(const file of ['first.mjs','second.mjs'])writeFileSync(path.join(client,file),'// original '+file);
  const manifest=buildCodeManifest(master);
  let fileRequests=0,oldResponse;
  const opts={root:client,hubBaseUrl:'http://127.0.0.1:8780',deviceId,token:'unique-token',publicKey:hubPublicKey(key)};
  const respond=(url,options)=>{
   const request=new URL(url);
   if(request.pathname.endsWith('/manifest'))return Response.json(signHubPayload(key,'update-manifest',deviceId,options.headers['X-Hub-Nonce'],manifest));
   fileRequests++;
   return new Response(readAllowedUpdateFile(master,request.searchParams.get('path')));
  };
  await assert.rejects(applyRemoteUpdate({...opts,fetcher:async(url,options)=>{
   oldResponse=await respond(url,options).json();
   return Response.json({...oldResponse,version:'altered'});
  }}),/签名校验失败/);
  await assert.rejects(applyRemoteUpdate({...opts,fetcher:async()=>Response.json(oldResponse)}),/签名校验失败/);
  await assert.rejects(applyRemoteUpdate({...opts,publicKey:undefined,fetcher:respond}),/缺少设备凭证或主控机签名公钥/);
  assert.equal(fileRequests,0);

  let symlinkCreated=false;
  try{
   symlinkSync(master,path.join(client,'src'),'junction');
   symlinkCreated=true;
  }catch(err){if(err?.code!=='EPERM')throw err;}
  if(symlinkCreated){
   assert.throws(()=>readAllowedUpdateFile(client,'src/first.mjs'),{statusCode:403});
   const badManifest={...manifest,files:{'src/first.mjs':manifest.files['first.mjs']}};
   await assert.rejects(applyRemoteUpdate({...opts,fetcher:async(_url,options)=>Response.json(signHubPayload(key,'update-manifest',deviceId,options.headers['X-Hub-Nonce'],badManifest))}),/链接或非普通/);
   assert.equal(fileRequests,0);
  }

  const originalRename=fs.renameSync;
  const stub=t.mock.method(fs,'renameSync',(from,to)=>{
   if(from.endsWith('.new')&&path.basename(to)==='second.mjs')throw Error('simulated rename failure');
   return originalRename(from,to);
  });
  syncBuiltinESMExports();
  try{await assert.rejects(applyRemoteUpdate({...opts,fetcher:respond}),/simulated rename failure/);}
  finally{stub.mock.restore();syncBuiltinESMExports();}
  assert.equal(readFileSync(path.join(client,'first.mjs'),'utf8'),'// original first.mjs');
  assert.equal(readFileSync(path.join(client,'second.mjs'),'utf8'),'// original second.mjs');
  assert.equal(existsSync(path.join(client,'new-file.mjs')),false);
 }finally{rmSync(client,{recursive:true,force:true});rmSync(master,{recursive:true,force:true});}
});

test('hub-bridge publishUpdate 持久化版本指纹供所有分机拉取', () => {
 const dir = makeTmp('lead-ota-bridge-');
 try {
  mkdirSync(path.join(dir, 'deployment'), {recursive: true});
  mkdirSync(path.join(dir, 'public'), {recursive: true});
  writeFileSync(path.join(dir, 'deployment', 'role.json'), JSON.stringify({role: 'master'}));
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({version: '2.0.7'}));
  writeFileSync(path.join(dir, 'server.mjs'), 'export const v = 1;\n');
  writeFileSync(path.join(dir, 'public', 'app.js'), 'console.log(1);\n');

  const bridge = createHubBridge({root: dir, dataDir: path.join(dir, 'data'), now: () => '2026-11-23T14:00:00.000Z'});
  const rel = bridge.publishUpdate({note: '测试发布'});
  assert.equal(rel.version, '2.0.7');
  assert.equal(rel.fileCount, 3);
  assert.match(rel.bundleHash, /^[0-9a-f]{12}$/);
  assert.equal(rel.note, '测试发布');

  const st = bridge.state();
  assert.equal(st.sharedConfig.updateRelease.bundleHash, rel.bundleHash);
  assert.equal(st.localManifest.bundleHash, rel.bundleHash);
 } finally {
  try { rmSync(dir, {recursive: true, force: true}); } catch {}
 }
});

test('局域网增量热更新端到端：鉴权、增量同步、SHA-256 校验、保护本地数据与幂等跳过', async () => {
 const masterDir = makeTmp('lead-ota-master-');
 const hubDataDir = makeTmp('lead-ota-hubdata-');
 const clientDir = makeTmp('lead-ota-client-');
 const port = await pickPort();
 let hubProc = null;

 try {
  // 准备主控代码目录
  mkdirSync(path.join(masterDir, 'public'), {recursive: true});
  mkdirSync(path.join(masterDir, 'deployment'), {recursive: true});
  writeFileSync(path.join(masterDir, 'package.json'), JSON.stringify({version: '2.0.8'}));
  writeFileSync(path.join(masterDir, 'server.mjs'), '// master server v2\n');
  writeFileSync(path.join(masterDir, 'common.mjs'), '// unchanged common\n');
  writeFileSync(path.join(masterDir, 'public', 'app.js'), '// master app v2\n');
  writeFileSync(path.join(masterDir, 'deployment', 'role.json'), JSON.stringify({role: 'master'}));

  // 准备分机目录（含本地隐私数据与角色锁，绝不能被覆盖）
  mkdirSync(path.join(clientDir, 'public'), {recursive: true});
  mkdirSync(path.join(clientDir, 'deployment'), {recursive: true});
  mkdirSync(path.join(clientDir, 'data'), {recursive: true});
  writeFileSync(path.join(clientDir, 'package.json'), JSON.stringify({version: '2.0.8'}));
  writeFileSync(path.join(clientDir, 'server.mjs'), '// old client server v1\n');
  writeFileSync(path.join(clientDir, 'common.mjs'), '// unchanged common\n');
  writeFileSync(path.join(clientDir, 'public', 'app.js'), '// old client app v1\n');
  writeFileSync(path.join(clientDir, 'deployment', 'role.json'), JSON.stringify({role: 'client'}));
  writeFileSync(path.join(clientDir, 'data', 'leads.db'), 'CLIENT_LOCAL_DB_BYTES');

  // 启动真实 Hub 并准备独立设备凭证与预配对公钥
  const deviceId = 'dev-ota-001';
  const token = 'ota-secret-token-123';
  writeFileSync(path.join(hubDataDir,'devices.json'),JSON.stringify({[deviceId]:token}));
  const publicKey=hubPublicKey(loadHubSigningKey(hubDataDir));
  hubProc = spawn(process.execPath, [path.resolve('src/hub.mjs')], {
   cwd: process.cwd(),
   env: {
    ...process.env,
    NODE_ENV: 'production',
    HUB_HOST: '127.0.0.1',
    HUB_PORT: String(port),
    HUB_DATA_DIR: hubDataDir,
    HUB_CODE_ROOT: masterDir,
    HUB_ADMIN_TOKEN: 'admin-secret-999'
   },
   stdio: 'ignore'
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForHealth(`${baseUrl}/api/update/manifest`, {Authorization:'Bearer '+token,'X-Device-Id':deviceId});

  // 1. 非法敏感路径必须 403
  const forbidden = await fetch(`${baseUrl}/api/update/file?path=${encodeURIComponent('deployment/role.json')}`, {
   headers: {Authorization: 'Bearer ' + token, 'X-Device-Id': deviceId}
  });
  assert.equal(forbidden.status, 403);

  // 2. 篡改文件字节时必须因 SHA-256 校验失败而中止，绝不破坏分机原有文件
  await assert.rejects(
   () => applyRemoteUpdate({
    root: clientDir,
    hubBaseUrl: baseUrl,
    token,
    deviceId,
    publicKey,
    fetcher: async (url, opts) => {
     const r = await fetch(url, opts);
     if (String(url).includes('/api/update/file')) {
      return new Response('CORRUPTED_BYTES', {status: 200});
     }
     return r;
    }
   }),
   /校验失败/
  );
  assert.equal(readFileSync(path.join(clientDir, 'server.mjs'), 'utf8'), '// old client server v1\n');

  // 3. 首次增量拉取：只应下载变更的 2 个文件（server.mjs 和 public/app.js），跳过 common.mjs 和 package.json
  const res1 = await applyRemoteUpdate({root: clientDir, hubBaseUrl: baseUrl, token, deviceId, publicKey});
  assert.equal(res1.ok, true);
  assert.equal(res1.updated, 2);
  assert.deepEqual([...res1.files].sort(), ['public/app.js', 'server.mjs']);
  assert.equal(readFileSync(path.join(clientDir, 'server.mjs'), 'utf8'), '// master server v2\n');
  assert.equal(readFileSync(path.join(clientDir, 'public', 'app.js'), 'utf8'), '// master app v2\n');

  // 4. 分机本地数据与角色锁必须毫发无损
  assert.equal(readFileSync(path.join(clientDir, 'data', 'leads.db'), 'utf8'), 'CLIENT_LOCAL_DB_BYTES');
  assert.deepEqual(JSON.parse(readFileSync(path.join(clientDir, 'deployment', 'role.json'), 'utf8')), {role: 'client'});

  // 5. 指纹应与主控完全一致，且再次拉取幂等返回 updated: 0
  const masterManifest = buildCodeManifest(masterDir);
  assert.equal(res1.bundleHash, masterManifest.bundleHash);
  const res2 = await applyRemoteUpdate({root: clientDir, hubBaseUrl: baseUrl, token, deviceId, publicKey});
  assert.equal(res2.ok, true);
  assert.equal(res2.updated, 0);
 } finally {
  if (hubProc) {
   try { hubProc.kill(); } catch {}
  }
  await new Promise(r => setTimeout(r, 200));
  try { rmSync(masterDir, {recursive: true, force: true}); } catch {}
  try { rmSync(hubDataDir, {recursive: true, force: true}); } catch {}
  try { rmSync(clientDir, {recursive: true, force: true}); } catch {}
 }
});
