import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installCollector} from '../src/collector.mjs';
import {installSchedules} from '../src/schedules.mjs';
function store(){const rows=new Map();return {all:k=>[...rows.values()].filter(x=>x.k===k).map(x=>structuredClone(x.b)),get:id=>structuredClone(rows.get(id)?.b),put:(k,b)=>{rows.set(b.id,{k,b:structuredClone(b)});return b;},now:()=> '2026-11-12T01:00:00Z'};}
const done=async(s,id)=>{for(let i=0;i<100&&s.get(id).status==='运行中';i++)await new Promise(r=>setTimeout(r,5));assert.notEqual(s.get(id).status,'运行中');};
test('恢复复用搜索和第一页响应，保留请求预算，第二页失败可续采',async()=>{
 const s=store();let search=0,first=0,second=0,fail=true;
 const c=installCollector({...s,fetcher:async url=>{let data;if(url.pathname.endsWith('search_notes')){search++;data={items:[{id:'n',title:'标题',user:{user_id:'a'}}]};}else if(!url.searchParams.get('cursor')){first++;data={comments:[{id:'c1',content:'需求',user:{user_id:'u'}}],has_more:true,cursor:'next'};}else{second++;if(fail)throw Error('network');data={comments:[{id:'c2',content:'试听',user:{user_id:'v'}}]};}return {ok:true,json:async()=>({code:200,data})};}});
 await c.route('/api/tikhub/config',{apiKey:'test'});const {id}=await c.route('/api/collect',{keyword:'日语',commentPages:2,maxRequests:4});await done(s,id);assert.equal(s.get(id).status,'部分完成');fail=false;await c.route('/api/collect-resume',{id});await done(s,id);assert.equal(s.get(id).status,'已完成');assert.equal(search,1);assert.equal(first,1);assert.equal(second,2);assert.equal(s.get(id).requests,4);assert.equal(s.all('lead').length,3);assert.equal(s.get(id).added,3);assert.equal(s.get(id).notes,1);assert.equal(s.get(id).duplicates,0);
});
test('定时调度持久化、互斥、禁用、错过多轮只执行一次及参数验证',async()=>{
 const s=store();let count=0;const scheduler=installSchedules({...s,collector:{route:async()=>{count++;return {id:'c'};}}});
 const plan={keyword:'日语',pages:1,maxNotes:1,commentPages:1,maxRequests:2,maxAI:1,sort:'time_descending',timeFilter:'一周内',noteType:'不限',commentSort:'latest_v2'};
 assert.throws(()=>scheduler.save({plan,intervalMinutes:1}));const row=scheduler.save({plan,intervalMinutes:1440,enabled:true});
 s.put('collection',{id:'busy',status:'运行中'});await scheduler.tick();assert.equal(count,0);s.put('collection',{id:'busy',status:'已完成'});await Promise.all([scheduler.tick(),scheduler.tick()]);assert.equal(count,1);await scheduler.tick();assert.equal(count,1);assert.equal(s.get(row.id).nextRunAt,'2026-11-13T01:00:00.000Z');scheduler.save({...row,enabled:false});await scheduler.tick();assert.equal(count,1);
});

test('近期笔记跳过评论请求，复查周期过后重新读取',async()=>{
 const s=store();let clock=Date.parse('2026-11-12T01:00:00Z'),requests=0;const c=installCollector({...s,now:()=>new Date(clock).toISOString(),fetcher:async url=>{requests++;return {ok:true,json:async()=>({code:200,data:url.pathname.endsWith('search_notes')?{items:[{id:'n',title:'标题',user:{user_id:'a'}}]}:{comments:[]}})};}});await c.route('/api/tikhub/config',{apiKey:'test'});
 const run=async()=>{const {id}=await c.route('/api/collect',{keyword:'日语',incremental:true,refreshHours:6,maxRequests:2});await done(s,id);return s.get(id);};await run();assert.equal(requests,2);const skipped=await run();assert.equal(requests,3);assert.equal(skipped.cachedNotes,1);clock+=7*3600000;await run();assert.equal(requests,5);
});

test('增量检查点不跨评论页数和排序复用',async()=>{const s=store();let calls=0;const c=installCollector({...s,fetcher:async url=>{calls++;return {ok:true,json:async()=>({code:200,data:url.pathname.endsWith('search_notes')?{items:[{id:'n',user:{user_id:'author'}}]}:{comments:[]}})};}});await c.route('/api/tikhub/config',{apiKey:'test'});const run=async extra=>{const {id}=await c.route('/api/collect',{keyword:'日语',incremental:true,refreshHours:6,maxRequests:8,...extra});await done(s,id);};await run({commentPages:1});await run({commentPages:2});assert.equal(calls,4);await run({commentPages:2});assert.equal(calls,5);await run({commentPages:2,commentSort:'like_count'});assert.equal(calls,7);});

test('定时任务派发失败不会等待整个日周期，退避后恢复',async()=>{const s=store();let fail=true;const scheduler=installSchedules({...s,collector:{route:async()=>{if(fail)throw Error('配置暂不可用');return {id:'ok'};}}});s.put('collection-schedule',{id:'daily',enabled:true,nextRunAt:s.now(),intervalMinutes:1440,plan:{}});await scheduler.tick();assert.equal(s.get('daily').dispatchFailures,1);assert.equal(s.get('daily').nextRunAt,'2026-11-12T01:02:00.000Z');fail=false;s.put('collection-schedule',{...s.get('daily'),nextRunAt:s.now()});await scheduler.tick();assert.equal(s.get('daily').lastCollectionId,'ok');assert.equal(s.get('daily').dispatchFailures,0);});

test('补采重放缓存后请求新页，保留同一批次及总预算',async()=>{const s=store();let requests=0;const c=installCollector({...s,fetcher:async url=>{requests++;const page=url.searchParams.get('page');return {ok:true,json:async()=>({code:200,data:url.pathname.endsWith('search_notes')?{items:[{id:'n'+page,user:{user_id:'author'}}],search_id:'search',search_session_id:'session',has_more:true}:{comments:[]}})};}});await c.route('/api/tikhub/config',{apiKey:'test'});const {id}=await c.route('/api/collect',{keyword:'日语',pages:1,maxNotes:1,maxRequests:4});await done(s,id);await c.route('/api/collect-extend',{id});await done(s,id);assert.equal(s.get(id).pages,2);assert.equal(s.get(id).requests,4);assert.equal(requests,4);await assert.rejects(c.route('/api/collect-extend',{id}),/预算/);});
