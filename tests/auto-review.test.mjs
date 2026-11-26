import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installAutoReview} from '../src/auto-review.mjs';
import {installAutomation} from '../src/automation.mjs';
import {installExecutor} from '../src/executor.mjs';
function fixture(){const rows=new Map();return {all:k=>[...rows.values()].filter(r=>r.k===k).map(r=>structuredClone(r.x)),get:id=>structuredClone(rows.get(id)?.x),put:(k,x)=>{rows.set(x.id,{k,x:structuredClone(x)});return x;},now:()=> '2026-11-12T12:00:00Z'};}
test('AI 审核幂等，正文修改后重新审核，不通过自动取消并释放',async()=>{
 const d=fixture();let calls=0;d.put('execution',{id:'x',status:'待发送',content:'建议'});
 const a=installAutoReview({...d,review:async()=>({approved:++calls===1,reason:'审核结论'})});
 await a.tick();await a.tick();assert.equal(calls,1);assert.equal(d.get('x').aiReview.approved,true);
 d.put('execution',{...d.get('x'),content:'推给你'});await a.tick();assert.equal(d.get('x').status,'已取消');assert.equal(d.get('x').releasePending,true);
});
test('历史未知结果立刻核验，按15秒和30秒重查，不受回复巡检间隔或关闭影响',async()=>{
 const d=fixture();let clock=Date.parse(d.now()),calls=0;
 d.now=()=>new Date(clock).toISOString();
 d.put('config',{id:'automation-config',enabled:false,maxPerRun:3,intervalMinutes:10,lookbackDays:7});
 d.put('execution',{id:'x',status:'结果未知',createdAt:'2020-01-01',feedId:'note',nextMonitorAt:'2099-01-01T00:00:00Z'});
 const executor=installExecutor({...d,fetcher:async url=>{
  assert.ok(url.endsWith('/api/v1/feeds/detail'));calls++;
  return {ok:true,json:async()=>({success:true,data:{comments:[]}})};
 }});
 const a=installAutomation({...d,executor});
 await a.tick();await a.tick();assert.equal(calls,1);
 assert.equal(Date.parse(d.get('x').nextVerificationAt)-clock,15000);
 clock+=15000;await a.tick();await a.tick();assert.equal(calls,2);
 assert.equal(Date.parse(d.get('x').nextVerificationAt)-clock,30000);
 clock+=30000;await a.tick();await a.tick(true);
 assert.equal(calls,3);assert.equal(d.get('x').verificationOutcome,'未确认成功');
 assert.equal(d.get('x').status,'结果未知');assert.equal(d.get('x').nextVerificationAt,null);
 assert.equal(d.all('event').length,0);
});
