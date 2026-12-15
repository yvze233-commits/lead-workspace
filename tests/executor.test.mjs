import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installExecutor} from '../src/executor.mjs';
import {installWorkflow} from '../src/workflow.mjs';
import {installAutomation} from '../src/automation.mjs';
import {assertCommentStyle,experienceExample} from '../src/comment-style.mjs';

test('评论规则只陈述亲历，入门问题允许起步建议，禁止主动推荐',()=>{
 const experience='我现在跟着一位早稻田的老师学日语。';
 assert.doesNotThrow(()=>assertCommentStyle('找到了！'+experience,{automatic:true,experience,leadContent:'宝宝你最后找到了吗，我也想找个班'}));
 assert.doesNotThrow(()=>assertCommentStyle('零基础先把五十音和发音练准，我现在跟着一位早稻田的老师学日语。',{automatic:true,experience,leadContent:'怎么开始学日语呢'}));
 const rich='我系统学过日语；我现在跟着一位早稻田的老师学日语；我刚开始也乱学；目前学得还挺顺';
 assert.doesNotThrow(()=>assertCommentStyle('找到了！我现在跟着一位早稻田的老师学日语，目前学得还挺顺。',{automatic:true,experience:rich,leadContent:'宝宝你最后找到了吗，我也想找个班'}));
 assert.throws(()=>assertCommentStyle('我现在跟着一位早稻田的老师学日语，推荐给你。',{automatic:true,experience,leadContent:'求推荐线上课'}),/推销/);
});

test('运营示范话术全部放行，越界事实、错场景建议、问句和近似重复被拦截',()=>{
 const experience=experienceExample,found='宝宝你最后找到了吗，我也想找个班',start='怎么开始呢';
 for(const text of [
  '找到了！之前挑花眼了，后来跟了一位早稻田的老师，节奏带得挺稳的，没有那些乱七八糟的套路，目前学得还挺顺。',
  '宝我刚定下来没多久，目前跟的一位早稻田毕业的老师，专门带零基础，挺有耐心的。',
  '定啦，跟着一位早稻田的老师在学，入门阶段带得特别细，总算没踩坑。'
 ])assert.doesNotThrow(()=>assertCommentStyle(text,{automatic:true,experience,leadContent:found}),text);
 for(const text of [
  '零基础先把五十音和发音练准就行，千万别直接背单词。我刚开始也乱学，后来跟了一位早稻田的老师把发音顺了一遍，后面就轻松多了。',
  '太懂这种没头绪的感觉了！建议前两周专攻五十音和纠音，我自己跟着一位早稻田的老师把基础打牢的，比自己瞎啃省力太多了。',
  '先花一两周把五十音啃下来，有人带一遍纠发音会快很多。我现在跟的早稻田老师带入门挺细的，可以先从发音开始练~'
 ])assert.doesNotThrow(()=>assertCommentStyle(text,{automatic:true,experience,leadContent:start}),text);
 assert.doesNotThrow(()=>assertCommentStyle('宝我定下来啦，跟了一位早稻田毕业的老师，专门带零基础挺有耐心的，帮我把发音顺了一遍，基础打牢后轻松多了~',{automatic:true,experience,leadContent:'求推荐宝子，有靠谱的日语老师吗'}));
 assert.doesNotThrow(()=>assertCommentStyle('姐妹太懂这种纠结了！我当初也看花眼，后来跟了一位早稻田毕业的老师把发音顺了一遍，专门带零基础特别有耐心，打牢基础后轻松多啦~',{automatic:true,experience,leadContent:'冲鸭和早道哪个好呀，还在纠结报哪家'}));
 assert.doesNotThrow(()=>assertCommentStyle('定啦！之前自学背五十音老忘，后来找了位留日回来的老师带入门，纠音挺细的还会带着练口语，目前刚把基础顺下来~',{automatic:true,experience:'之前自学背五十音老忘；后来找了位留日回来的老师带入门；老师纠音很细，还会带着练口语；目前刚把基础顺下来',leadContent:'宝你最后报班了吗？我也零基础想找个老师带'}));
 const reject=(text,lead,pattern,recent=[])=>assert.throws(()=>assertCommentStyle(text,{automatic:true,experience,leadContent:lead,recent}),pattern,text);
 reject('找到了，跟着一位早稻田的老师在学，你想学哪种？',found,/客服或指导/);
 reject('找到了，跟着一位早稻田的老师在学，需要的话推荐给你~',found,/推销/);
 reject('找到了！'+'跟着一位早稻田的老师在学，入门阶段带得特别细，'.repeat(8),found,/字以内/);
 reject('定啦，跟着一位早稻田的老师在学，入门阶段带得特别细，总算没踩坑~',found,/近期评论/,['定啦，跟着一位早稻田的老师在学，入门阶段带得特别细，总算没踩坑。']);
 reject('找到了，跟着一位早稻田的老师在学。','这家怎么收费',/找到了/);
});

test('同帖子多条回复巡检复用读取，账号隔离且缓存到期重新读取',async()=>{
 let calls=0,time=Date.now();const f=fixture({now:()=>new Date(time).toISOString(),fetcher:async()=>{calls++;return {ok:true,json:async()=>({success:true,data:{feed_id:'feed',comments:[]}})};}});
 for(const id of ['x','y'])f.put('execution',{id,accountId:'a',feedId:'feed',xsecToken:'token',status:'已核验成功',verifiedCommentId:id});
 await f.service.route('/api/executor/replies',{id:'x'});await f.service.route('/api/executor/replies',{id:'y'});assert.equal(calls,1);
 time+=31000;await f.service.route('/api/executor/replies',{id:'y'});assert.equal(calls,2);
 f.put('execution',{...f.get('x'),accountId:'b'});await f.service.route('/api/executor/replies',{id:'x'});assert.equal(calls,3);
});
function fixture(extra={}){
 const records=new Map(),all=k=>[...records.values()].filter(x=>x.kind===k).map(x=>structuredClone(x.body)),get=id=>structuredClone(records.get(id)?.body),put=(kind,body)=>{records.set(body.id,{kind,body:structuredClone(body)});return body};
 const control={writes:0,account:'platform-a',rows:[],timeout:false,apiErrorAfterWrite:false,wrongAuthor:false,blocked:false,delay:false};
 put('lead',{id:'l',userId:'u',content:'问问 求推荐呀',status:'待处理',analysis:{intent:'高',value:'可跟进',demandType:'寻找机构'},feedId:'feed',xsecToken:'token',commentId:'parent',sourceType:'comment',noteAuthorId:'note-author'});
 put('account',{id:'a',platformId:'platform-a'});put('task',{id:'t',leadId:'l',accountId:'a',status:'待处理'});
 const service=installExecutor({all,get,put,now:()=>new Date().toISOString(),isBlocked:()=>control.blocked,fetcher:async(url,opts)=>{
  let data;
  if(url.endsWith('/status'))data={is_logged_in:true,user_id:control.account};
  else if(url.endsWith('/detail'))data={feed_id:'feed',data:{comments:{list:control.delay?[]:control.rows}}};
  else {
   control.writes++;if(control.timeout)throw Error('timeout');
   const b=JSON.parse(opts.body);assert.equal(b.feed_id,'feed');
   const c={id:'published',content:b.content,createTime:Date.now(),userInfo:{userId:control.wrongAuthor?'other':control.account}};
   control.rows=b.comment_id?[{id:b.comment_id,subComments:[c]}]:[c];data={feed_id:'feed'};
   if(control.apiErrorAfterWrite)return {ok:false,status:500};
  }
  return {ok:true,json:async()=>({success:true,data})};
 },...extra});
 return {service,control,get,put,all};
}
test('账号错配或缺少ID时禁止真实发送',async()=>{
 for(const account of ['wrong','']){const {service,control}=fixture();control.account=account;const x=await service.route('/api/executor/prepare',{taskId:'t',content:'内容'});const result=await service.route('/api/executor/send',{id:x.id,confirmedAccountId:'a'});assert.equal(result.status,'发送前失败');assert.equal(control.writes,0);}
});

test('重新分析或原文变化使旧草稿失效，平台写入为零',async()=>{
 for(const change of [{analysis:{intent:'无',value:'无效'}},{content:'新的问题'},{analyzedAt:'新的分析时间'}]){
  const {service,get,put,control}=fixture();const x=await service.route('/api/executor/prepare',{taskId:'t',content:'旧评论'});
  put('lead',{...get('l'),...change});await assert.rejects(service.route('/api/executor/send',{id:x.id,confirmedAccountId:'a'}));
  await service.maintain();assert.equal(get(x.id).status,'已取消');assert.equal(control.writes,0);
 }
});

test('取消占用释放失败持久化重试，恢复后才允许重新准备',async()=>{
 let offline=true;const coordinator={reserve:async()=>{},begin:async()=>{},release:async()=>{if(offline)throw Error('offline');}};
 const {service,get,all,put}=fixture({coordinator});const x=await service.route('/api/executor/prepare',{taskId:'t',content:'内容'});
 await service.route('/api/executor/cancel',{id:x.id});assert.equal(get(x.id).releasePending,true);
 await assert.rejects(service.route('/api/executor/prepare',{taskId:'t',content:'重新生成'}));
 const restarted=installExecutor({all,get,put,now:()=>new Date().toISOString(),coordinator});offline=false;await restarted.maintain();
 assert.equal(get(x.id).releasePending,false);assert.equal((await restarted.route('/api/executor/prepare',{taskId:'t',content:'重新生成'})).status,'待发送');
});

test('重新分析未成功时不能准备或发送，已尝试发送的未知结果不释放',async()=>{
 let released=0;const {service,get,put,control}=fixture({coordinator:{reserve:async()=>{},begin:async()=>{},release:async()=>{released++;}}});
 const x=await service.route('/api/executor/prepare',{taskId:'t',content:'内容'});
 put('analysis-job',{id:'analysis:l',leadId:'l',force:true,status:'失败'});
 await assert.rejects(service.route('/api/executor/send',{id:x.id,confirmedAccountId:'a'}));assert.equal(control.writes,0);
 put('analysis-job',{id:'analysis:l',leadId:'l',force:false,status:'已完成'});control.timeout=true;
 assert.equal((await service.route('/api/executor/send',{id:x.id,confirmedAccountId:'a'})).status,'结果未知');
 await service.maintain();assert.equal(released,0);assert.equal(get(x.id).status,'结果未知');
});
test('真实作者、正文、时间、回复位置核验；成功事件幂等且任务更新',async()=>{
 for(const kind of ['comment','reply']){const {service,control,get,all}=fixture();const x=await service.route('/api/executor/prepare',{taskId:'t',content:'内容',kind});const result=await service.route('/api/executor/send',{id:x.id,confirmedAccountId:'a'});assert.equal(result.status,'已核验成功');await service.route('/api/executor/verify',{id:x.id});assert.equal(all('event').filter(e=>e.action==='评论成功').length,1);assert.equal(get('t').status,'跟进中');await assert.rejects(service.route('/api/executor/send',{id:x.id,confirmedAccountId:'a'}));await assert.rejects(service.route('/api/executor/prepare',{taskId:'t',content:'再次'}));assert.equal(control.writes,1);}
});
test('作者不匹配、延迟和超时保留待核验，重查不会再次发送',async()=>{
 for(const mode of ['wrongAuthor','delay','timeout']){const {service,control,all}=fixture();control[mode]=true;const x=await service.route('/api/executor/prepare',{taskId:'t',content:'内容'});const result=await service.route('/api/executor/send',{id:x.id,confirmedAccountId:'a'});assert.equal(result.status,mode==='timeout'?'结果未知':'执行器报告成功');await service.route('/api/executor/verify',{id:x.id});assert.equal(all('event').filter(e=>e.action==='评论成功').length,0);assert.equal(control.writes,1);if(mode==='delay'){control.delay=false;assert.equal((await service.route('/api/executor/verify',{id:x.id})).status,'已核验成功');assert.equal(control.writes,1);}}
});
test('提交返回500也立即调用读取 API 核验已发送评论',async()=>{
 const {service,control}=fixture();
 control.apiErrorAfterWrite=true;
 const x=await service.route('/api/executor/prepare',{taskId:'t',content:'回复内容',kind:'reply'});
 const result=await service.route('/api/executor/send',{id:x.id,confirmedAccountId:'a'});
 assert.equal(result.status,'已核验成功');
 assert.equal(result.autoVerifyAttempts,1);
 assert.equal(result.nextVerificationAt,null);
 assert.equal(control.writes,1);
});
test('旧评论不能冒充本次结果，用户停止触达后禁止准备',async()=>{
 const {service,control}=fixture();control.rows=[{id:'old',content:'内容',userInfo:{userId:'platform-a'},createTime:1}];const x=await service.route('/api/executor/prepare',{taskId:'t',content:'内容'});assert.equal((await service.route('/api/executor/send',{id:x.id,confirmedAccountId:'a'})).status,'发送前失败');assert.equal(control.writes,0);control.blocked=true;await assert.rejects(service.route('/api/executor/prepare',{taskId:'t',content:'其他'}));
});

test('自动任务直接发布并回读，反复运行不会再次发布',async()=>{
 const {service,control,get,put,all}=fixture();
 const automatic={automatic:true};
 const workflow=installWorkflow({
  all,get,put,now:()=>new Date().toISOString(),isBlocked:()=>false,
  draft:async()=>({content:'帖子里没写具体课程安排。'}),
  prepare:body=>service.route('/api/executor/prepare',body,automatic),
  publish:id=>service.route('/api/executor/send',{id},automatic)
 });
 workflow.configure({enabled:true,accountId:'a',dailyDraftLimit:3});
 await workflow.tick();
 await workflow.tick();
 const [execution]=all('execution');
 assert.equal(execution.autoPublish,true);
 assert.equal(execution.kind,'reply');
 assert.equal(execution.commentId,'parent');
 assert.equal(execution.aiReview,undefined);
 assert.equal(execution.status,'已核验成功');
 assert.equal(get('workflow:u').status,'已触达');
 assert.equal(control.writes,1);
});

test('暂停期间保留自动评论，继续后只发送一次；自动流程不抢发人工草稿',async()=>{
 const {service,control,get,put,all}=fixture();
 const automatic={automatic:true};
 const execution=await service.route('/api/executor/prepare',{taskId:'t',content:'内容',kind:'reply'},automatic);
 let paused=true;
 const workflow=installWorkflow({
  all,get,put,now:()=>new Date().toISOString(),isBlocked:()=>false,eligible:()=>!paused,
  canPrepare:()=>false,publish:id=>service.route('/api/executor/send',{id},automatic)
 });
 workflow.configure({enabled:true,accountId:'a',dailyDraftLimit:3});
 await workflow.tick();
 assert.equal(control.writes,0);
 paused=false;
 await workflow.tick();
 await workflow.tick();
 assert.equal(control.writes,1);
 assert.equal(get(execution.id).status,'已核验成功');
});

test('自动回复跳过发帖人和普通学习问答，并校验目标与话术',async()=>{
 const {service,control,get,put}=fixture();
 const lead=get('l');
 const automatic={automatic:true};
 const draft={taskId:'t',kind:'reply',content:'试听时可以听听老师有没有当场纠音。'};
 for(const fields of [{sourceType:'note'},{noteAuthorId:lead.userId},{noteAuthorId:''}]){
  put('lead',{...lead,...fields});
  await assert.rejects(service.route('/api/executor/prepare',draft,automatic),/评论区留言/);
 }
 put('lead',{...lead,analysis:{...lead.analysis,demandType:'学习方法'}});
 await assert.rejects(service.route('/api/executor/prepare',draft,automatic),/选课意向/);
 put('lead',{...lead,content:'五十音怎么开始学呀'});
 await assert.rejects(service.route('/api/executor/prepare',draft,automatic),/选课意向/);
 put('lead',lead);
 for(const target of [{kind:'comment'},{commentId:'other'},{feedId:'other'}]){
  await assert.rejects(service.route('/api/executor/prepare',{...draft,...target},automatic),/评论区留言/);
 }
 for(const content of ['老师挺好的，可以推给你。','老师挺好，加 Ｖ～','私、信给你','价格暂时没有可报的标准。']){
  await assert.rejects(service.route('/api/executor/prepare',{...draft,content},automatic),/推销|客服/);
 }
 const execution=await service.route('/api/executor/prepare',draft,automatic);
 put('execution',{...execution,kind:'comment'});
 await assert.rejects(service.route('/api/executor/send',{id:execution.id},automatic),/评论区留言/);
 assert.equal(control.writes,0);
});

test('仅当前账号的确认亲历可用于自动回复，改动亲历后旧回复无法发送',async()=>{
 const {service,control,put,all,get}=fixture();
 const automatic={automatic:true};
 const experience='我现在跟着一位外教老师学日语。';
 const body={taskId:'t',kind:'reply',content:experience};
 const workflow=installWorkflow({all,get,put,now:()=>new Date().toISOString()});
 const base={enabled:true,accountId:'a',dailyDraftLimit:3};
 workflow.configure({...base,commentExperience:experience});
 assert.equal(workflow.configure(base).commentExperience,experience);
 await assert.rejects(service.route('/api/executor/prepare',{...body,content:'方便的话说下你的基础。'},automatic),/指导口吻/);
 const prepared=await service.route('/api/executor/prepare',body,automatic);
 assert.equal(prepared.content,experience);
 put('account',{id:'other',platformId:'platform-b'});
 assert.equal(workflow.configure({...base,accountId:'other',commentExperience:experience}).commentExperience,'');
 await assert.rejects(service.route('/api/executor/send',{id:prepared.id},automatic),/亲历已更新/);
 assert.equal(control.writes,0);
});
test('P0-02 MCP 只重试提交前 UI 失败，提交后未渲染立即回读',async()=>{
 for(const [detail,expected] of [['无法找到回复按钮: missing',2],['点击回复按钮失败: element detached',2],['无法找到回复输入框: missing',2],['回复提交后未在评论区渲染: 未发现新回复',1],['评论未确认成功：提交后未出现',1]]){
  let replies=0,reads=0;
  const {service}=fixture({fetcher:async(url,opts)=>{
   if(url.endsWith('/status'))return {ok:true,json:async()=>({success:true,data:{is_logged_in:true,user_id:'platform-a'}})};
   if(url.endsWith('/detail')){reads++;return {ok:true,json:async()=>({success:true,data:{comments:[]}})};}
   replies++;assert.equal(JSON.parse(opts.body).user_id,'u');return {ok:false,status:500,json:async()=>({error:'回复失败',details:detail})};
  }});
  const x=await service.route('/api/executor/prepare',{taskId:'t',kind:'reply',content:'回复内容'});
  const result=await service.route('/api/executor/send',{id:x.id,confirmedAccountId:'a'});
  assert.equal(replies,expected);assert.ok(result.error.includes(detail));assert.equal(result.status,'结果未知');
  assert.equal(reads,2);
  assert.ok(result.nextVerificationAt);
 }
});
test('总部确认等待期间客户停止触达时不提交',async()=>{
 let f;f=fixture({coordinator:{reserve:async()=>{},release:async()=>{},begin:async()=>{f.control.blocked=true;}}});
 const x=await f.service.route('/api/executor/prepare',{taskId:'t',kind:'reply',content:'回复'});
 const r=await f.service.route('/api/executor/send',{id:x.id,confirmedAccountId:'a'});
 assert.equal(f.control.writes,0);assert.equal(r.status,'发送前失败');
});
test('重启区分发送前和已开始提交，只有发送前自动恢复',()=>{
 const f=fixture();for(const [id,sendPhase] of [['before','preflight'],['during','submitting'],['legacy',undefined]])f.put('execution',{id,status:'发送中',sendPhase});
 installExecutor({...f,now:()=>new Date().toISOString()});
 assert.equal(f.get('before').status,'待发送');assert.equal(f.get('during').status,'结果未知');assert.equal(f.get('legacy').status,'结果未知');
});
test('准备后更新笔记凭据，发送前读取和提交都使用最新凭据',async()=>{
 const tokens=[];const f=fixture({fetcher:async(url,opts)=>{if(url.endsWith('/status'))return {ok:true,json:async()=>({success:true,data:{is_logged_in:true,user_id:'platform-a'}})};tokens.push(JSON.parse(opts.body).xsec_token);return {ok:true,json:async()=>({success:true,data:url.endsWith('/detail')?{comments:[]}:{}})};}});
 const x=await f.service.route('/api/executor/prepare',{taskId:'t',kind:'reply',content:'回复'});f.put('lead',{...f.get('l'),xsecToken:'fresh'});await f.service.route('/api/executor/send',{id:x.id,confirmedAccountId:'a'});assert.ok(tokens.length>=3);assert.ok(tokens.every(x=>x==='fresh'));
});

test('成功后重新核验必须读取平台，消失后不能沿用旧成功且不重发',async()=>{const f=fixture();const x=await f.service.route('/api/executor/prepare',{taskId:'t',kind:'reply',content:'回复'});await f.service.route('/api/executor/send',{id:x.id,confirmedAccountId:'a'});assert.equal(f.get(x.id).lastCommentVisible,true);f.control.rows=[];const missing=await f.service.route('/api/executor/verify',{id:x.id});assert.equal(missing.lastCommentVisible,false);assert.equal(missing.visibilityStatus,'本次读取未匹配');assert.equal(f.control.writes,1);const history=f.all('verification-evidence');assert.equal(history.length,2);assert.equal(history[0].matches.length,1);assert.equal(history[1].matches.length,0);});

test('抖音 checkLogin 退回 dy:session/cookie 兜底标识时不误报账号不一致，但真实不同数字 UID 仍拦截',async()=>{
 const rows=new Map(),get=id=>structuredClone(rows.get(id)?.body),all=k=>[...rows.values()].filter(x=>x.kind===k).map(x=>structuredClone(x.body)),put=(kind,body)=>{rows.set(body.id,{kind,body:structuredClone(body)});return body;};
 put('account',{id:'acc-dy',platform:'douyin',name:'林柚在东京',platformId:'2986720447695383',enabled:true});
 put('lead',{id:'l1',platform:'douyin',userId:'u1',name:'测试客户',feedId:'7323204960601132329',commentId:'7358131991630349106',sourceType:'comment',content:'求推荐日语网课',noteAuthorId:'author1',analysis:{value:'可跟进',intent:'高',demandType:'寻找机构'}});
 put('task',{id:'t1',leadId:'l1',userId:'u1',accountId:'acc-dy',status:'待处理'});
 let loginPid='dy:session',sentCount=0;
 const service=installExecutor({
  all,get,put,now:()=>'2026-11-26T08:40:00Z',
  douyinExec:{
   checkLogin:async()=>({loggedIn:true,platformId:loginPid,username:'林柚在东京'}),
   readThread:async()=>[],
   replyComment:async()=>{sentCount++;return {ok:true,cid:'7777777777'};}
  }
 });
 const x1=await service.route('/api/executor/prepare',{taskId:'t1',kind:'reply',content:'试听时可以带一道错题看老师能不能讲透。'});
 const r1=await service.route('/api/executor/send',{id:x1.id,confirmedAccountId:'acc-dy'});
 assert.equal(sentCount,1,'dy:session 兜底标识不应误触发 ACCOUNT_MISMATCH');
 assert.equal(r1.status,'已核验成功');
 assert.equal(r1.platformId,'2986720447695383');

 put('lead',{id:'l2',platform:'douyin',userId:'u2',name:'测试客户2',feedId:'7323204960601132330',commentId:'7358131991630349107',sourceType:'comment',content:'同问网课',noteAuthorId:'author1',analysis:{value:'可跟进',intent:'高',demandType:'寻找机构'}});
 put('task',{id:'t2',leadId:'l2',userId:'u2',accountId:'acc-dy',status:'待处理'});
 loginPid='9999999999999999';
 const x2=await service.route('/api/executor/prepare',{taskId:'t2',kind:'reply',content:'可以先听两节试听课对比一下节奏。'});
 const r2=await service.route('/api/executor/send',{id:x2.id,confirmedAccountId:'acc-dy'});
 assert.equal(sentCount,1,'真实不同数字 UID 必须拦截发送');
 assert.equal(r2.status,'发送前失败');
 assert.match(r2.error,/不一致/);
});

test('抖音已核验评论巡检返回空列表时不误判为不可见',async()=>{
 const rows=new Map(),get=id=>structuredClone(rows.get(id)?.body),all=k=>[...rows.values()].filter(x=>x.kind===k).map(x=>structuredClone(x.body)),put=(kind,body)=>{rows.set(body.id,{kind,body:structuredClone(body)});return body;};
 put('account',{id:'acc-dy',platform:'douyin',platformId:'2986720447695383',enabled:true});
 put('lead',{id:'l1',platform:'douyin',userId:'u1',feedId:'v1',commentId:'c1',sourceType:'comment',content:'求推荐',noteAuthorId:'au',analysis:{value:'可跟进',intent:'高',demandType:'寻找机构'}});
 put('execution',{id:'x1',platform:'douyin',taskId:'t1',leadId:'l1',accountId:'acc-dy',feedId:'v1',commentId:'c1',kind:'reply',status:'已核验成功',verifiedCommentId:'7711980844567315226',lastCommentVisible:true});
 const service=installExecutor({all,get,put,now:()=>'2026-11-26T09:06:00Z',douyinExec:{readThread:async()=>[]}});
 await service.route('/api/executor/replies',{id:'x1'});
 assert.equal(get('x1').lastCommentVisible,true,'接口返回 0 条时不应把已核验成功误判为不可见');
});

for(const platform of ['douyin','xhs']){
 const engineKey=platform==='douyin'?'douyinExec':'xhsExec';
 const content='试听时可以带一道错题看老师能不能讲透。';
 const setup=options=>{
  const f=fixture(options);
  f.put('lead',{...f.get('l'),platform});
  f.put('account',{...f.get('a'),platform});
  return f;
 };
 const publish=async f=>{
  const draft=await f.service.route('/api/executor/prepare',{taskId:'t',kind:'reply',content});
  return f.service.route('/api/executor/send',{id:draft.id,confirmedAccountId:'a'});
 };
 test(`P0-04 ${platform} 官方回执延迟复核账号可见性并调用独立核验`,async()=>{
  let time=Date.parse('2026-11-26T08:00:00Z'),writes=0,reads=0,independent=0;
  const options={
   now:()=>new Date(time).toISOString(),
   independentRead:async receipt=>{
    independent++;
    assert.equal(receipt.verifiedCommentId,'new-cid');
    return {visible:false,complete:true};
   },
   [engineKey]:{
    checkLogin:async()=>({loggedIn:true,platformId:'platform-a'}),
    readThread:async()=>{reads++;return writes?[{id:'new-cid',content,parentId:'parent',create_time:Date.parse('2026-11-26T08:00:00Z')}]:[];},
    replyComment:async()=>{writes++;return {cid:'new-cid'};}
   }
  };
  const f=setup(options);
  f.put('config',{id:'automation-config',enabled:false,intervalMinutes:10,maxPerRun:3,lookbackDays:7});
  const sent=await publish(f);
  assert.equal(sent.status,'已核验成功');
  assert.equal(sent.visibilityAuditStartedAt,options.now());
  assert.equal(sent.nextVisibilityAuditAt,'2026-11-26T08:02:00.000Z');
  assert.equal(sent.lastCommentVisible,undefined);
  const automation=installAutomation({...f,now:options.now,executor:f.service});
  assert.equal((await automation.tick()).checked,0);
  time+=120000;
  assert.equal((await automation.tick()).checked,1);
  assert.equal(reads,2);
  assert.equal(independent,1);
  assert.equal(writes,1);
  assert.equal(f.get(sent.id).lastCommentVisible,true);
  assert.equal(f.get(sent.id).independentVisible,false);
  assert.equal(f.get(sent.id).visibilityAuditCount,1);
  assert.equal(f.get(sent.id).nextVisibilityAuditAt,'2026-11-26T08:07:00.000Z');
 });

 test(`P0-07 ${platform} 实时防止本账号重复和团队撞车，预读异常降级放行不阻断自动化`,async()=>{
  for(const scenario of [
   {rows:[{id:'old',content,parentId:'parent',user_info:{user_id:'platform-a'}}],error:/已发布相同正文/},
   {rows:[{id:'team-reply',content:'另一条正文',parentId:'parent',user_info:{user_id:'peer'}}],error:/团队账号已在该评论下回复/}
  ]){
   let began=0,writes=0,released=0;
   const f=setup({
    coordinator:{reserve:async()=>{},begin:async()=>{began++;},release:async()=>{released++;}},
    [engineKey]:{
     checkLogin:async()=>({loggedIn:true,platformId:'platform-a'}),
     readThread:async({preflight,commentId})=>{
      assert.equal(preflight,true);
      assert.equal(commentId,'parent');
      return scenario.rows;
     },
     replyComment:async()=>{writes++;}
    }
   });
   f.put('team-sync-roster',{id:'team-sync-roster',accounts:[{platformId:'peer'}]});
   const result=await publish(f);
   assert.equal(result.status,'发送前失败');
   assert.match(result.error,scenario.error);
   assert.deepEqual({began,writes,released},{began:0,writes:0,released:1});
  }
  // 预读瞬态失败时降级放行，不阻断自动化发送
  let degradedWrites=0;
  const df=setup({
   [engineKey]:{
    checkLogin:async()=>({loggedIn:true,platformId:'platform-a'}),
    readThread:async()=>{throw Error('评论读取失败');},
    replyComment:async()=>{degradedWrites++;return {ok:true,cid:'degraded-cid'};}
   }
  });
  const degraded=await publish(df);
  assert.equal(degradedWrites,1);
  assert.equal(degraded.status,'已核验成功');
 });

 test(`P0-07 ${platform} 核验排除发送前已有的评论 ID`,async()=>{
  const time=Date.parse('2026-11-26T08:00:00Z');
  const old={id:'old',content,parentId:'parent',create_time:time,user_info:{user_id:'previous-author'}};
  let writes=0;
  const f=setup({
   now:()=>new Date(time).toISOString(),
   [engineKey]:{
    checkLogin:async()=>({loggedIn:true,platformId:'platform-a'}),
    readThread:async({preflight})=>preflight?[old]:[{...old,user_info:{user_id:'platform-a'}}],
    replyComment:async()=>{writes++;return {ok:true};}
   }
  });
  const result=await publish(f);
  assert.equal(writes,1);
  assert.deepEqual(result.beforeIds,['old']);
  assert.equal(result.status,'执行器报告成功');
  assert.equal(result.verifiedCommentId,'');
  assert.match(result.verificationError,/暂未找到唯一匹配/);
 });
}

test('executor 底层全局硬拦截：同账号在同一篇帖子/视频下默认最多评论 1 条',async()=>{
 const rows=new Map(),get=id=>structuredClone(rows.get(id)?.body),all=k=>[...rows.values()].filter(x=>x.kind===k).map(x=>structuredClone(x.body)),put=(kind,body)=>{rows.set(body.id,{kind,body:structuredClone(body)});return body;};
 put('account',{id:'acc-dy',platform:'douyin',name:'林柚在东京',platformId:'2986720447695383',enabled:true});
 put('lead',{id:'l1',platform:'douyin',userId:'u1',name:'客户A',feedId:'feed-same',commentId:'c1',sourceType:'comment',content:'求推荐日语课',noteAuthorId:'author1',analysis:{value:'可跟进',intent:'高',demandType:'寻找机构'}});
 put('lead',{id:'l2',platform:'douyin',userId:'u2',name:'客户B',feedId:'feed-same',commentId:'c2',sourceType:'comment',content:'同求日语老师',noteAuthorId:'author1',analysis:{value:'可跟进',intent:'高',demandType:'寻找机构'}});
 put('task',{id:'t1',leadId:'l1',userId:'u1',accountId:'acc-dy',status:'待处理'});
 put('task',{id:'t2',leadId:'l2',userId:'u2',accountId:'acc-dy',status:'待处理'});
 const service=installExecutor({
  all,get,put,now:()=>'2026-11-30T03:30:00Z',
  douyinExec:{
   checkLogin:async()=>({loggedIn:true,platformId:'2986720447695383',username:'林柚在东京'}),
   readThread:async()=>[],
   replyComment:async()=>({ok:true,cid:'cid-1'})
  }
 });
 const x1=await service.route('/api/executor/prepare',{taskId:'t1',kind:'reply',content:'试听时可以直接看老师怎么拆真题和纠发音，思路清楚特别省事~'});
 await service.route('/api/executor/send',{id:x1.id,confirmedAccountId:'acc-dy'});
 await assert.rejects(
  ()=>service.route('/api/executor/prepare',{taskId:'t2',kind:'reply',content:'零基础前期把五十音和声调打牢，后面跟课会轻松很多~'}),
  /防刷屏拦截：该账号已在同一篇帖子\/视频下评论过/
 );
});

test('小红书已有官方 cid 的二级楼中楼回复在延迟复核折叠时保留已核验成功，不误降级为结果未知',async()=>{
 const rows=new Map(),get=id=>structuredClone(rows.get(id)?.body),all=k=>[...rows.values()].filter(x=>x.kind===k).map(x=>structuredClone(x.body)),put=(kind,body)=>{rows.set(body.id,{kind,body:structuredClone(body)});return body;};
 put('account',{id:'acc-xhs',platform:'xhs',name:'林柚',platformId:'uid-xhs',enabled:true});
 put('lead',{id:'l1',platform:'xhs',userId:'u1',name:'桃子酱',feedId:'note-1',xsecToken:'tok-1',commentId:'c1',sourceType:'comment',content:'求分享',noteAuthorId:'author1',analysis:{value:'可跟进',intent:'高',demandType:'学习方法'}});
 put('execution',{id:'x1',platform:'xhs',taskId:'t1',leadId:'l1',accountId:'acc-xhs',feedId:'note-1',xsecToken:'tok-1',commentId:'c1',kind:'reply',content:'测试回复内容',status:'已核验成功',verifiedCommentId:'cid-official-1',autoVerifyAttempts:3,startedAt:'2026-11-30T03:00:00Z',finishedAt:'2026-11-30T03:00:10Z'});
 const service=installExecutor({
  all,get,put,now:()=>'2026-11-30T03:30:00Z',
  xhsExec:{
   checkLogin:async()=>({loggedIn:true,platformId:'uid-xhs'}),
   readThread:async()=>[{id:'other-1',content:'其他一级评论',createTime:Date.parse('2026-11-30T02:00:00Z'),userInfo:{userId:'u9'}}]
  }
 });
 const verified=await service.route('/api/executor/verify',{id:'x1'});
 assert.equal(verified.status,'已核验成功');
 assert.equal(verified.visibilityStatus,'楼中楼折叠未展开');
 assert.equal(verified.verificationError,'');
});
