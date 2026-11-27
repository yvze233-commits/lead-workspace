import {randomUUID} from 'node:crypto';
// Only direct, explicitly identifiable replies count as responses to our action.
export function recordReplies({execution:x,rows,all,get,put,now,onLead=()=>{}}){
 let added=0;
 for(const c of rows){
  if(!c||c.hidden===true||c.is_hidden===true||c.visible===false||c.status===2)continue;
  const id=String(c.id||c.comment_id||''),author=c.userInfo||c.user_info||{},uid=String(author.userId||author.user_id||'');
  const explicit=String(c.targetComment?.id||c.target_comment?.id||c.targetCommentId||c.target_comment_id||'');
  const matches=explicit?explicit===x.verifiedCommentId:(x.kind!=='reply'&&c.parentId===x.verifiedCommentId);
  if(!id||!uid||!matches||uid===(x.platformId||get(x.accountId)?.platformId)||!c.content)continue;
  const eventId='platform-reply:'+id;if(get(eventId))continue;
  const rawStamp=c.createTime??c.create_time;
  const stamp=Number(rawStamp);
  const ms=Number.isFinite(stamp)&&stamp>0?(stamp<1e12?stamp*1000:stamp):Date.parse(String(rawStamp||''));
  if(!Number.isFinite(ms)||Math.abs(ms)>8.64e15||ms<Date.parse(x.startedAt)-5000)continue;
  let isoAt='';
  try{isoAt=new Date(ms).toISOString();}catch{continue;}
  const isDouyin=x.platform==='douyin',prefix=isDouyin?'dy':'xhs';
  let lead=all('lead').find(l=>l.sourceId===prefix+':comment:'+id);
  if(!lead){lead={id:randomUUID(),platform:isDouyin?'douyin':'xhs',userId:uid,name:author.nickname||author.nickName||uid,sourceId:prefix+':comment:'+id,content:c.content,context:x.content,feedId:x.feedId,xsecToken:x.xsecToken,commentId:id,sourceType:'comment',url:(isDouyin?'https://www.douyin.com/video/':'https://www.xiaohongshu.com/explore/')+x.feedId,createdAt:now(),status:'待处理',analysis:null};put('lead',lead);}
  put('event',{id:eventId,taskId:x.taskId,leadId:lead.id,accountId:x.accountId,executionId:x.id,relatedEventId:'verified-comment:'+x.verifiedCommentId,channel:'comment',commentId:id,responderUserId:uid,action:'收到回复',note:c.content,source:'平台自动读取',at:isoAt,observedAt:now()});
  const saved=get('customer:'+uid),terminal=['已拒绝','已成交','已流失'];
  if(!terminal.includes(saved?.stage)&&!all('lead').some(l=>l.userId===uid&&['已拒绝','已成交'].includes(l.status))){if(!saved||['待判断','可跟进','已触达'].includes(saved.stage))put('customer',{...saved,id:'customer:'+uid,userId:uid,stage:'已回复',tags:saved?.tags||[],nextFollowAt:saved?.nextFollowAt||'',updatedAt:now()});}
  put('execution',{...get(x.id),id:x.id,lastActivityAt:now()});
  if(!terminal.includes(get('customer:'+uid)?.stage))onLead(lead.id);
  added++;
 }
 return added;
}
export function installAutomation({all,get,put,now,executor}){
 let running=false;
 const config=()=>get('automation-config')||{id:'automation-config',enabled:true,intervalMinutes:10,maxPerRun:3,lookbackDays:7};
 const settled=x=>x.lastCommentVisible===true&&!x.verificationError&&!x.visibilityReadError&&!x.independentReadError&&(x.independentVisible===undefined||x.independentVisible===true);
 // Retire redundant audits from older versions after a successful delayed read.
 for(const x of all('execution'))if(x.nextVisibilityAuditAt&&x.visibilityAuditCount>0&&settled(x))put('execution',{...x,nextVisibilityAuditAt:null});
 const unsettled=x=>['结果未知','执行器报告成功'].includes(x.status);
 const due=(at,force)=>force||!at||!Number.isFinite(Date.parse(at))||Date.parse(at)<=Date.parse(now());
 async function tick(force=false){
  const cfg=config();if(running)return {skipped:true};
  if(executor.isReading?.()||all('execution').some(x=>x.status==='发送中'))return {skipped:true,reason:'浏览器正在执行评论操作，稍后读取'};
  running=true;let checked=0,replies=0,errors=0;
  try{
   const executions=all('execution');
   const awaiting=executions.filter(x=>unsettled(x)&&!x.verificationClosedAt);
   const pending=awaiting.filter(x=>due(x.nextVerificationAt,force)).sort((a,b)=>(a.lastVerifiedAt||'').localeCompare(b.lastVerifiedAt||''));
   const repliesDue=cfg.enabled?executions.filter(x=>x.status==='已核验成功'&&!x.nextVisibilityAuditAt&&(!x.monitorStoppedAt||force)&&
    Date.parse(x.lastActivityAt||x.createdAt)>Date.parse(now())-cfg.lookbackDays*86400000&&due(x.nextMonitorAt,force))
    .sort((a,b)=>(a.feedId||'').localeCompare(b.feedId||'')||(a.lastMonitorAt||'').localeCompare(b.lastMonitorAt||'')):[];
   const hasDueSends=executions.some(x=>x.status==='待发送'&&due(x.nextSendAt,false));
   const audits=(!force&&hasDueSends)||cfg.visibilityAuditEnabled===false?[]:executions.filter(x=>x.status==='已核验成功'&&x.nextVisibilityAuditAt&&due(x.nextVisibilityAuditAt,force));
   const auditIds=new Set(audits.map(x=>x.id));
   const repliesOnly=repliesDue.filter(x=>!auditIds.has(x.id));
   const verifyQueue=[...pending,...audits];
   let candidates;
   if(repliesOnly.length&&cfg.maxPerRun>=2&&verifyQueue.length>=cfg.maxPerRun){
    candidates=[...verifyQueue.slice(0,cfg.maxPerRun-1),repliesOnly[0]];
   }else{
    candidates=[...verifyQueue,...repliesOnly].slice(0,cfg.maxPerRun);
   }
   for(const x of candidates){
    if(all('execution').some(e=>e.status==='发送中'))break;
    checked++;let error='';
    if(auditIds.has(x.id)){let success=false;try{const result=await executor.route('/api/executor/verify',{id:x.id});replies+=result?.addedReplies||0;success=settled(result);if(!success)errors++;}catch(e){errors++;put('execution',{...get(x.id),visibilityReadError:e.message});}const latest=get(x.id),count=(latest.visibilityAuditCount||0)+1;put('execution',{...latest,visibilityAuditCount:count,nextVisibilityAuditAt:!success&&count<3?new Date(Date.parse(now())+(count===1?300000:900000)).toISOString():null,lastMonitorAt:now(),nextMonitorAt:new Date(Date.parse(now())+cfg.intervalMinutes*60000).toISOString()});continue;}
    if(unsettled(x)){
     try{const result=await executor.route('/api/executor/verify',{id:x.id});replies+=result?.addedReplies||0;if(result.status!=='已核验成功')errors++;}
     catch(e){errors++;const latest=get(x.id),failures=(latest.verificationRequestFailures||0)+1;put('execution',{...latest,verificationRequestFailures:failures,lastVerifiedAt:now(),monitorError:e.message,nextVerificationAt:new Date(Date.parse(now())+Math.min(300000,15000*2**Math.min(failures,5))).toISOString()});}
     continue;
    }
    let added=0;
    try{const result=await executor.route('/api/executor/replies',{id:x.id});added=result.added||0;replies+=added;}
    catch(e){error=e.message;errors++;}
    const latest=get(x.id),failures=error?(latest.monitorFailures||0)+1:0;
    const quiet=added?0:(latest.quietMonitorCount||0)+1,missing=!error&&latest.lastCommentVisible===false?(latest.missingMonitorCount||0)+1:0;
    const stopped=missing>=3;
    put('execution',{...latest,lastMonitorAt:now(),monitorError:error,monitorFailures:failures,quietMonitorCount:quiet,missingMonitorCount:missing,monitorStoppedAt:stopped?now():null,nextMonitorAt:stopped?null:new Date(Date.parse(now())+cfg.intervalMinutes*60000*(error?Math.min(8,2**failures):Math.min(6,2**quiet))).toISOString()});
   }
   if(checked)put('automation-run',{id:'automation-last',at:now(),checked,replies,errors});return {checked,replies,errors};
  }finally{running=false;}
 }
 return {tick,state:()=>({automation:{...config(),running,lastRun:get('automation-last'),exceptions:all('execution').filter(x=>x.monitorError).map(x=>({id:x.id,accountId:x.accountId,error:x.monitorError,nextAttemptAt:unsettled(x)?x.nextVerificationAt:x.nextMonitorAt}))}}),configure(b){const prev=config(),intervalMinutes=Number(b.intervalMinutes),maxPerRun=Number(b.maxPerRun),lookbackDays=Number(b.lookbackDays);if(!Number.isInteger(intervalMinutes)||intervalMinutes<2||intervalMinutes>1440||!Number.isInteger(maxPerRun)||maxPerRun<1||maxPerRun>20||!Number.isInteger(lookbackDays)||lookbackDays<1||lookbackDays>30)throw Error('巡检间隔2–1440分钟，每轮1–20条，回看1–30天');const visibilityAuditEnabled=b.visibilityAuditEnabled!==undefined?b.visibilityAuditEnabled!==false:prev.visibilityAuditEnabled!==false;const visibilityAuditDelayMs=b.visibilityAuditDelayMs!==undefined?Math.max(10000,Number(b.visibilityAuditDelayMs)||120000):prev.visibilityAuditDelayMs;return put('config',{id:'automation-config',enabled:!!b.enabled,intervalMinutes,maxPerRun,lookbackDays,visibilityAuditEnabled,...(visibilityAuditDelayMs!==undefined?{visibilityAuditDelayMs}:{})});}};
}
