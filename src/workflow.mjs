import {evidenceVersion,hasCourseIntent,isCommentReplyTarget,leadPriorityScore} from './contact-policy.mjs';
import {commentProfile,experienceMaxLength,detectCommentScenario} from './comment-style.mjs';
import {getTeamRoster} from './whitelist.mjs';
import {randomUUID} from 'node:crypto';
export function installWorkflow({all,get,put,now,isBlocked,draft,prepare,publish,canPrepare=()=>true,eligible=()=>true,selectCampaign=()=>undefined}) {
 let running=false;
 const defaultPerFeed=process.env.NODE_ENV==='test'?0:1;
 const config=()=>{const c=get('workflow-config')||{};return {id:'workflow-config',enabled:!!c.enabled,accountId:c.accountId||'',dailyDraftLimit:c.dailyDraftLimit??0,commentExperience:c.commentExperience||'',minIntervalSeconds:c.minIntervalSeconds??0,maxIntervalSeconds:c.maxIntervalSeconds??0,maxCommentsPerFeed:c.maxCommentsPerFeed??defaultPerFeed,activeHoursEnabled:!!c.activeHoursEnabled,activeStartHour:c.activeStartHour??9,activeEndHour:c.activeEndHour??22};};
 const feedTouchCount=(accountId,feedId,excludeExecutionId='')=>{
  if(!accountId||!feedId)return 0;
  return all('execution').filter(x=>x.id!==excludeExecutionId&&x.accountId===accountId&&x.feedId===feedId&&['待发送','发送中','结果未知','执行器报告成功','已核验成功'].includes(x.status)).length;
 };
 const feedSentCount=(accountId,feedId,excludeExecutionId='')=>{
  if(!accountId||!feedId)return 0;
  return all('execution').filter(x=>x.id!==excludeExecutionId&&x.accountId===accountId&&x.feedId===feedId&&['发送中','结果未知','执行器报告成功','已核验成功'].includes(x.status)).length;
 };
 const isTeamFeedFull=feedId=>{
  if(!feedId)return false;
  const sp=(getTeamRoster(get).sharedHotPosts||[]).find(p=>p.feedId===feedId);
  return Boolean(sp&&sp.maxTeamComments>0&&Number(sp.teamCommentCount||0)>=sp.maxTeamComments);
 };
 const day=t=>new Date(t).toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
 const bjHour=t=>Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',hour12:false}).format(new Date(t)))%24;
 const inActiveHours=(c=config(),t=now())=>{
  if(!c.activeHoursEnabled)return true;
  const h=bjHour(t),start=Number(c.activeStartHour??9),end=Number(c.activeEndHour??22);
  return start<=end?(h>=start&&h<=end):(h>=start||h<=end);
 };
 const pace=()=>get('workflow-pace')||{id:'workflow-pace',lastPublishedAt:'',nextPublishAt:''};
 const isPaceCooling=(c=config(),t=now())=>{
  if((c.maxIntervalSeconds||0)<=0)return false;
  const next=Date.parse(pace().nextPublishAt||'');
  return Number.isFinite(next)&&next>Date.parse(t);
 };
 const markPublished=(c=config(),t=now())=>{
  const min=Math.max(0,Number(c.minIntervalSeconds)||0),max=Math.max(min,Number(c.maxIntervalSeconds)||0);
  const delaySec=max>0?Math.round(min+Math.random()*(max-min)):0;
  put('config',{id:'workflow-pace',lastPublishedAt:t,nextPublishAt:delaySec>0?new Date(Date.parse(t)+delaySec*1000).toISOString():''});
 };
 function lastAccountActivityAt(accountId){
  let last='';
  for(const x of all('execution')){
   if(x.accountId===accountId&&x.status!=='已取消'){
    const t=String(x.finishedAt||x.createdAt||'');
    if(t>last)last=t;
   }
  }
  return last;
 }
 function resolveAccountId(lead){
  const isDy=lead.platform==='douyin';
  const isDyAcc=a=>a?.platform==='douyin'||String(a?.platformId||'').startsWith('dy:');
  const ownerId=get('customer:'+lead.userId)?.ownerAccountId;
  if(ownerId&&get(ownerId)?.platformId&&get(ownerId)?.enabled!==false&&isDy===isDyAcc(get(ownerId)))return ownerId;
  const pool=all('account').filter(a=>a.platformId&&isDy===isDyAcc(a)&&a.enabled!==false);
  if(!pool.length)return '';
  const hasRoutingConfig=pool.length>1||pool.some(a=>(a.language&&a.language!=='all')||(a.slot&&a.slot!=='default')||a.proxyUrl||a.persona);
  if(hasRoutingConfig){
   const sc=detectCommentScenario(lead.content,lead.context);
   const lang=sc.language;
   const langMatched=(lang==='ko'||lang==='ja')?pool.filter(a=>a.language===lang):[];
   const fallbackPool=pool.filter(a=>!a.language||a.language==='all');
   const candidates=langMatched.length?langMatched:(fallbackPool.length?fallbackPool:pool);
   const perFeed=config().maxCommentsPerFeed||0;
   const sorted=[...candidates].sort((a,b)=>{
    const fa=perFeed>0&&lead.feedId?feedTouchCount(a.id,lead.feedId):0;
    const fb=perFeed>0&&lead.feedId?feedTouchCount(b.id,lead.feedId):0;
    if(fa!==fb)return fa-fb;
    return lastAccountActivityAt(a.id).localeCompare(lastAccountActivityAt(b.id));
   });
   return sorted[0]?.id||'';
  }
  const defaultId=config().accountId,defaultAcc=get(defaultId);
  if(defaultAcc?.platformId&&isDy===isDyAcc(defaultAcc))return defaultId;
  return pool[0]?.id||'';
 }
 function latestExecution(taskId){
  const xs=all('execution').filter(x=>x.taskId===taskId);
  if(!xs.length)return null;
  const rank=s=>({'已核验成功':6,'执行器报告成功':5,'结果未知':4,'发送中':3,'待发送':2,'发送前失败':1,'已取消':0})[s]??0;
  return [...xs].sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||''))||(rank(b.status)-rank(a.status)))[0];
 }
 function platOfLead(lead){
  return lead?.platform==='douyin'?'douyin':'xhs';
 }
 function isPlatformCollecting(plat){
  return all('collection').some(j=>j.status==='运行中'&&(plat==='douyin'?j.provider==='douyin':j.provider==='executor'));
 }
 function isPlatformVerifyBlocked(plat){
  const verifyRe=/二次身份验证|账号保护|触发安全验证|滑块|验证码/;
  const failed=all('execution').filter(x=>{
   if(x.status!=='发送前失败'||x.retriedAt||!verifyRe.test(String(x.error||'')))return false;
   if((x.platform||platOfLead(get(x.leadId)))!==plat)return false;
   // 已停用或已删除的旧账号遗留的验证失败，不连坐锁死当前新启用的独立沙箱账号
   if(x.accountId){const acc=get(x.accountId);if(!acc||acc.enabled===false)return false;}
   return true;
  });
  if(!failed.length)return false;
  const latestFailAt=failed.map(x=>String(x.finishedAt||x.createdAt||'')).sort().at(-1)||'';
  const hasNewerSuccess=all('execution').some(x=>(x.platform||platOfLead(get(x.leadId)))===plat&&['已核验成功','执行器报告成功'].includes(x.status)&&String(x.finishedAt||x.createdAt||'')>latestFailAt);
  return !hasNewerSuccess;
 }
 function reconcile(){
  for(const job of all('workflow-job')){
   const x=latestExecution(job.taskId);if(!x)continue;
   const status=({'待发送':x.autoPublish?'等待自动发布':'待审核','发送中':'发送中','结果未知':'等待核验','执行器报告成功':'等待核验','已核验成功':'已触达','发送前失败':'发送前失败','已取消':'已取消'})[x.status];
   if(status&&status!==job.status&&!job.retryAllowed){
    put('workflow-job',{...job,status,executionId:x.id,error:['发送前失败','结果未知'].includes(x.status)?x.error||'':status==='已取消'?x.error||'':'',updatedAt:now()});
   }
  }
 }
 async function publishPrepared(execution) {
  const lead=get(execution.leadId),c=config(),plat=execution.platform||platOfLead(lead);
  if(!publish||!c.enabled||!isCommentReplyTarget(lead)||!eligible(lead,execution.campaignId))return false;
  if(!inActiveHours(c)||isPaceCooling(c))return false;
  if(isPlatformCollecting(plat)||isPlatformVerifyBlocked(plat))return false;
  if((c.maxCommentsPerFeed||0)>0&&feedSentCount(execution.accountId,execution.feedId||lead?.feedId,execution.id)>=c.maxCommentsPerFeed)return false;
  if(isTeamFeedFull(execution.feedId||lead?.feedId))return false;
  const job=get('workflow:'+lead.userId);
  if(Date.parse(execution.nextSendAt)>Date.parse(now())||Date.parse(job?.nextAttemptAt)>Date.parse(now()))return false;
  try{
   const result=await publish(execution.id);
   const reallySent=result!==null&&result!==undefined&&!['待发送','发送前失败','已取消'].includes(result.status);
   if(reallySent)markPublished(c);
   reconcile();
   return reallySent;
  }catch(error){
   if(!job)throw error;
   put('workflow-job',{...job,error:error.message,nextAttemptAt:new Date(Date.parse(now())+60000).toISOString(),updatedAt:now()});
   return false;
  }
 }
 async function tick(){
  reconcile();if(running||!config().enabled)return;running=true;
  try{
   for(const x of all('execution').filter(x=>x.autoPublish&&x.status==='待发送')){
    const sent=await publishPrepared(x);
    if(sent&&(config().maxIntervalSeconds||0)>0)break;
   }
   const candidates=all('lead').filter(l=>isCommentReplyTarget(l)&&hasCourseIntent(l)).sort((a,b)=>{
    const ca=feedTouchCount(resolveAccountId(a),a.feedId);
    const cb=feedTouchCount(resolveAccountId(b),b.feedId);
    return (ca-cb)||(leadPriorityScore(b,now())-leadPriorityScore(a,now()));
   });
   for(const lead of candidates){
    if(!config().enabled)break;
    const plat=platOfLead(lead);
    if(isPlatformCollecting(plat)||isPlatformVerifyBlocked(plat))continue;
    const id='workflow:'+lead.userId,old=get(id);
    if(isBlocked(lead.userId)||get('customer:'+lead.userId)?.stage==='已流失'||['待审核','等待自动发布','已准备','已跳过','已触达','等待核验','发送中'].includes(old?.status))continue;
    if(['已取消','发送前失败'].includes(old?.status)&&!old?.retryAllowed)continue;
    const campaignId=selectCampaign(lead);
    if(!canPrepare(lead,campaignId))continue;
    if(old?.nextAttemptAt&&Date.parse(old.nextAttemptAt)>Date.parse(now()))continue;
    if(['失败','总部占用'].includes(old?.status)&&!old?.retryAllowed)continue;
    const perFeedLimit=config().maxCommentsPerFeed||0;
    const resolvedAccId=resolveAccountId(lead);
    if(perFeedLimit>0&&lead.feedId&&resolvedAccId&&feedTouchCount(resolvedAccId,lead.feedId)>=perFeedLimit)continue;
    if(isTeamFeedFull(lead.feedId))continue;
    const save=fields=>put('workflow-job',{...get(id),id,leadId:lead.id,userId:lead.userId,updatedAt:now(),...fields});
    try{
     let task=all('task').find(t=>t.userId===lead.userId&&!['已取消','已完成'].includes(t.status));
     if(task&&task.source!=='自动分配'){
     save({status:'等待人工任务',taskId:task.id,error:'客户已有人工任务，请在评论队列中处理'});
     continue;
    }
    if(task&&task.source==='自动分配'){
     const boundAcc=get(task.accountId);
     if(!boundAcc?.platformId||boundAcc.enabled===false){
      const reboundAccId=resolveAccountId(lead);
      if(reboundAccId){
       clearFailedExecutions(task.id);
       task=put('task',{...task,accountId:reboundAccId});
      }
     }
    }
    if(!task){
      if(all('task').some(t=>t.userId===lead.userId&&all('execution').some(x=>x.taskId===t.id&&['已核验成功','执行器报告成功','结果未知','发送中'].includes(x.status)))){save({status:'已跳过',error:'已有历史触达记录，请人工决定是否再次触达'});continue;}
      const accountId=resolveAccountId(lead);
      if(!get(accountId)?.platformId){save({status:'等待配置',error:lead.platform==='douyin'?'请先扫码登录抖音账号':'请选择默认跟进账号'});continue;}
      task=put('task',{id:randomUUID(),leadId:lead.id,userId:lead.userId,accountId,status:'待处理',createdAt:now(),source:'自动分配'});
     }
     save({taskId:task.id});
     const prior=all('execution').filter(x=>x.taskId===task.id);
     if(prior.some(x=>!['已取消','发送前失败'].includes(x.status))){save({status:'已准备',taskId:task.id,error:'',retryAllowed:false});continue;}
     if(prior.length&&!old?.retryAllowed){save({status:prior.at(-1).status,taskId:task.id,error:prior.at(-1).error||''});continue;}
     if(task.leadId!==lead.id)task=put('task',{...task,leadId:lead.id});
    const target=get(task.leadId);
     if(!isCommentReplyTarget(target)||!hasCourseIntent(target)){save({status:'等待资料',taskId:task.id,error:'跟进任务需要关联评论区有明确选课意向的留言'});continue;}
     if(!target.feedId||(target.platform!=='douyin'&&!target.xsecToken)){save({status:'等待资料',taskId:task.id,error:'缺少笔记ID或有效 Token，请在线索详情补充后手动准备'});continue;}
     const version=evidenceVersion(target);
     const profile=commentProfile(config(),task.accountId,get(task.accountId));
     let content=target.commentEvidenceVersion===version&&target.commentVersion===profile.version?target.comment:null;
     if(!content){
      if(config().dailyDraftLimit>0&&all('workflow-attempt').filter(a=>day(a.at)===day(now())).length>=config().dailyDraftLimit){save({status:'预算暂停',error:'今日自动草稿调用已达上限，次日继续'});continue;}
      save({attempts:(get(id)?.attempts||0)+1});
      put('workflow-attempt',{id:randomUUID(),at:now(),leadId:target.id});
      save({status:'生成中'});
      content=(await draft(target.id,task.accountId)).content;
     }
     if(isBlocked(lead.userId)){save({status:'已跳过',error:'已停止触达'});continue;}
     if(!config().enabled){save({status:'已暂停',error:''});break;}
     if(!canPrepare(target,campaignId)){save({status:'等待任务额度',error:''});continue;}
     save({status:'准备中'});
    const execution=await prepare({taskId:task.id,kind:'reply',content,evidenceVersion:version,campaignId});
     save({status:execution.autoPublish?'等待自动发布':'待审核',taskId:task.id,executionId:execution.id,error:'',nextAttemptAt:'',prepareFailures:0,retryAllowed:false});
     if(execution.autoPublish)await publishPrepared(execution);
    }catch(e){
    const state=get(id);
    const drafting=state?.status==='生成中';
    const failures=drafting?state.attempts:(state?.prepareFailures||0)+1;
    save({status:e.code==='CONTACT_CONFLICT'?'总部占用':failures<3?'等待重试':'失败',error:e.message,
     ...(drafting?{}:{prepareFailures:failures}),nextAttemptAt:new Date(Date.parse(now())+60000*2**Math.min(failures,3)).toISOString()});
   }
   }
  }finally{running=false;}
 }
 function configure(b){
  const limit=Number(b.dailyDraftLimit),accountId=String(b.accountId||''),current=config();
  if(!Number.isInteger(limit)||limit<0||limit>200)throw Error('每日自动草稿上限为0–200，0表示不限');
  if(b.enabled&&!get(accountId)?.platformId)throw Error('请选择默认跟进账号');
  const submitted=String(b.commentExperience??'').trim();
  const experience=accountId===current.accountId?(b.commentExperience===undefined?current.commentExperience||'':submitted)
   :submitted===current.commentExperience?'':submitted;
  if(experience.length>experienceMaxLength)throw Error(`可公开的亲历最多${experienceMaxLength}字`);
  if(experience&&!get(accountId)?.platformId)throw Error('请先选择这段亲历所属的跟进账号');
  const minIntervalSeconds=b.minIntervalSeconds===undefined||b.minIntervalSeconds===''?current.minIntervalSeconds:Number(b.minIntervalSeconds);
  const maxIntervalSeconds=b.maxIntervalSeconds===undefined||b.maxIntervalSeconds===''?current.maxIntervalSeconds:Number(b.maxIntervalSeconds);
  if(!Number.isInteger(minIntervalSeconds)||minIntervalSeconds<0||minIntervalSeconds>3600||!Number.isInteger(maxIntervalSeconds)||maxIntervalSeconds<minIntervalSeconds||maxIntervalSeconds>3600)throw Error('自动发送间隔需为 0–3600 秒的整数，且上限不小于下限');
  const maxCommentsPerFeed=b.maxCommentsPerFeed===undefined||b.maxCommentsPerFeed===''?current.maxCommentsPerFeed:Number(b.maxCommentsPerFeed);
  if(!Number.isInteger(maxCommentsPerFeed)||maxCommentsPerFeed<0||maxCommentsPerFeed>20)throw Error('同账号单帖最多评论数需为 0–20 的整数（0 表示不限）');
  const activeHoursEnabled=b.activeHoursEnabled===undefined?current.activeHoursEnabled:b.activeHoursEnabled===true;
  const activeStartHour=b.activeStartHour===undefined||b.activeStartHour===''?current.activeStartHour:Number(b.activeStartHour);
  const activeEndHour=b.activeEndHour===undefined||b.activeEndHour===''?current.activeEndHour:Number(b.activeEndHour);
  if(!Number.isInteger(activeStartHour)||activeStartHour<0||activeStartHour>23||!Number.isInteger(activeEndHour)||activeEndHour<0||activeEndHour>23)throw Error('活跃时段小时需为 0–23 的整数');
  return put('config',{id:'workflow-config',enabled:b.enabled===true,accountId,dailyDraftLimit:limit,commentExperience:experience,minIntervalSeconds,maxIntervalSeconds,maxCommentsPerFeed,activeHoursEnabled,activeStartHour,activeEndHour});
 }
 function isNonRetryableError(err){
  return /已停用|旧账号已移除|已取消该条|无法找到目标评论或回复按钮|已停止触达|没有明确的选课意向/.test(String(err||''));
 }
 function isRepeatedDomFailure(taskId,err){
  if(!taskId||!/无法找到|未找到.*评论输入框/.test(String(err||'')))return false;
  return all('execution').filter(e=>e.taskId===taskId&&e.status==='发送前失败').length>=3;
 }
 function clearFailedExecutions(taskId){
  if(!taskId)return;
  for(const x of all('execution').filter(e=>e.taskId===taskId&&e.status==='发送前失败'&&!e.retriedAt)){
   put('execution',{...x,retriedAt:now()});
  }
 }
 function retry(id){
  const j=get(id);
  if(!j||!all('workflow-job').some(x=>x.id===id))throw Error('流程记录不存在');
  if(all('execution').some(x=>x.taskId===j.taskId&&!['已取消','发送前失败'].includes(x.status)))throw Error('已有待审核、已发送或待核验记录，不能重复准备');
  clearFailedExecutions(j.taskId);
  return put('workflow-job',{...j,retryAllowed:true,status:'排队中',attempts:0,prepareFailures:0,nextAttemptAt:'',error:''});
 }
 function retryFailed({campaignId=''}={}){
  let count=0,skipped=0;
  for(const j of all('workflow-job')){
   const lead=get(j.leadId);
   if(campaignId&&lead&&lead.collectionId!==campaignId&&!(lead.collectionIds||[]).includes(campaignId))continue;
   const hasActive=all('execution').some(x=>x.taskId===j.taskId&&!['已取消','发送前失败'].includes(x.status));
   if(hasActive)continue;
   if(['发送前失败','失败','等待重试','预算暂停'].includes(j.status)||j.error){
    const latestFail=all('execution').filter(e=>e.taskId===j.taskId&&e.status==='发送前失败').sort((a,b)=>String(b.finishedAt||b.createdAt||'').localeCompare(String(a.finishedAt||a.createdAt||'')))[0];
    const reason=j.error||latestFail?.error||'';
    if(isNonRetryableError(reason)||isRepeatedDomFailure(j.taskId,reason)){skipped++;continue;}
    clearFailedExecutions(j.taskId);
    put('workflow-job',{...j,retryAllowed:true,status:'排队中',attempts:0,prepareFailures:0,nextAttemptAt:'',error:''});
    count++;
   }
  }
  for(const x of all('execution').filter(e=>e.status==='发送前失败'&&!e.retriedAt)){
   const lead=get(x.leadId);
   if(campaignId&&x.campaignId!==campaignId&&lead?.collectionId!==campaignId&&!(lead?.collectionIds||[]).includes(campaignId))continue;
   if(isNonRetryableError(x.error)||isRepeatedDomFailure(x.taskId,x.error)){skipped++;continue;}
   put('execution',{...x,retriedAt:now()});
   const j=lead?get('workflow:'+lead.userId):null;
   if(j&&!all('execution').some(e=>e.taskId===j.taskId&&!['已取消','发送前失败'].includes(e.status))){
    put('workflow-job',{...j,retryAllowed:true,status:'排队中',attempts:0,prepareFailures:0,nextAttemptAt:'',error:''});
    count++;
   }
  }
  return {ok:true,retried:count,skipped};
 }
 return {tick,state:()=>{reconcile();const c=config(),p=pace();return {workflow:{...c,running,inActiveHours:inActiveHours(c),lastPublishedAt:p.lastPublishedAt||'',nextPublishAt:isPaceCooling(c)?p.nextPublishAt:'',jobs:all('workflow-job')}}},configure,retry,retryFailed};
}
