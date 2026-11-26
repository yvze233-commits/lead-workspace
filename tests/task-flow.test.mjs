import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installCampaigns} from '../src/campaigns.mjs';
import {installAnalysisQueue} from '../src/analysis-queue.mjs';
import {installWorkflow} from '../src/workflow.mjs';
import {sourceTime} from '../src/source-time.mjs';
const fixture=()=>{const rows=new Map();return {get:id=>structuredClone(rows.get(id)?.b),all:k=>[...rows.values()].filter(x=>x.k===k).map(x=>structuredClone(x.b)),put:(k,b)=>{rows.set(b.id,{k,b:structuredClone(b)});return b;},now:()=> '2026-11-12T01:00:00Z'};};
const wait=()=>new Promise(r=>setImmediate(r));
const plan={keyword:'找日语机构',goal:'准备五条评论',pages:1,maxNotes:1,commentPages:1,maxRequests:2,maxAI:1,sort:'general',timeFilter:'一周内',noteType:'不限',commentSort:'latest_v2'};
test('任务额度包含待核验记录，暂停阻止发送，统计不把采集完成当发布完成',async()=>{
 const d=fixture(),c=installCampaigns({...d,collector:{route:async(_,p)=>d.put('collection',{id:'c',...p,status:'已完成'})}});
 await c.start({plan,targetCount:1});const l=d.put('lead',{id:'l',userId:'u',collectionId:'c',sourceType:'comment',content:'求推荐日语班',noteAuthorId:'author',commentId:'comment',feedId:'note',analysis:{value:'可跟进',intent:'高',demandType:'寻找机构'}});
 d.put('execution',{id:'old-post-comment',leadId:'l',kind:'comment',status:'已核验成功'});
 assert.equal(c.state().campaigns[0].verified,0);
 assert.equal(c.state().campaigns[0].historicalVerified,1);
 assert.equal(c.canPrepare(l),true);
 const x=d.put('execution',{id:'x',leadId:'l',kind:'reply',commentId:'comment',feedId:'note',status:'结果未知'});
 assert.equal(c.canPrepare(l),false);assert.equal(c.state().campaigns[0].status,'系统自动确认中');assert.equal(c.state().campaigns[0].verified,0);
 assert.throws(()=>c.assertSend({id:'another',leadId:'l'}));
 d.put('execution',{...x,status:'已取消'});assert.equal(c.canPrepare(l),true);
 await c.toggle({id:'c',paused:true});assert.equal(c.canPrepare(l),false);assert.throws(()=>c.assertSend(x));
 await c.toggle({id:'c',paused:false});d.put('execution',{...x,status:'已核验成功'});assert.equal(c.state().campaigns[0].status,'目标已完成');
});
test('自动积压处理受每日预算约束，次日恢复，重新分析保留原结果直到成功',async()=>{
 const d=fixture();let date='2026-11-12T01:00:00Z',calls=0;const q=installAnalysisQueue({...d,now:()=>date,autoBacklog:true,configured:()=>true,analyze:async id=>{calls++;d.put('lead',{...d.get(id),analysis:{intent:'中',value:'潜在'}});}});
 q.configure({concurrency:1,dailyLimit:1});d.put('lead',{id:'a',userId:'u'});d.put('lead',{id:'b',userId:'v'});
 await q.tick();await wait();assert.equal(calls,1);assert.equal(q.configuration().backlog,1);
 date='2026-11-13T01:00:00Z';await q.tick();await wait();assert.equal(calls,2);
 date='2026-11-14T01:00:00Z';assert.equal(q.resume({userIds:['u'],force:true}).queued,1);assert.equal(q.state().find(j=>j.leadId==='a').status,'排队中');await wait();assert.equal(calls,3);
});
test('取消、发送前失败和未知结果各自恢复正确状态，不自动重复创建',async()=>{
 const d=fixture();d.put('account',{id:'a',platformId:'p'});d.put('lead',{id:'l',userId:'u',feedId:'f',xsecToken:'t',commentId:'comment',sourceType:'comment',content:'求推荐日语班',noteAuthorId:'author',analysis:{value:'可跟进',intent:'高',demandType:'寻找机构'}});let prepared=0;
 const w=installWorkflow({...d,isBlocked:()=>false,draft:async()=>({content:'评论'}),prepare:async b=>d.put('execution',{id:'x'+(++prepared),taskId:b.taskId,status:'待发送'})});
 w.configure({enabled:true,accountId:'a',dailyDraftLimit:10});await w.tick();assert.equal(prepared,1);
 d.put('execution',{...d.get('x1'),status:'已取消'});await w.tick();assert.equal(prepared,1);assert.equal(w.state().workflow.jobs[0].status,'已取消');
 w.retry('workflow:u');await w.tick();assert.equal(prepared,2);
 d.put('execution',{...d.get('x2'),status:'结果未知'});await w.tick();assert.equal(w.state().workflow.jobs[0].status,'等待核验');assert.throws(()=>w.retry('workflow:u'));assert.equal(prepared,2);
});
test('原文时间解析与采集时间分离，缺失日期保持未知',()=>{
 assert.equal(sourceTime({create_time:1700000000}),'2023-11-14T22:13:20.000Z');assert.equal(sourceTime({}),null);assert.equal(sourceTime({create_time:'unknown'}),null);
});

test('候选耗尽自动补采，预算、暂停和并发限制有效',async()=>{const d=fixture();let calls=0;const c=installCampaigns({...d,collector:{route:async()=>{calls++;}}});d.put('config',{id:'workflow-config',enabled:true});d.put('collection',{id:'c',status:'已完成',pages:1,requests:2,maxRequests:10});d.put('campaign',{id:'campaign:c',collectionId:'c',autoTopUp:true,targetCount:3});await Promise.all([c.tick(),c.tick()]);assert.equal(calls,1);d.put('collection',{...d.get('c'),requests:10});await c.tick();assert.equal(calls,1);d.put('collection',{...d.get('c'),requests:2});d.put('campaign',{...d.get('campaign:c'),paused:true});await c.tick();assert.equal(calls,1);});
test('补采不会被失败分析或已停止客户永久阻塞',async()=>{const d=fixture();let calls=0;const c=installCampaigns({...d,isBlocked:id=>id==='blocked',collector:{route:async()=>{calls++;}}});d.put('config',{id:'workflow-config',enabled:true});d.put('collection',{id:'c',status:'已完成',pages:1,requests:2,maxRequests:10});d.put('campaign',{id:'campaign:c',collectionId:'c',autoTopUp:true,targetCount:3});for(const [id,userId] of [['failed','failed'],['blocked','blocked']]){d.put('lead',{id,userId,collectionId:'c',sourceType:'comment',content:'求推荐日语班',analysis:id==='failed'?null:{value:'可跟进',intent:'高',demandType:'寻找机构'}});}d.put('analysis-job',{id:'analysis:failed',leadId:'failed',status:'失败'});await c.tick();assert.equal(calls,1);});
test('口语询价通过意向门槛，普通感叹不会绕过AI判断',async()=>{const {hasCourseIntent,isLowValueComment,leadPriorityScore}=await import('../src/contact-policy.mjs');assert.equal(hasCourseIntent({content:'好多钱哦',analysis:{value:'可跟进',intent:'高',demandType:'费用试听'}}),true);assert.equal(hasCourseIntent({content:'好多钱哦',analysis:{value:'无效',intent:'无',demandType:'非目标'}}),false);
 assert.equal(hasCourseIntent({content:'姐妹跟的哪个老师呀，想找人带',analysis:{value:'可跟进',intent:'高',demandType:'寻找机构',identity:'潜在学员'}}),true);
 assert.equal(hasCourseIntent({content:'有没有靠谱的一对一私教',analysis:{value:'可跟进',intent:'高',demandType:'寻找机构',identity:'潜在学员'}}),true);
 assert.equal(hasCourseIntent({content:'求推荐日语老师',analysis:{value:'可跟进',intent:'高',demandType:'寻找机构',identity:'老师机构'}}),false);
 assert.equal(hasCourseIntent({content:'我已经报了早道，还不错',analysis:{value:'可跟进',intent:'高',demandType:'寻找机构',identity:'潜在学员'}}),false);
 assert.equal(isLowValueComment('[泣不成声R][飞吻R]'),true);
 assert.equal(isLowValueComment('蹲一个'),true);
 assert.equal(isLowValueComment('求一份电子版资料谢谢'),true);
 assert.equal(isLowValueComment('出二手日语网课剩余课时'),true);
 assert.equal(isLowValueComment('姐妹跟的哪个老师呀'),false);
 const now='2026-11-18T06:00:00Z';
 const freshHigh={content:'求推荐日语老师',sourcePublishedAt:'2026-11-18T04:00:00Z',analysis:{value:'可跟进',intent:'高',demandType:'寻找机构',identity:'潜在学员'}};
 const staleMedium={content:'多少钱',sourcePublishedAt:'2026-09-01T04:00:00Z',analysis:{value:'可跟进',intent:'中',demandType:'费用试听',identity:'潜在学员'}};
 assert.ok(leadPriorityScore(freshHigh,now)>leadPriorityScore(staleMedium,now));
});
