import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installWorkflow} from '../src/workflow.mjs';
import {installCampaigns} from '../src/campaigns.mjs';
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
test('批量重试保留原失败原因并跳过停用账号/找不到目标评论的死循环任务',()=>{
 const rows=new Map(),get=id=>structuredClone(rows.get(id)?.body),all=k=>[...rows.values()].filter(x=>x.kind===k).map(x=>structuredClone(x.body)),put=(kind,body)=>{rows.set(body.id,{kind,body:structuredClone(body)});return body;};
 put('lead',{id:'l1',userId:'u1',content:'求推荐'});
 put('lead',{id:'l2',userId:'u2',content:'求推荐'});
 put('lead',{id:'l3',userId:'u3',content:'求推荐'});
 put('workflow-job',{id:'workflow:u1',leadId:'l1',userId:'u1',taskId:'t1',status:'发送前失败',error:'临时网络抖动'});
 put('workflow-job',{id:'workflow:u2',leadId:'l2',userId:'u2',taskId:'t2',status:'发送前失败',error:'账号「2号」已停用，已取消该条待发评论'});
 put('workflow-job',{id:'workflow:u3',leadId:'l3',userId:'u3',taskId:'t3',status:'发送前失败',error:'无法找到目标评论或回复按钮（commentId: 123）'});
 put('execution',{id:'e1',taskId:'t1',leadId:'l1',status:'发送前失败',error:'临时网络抖动'});
 put('execution',{id:'e2',taskId:'t2',leadId:'l2',status:'发送前失败',error:'账号「2号」已停用，已取消该条待发评论'});
 put('execution',{id:'e3',taskId:'t3',leadId:'l3',status:'发送前失败',error:'无法找到目标评论或回复按钮（commentId: 123）'});
 const w=installWorkflow({all,get,put,now:()=>'2026-11-26T08:00:00Z',isBlocked:()=>false,draft:async()=>({content:'ok'}),prepare:async()=>({})});
 const res=w.retryFailed();
 assert.equal(res.retried,1);
 assert.equal(res.skipped,4);
 assert.equal(get('workflow:u1').status,'排队中');
 assert.equal(get('e1').error,'临时网络抖动','重试后应保留历史失败原因，不得擦空');
 assert.ok(get('e1').retriedAt);
 assert.equal(get('workflow:u2').status,'发送前失败','已停用账号不应被批量重试');
 assert.equal(get('workflow:u3').status,'发送前失败','找不到目标评论不应死循环批量重试');
});

test('pending 未扫码占位账号不得抢占自动路由，且 reconcile 同步待发送预检报错',async()=>{
 const rows=new Map(),get=id=>structuredClone(rows.get(id)?.body),all=k=>[...rows.values()].filter(x=>x.kind===k).map(x=>structuredClone(x.body)),put=(kind,body)=>{rows.set(body.id,{kind,body:structuredClone(body)});return body;};
 put('account',{id:'acc-real',platform:'douyin',platformId:'2986720447695383',enabled:true});
 put('account',{id:'acc-pending',platform:'douyin',platformId:'dy:pending-834ec218',enabled:true});
 put('lead',{id:'l1',platform:'douyin',userId:'u1',feedId:'v1',commentId:'c1',sourceType:'comment',content:'求推荐日语网课',noteAuthorId:'au',analysis:{value:'可跟进',intent:'高',demandType:'寻找机构'}});
 const w=installWorkflow({all,get,put,now:()=>'2026-11-26T08:40:00Z',isBlocked:()=>false,draft:async()=>({content:'自然回复'}),prepare:async b=>{const t=get(b.taskId);return put('execution',{id:'e1',taskId:b.taskId,leadId:t.leadId,accountId:t.accountId,feedId:'v1',autoPublish:true,status:'待发送',error:'抖音未登录，请扫码'});}});
 w.configure({enabled:true,accountId:'acc-real',dailyDraftLimit:0});
 await w.tick();
 w.state();
 const tasks=all('task');
 assert.equal(tasks.length,1);
 assert.equal(tasks[0].accountId,'acc-real','不得把任务分配给 dy:pending-* 未扫码占位账号');
 assert.equal(get('workflow:u1').status,'等待自动发布');
 assert.equal(get('workflow:u1').error,'抖音未登录，请扫码','待发送阶段的预检报错应同步到 workflow-job');
});

test('campaigns.tick 允许本机抖音/小红书采集在 requests 满额或 pages>=3 时继续自动补采（上限 6 页）',async()=>{
 const rows=new Map(),get=id=>structuredClone(rows.get(id)?.body),all=k=>[...rows.values()].filter(x=>x.kind===k).map(x=>structuredClone(x.body)),put=(kind,body)=>{rows.set(body.id,{kind,body:structuredClone(body)});return body;};
 put('config',{id:'workflow-config',enabled:true,accountId:'acc-dy'});
 put('account',{id:'acc-dy',platform:'douyin',platformId:'2986720447695383',enabled:true});
 put('collection',{id:'col-1',provider:'douyin',keyword:'日语网课',status:'已完成',pages:3,requests:20,maxRequests:20});
 put('campaign',{id:'campaign:col-1',collectionId:'col-1',targetCount:5,paused:false,autoTopUp:true,createdAt:'2026-11-26T08:00:00Z'});
 let extended=0;
 const campaigns=installCampaigns({all,get,put,now:()=>'2026-11-26T08:40:00Z',collector:{async route(url){if(url==='/api/collect-extend')extended++;return {ok:true};}}});
 await campaigns.tick();
 assert.equal(extended,1,'本机免费通道在 pages=3 且 requests=maxRequests 时仍应自动触发补采');
});
