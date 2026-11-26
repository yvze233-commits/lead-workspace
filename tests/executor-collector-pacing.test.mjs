import test from 'node:test';
import assert from 'node:assert/strict';
import {installCollector} from '../src/collector.mjs';
import {installWorkflow} from '../src/workflow.mjs';
import {hasCourseIntent,isLowValueComment,disqualifyReason,assertContactable} from '../src/contact-policy.mjs';
import {groundIntent} from '../src/customer-intent.mjs';
import {normalizeDouyinSearchPayload,normalizeDouyinCommentsPayload} from '../src/douyin-executor.mjs';
import {installExecutor} from '../src/executor.mjs';
import {installAutomation} from '../src/automation.mjs';
import {installCampaigns} from '../src/campaigns.mjs';
import {isFakeIp,parseProxyServer,enableProfileSecureDns} from '../src/network-doctor.mjs';
import {createLogger,redact} from '../src/logger.mjs';
import {installLogShipper,logUrlFrom} from '../src/log-shipper.mjs';
import {parseWhitelistInput,mergeTeamRoster,collisionReason} from '../src/whitelist.mjs';
import {installNotifier,formatWebhookPayload} from '../src/notifier.mjs';
import {installHotPosts,parsePostInput} from '../src/hot-posts.mjs';
import {mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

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

test('同行精准拦截：昵称识别、软广水军话术及 AI 身份兜底阻断',()=>{
 const high={demandType:'寻找机构',identity:'潜在学员',intent:'高',value:'可跟进',need:'找老师',evidence:'求推荐',reason:'买方'};
 // 1. 同行昵称直接拦截（不误杀普通学日语学员昵称）
 assert.ok(disqualifyReason('大家选课有什么不懂都可以问我',{name:'早道日语敏敏老师'}).includes('同行'));
 assert.ok(disqualifyReason('还在找老师的宝子看过来',{name:'东京留学私塾'}).includes('同行'));
 assert.equal(disqualifyReason('求推荐靠谱的日语一对一老师',{name:'学日语的小丸子'}),'');
 assert.equal(hasCourseIntent({name:'日语考级教研组',content:'求推荐日语老师',analysis:high}),false);
 // 2. 水军唱双簧/同行科普说教拦截
 assert.ok(disqualifyReason('我跟的那位老师还在招学生，需要老师微信的姐妹可以找我').includes('同行'));
 assert.ok(disqualifyReason('作为过来人和日语老师，市面上日语一对一课时费一般在150左右').includes('同行'));
 // 3. AI 判为老师机构但误标可跟进时，groundIntent 与 assertContactable 强制拦截
 const fixed=groundIntent({name:'普通名字',content:'求推荐日语老师'},{...high,identity:'老师机构'});
 assert.equal(fixed.value,'无效');
 assert.equal(fixed.intent,'无');
 assert.throws(()=>assertContactable({name:'普通名字',content:'求推荐日语老师',analysis:{...high,identity:'老师机构'}}),/同行/);
});

test('抖音与小红书双平台自动评论、抖音回读核验、回复回收与补采判断',async()=>{
 const db=store();
 const now=()=>'2026-11-21T10:00:00.000Z';
 // 默认配置指向小红书账号，同时存在已登录的抖音账号
 db.put('account',{id:'acc-xhs',platform:'xhs',operator:'运营A',name:'小红书号',platformId:'xhs-uid-1',status:'已验证登录'});
 db.put('account',{id:'acc-dy',platform:'douyin',operator:'运营A',name:'抖音号',platformId:'dy-uid-99',status:'已验证登录'});
 db.put('collection',{id:'col-dy',provider:'douyin',keyword:'日语报班',status:'已完成',pages:1,maxRequests:10,requests:2});
 db.put('campaign',{id:'campaign:col-dy',collectionId:'col-dy',targetCount:5,paused:false,autoTopUp:true,createdAt:now()});
 db.put('lead',{
  id:'lead-dy',platform:'douyin',collectionId:'col-dy',userId:'buyer-dy',name:'抖音买方',
  noteAuthorId:'author-dy',sourceType:'comment',feedId:'741234567890',xsecToken:'',commentId:'c-parent-1',
  content:'零基础想报日语一对一网课，求推荐老师',
  analysis:{demandType:'寻找机构',identity:'潜在学员',intent:'高',value:'可跟进',evidence:'求推荐老师',reason:'明确找课'}
 });
 let xhsDetailCalls=0,dyThreadCalls=0,extendCalls=0,dyPublished=false;
 const douyinExec={
  async checkLogin(){return {connected:true,loggedIn:true,platformId:'dy-uid-99',username:'抖音号'};},
  async replyComment({awemeId,replyId,content}){
   assert.equal(awemeId,'741234567890');assert.equal(replyId,'c-parent-1');assert.ok(content.length>5);
   dyPublished=true;
   return {ok:true,cid:'dy-our-reply-1'};
  },
  async readThread({awemeId,commentId}){
   dyThreadCalls++;
   assert.equal(awemeId,'741234567890');assert.equal(commentId,'c-parent-1');
   if(!dyPublished)return [];
   const rows=[
    {id:'dy-our-reply-1',comment_id:'dy-our-reply-1',content:'找到了！之前挑花眼了，后来跟了一位专门带零基础的老师，节奏挺稳的。',create_time:Math.floor(Date.parse(now())/1000),parentId:'c-parent-1',target_comment_id:'c-parent-1',user_info:{user_id:'dy-uid-99',nickname:'抖音号'}}
   ];
   if(dyThreadCalls>=1)rows.push({id:'dy-customer-followup',comment_id:'dy-customer-followup',content:'姐妹是哪位老师呀？怎么收费',create_time:Math.floor(Date.parse(now())/1000)+5,parentId:'c-parent-1',target_comment_id:'dy-our-reply-1',user_info:{user_id:'buyer-dy',nickname:'抖音买方'}});
   return rows;
  }
 };
 const campaigns=installCampaigns({...db,now,collector:{route:async()=>({id:'extended'},extendCalls++)}});
 const executor=installExecutor({
  ...db,now,douyinExec,
  fetcher:async url=>{if(String(url).includes('/feeds/detail'))xhsDetailCalls++;throw Error('不应调用小红书接口核验抖音评论');}
 });
 const workflow=installWorkflow({
  ...db,now,isBlocked:()=>false,
  canPrepare:campaigns.canPrepare,eligible:campaigns.eligible,selectCampaign:campaigns.selectCampaign,
  draft:async()=>({content:'找到了！之前挑花眼了，后来跟了一位专门带零基础的老师，节奏挺稳的。'}),
  prepare:b=>executor.route('/api/executor/prepare',b,{automatic:true}),
  publish:id=>executor.route('/api/executor/send',{id},{automatic:true})
 });
 workflow.configure({enabled:true,accountId:'acc-xhs',dailyDraftLimit:30});
 // 1. 抖音线索虽无 xsecToken，仍被识别为可触达候选，不会误触发自动补采
 await campaigns.tick();
 assert.equal(extendCalls,0);
 // 2. 自动工作流为抖音线索自动匹配抖音账号并完成发布、写入「评论成功」事件
 await workflow.tick();
 const [exec]=db.all('execution');
 assert.equal(exec.platform,'douyin');
 assert.equal(exec.accountId,'acc-dy');
 assert.equal(exec.status,'已核验成功');
 assert.equal(db.get('lead-dy').status,'评论成功');
 assert.equal(db.all('event').filter(e=>e.action==='评论成功').length,1);
 // 3. 回复巡检走抖音 readThread 回收客户追问，不误调小红书接口
 const automation=installAutomation({...db,now:()=>'2026-11-21T10:15:00.000Z',executor});
 const poll=await automation.tick(true);
 assert.equal(xhsDetailCalls,0);
 assert.ok(dyThreadCalls>=1);
 assert.equal(poll.replies,1);
 assert.equal(db.get('customer:buyer-dy').stage,'已回复');
});

test('Clash/DNS 体检辅助与团队日志集中脱敏上报',async()=>{
 assert.equal(isFakeIp('198.18.0.47'),true);
 assert.equal(isFakeIp('198.19.1.2'),true);
 assert.equal(isFakeIp('223.5.5.5'),false);
 assert.deepEqual(parseProxyServer('http=127.0.0.1:7890;https=127.0.0.1:7890'),[{host:'127.0.0.1',port:7890},{host:'127.0.0.1',port:7890}]);
 const root=mkdtempSync(path.join(tmpdir(),'lead-diag-'));
 assert.equal(enableProfileSecureDns(root),true);
 assert.equal(JSON.parse(readFileSync(path.join(root,'Local State'),'utf8')).dns_over_https.mode,'secure');
 assert.equal(logUrlFrom('https://wind7.cn/lead-ingest'),'https://wind7.cn/lead-logs');
 assert.equal(logUrlFrom('http://192.168.1.8:8780/api/ingest'),'http://192.168.1.8:8780/api/logs');

 const logger=createLogger({root,echo:false});
 logger.error('executor','打开二维码失败 Bearer secret-token-123456 xsec_token= privately123 sk-abcdefghijklmnop');
 const db=store();
 let posted=null;
 const shipper=installLogShipper({
  root,...db,now:()=>'2026-11-21T10:00:00.000Z',version:'2.0.6',
  config:()=>({enabled:true,deviceId:'dev-1',deviceName:'运营1号机',url:'http://192.168.1.8:8780/api/ingest',token:'team-token'}),
  heartbeat:()=>({xhs:{loggedIn:false}}),
  fetcher:async(url,opts)=>{posted={url,body:JSON.parse(opts.body)};return {ok:true,json:async()=>({accepted:1})};}
 });
 const res=await shipper.flush({force:true});
 assert.equal(res.ok,true);
 assert.equal(posted.url,'http://192.168.1.8:8780/api/logs');
 const payloadStr=JSON.stringify(posted.body);
 assert.ok(!payloadStr.includes('secret-token-123456'));
 assert.ok(!payloadStr.includes('privately123'));
 assert.ok(!payloadStr.includes('sk-abcdefghijklmnop'));
 assert.equal( redact('Authorization: Bearer my-secret-jwt-token'), 'Authorization: Bearer [已隐藏]' );
 assert.equal(posted.body.entries[0].seq, 1);

 // 验证日志轮转（app.log → app.log.1）与瞬断重试时 100% 零漏传完整性
 const {renameSync, writeFileSync: wf} = await import('node:fs');
 const logFile = path.join(root, 'data', 'logs', 'app.log');
 logger.info('collect', '轮转前尾部日志-A');
 renameSync(logFile, logFile + '.1');
 wf(logFile, '');
 logger.info('send', '轮转后新文件日志-B');
 const received = [];
 let failFirst = true;
 const shipper2 = installLogShipper({
  root, ...db, now: () => '2026-11-21T10:01:00.000Z', version: '2.0.6',
  config: () => ({enabled: true, deviceId: 'dev-1', deviceName: '运营1号机', url: 'http://192.168.1.8:8780/api/ingest', token: 'team-token'}),
  fetcher: async (_url, opts) => {
   if (failFirst) { failFirst = false; throw Error('transient wifi drop'); }
   const b = JSON.parse(opts.body);
   received.push(...b.entries);
   return {ok: true, json: async () => ({accepted: b.entries.length})};
  }
 });
 const r2 = await shipper2.flush({force: true});
 assert.equal(r2.ok, true);
 assert.equal(r2.integrityRate, 100);
 assert.deepEqual(received.map(e => e.msg), ['轮转前尾部日志-A', '轮转后新文件日志-B']);
 assert.deepEqual(received.map(e => e.seq), [2, 3]);
});

test('团队白名单与多账号四重防撞车：采集期楼中楼识别队友回复、免打扰白名单、发送前实时回读拦截与跨电脑名册同步',async()=>{
 const db=store();
 const now=()=>'2026-11-21T11:00:00.000Z';
 // 本机登录的是账号 2（小陈的日语笔记），手工白名单里填了团队账号 1（雨泽的日语日常）和手机小号（小葵学日语），以及免打扰老学员
 db.put('account',{id:'acc-2',platform:'xhs',operator:'运营B',name:'小陈的日语笔记',platformId:'xhs-team-2',status:'已验证登录'});
 db.put('config',{
  id:'whitelist-config',
  teamAccounts:parseWhitelistInput('雨泽的日语日常\n小葵学日语, xhs-team-1'),
  ignoredUsers:parseWhitelistInput('老学员丸子, vip-user-88')
 });

 // 1. 采集期防撞：帖子评论区包含 ① 团队账号1自己的评论 ② 已被团队小号「小葵学日语」在楼中楼回复过的买方A ③ 免打扰老学员 ④ 尚未被任何队友回复的买方B
 const collector=installCollector({
  ...db,now,sleep:async()=>{},
  executorSource:{
   async searchFeeds(){return {items:[{id:'note-1',xsec_token:'tok-1',note_card:{note_id:'note-1',display_title:'日语网课推荐',user:{user_id:'author-1',nickname:'博主'},interact_info:{comment_count:5}}}]};},
   async feedDetail(){
    return {
     note:{id:'note-1',title:'日语网课推荐',user_info:{user_id:'author-1',nickname:'博主'}},
     comments:[
      {id:'c-team-own',comment_id:'c-team-own',content:'我也跟着老师学得很顺',create_time:1760000001,user_info:{user_id:'xhs-other',nickname:'雨泽的日语日常'},sub_comments:[]},
      {id:'c-already-replied',comment_id:'c-already-replied',content:'求推荐靠谱的日语一对一老师，怎么收费',create_time:1760000002,user_info:{user_id:'buyer-a',nickname:'想报班的A'},sub_comments:[
       {id:'c-sub-team',comment_id:'c-sub-team',content:'宝我刚定下来，跟的老师很耐心',create_time:1760000003,user_info:{user_id:'xhs-manual-phone',nickname:'小葵学日语'},sub_comments:[]}
      ]},
      {id:'c-vip',comment_id:'c-vip',content:'求推荐日语老师多少钱',create_time:1760000004,user_info:{user_id:'buyer-vip',nickname:'老学员丸子'},sub_comments:[]},
      {id:'c-fresh-buyer',comment_id:'c-fresh-buyer',content:'零基础想找日语一对一老师，求推荐',create_time:1760000005,user_info:{user_id:'buyer-b',nickname:'新买方B'},sub_comments:[]}
     ]
    };
   }
  }
 });
 await collector.route('/api/collect',{provider:'executor',keyword:'日语网课',commentersOnly:true,pages:1,maxNotes:5,commentPages:1,maxRequests:10});
 await new Promise(r=>setTimeout(r,30));
 const leads=db.all('lead');
 // 团队自己人发的 c-team-own 和 c-sub-team 直接跳过不入库
 assert.equal(leads.some(l=>l.name==='雨泽的日语日常'||l.name==='小葵学日语'),false);
 // 买方A因为楼中楼里已有队友「小葵学日语」回复，直接被防撞车标为无效
 const leadA=leads.find(l=>l.userId==='buyer-a');
 assert.equal(leadA.analysis.value,'无效');
 assert.match(leadA.analysis.reason,/防撞车.*小葵学日语/);
 assert.equal(hasCourseIntent(leadA),false);
 // 免打扰白名单老学员直接被标为无效
 const leadVip=leads.find(l=>l.userId==='buyer-vip');
 assert.equal(leadVip.analysis.value,'无效');
 assert.match(leadVip.analysis.reason,/白名单/);

 // 2. 发送前最后一秒实时回读防撞：买方B采集时没人回，但账号2准备发送前，账号1已经在评论区抢先回复了买方B
 const leadB=leads.find(l=>l.userId==='buyer-b');
 db.put('lead',{...leadB,analysis:{demandType:'寻找机构',identity:'潜在学员',intent:'高',value:'可跟进',evidence:'求推荐',reason:'买方'}});
 db.put('task',{id:'task-b',leadId:leadB.id,userId:leadB.userId,accountId:'acc-2',status:'待处理',source:'自动分配'});
 let writeCalls=0;
 const executor=installExecutor({
  ...db,now,
  fetcher:async url=>{
   if(String(url).endsWith('/login/status'))return {ok:true,json:async()=>({success:true,data:{is_logged_in:true,user_id:'xhs-team-2',username:'小陈的日语笔记'}})};
   if(String(url).endsWith('/feeds/detail'))return {ok:true,json:async()=>({success:true,data:{feed_id:'note-1',comments:{list:[
    {id:'c-fresh-buyer',content:'零基础想找日语一对一老师，求推荐',user_info:{user_id:'buyer-b',nickname:'新买方B'},sub_comments:[
     {id:'c-teammate-just-now',content:'定啦，跟着一位挺靠谱的老师在学，入门纠音很细',target_comment:{id:'c-fresh-buyer'},user_info:{user_id:'xhs-team-1',nickname:'雨泽的日语日常'}}
    ]}
   ]}}})};
   writeCalls++;
   return {ok:true,json:async()=>({success:true,data:{}})};
  }
 });
 const draft=await executor.route('/api/executor/prepare',{taskId:'task-b',kind:'reply',content:'找到了！之前挑花眼了，后来跟了一位专门带零基础的老师，节奏挺稳的。'},{automatic:true});
 const sent=await executor.route('/api/executor/send',{id:draft.id},{automatic:true});
 assert.equal(writeCalls,0,'发现队友刚回复过，必须阻止平台写入');
 assert.equal(sent.status,'发送前失败');
 assert.match(sent.error,/防撞车拦截/);

 // 3. 跨电脑名册同步：总控台下发其他电脑已触达的 userId / commentId 后，本机直接拦截
 mergeTeamRoster({...db,now},{accounts:[{platformId:'dy-team-3',name:'抖音队友3号'}],contactedUserIds:['remote-buyer-9'],contactedCommentIds:['remote-comment-9']});
 assert.match(collisionReason(db,{userId:'remote-buyer-9'}),/团队其他电脑/);
 assert.match(collisionReason(db,{userId:'someone',commentId:'remote-comment-9'}),/团队其他电脑/);
});

test('客户追问实时提醒：企微/飞书/钉钉格式自适应、幂等推送与继承总控台全局 Webhook',async()=>{
 const db=store();
 const now=()=>'2026-11-21T12:00:00.000Z';
 const wecom=formatWebhookPayload('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=123',{platform:'xhs',accountName:'雨泽的日语日常',customerName:'想学日语的打工人',replyContent:'姐妹是哪位老师呀？求指路',url:'https://www.xiaohongshu.com/explore/note-1',at:now()});
 assert.equal(wecom.msgtype,'markdown');
 assert.ok(wecom.markdown.content.includes('姐妹是哪位老师呀？求指路'));
 const feishu=formatWebhookPayload('https://open.feishu.cn/open-apis/bot/v2/hook/abc',{platform:'douyin',accountName:'抖音1号',customerName:'抖音学员',replyContent:'怎么收费的',at:now()});
 assert.equal(feishu.msg_type,'interactive');
 const ding=formatWebhookPayload('https://oapi.dingtalk.com/robot/send?access_token=xyz',{platform:'xhs',customerName:'学员A',replyContent:'求老师微信',at:now()});
 assert.equal(ding.msgtype,'markdown');

 // 模拟总控台统一下发了全局 Webhook + 全局同行黑名单
 mergeTeamRoster({...db,now},{
  accounts:[],contactedUserIds:[],contactedCommentIds:[],
  sharedConfig:{webhookUrl:'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=team-global',peerKeywords:['早道','新东方']}
 });
 assert.match(collisionReason(db,{userId:'u-99',name:'新东方日语小李'}),/全局同行黑名单/);

 db.put('account',{id:'acc-1',name:'雨泽的日语日常',operator:'雨泽',platformId:'xhs-1'});
 db.put('lead',{id:'lead-1',userId:'buyer-1',name:'想学日语的打工人',feedId:'note-1',content:'求推荐日语老师'});
 db.put('execution',{id:'exec-1',accountId:'acc-1',leadId:'lead-1',feedId:'note-1',content:'找到了！目前跟的老师很有耐心。',verifiedCommentId:'our-c1',status:'已核验成功'});
 db.put('event',{id:'platform-reply:r1',executionId:'exec-1',leadId:'lead-1',accountId:'acc-1',responderUserId:'buyer-1',action:'收到回复',note:'姐妹你跟的是哪位老师呀？求指路',at:now()});

 const pushed=[];
 const notifier=installNotifier({
  ...db,now,
  fetcher:async(url,opts)=>{pushed.push({url,body:JSON.parse(opts.body)});return {ok:true,json:async()=>({errcode:0})};}
 });
 const r1=await notifier.tick();
 assert.equal(r1.sent,1);
 assert.equal(pushed.length,1);
 assert.equal(pushed[0].url,'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=team-global');
 assert.ok(pushed[0].body.markdown.content.includes('想学日语的打工人'));
 // 再次运行幂等，绝不重复轰炸群消息
 const r2=await notifier.tick();
 assert.equal(r2.sent,0);
 assert.equal(pushed.length,1);
});

test('高转化热帖持续蹲守池：自动识别出单爆帖、支持手动粘贴小红书/抖音链接并定时刷最新评论抢首评',async()=>{
 const db=store();
 const now=()=>'2026-11-21T12:30:00.000Z';
 const xhsParsed=parsePostInput('https://www.xiaohongshu.com/explore/673abc999?xsec_token=tok-xyz&xsec_source=pc');
 assert.deepEqual(xhsParsed,{platform:'xhs',feedId:'673abc999',xsecToken:'tok-xyz'});
 const dyParsed=parsePostInput('https://www.douyin.com/video/7412345678901234567');
 assert.deepEqual(dyParsed,{platform:'douyin',feedId:'7412345678901234567',xsecToken:''});

 // 历史采集中 note-hot-1 已经产出过 1 位高意向买方，应自动进入热帖蹲守池
 db.put('lead',{
  id:'l-old',platform:'xhs',userId:'buyer-old',name:'旧买方',sourceId:'xhs:comment:c-old',
  feedId:'note-hot-1',xsecToken:'tok-hot-1',commentId:'c-old',sourceType:'comment',noteAuthorId:'author-hot',
  content:'求推荐日语一对一老师',context:'2026日语网课红黑榜测评\n真实分享',
  analysis:{demandType:'寻找机构',identity:'潜在学员',intent:'高',value:'可跟进',evidence:'求推荐',reason:'买方'}
 });
 const queued=[];
 const hotPosts=installHotPosts({
  ...db,now,
  enqueueAnalysis:id=>queued.push(id),
  executorSource:{
   async feedDetail({feedId,xsecToken}){
    assert.equal(feedId,'note-hot-1');assert.equal(xsecToken,'tok-hot-1');
    return {
     note:{id:'note-hot-1',title:'2026日语网课红黑榜测评',user_info:{user_id:'author-hot',nickname:'测评博主'}},
     comments:[
      {id:'c-old',comment_id:'c-old',content:'求推荐日语一对一老师',create_time:1760000001,user_info:{user_id:'buyer-old',nickname:'旧买方'},sub_comments:[]},
      {id:'c-new-water',comment_id:'c-new-water',content:'码住',create_time:1760000100,user_info:{user_id:'u-water',nickname:'路人'},sub_comments:[]},
      {id:'c-new-buyer',comment_id:'c-new-buyer',content:'刚看到这篇！零基础想报一对一，求推荐靠谱老师怎么收费',create_time:1760000200,user_info:{user_id:'buyer-fresh',nickname:'刚留言的新买方'},sub_comments:[]}
     ]
    };
   }
  }
 });
 assert.equal(hotPosts.state().hotPosts.length,1);
 assert.equal(hotPosts.state().hotPosts[0].feedId,'note-hot-1');
 assert.equal(hotPosts.state().hotPosts[0].buyerCount,1);

 const pollRes=await hotPosts.poll({force:true});
 assert.equal(pollRes.checked,1);
 assert.equal(pollRes.added,2,'已存在的旧评论去重跳过，新增 2 条新评论入库');
 assert.equal(queued.length,1,'水词本地跳过 AI，新买方立即入队分析抢首评');
 const freshLead=db.get(queued[0]);
 assert.equal(freshLead.userId,'buyer-fresh');
 assert.equal(freshLead.feedId,'note-hot-1');
});
