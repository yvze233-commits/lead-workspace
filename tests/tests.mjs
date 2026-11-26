import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
process.env.NODE_ENV='test';process.env.DATA_DIR=mkdtempSync(path.join(tmpdir(),'leads-test-'));
const {server}=await import('../src/server.mjs');await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base=`http://127.0.0.1:${server.address().port}`;
async function call(p,b){const r=await fetch(base+'/api/'+p,b===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});return {status:r.status,data:await r.json()}}
test('持久化业务闭环：去重、任务防重、事件幂等、停止触达、密钥隐藏',async()=>{try{
 assert.equal((await fetch(base)).status,200);
 const lead={userId:'u1',sourceId:'c1',content:'多少钱，怎么报名？'};
 assert.equal((await call('leads',lead)).data.added,1);assert.equal((await call('leads',lead)).data.added,0);
 const a=(await call('accounts',{operator:'运营A',platformId:'account1'})).data;
 const l=(await call('state')).data.leads[0];
 const t=(await call('tasks',{leadId:l.id,accountId:a.id})).data;
 assert.equal((await call('tasks',{leadId:l.id,accountId:a.id})).status,400);
 const e={eventId:'event1',taskId:t.id,action:'评论成功'};
 assert.equal((await call('event',e)).status,200);assert.equal((await call('event',e)).data.duplicate,true);
 assert.equal((await call('state')).data.events.length,1);
 await call('event',{eventId:'event2',taskId:t.id,action:'已拒绝'});
 assert.equal((await call('event',{eventId:'event3',taskId:t.id,action:'私信成功'})).status,400);
 assert.equal((await call('tasks',{leadId:l.id,accountId:a.id})).status,400);
 await call('leads',{userId:'u1',sourceId:'new-after-refusal',content:'新采集信号'});const newer=(await call('state')).data.leads.find(x=>x.sourceId==='new-after-refusal');assert.equal((await call('tasks',{leadId:newer.id,accountId:a.id})).status,400);
 await call('settings',{baseUrl:'https://example.com/v1',model:'test',apiKey:'secret',business:'test'});
 const s=(await call('state')).data.settings;assert.equal(s.hasKey,true);assert.equal(s.apiKey,undefined);
 const cross=await fetch(base+'/api/leads',{method:'POST',headers:{Origin:'https://evil.example','Content-Type':'application/json'},body:JSON.stringify(lead)});assert.equal(cross.status,400);
}finally{await new Promise(r=>server.close(r));}});
