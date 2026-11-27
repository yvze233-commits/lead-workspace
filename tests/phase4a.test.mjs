import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,renameSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {CDPClient} from '../src/cdp-browser.mjs';
import {accountRouting} from '../src/account-routing.mjs';
import {assertCommentStyle} from '../src/comment-style.mjs';
import {hasCourseIntent,isLowValueComment} from '../src/contact-policy.mjs';
import {assertSeedingContentSafe,buildSeedingPlan,installMatrixSeeding} from '../src/matrix-seeding.mjs';
import {installLogShipper} from '../src/log-shipper.mjs';
import {sanitizeReport} from '../src/report-redaction.mjs';
import {installSchedules} from '../src/schedules.mjs';
import {restartBackoff} from '../src/service-lifecycle.mjs';

const at='2026-11-27T09:00:00.000Z',now=()=>at;
function store(){
 const records=new Map();
 return {all:kind=>[...records.values()].filter(entry=>entry.kind===kind).map(entry=>entry.data),get:id=>records.get(id)?.data,put(kind,data){records.set(data.id,{kind,data});return data;}};
}

test('P1-04 退避有上限，稳定运行后恢复首档',()=>{
 const next=restartBackoff();
 assert.deepEqual(Array.from({length:7},()=>next(Date.now())),[5000,10000,20000,40000,80000,120000,120000]);
 assert.equal(next(Date.now()-61000),5000);
});

test('P1-05 UTF-8 字符跨批次边界且发生轮转时不丢行，按确认字节推进',async()=>{
 const dataDir=mkdtempSync(path.join(tmpdir(),'lead-log-4a-'));
 mkdirSync(path.join(dataDir,'logs'));
 const file=path.join(dataDir,'logs','app.log');
 const prefix='line\n'.repeat(Math.floor(65535/5));
 const tail='末尾中文\n';
 writeFileSync(file,prefix+tail);
 const db=store(),batches=[];
 const shipper=installLogShipper({...db,root:dataDir,dataDir,now,config:()=>({enabled:true,token:'fixture',deviceId:'fixture',url:'http://127.0.0.1:8780/api/ingest'}),fetcher:async(_url,request)=>{
  const {entries}=JSON.parse(request.body);
  batches.push(entries);
  if(batches.length===1){renameSync(file,file+'.1');writeFileSync(file,'新日志\n');}
  return {ok:true,json:async()=>({accepted:entries.length})};
 }});
 const result=await shipper.flush({force:true});
 assert.equal(result.sent,65535/5+2);
 assert.deepEqual(batches.flat().slice(-2).map(row=>row.msg),['末尾中文','新日志']);
 assert.equal(batches.flat().at(-1).seq,result.sent);
 assert.equal(db.get('log-shipper-state').offsets.app,Buffer.byteLength('新日志\n'));
});

test('P1-06 共享对象不被误删，循环和代理凭证被脱敏',()=>{
 const shared={ok:true};
 const input={shared,repeat:shared,token:'plain-token',password:'password-value',nested:{proxyUrl:'socks5://worker:proxy-pass@127.0.0.1:9000'},log:'请求 http://127.0.0.1:8770，连接超时',links:['trojan://bridge-pass@127.0.0.1:443','https://example.com/hook?key=hook-secret&keep=yes']};
 input.self=input;
 const clean=sanitizeReport(input),text=JSON.stringify(clean);
 assert.deepEqual(clean.shared,clean.repeat);
 assert.equal(clean.self,null);
 assert.match(text,/keep=yes/);
 assert.equal(clean.nested.proxyUrl,'socks5://127.0.0.1:9000');
 assert.equal(clean.log,'请求 http://127.0.0.1:8770，连接超时');
 assert.doesNotMatch(text,/plain-token|password-value|proxy-pass|bridge-pass|hook-secret/);
});

test('P1-08 CDP 连接超时关闭 socket，发送异常和断开清理待处理操作',async()=>{
 class FakeSocket extends EventTarget{
  readyState=1;
  close(){this.readyState=3;this.dispatchEvent(new Event('close'));}
  send(){if(this.failSend)throw Error('mock send');}
 }
 const socket=new FakeSocket(),client=new CDPClient('ws://127.0.0.1/',{socketFactory:()=>socket});
 await assert.rejects(client.connect(10),/超时/);
 assert.equal(socket.readyState,3);
 const connected=new FakeSocket(),active=new CDPClient('ws://127.0.0.1/',{socketFactory:()=>connected});
 const ready=active.connect();connected.dispatchEvent(new Event('open'));await ready;
 connected.failSend=true;
 await assert.rejects(active.send('Page.enable'),/mock send/);
 assert.equal(active.pending.size,0);
 connected.failSend=false;
 const pending=active.send('Page.navigate');connected.close();
 await assert.rejects(pending,/已断开/);
 assert.equal(active.pending.size,0);
});

test('P1-10 同语种账号按单帖负载分摊，熔断不连坐或变更已绑定归属',()=>{
 const accounts=['a','b'].map(id=>({id,language:'ja',platformId:'xhs:'+id}));
 const executions=[{accountId:'a',feedId:'post',status:'待发送',createdAt:at}];
 const db=store(),lead={content:'求推荐日语老师',feedId:'post',userId:'learner'};
 for(const account of accounts)db.put('account',account);
 const route=(time=at)=>accountRouting({accounts,executions,get:db.get,config:{maxCommentsPerFeed:1},at:time});
 assert.equal(route().resolve(lead),'b');
 executions.push({accountId:'b',status:'发送前失败',error:'触发安全验证',createdAt:at}, {accountId:'a',status:'已核验成功',finishedAt:'2026-11-27T09:01:00.000Z'});
 assert.equal(route().resolve(lead),'a');
 db.put('customer',{id:'customer:learner',ownerAccountId:'b'});
 assert.equal(route().resolve(lead),'');
 assert.equal(route('2026-11-27T09:16:00.000Z').resolve(lead),'b');
 executions.push({accountId:'b',status:'已核验成功',finishedAt:'2026-11-27T09:02:00.000Z'});
 assert.equal(route('2026-11-27T09:03:00.000Z').resolve(lead),'b');
});

test('P1-10 两个平台可独立调度，持久化的 dispatchToken 不重发',async()=>{
 const db=store();
 let finishXhs;
 const xhsPending=new Promise(resolve=>{finishXhs=resolve;});
 const calls=[];
 const schedules=installSchedules({...db,now,collector:{async route(_url,body){calls.push(body);if(body.provider==='executor')await xhsPending;return {id:`run-${body.provider}`};}}});
 assert.throws(()=>schedules.save({intervalMinutes:30}),/采集计划/);
 for(const provider of ['executor','douyin'])db.put('collection-schedule',{id:provider,plan:{provider},enabled:true,intervalMinutes:30,nextRunAt:at});
 const first=schedules.tick();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(db.get('douyin').lastCollectionId,'run-douyin');
 await schedules.tick();
 assert.equal(calls.length,2);
 finishXhs();await first;
 db.put('collection',{id:'landed',dispatchToken:'prior-token',provider:'douyin',status:'运行中'});
 db.put('collection-schedule',{...db.get('douyin'),pendingDispatch:{token:'prior-token',at}});
 await schedules.tick();
 assert.equal(db.get('douyin').lastCollectionId,'landed');
 assert.equal(calls.length,2);
});

test('P1-11 仅拦明确红线，保留预算讨论、课时和个人体验',()=>{
 for(const content of ['冲・鸭教育','去公，证处看看','看主 页','点头 像','留ｖ 信','只要3980元','我们的正式课学费为3980元'])assert.throws(()=>assertCommentStyle(content),Error);
 assert.throws(()=>assertCommentStyle('这样适合你吗？😄[笑哭]',{automatic:true}),/自然回应/);
 for(const content of ['我之前预算三千左右，先对比了试听','我当时花了3980元，课时安排挺紧凑','合同里写了不达标赔三倍','我上的是每周10分钟的口语对练'])assert.doesNotThrow(()=>assertCommentStyle(content,{automatic:true}));
 assert.equal(isLowValueComment('谢、谢分享！[笑哭]'),true);
 const analysis={value:'可跟进',intent:'高',identity:'潜在学员',demandType:'寻找机构',evidence:'求推荐'};
 assert.equal(hasCourseIntent({content:'日语N2求推荐代、考',analysis}),false);
 assert.equal(hasCourseIntent({content:'日语N2求推荐老师',analysis}),true);
});

test('P1-12 执行中不可重发，重启后仅继续无失败依赖的步骤',async()=>{
 const db=store(),account={id:'slot',name:'账号',platform:'douyin'};
 db.put('account',account);
 let complete;
 const pending=new Promise(resolve=>{complete=resolve;});
 const calls=[];
 const deps={...db,now,douyinExec:{replyComment:async options=>{calls.push(options);return pending;}}};
 const matrix=installMatrixSeeding(deps);
 const step=(content,replyToStep)=>({content,replyToStep,accountId:account.id,scheduledAt:at});
 const steps=[step('这类课要先试听',0),step('我试听时主要听纠音',1),step('节奏也挺重要',0)];
 const plan=matrix.create({url:'https://www.douyin.com/video/7564340532664896827',steps});
 const sending=matrix.executeStep(plan.id,1);
 assert.equal((await matrix.executeStep(plan.id,1)).alreadyRunning,true);
 complete({cid:'receipt-1'});
 assert.equal((await sending).commentId,'receipt-1');
 await matrix.executeStep(plan.id,2);
 assert.equal(calls.at(-1).replyId,'receipt-1');
 const crashed=matrix.create({url:plan.url||'https://www.douyin.com/video/7564340532664896827',steps});
 db.put('seeding-plan',{...crashed,steps:[{...crashed.steps[0],status:'执行中'},...crashed.steps.slice(1)]});
 const restarted=installMatrixSeeding({...deps,douyinExec:{replyComment:async options=>{calls.push(options);return {cid:'new-receipt'};}}});
 assert.deepEqual(db.get(crashed.id).steps.map(item=>item.status),['结果未知','待执行','待执行']);
 await assert.rejects(restarted.executeStep(crashed.id,1),/不能重复提交/);
 await restarted.executeStep(crashed.id,3);
 assert.equal(db.get(crashed.id).status,'结果未知');
 assert.throws(()=>assertSeedingContentSafe('公、证 处'),/红线/);
 assert.throws(()=>buildSeedingPlan({url:'https://www.douyin.com/video/7564340532664896827',customSteps:[{content:'经验分享',scheduledAt:'broken'}]}),/执行时间无效/);
});
