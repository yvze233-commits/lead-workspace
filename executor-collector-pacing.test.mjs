import test from 'node:test';
import assert from 'node:assert/strict';
import {installCollector} from './collector.mjs';
import {installWorkflow} from './workflow.mjs';
import {hasCourseIntent,isLowValueComment} from './contact-policy.mjs';
import {groundIntent} from './customer-intent.mjs';
import {normalizeDouyinSearchPayload,normalizeDouyinCommentsPayload} from './douyin-executor.mjs';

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

test('精准度优化：减少漏判（踩坑换课/口语追问）并拦截假阳性（同行/劝退/纯自学工具）',()=>{
 const high={value:'可跟进',intent:'高',demandType:'寻找机构',identity:'潜在学员'};
 // 防漏判：踩坑想换课不再被「之前报了」误杀
 assert.equal(isLowValueComment('我之前报了个大班听不懂，现在想换个一对一老师'),false);
 assert.equal(hasCourseIntent({content:'我之前报了个大班听不懂，现在想换个一对一老师',analysis:high}),true);
 // 防漏判：口语化高意向表达（同问/私一下/在职晚班/自然表述锚定证据）
 assert.equal(hasCourseIntent({content:'同问！上班族零基础晚上有课吗',analysis:high}),true);
 assert.equal(hasCourseIntent({content:'今年想系统学一下，准备花钱找人盯着学',analysis:{...high,evidence:'准备花钱找人盯着学'}}),true);
 // 防误判：同行自荐、劝退反报班、纯问自学APP/UP主
 assert.equal(isLowValueComment('我是日语老师，可以教你，需要的话私信我'),true);
 assert.equal(isLowValueComment('报班都是智商税，千万别报网课'),true);
 assert.equal(isLowValueComment('求推荐好用的背单词APP和B站UP主'),true);
 assert.equal(hasCourseIntent({content:'报班都是智商税，千万别报网课',analysis:high}),false);
 // AI 幻觉二次兜底拦截
 const grounded=groundIntent({content:'报班都是智商税，千万别报网课'},{...high,evidence:'报班都是智商税'});
 assert.equal(grounded.value,'无效');
 assert.equal(grounded.intent,'无');
});

test('抖音本机 Edge 通道：解析搜索/评论 XHR 数据并接入采集流水线',async()=>{
 const items=normalizeDouyinSearchPayload({
  data:[{aweme_info:{aweme_id:'741234567890',desc:'零基础日语怎么学不踩坑',author:{uid:'dy-author',nickname:'日语博主'},statistics:{comment_count:25}}}]
 });
 assert.equal(items.length,1);
 assert.equal(items[0].id,'741234567890');
 const comments=normalizeDouyinCommentsPayload({
  comments:[
   {cid:'dy-c1',text:'老师请问零基础网课怎么收费',create_time:1760000000,user:{uid:'dy-buyer',nickname:'抖音学员'},reply_comment:[]},
   {cid:'dy-c0',text:'欢迎来看直播',create_time:1760000001,user:{uid:'dy-author',nickname:'日语博主'},reply_comment:[]}
  ]
 });
 assert.equal(comments.length,2);

 const db=store();
 const collector=installCollector({
  ...db,now:()=>'2026-11-19T09:00:00.000Z',
  douyinSource:{
   async searchVideos(){return {items,has_more:false};},
   async videoComments(){return {note:{id:'741234567890',title:'零基础日语怎么学不踩坑',desc:'',user_info:{user_id:'dy-author',nickname:'日语博主'}},comments,has_more:false};}
  },
  sleep:async()=>{}
 });
 const started=await collector.route('/api/collect',{provider:'douyin',keyword:'日语网课',commentersOnly:true,pages:1,maxNotes:5,commentPages:1,maxRequests:10});
 await new Promise(r=>setTimeout(r,30));
 const job=db.get(started.id);
 assert.equal(job.provider,'douyin');
 assert.equal(job.status,'已完成');
 const leads=db.all('lead');
 assert.equal(leads.length,1);
 assert.equal(leads[0].platform,'douyin');
 assert.equal(leads[0].url,'https://www.douyin.com/video/741234567890');
 assert.equal(leads[0].sourceId,'dy:comment:dy-c1');
});
