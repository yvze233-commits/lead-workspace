import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {installSchedules} from '../src/schedules.mjs';
import {installWorkflow} from '../src/workflow.mjs';
import {reportingData} from '../src/reporting.mjs';

function memoryStore(){
 const rows=new Map();
 return {
  all:kind=>[...rows.values()].filter(row=>row.kind===kind).map(row=>structuredClone(row.body)),
  get:id=>structuredClone(rows.get(id)?.body||null),
  put:(kind,body)=>{rows.set(body.id,{kind,body:structuredClone(body)});return body;},
  now:()=> '2026-12-31T02:00:00.000Z'
 };
}

const validPlan={
 keyword:'日语一对一',goal:'寻找有明确选课意向的留言者',exclude:'同行和纯免费资料党',rationale:'按选课意向采集',
 sort:'general',timeFilter:'一周内',noteType:'不限',commentSort:'latest_v2',pages:1,maxNotes:5,commentPages:1,maxRequests:10,maxAI:10
};

test('定时计划和发布策略的局部更新保留已有开关与核心配置',()=>{
 const d=memoryStore();
 const schedules=installSchedules({...d,collector:{platformFor:provider=>provider==='douyin'?'douyin':'xhs'}});
 const saved=schedules.save({plan:{...validPlan,provider:'douyin'},intervalMinutes:60,enabled:true});
 const edited=schedules.save({id:saved.id,plan:{...validPlan,provider:'douyin'},intervalMinutes:120});
 assert.equal(edited.enabled,true);

 d.put('account',{id:'account-1',platformId:'xhs:1',platform:'xiaohongshu',enabled:true});
 const workflow=installWorkflow({
  ...d,isBlocked:()=>false,draft:async()=>({content:'回复'}),prepare:async()=>null,publish:async()=>null,
  canPrepare:()=>true,eligible:()=>true,selectCampaign:()=>undefined
 });
 workflow.configure({enabled:true,accountId:'account-1',dailyDraftLimit:17,minIntervalSeconds:10,maxIntervalSeconds:20});
 const partial=workflow.configure({minIntervalSeconds:15});
 assert.equal(partial.enabled,true);
 assert.equal(partial.accountId,'account-1');
 assert.equal(partial.dailyDraftLimit,17);
 assert.equal(partial.minIntervalSeconds,15);
 assert.equal(partial.maxIntervalSeconds,20);
});

test('重复命中多个采集批次时总部统计为每个批次保留分析数',()=>{
 const d=memoryStore();
 d.put('lead',{id:'lead-1',userId:'user-1',sourceId:'source-1',content:'求推荐',analysis:{value:'可跟进'},collectionId:'collection-old',collectionIds:['collection-old','collection-new']});
 d.put('collection',{id:'collection-old',keyword:'旧批次'});
 d.put('collection',{id:'collection-new',keyword:'新批次'});
 const data=reportingData(d);
 const old=data.collections.find(row=>row.id==='collection-old');
 const fresh=data.collections.find(row=>row.id==='collection-new');
 assert.equal(old.analyzed,1);
 assert.equal(old.valuable,1);
 assert.equal(fresh.analyzed,1);
 assert.equal(fresh.valuable,1);
});

test('账号接口拒绝重复平台ID并在删除默认账号后清理发布策略',async()=>{
 process.env.NODE_ENV='test';
 process.env.DATA_DIR=mkdtempSync(path.join(tmpdir(),'lead-api-regression-'));
 const {server}=await import('../src/server.mjs');
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+server.address().port;
 const post=async(endpoint,body)=>{
  const response=await fetch(base+endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  return {status:response.status,data:await response.json()};
 };
 try{
  const created=await post('/api/accounts',{operator:' 运营 ',platformId:' xhs:duplicate '});
  assert.equal(created.status,200);
  assert.equal(created.data.platformId,'xhs:duplicate');
  const duplicate=await post('/api/accounts/save',{platform:'xiaohongshu',platformId:'xhs:duplicate'});
  assert.equal(duplicate.status,400);
  assert.match(duplicate.data.error,/已登记/);
  const configured=await post('/api/workflow/config',{enabled:true,accountId:created.data.id,dailyDraftLimit:10});
  assert.equal(configured.status,200);
  assert.equal((await post('/api/accounts/delete',{id:created.data.id})).status,200);
  const state=await (await fetch(base+'/api/state')).json();
  assert.equal(state.accounts.length,0);
  assert.equal(state.workflow.accountId,'');
  assert.equal(state.workflow.enabled,false);
  const malformedLead=await post('/api/leads',{userId:'u',sourceId:'s',content:123});
  assert.equal(malformedLead.status,400);
 }finally{
  await new Promise(resolve=>server.close(resolve));
 }
});
