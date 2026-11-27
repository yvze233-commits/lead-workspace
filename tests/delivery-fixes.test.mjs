import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,existsSync,readdirSync,mkdirSync,readFileSync,rmSync} from 'node:fs';import {createHash} from 'node:crypto';import {tmpdir} from 'node:os';import path from 'node:path';
import {installReporting,reportingData} from '../src/reporting.mjs';import {verifyRuntime,connectionToken} from '../src/runtime-check.mjs';import {saveAdminConfig} from '../src/admin-config.mjs';import {maintainWorkspace} from '../src/maintenance.mjs';
import {installAutoReview} from '../src/auto-review.mjs';
const fixture=()=>{const rows=new Map();return {get:id=>rows.get(id)?.x,all:k=>[...rows.values()].filter(r=>r.k===k).map(r=>r.x),put:(k,x)=>{rows.set(x.id,{k,x});return x;},now:()=>new Date().toISOString()};};
test('AI审核达到每日上限不再调用，次日自动恢复',async()=>{const d=fixture();let clock='2026-11-13T03:00:00Z',calls=0;d.now=()=>clock;for(let i=0;i<100;i++)d.put('audit-attempt',{id:'a'+i,at:clock});d.put('execution',{id:'x',content:'合理建议',status:'待发送'});const review=installAutoReview({...d,review:async()=>{calls++;return {approved:true,reason:'符合要求'};}});await review.tick();assert.equal(calls,0);assert.match(d.get('x').aiReviewError,/100/);clock='2026-11-14T01:00:00Z';await review.tick();assert.equal(calls,1);assert.equal(d.get('x').aiReview.approved,true);});
test('缺少 applied/revision 的旧回执不再被当作可靠成功',async()=>{const d=fixture();const r=installReporting({...d,fetcher:async(_,o)=>({ok:true,json:async()=>({acceptedId:JSON.parse(o.body).id})})});r.configure({enabled:true,url:'http://127.0.0.1:8780/api/ingest',token:'fixture'});assert.equal((await r.flush()).ok,false);assert.equal(r.state().reporting.status,'待重试');});
test('恢复版本冲突保留待传，停止重试且不覆盖总部',async()=>{const d=fixture();let calls=0;const r=installReporting({...d,fetcher:async()=>{calls++;return {status:409,json:async()=>({code:'revision_regression',revision:10})};}});r.configure({enabled:true,url:'http://127.0.0.1:8780/api/ingest',token:'fixture'});await r.flush();assert.equal(r.state().reporting.status,'恢复校验暂停');d.put('lead',{id:'new'});await r.flush({force:true});assert.equal(calls,1);assert.ok(d.get('reporting-outbox'));});
test('所有上报嵌套URL与文本链接清除笔记Token',()=>{const d=fixture();const url='https://www.xiaohongshu.com/explore/id?xsec_token=PRIVATE&keep=yes';d.put('lead',{id:'l',url,content:'原文 '+url});d.put('event',{id:'e',leadId:'l',note:url});d.put('execution',{id:'x',leadId:'l'});const text=JSON.stringify(reportingData(d));assert.ok(!text.includes('PRIVATE'));assert.ok(text.includes('keep=yes'));});
test('完整包缺清单项时阻止启动，损坏本机凭据先备份再重建',()=>{const root=mkdtempSync(path.join(tmpdir(),'runtime-fix-'));assert.equal(verifyRuntime(root),false);writeFileSync(path.join(root,'runtime-manifest.json'),'[]');assert.throws(()=>verifyRuntime(root),/清单为空/);const c=path.join(root,'connection.json');writeFileSync(c,'{bad');const token=connectionToken(c);assert.match(token,/^[a-f0-9]{64}$/);assert.ok(readdirSync(root).some(n=>n.startsWith('connection.json.invalid-')));writeFileSync(c,JSON.stringify({token}));assert.equal(connectionToken(c),token);});
test('单文件便携运行时兼容旧清单，旧 MCP 文件有列入清单时也校验', () => {
 const root = mkdtempSync(path.join(tmpdir(), 'runtime-portable-'));
 const manifest = path.join(root, 'runtime-manifest.json');
 const add = (name, bytes) => {
  const file = path.join(root, name);
  mkdirSync(path.dirname(file), {recursive: true});
  writeFileSync(file, bytes);
  return {path: name.replaceAll('/', '\\'), bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')};
 };
 try {
  const node = add('runtime/node/node.exe', 'fixture node');
  for (const rows of [[node], node]) {
   writeFileSync(manifest, '\uFEFF' + JSON.stringify(rows));
   assert.equal(verifyRuntime(root), true);
  }
  const mcp = add('runtime/executor/xiaohongshu-mcp.exe', 'fixture mcp');
  writeFileSync(manifest, JSON.stringify([node, mcp]));
  assert.equal(verifyRuntime(root), true);
  writeFileSync(path.join(root, 'runtime/executor/xiaohongshu-mcp.exe'), 'fixture bad');
  assert.throws(() => verifyRuntime(root), /文件校验失败/);
 } finally {
  rmSync(root, {recursive: true, force: true});
 }
});
test('管理员配置先完整验证再事务保存，既有数据无需清空',()=>{const d=fixture();const options={...d,settings:{id:'settings',baseUrl:'https://example.com/v1',model:'m',apiKey:'old'},tikhub:{apiKey:'old-tk'},transaction:fn=>fn(),busy:false};assert.throws(()=>saveAdminConfig({...options,body:{ai:{apiKey:'new'},tikhub:{apiKey:''}}}));assert.equal(d.get('settings'),undefined);saveAdminConfig({...options,body:{ai:{apiKey:'new'}}});assert.equal(d.get('settings').model,'m');assert.equal(d.get('settings').apiKey,'new');assert.equal(d.all('admin-config-backup').length,1);});
test('保留最近14份日备份，不删除人工升级备份；日志轮转',()=>{const root=mkdtempSync(path.join(tmpdir(),'maintenance-')),b=path.join(root,'data/backups');mkdirSync(b,{recursive:true});for(let i=1;i<=16;i++)writeFileSync(path.join(b,'leads-2026-11-'+String(i).padStart(2,'0')+'.db'),'fixture');writeFileSync(path.join(b,'before-upgrade.db'),'keep');const log=path.join(root,'data/supervisor.log');writeFileSync(log,Buffer.alloc(6*1024*1024));maintainWorkspace(root);assert.equal(readdirSync(b).length,15);assert.ok(existsSync(path.join(b,'before-upgrade.db')));assert.ok(existsSync(log+'.1'));});
