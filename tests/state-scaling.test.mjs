import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync, StatementSync} from 'node:sqlite';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

test('P0-18 批量去重、AI 历史和状态读取复用全表查询，分页保持总数及顺序',async t=>{
 process.env.NODE_ENV='test';
 process.env.LEAD_ROLE='client';
 process.env.DATA_DIR=mkdtempSync(path.join(tmpdir(),'lead-state-scaling-'));
 const db=new DatabaseSync(path.join(process.env.DATA_DIR,'leads.db'));
 db.exec('CREATE TABLE records(id TEXT PRIMARY KEY,kind TEXT NOT NULL,body TEXT NOT NULL)');
 const record=db.prepare('INSERT INTO records VALUES(?,?,?)');
 const add=(kind,data)=>record.run(data.id,kind,JSON.stringify(data));
 const at=new Date().toISOString();
 for(let i=0;i<120;i++){
  const userId=i<2?'target-customer':`user-${i}`;
  add('lead',{id:`lead-${i}`,userId,sourceId:`source-${i}`,content:`body ${i}`,status:'待处理',createdAt:at});
  add('event',{id:`event-${i}`,leadId:`lead-${i}`,action:'评论成功',at});
 }
 add('config',{id:'settings',baseUrl:'https://model.example/v1',model:'fixture-model',apiKey:'fixture-key',business:'fixture'});
 db.close();

 const {server}=await import('../src/server.mjs');
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+server.address().port;
 const nativeFetch=globalThis.fetch, counts=new Map(), all=StatementSync.prototype.all;
 t.mock.method(StatementSync.prototype,'all',function(...params){
  if(this.sourceSQL==='SELECT body FROM records WHERE kind=?')counts.set(params[0],(counts.get(params[0])||0)+1);
  return all.apply(this,params);
 });
 let prompt;
 t.mock.method(globalThis,'fetch',async(_url,options)=>{
  prompt=JSON.parse(JSON.parse(options.body).messages[1].content);
  return Response.json({choices:[{message:{content:'fixture summary'}}]});
 });
 const call=async(endpoint,body)=>{
  const r=await nativeFetch(base+endpoint,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
  const data=await r.json();
  assert.equal(r.status,200,JSON.stringify(data));
  return data;
 };
 try{
  const candidate={userId:'batch-user',sourceId:'new-source',content:'new lead'};
  assert.equal((await call('/api/leads',[{...candidate,sourceId:'source-0'},candidate,{...candidate}])).added,1);
  assert.equal(counts.get('lead'),1);

  counts.clear();
  assert.equal((await call('/api/ai',{leadId:'lead-0',scene:'summary'})).content,'fixture summary');
  assert.deepEqual(prompt.history.map(event=>event.id),['event-0','event-1']);
  assert.equal(counts.get('lead'),1);
  assert.equal(counts.get('event'),1);

  counts.clear();
  const state=await call('/api/state');
  assert.equal(state.leads.length,121);
  assert.equal(state.events.length,120);
  for(const [kind,count] of counts)assert.equal(count,1,kind);

  counts.clear();
  const paged=[];
  let next='';
  do {
   const page=await call('/api/state/records?kind=lead&limit=50&after='+encodeURIComponent(next));
   assert.ok(page.items.length<=50);
   paged.push(...page.items.map(item=>item.id));
   next=page.next;
  }while(next);
  assert.deepEqual(paged,[...state.leads.map(lead=>lead.id)].sort());
  assert.equal(counts.size,0);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
