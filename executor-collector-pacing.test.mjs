import test from 'node:test';
import assert from 'node:assert/strict';
import {installCollector} from './collector.mjs';
import {installWorkflow} from './workflow.mjs';

function store(){
 const rows=new Map();
 return {
  all:kind=>[...rows.values()].filter(r=>r.kind===kind).map(r=>structuredClone(r.body)),
  get:id=>rows.has(id)?structuredClone(rows.get(id).body):null,
  put:(kind,body)=>{rows.set(body.id,{kind,body:structuredClone(body)});return structuredClone(body);}
 };
}

test('无 TikHub 密钥时支持通过本机执行器自动采集评论并过滤作者留言',async()=>{
 const db=store();
 const sleeps=[];
 const executorSource={
  async searchFeeds({keyword}){
   assert.equal(keyword,'日语报班避雷');
   return {
    items:[{
     id:'feed-1',model_type:'note',xsec_token:'tok-1',
     note_card:{note_id:'feed-1',display_title:'日语网课怎么选',user:{user_id:'author-1',nickname:'发帖人'}}
    },{
     id:'feed-2',model_type:'note',xsec_token:'tok-2',
     note_card:{note_id:'feed-2',display_title:'一对一推荐',user:{user_id:'author-2',nickname:'发帖人2'}}
    }],
    has_more:false
   };
  },
  async feedDetail({feedId}){
   if(feedId==='feed-1')return {
    note:{id:'feed-1',title:'日语网课怎么选',user_info:{user_id:'author-1',nickname:'发帖人'}},
    comments:[
     {id:'c-self',content:'欢迎咨询',user_info:{user_id:'author-1',nickname:'发帖人'},sub_comments:[]},
     {id:'c-buyer',content:'零基础想报日语网课，请问哪家靠谱怎么收费？',user_info:{user_id:'buyer-1',nickname:'小鹿'},sub_comments:[]}
    ],
    has_more:false
   };
   return {
    note:{id:'feed-2',title:'一对一推荐',user_info:{user_id:'author-2',nickname:'发帖人2'}},
    comments:[
     {id:'c-buyer-2',content:'求推荐一对一日语老师，想试听看看',user_info:{user_id:'buyer-2',nickname:'阿明'},sub_comments:[]}
    ],
    has_more:false
   };
  }
 };
 const collector=installCollector({
  ...db,now:()=>'2026-11-19T03:00:00.000Z',
  executorSource,
  sleep:async ms=>{sleeps.push(ms);}
 });
 await collector.route('/api/collector/config',{provider:'executor',minDelaySec:2,maxDelaySec:4});
 const started=await collector.route('/api/collect',{keyword:'日语报班避雷',commentersOnly:true,pages:1,maxNotes:5,commentPages:1,maxRequests:10});
 await new Promise(r=>setTimeout(r,30));
 const job=db.get(started.id);
 assert.equal(job.provider,'executor');
 assert.equal(job.status,'已完成');
 const leads=db.all('lead');
 assert.equal(leads.length,2);
 assert.ok(leads.every(l=>l.userId!=='author-1'&&l.userId!=='author-2'));
 assert.equal(sleeps.length,1);
 assert.ok(sleeps[0]>=2000&&sleeps[0]<=4000);
});

test('拟人发布节奏：单轮只发一条并在冷却与静默时段自动等待',async()=>{
 const db=store();
 let currentTime='2026-11-19T15:00:00.000Z'; // 北京时间 23:00（静默时段）
 db.put('account',{id:'acc-1',name:'测试号',platformId:'plat-1',status:'已验证登录'});
 db.put('lead',{id:'lead-1',userId:'u-1',noteAuthorId:'author-1',name:'客户1',sourceType:'comment',feedId:'f-1',xsecToken:'t-1',commentId:'c-1',content:'想报日语班求推荐',analysis:{demandType:'寻找机构',intent:'高',value:'可跟进',evidence:'想报日语班求推荐',reason:'明确找课'}});
 db.put('lead',{id:'lead-2',userId:'u-2',noteAuthorId:'author-2',name:'客户2',sourceType:'comment',feedId:'f-2',xsecToken:'t-2',commentId:'c-2',content:'日语网课多少钱求指路',analysis:{demandType:'费用试听',intent:'高',value:'可跟进',evidence:'日语网课多少钱求指路',reason:'明确询价'}});
 db.put('task',{id:'task-1',leadId:'lead-1',userId:'u-1',accountId:'acc-1',status:'待处理',source:'自动分配'});
 db.put('task',{id:'task-2',leadId:'lead-2',userId:'u-2',accountId:'acc-1',status:'待处理',source:'自动分配'});
 db.put('execution',{id:'ex-1',taskId:'task-1',leadId:'lead-1',accountId:'acc-1',status:'待发送',autoPublish:true,content:'回复1'});
 db.put('execution',{id:'ex-2',taskId:'task-2',leadId:'lead-2',accountId:'acc-1',status:'待发送',autoPublish:true,content:'回复2'});
 const published=[];
 const workflow=installWorkflow({
  ...db,
  now:()=>currentTime,
  isBlocked:()=>false,
  draft:async()=>({content:'草稿'}),
  prepare:async b=>b,
  publish:async id=>{
   published.push(id);
   db.put('execution',{...db.get(id),status:'已核验成功'});
   return db.get(id);
  }
 });
 workflow.configure({enabled:true,accountId:'acc-1',dailyDraftLimit:30,minIntervalSeconds:60,maxIntervalSeconds:60,activeHoursEnabled:true,activeStartHour:9,activeEndHour:22});

 // 北京时间 23:00 处于静默时段，不发送
 await workflow.tick();
 assert.deepEqual(published,[]);
 assert.equal(workflow.state().workflow.inActiveHours,false);

 // 切换到北京时间 10:00（活跃时段），一轮只发第 1 条
 currentTime='2026-11-19T02:00:00.000Z';
 await workflow.tick();
 assert.deepEqual(published,['ex-1']);
 assert.ok(workflow.state().workflow.nextPublishAt);

 // 30 秒后仍在冷却中，不发第 2 条
 currentTime='2026-11-19T02:00:30.000Z';
 await workflow.tick();
 assert.deepEqual(published,['ex-1']);

 // 65 秒后冷却结束，发出第 2 条
 currentTime='2026-11-19T02:01:05.000Z';
 await workflow.tick();
 assert.deepEqual(published,['ex-1','ex-2']);
});
