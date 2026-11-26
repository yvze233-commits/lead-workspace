import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installWorkflow} from '../src/workflow.mjs';
test('自动准备：预算、重复调用、停止触达、目标回复及审核前不发送',async()=>{
 const rows=new Map(),get=id=>structuredClone(rows.get(id)?.body),all=kind=>[...rows.values()].filter(x=>x.kind===kind).map(x=>structuredClone(x.body)),put=(kind,body)=>{rows.set(body.id,{kind,body:structuredClone(body)});return body;};
 let drafts=0,prepared=0;
 put('account',{id:'a',platformId:'real'});
 for(const id of ['l1','l2','blocked'])put('lead',{id,userId:id,feedId:'feed',xsecToken:'token',commentId:id,sourceType:'comment',content:'求推荐日语班',noteAuthorId:'author',analysis:{value:'可跟进',intent:'高',demandType:'寻找机构'}});
 const w=installWorkflow({all,get,put,now:()=> '2026-11-12T01:00:00Z',isBlocked:id=>id==='blocked',draft:async id=>{drafts++;put('lead',{...get(id),comment:'草稿'});return {content:'草稿'};},prepare:async b=>{prepared++;assert.equal(b.kind,'reply');return put('execution',{id:'e'+prepared,taskId:b.taskId,status:'待发送'});}});
 await w.tick();assert.equal(drafts,0);
 w.configure({enabled:true,accountId:'a',dailyDraftLimit:1});await w.tick();await w.tick();
 assert.equal(drafts,1);assert.equal(prepared,1);assert.equal(all('task').length,2);assert.equal(get('workflow:l1').status,'待审核');assert.equal(get('workflow:l2').status,'预算暂停');assert.equal(get('workflow:blocked'),undefined);
 assert.equal(get('workflow:l2').attempts,undefined);
 w.configure({enabled:true,accountId:'a',dailyDraftLimit:0});await w.tick();
 assert.equal(drafts,2);assert.equal(prepared,2);assert.equal(get('workflow:l2').attempts,1);
 await w.tick();assert.equal(prepared,2);
});
 test('草稿失败恢复复用原任务，重启后不重复准备',async()=>{
 const rows=new Map(),get=id=>rows.get(id)?.body,all=k=>[...rows.values()].filter(x=>x.kind===k).map(x=>x.body),put=(kind,body)=>{rows.set(body.id,{kind,body});return body;};
 put('account',{id:'a',platformId:'p'});put('lead',{id:'l',userId:'u',feedId:'f',xsecToken:'t',commentId:'comment',sourceType:'comment',content:'求推荐日语班',noteAuthorId:'author',analysis:{value:'可跟进',intent:'中',demandType:'寻找机构'}});
 let fail=true;const deps={all,get,put,now:()=>new Date().toISOString(),isBlocked:()=>false,draft:async()=>{if(fail)throw Error('timeout');return {content:'ok'};},prepare:async b=>put('execution',{id:'e',taskId:b.taskId})};
 const w=installWorkflow(deps);w.configure({enabled:true,accountId:'a',dailyDraftLimit:3});await w.tick();assert.equal(get('workflow:u').status,'等待重试');fail=false;w.retry('workflow:u');await w.tick();await installWorkflow(deps).tick();assert.equal(all('task').length,1);assert.equal(all('execution').length,1);
});
test('同账号单帖限额：默认/设为1时同一篇帖子只发1条，自动分散到其他帖子',async()=>{
 const rows=new Map(),get=id=>structuredClone(rows.get(id)?.body),all=k=>[...rows.values()].filter(x=>x.kind===k).map(x=>structuredClone(x.body)),put=(kind,body)=>{rows.set(body.id,{kind,body:structuredClone(body)});return body;};
 put('account',{id:'a',platformId:'p1'});
 put('lead',{id:'l1',userId:'u1',feedId:'feed-A',xsecToken:'t1',commentId:'c1',sourceType:'comment',content:'求推荐日语网课',noteAuthorId:'au',analysis:{value:'可跟进',intent:'高',demandType:'寻找机构'}});
 put('lead',{id:'l2',userId:'u2',feedId:'feed-A',xsecToken:'t1',commentId:'c2',sourceType:'comment',content:'同问日语一对一',noteAuthorId:'au',analysis:{value:'可跟进',intent:'高',demandType:'寻找机构'}});
 put('lead',{id:'l3',userId:'u3',feedId:'feed-B',xsecToken:'t2',commentId:'c3',sourceType:'comment',content:'零基础报班求避雷',noteAuthorId:'au',analysis:{value:'可跟进',intent:'中',demandType:'寻找机构'}});
 let n=0;
 const w=installWorkflow({all,get,put,now:()=>'2026-11-22T10:00:00Z',isBlocked:()=>false,draft:async()=>({content:'自然回复'}),prepare:async b=>{const t=get(b.taskId),l=get(t.leadId);return put('execution',{id:'e'+(++n),taskId:b.taskId,leadId:l.id,accountId:t.accountId,feedId:l.feedId,status:'已核验成功'});}});
 w.configure({enabled:true,accountId:'a',dailyDraftLimit:0,maxCommentsPerFeed:1});
 await w.tick();
 const feeds=all('execution').map(x=>x.feedId).sort();
 assert.deepEqual(feeds,['feed-A','feed-B'],'同一账号在 feed-A 下最多只应评 1 条，并自动去评 feed-B');
});
