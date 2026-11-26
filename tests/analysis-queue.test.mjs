import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installAnalysisQueue} from '../src/analysis-queue.mjs';
const tick=()=>new Promise(r=>setImmediate(r));
test('分析队列：防重、失败可续跑、额度暂停、重启暂停及配置缺失',async()=>{
 const records=new Map(),all=k=>[...records.values()].filter(r=>r.kind===k).map(r=>structuredClone(r.body)),get=id=>structuredClone(records.get(id)?.body),put=(kind,body)=>{records.set(body.id,{kind,body:structuredClone(body)});return body;};
 let fail=true,calls=0,configured=true;
 const deps={all,get,put,now:()=>new Date().toISOString(),configured:()=>configured,analyze:async id=>{calls++;if(fail)throw Error('模型失败');put('lead',{...get(id),analysis:{intent:'低'}});}};
 put('lead',{id:'a'});put('lead',{id:'b'});
 const q=installAnalysisQueue(deps);q.enqueue('a');assert.equal(q.enqueue('a'),false);q.enqueue('b',{paused:true});await tick();
 assert.equal(get('analysis:a').status,'失败');assert.equal(get('analysis:b').status,'额度暂停');assert.equal(calls,1);
 fail=false;assert.equal(q.resume({limit:1}).queued,1);await tick();assert.equal(get('analysis:a').status,'已完成');assert.equal(calls,2);
 configured=false;assert.throws(()=>q.resume());q.enqueue('b');await tick();assert.equal(get('analysis:b').status,'配置暂停');
 put('analysis-job',{id:'analysis:b',leadId:'b',status:'分析中'});installAnalysisQueue(deps);assert.equal(get('analysis:b').status,'排队中');
});

test('重复命中批次也能恢复原文分析',async()=>{const records=new Map(),all=k=>[...records.values()].filter(r=>r.kind===k).map(r=>structuredClone(r.body)),get=id=>structuredClone(records.get(id)?.body),put=(kind,body)=>{records.set(body.id,{kind,body:structuredClone(body)});return body;};put('lead',{id:'a',collectionId:'old',collectionIds:['new']});const q=installAnalysisQueue({all,get,put,now:()=>new Date().toISOString(),configured:()=>true,analyze:async id=>put('lead',{...get(id),analysis:{value:'可跟进'}})});assert.equal(q.resume({collectionId:'new'}).queued,1);await tick();assert.equal(get('analysis:a').status,'已完成');});

test('不限每日预算时自动恢复首批额度暂停数据',async()=>{const rows=new Map(),all=k=>[...rows.values()].filter(r=>r.kind===k).map(r=>structuredClone(r.body)),get=id=>structuredClone(rows.get(id)?.body),put=(kind,body)=>{rows.set(body.id,{kind,body:structuredClone(body)});return body;};put('lead',{id:'a'});const q=installAnalysisQueue({all,get,put,now:()=>new Date().toISOString(),configured:()=>true,autoBacklog:true,analyze:async id=>put('lead',{...get(id),analysis:{value:'无效',demandType:'非目标'}})});q.configure({concurrency:2,dailyLimit:0});q.enqueue('a',{paused:true});await q.tick();assert.equal(get('analysis:a').status,'已完成');assert.equal(q.configuration().remainingToday,null);});
