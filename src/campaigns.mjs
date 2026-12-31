import {reviewVersion} from './auto-review.mjs';
import {accountRouting} from './account-routing.mjs';
import {payload} from './collector.mjs';
import {validatePlan} from './collection-plan.mjs';
import {hasCourseIntent,isCommentReplyTarget} from './contact-policy.mjs';
export const campaignIds = lead => [...new Set([lead?.collectionId,...(Array.isArray(lead?.collectionIds)?lead.collectionIds:[])].filter(Boolean))];
const confirmed = x => x.status==='已核验成功'&&x.lastCommentVisible!==false&&x.independentVisible!==false;
const terminalWorkflow = new Set(['发送前失败','已取消','失败','已跳过','已触达','等待核验','等待资料','等待人工任务','总部占用']);
export const occupiedStatuses=['待发送','发送中','结果未知','执行器报告成功','已核验成功'];
export function installCampaigns({all,get,put,now,collector,isBlocked=()=>false}){
 const config=id=>get('campaign:'+id);
 const leadFor=x=>get(x.leadId)||get(get(x.taskId)?.leadId);
 const executionCampaign=x=>x.campaignId??leadFor(x)?.collectionId;
 const belongsToCampaign=(x,id)=>{
  if(!id||executionCampaign(x)!==id)return false;
  if(x.campaignId===id)return true;
  const c=config(id);
  const createdMs=c?.createdAt?Date.parse(c.createdAt):NaN;
  const exMs=Date.parse(x.createdAt||'');
  if(Number.isFinite(createdMs)&&Number.isFinite(exMs)&&exMs<createdMs-5000)return false;
  return true;
 };
 function executions(id){return all('execution').filter(x=>belongsToCampaign(x,id));}
 function hasCapacity(c){return !c.targetCount||executions(c.collectionId).filter(x=>targetReply(x)&&occupiedStatuses.includes(x.status)).length<c.targetCount;}
 function targetReply(x){
  const lead=leadFor(x);
  return isCommentReplyTarget(lead)&&x.kind==='reply'&&x.commentId===lead.commentId&&x.feedId===lead.feedId;
 }
 function eligible(lead,campaignId){
  if(!lead)return false;
  const ids=campaignIds(lead);
  if(campaignId)return ids.includes(campaignId)&&!config(campaignId)?.paused;
  return !ids.length||ids.some(id=>!config(id)?.paused);
 }
 function selectCampaign(lead){
  return campaignIds(lead).map(config).filter(c=>c&&!c.paused&&hasCapacity(c))
   .sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||'')))[0]?.collectionId;
 }
 function canPrepare(lead,campaignId){
  if(campaignId)return eligible(lead,campaignId)&&(!config(campaignId)||hasCapacity(config(campaignId)));
  return campaignIds(lead).some(id=>config(id))?!!selectCampaign(lead):eligible(lead);
 }
 function routingContext(workflow,executions){
  const maxCommentsPerFeed=workflow?.maxCommentsPerFeed??(process.env.NODE_ENV==='test'?0:1);
  const routing=accountRouting({accounts:all('account'),executions,get,config:{maxCommentsPerFeed},at:now()});
  const reachedUsers=new Set(executions.filter(row=>occupiedStatuses.includes(row.status)).map(row=>leadFor(row)?.userId).filter(Boolean));
  const feedBlocked=lead=>maxCommentsPerFeed>0&&routing.feedCount(routing.resolve(lead),lead.feedId)>=maxCommentsPerFeed;
  return {reachedUsers,feedBlocked};
 }
 function state(){
  const workflow=get('workflow-config'),executions=all('execution');
  const {reachedUsers,feedBlocked:feedBlockedForLead}=routingContext(workflow,executions);
  const raws=new Map(),leadsByCollection=new Map(),execsByCollection=new Map(),eventsByCollection=new Map(),jobsByLead=new Map(),analysisByLead=new Map();
  const add=(map,key,value)=>{if(!map.has(key))map.set(key,[]);map.get(key).push(value);};
  for(const row of all('raw'))if(row.endpoint?.includes('comment'))add(raws,row.jobId,row);
  const leadsById=new Map();
  for(const lead of all('lead')){leadsById.set(lead.id,lead);for(const id of new Set(campaignIds(lead)))add(leadsByCollection,id,lead);}
  const executionCollection=new Map();
  for(const row of executions){const id=executionCampaign(row);if(!belongsToCampaign(row,id))continue;executionCollection.set(row.id,id);add(execsByCollection,id,row);}
  for(const event of all('event')){
   const ids=new Set(campaignIds(leadsById.get(event.leadId)||{}));
   if(executionCollection.has(event.executionId))ids.add(executionCollection.get(event.executionId));
   for(const id of ids)add(eventsByCollection,id,event);
  }
  for(const row of all('workflow-job'))add(jobsByLead,row.leadId,row);
  for(const row of all('analysis-job'))add(analysisByLead,row.leadId,row);
  return {campaigns:all('collection').map(j=>{
  const raw=raws.get(j.id)||[];let readComments=null;if(raw.length){const keys=new Set();for(const r of raw){try{const data=payload(r.response);const walk=items=>{for(const c of items||[]){if(c.id||c.comment_id)keys.add(String(c.id||c.comment_id));walk(c.sub_comments||c.subComments||[]);}};walk(data.comments||[]);}catch{}}readComments=keys.size;}
  const c=config(j.id),leads=leadsByCollection.get(j.id)||[],ids=new Set(leads.map(l=>l.id)),xs=execsByCollection.get(j.id)||[];
  const events=eventsByCollection.get(j.id)||[];
  const replies=xs.filter(targetReply);
  const count=(status,rows=replies)=>rows.filter(x=>x.status===status).length;
  const pending=leads.filter(l=>!l.analysis).length;
  const activePending=leads.filter(l=>{
   if(l.analysis)return false;
   const aj=analysisByLead.get(l.id)?.[0];
   return Boolean(aj&&['排队中','分析中'].includes(aj.status));
  }).length;
  const actionableValuable=new Set(leads.filter(l=>isCommentReplyTarget(l)&&hasCourseIntent(l)&&!isBlocked(l.userId)&&!reachedUsers.has(l.userId)&&!terminalWorkflow.has(get('workflow:'+l.userId)?.status)&&!feedBlockedForLead(l)).map(l=>l.userId)).size;
  const valuable=new Set(leads.filter(l=>isCommentReplyTarget(l)&&hasCourseIntent(l)).map(l=>l.userId)).size;
  const verified=replies.filter(confirmed).length,review=count('待发送'),unknown=count('结果未知')+count('执行器报告成功');
  const jobs=leads.flatMap(lead=>jobsByLead.get(lead.id)||[]);
  const analysisJobs=leads.flatMap(lead=>analysisByLead.get(lead.id)||[]);
  const target=c?.targetCount||null;
  const targetCompleted=Boolean(target&&verified>=target);
  const isNonBlockingErr=msg=>/旧账号已移除|账号「.*」已停用|该留言没有明确的选课意向|历史僵尸排队任务/.test(String(msg||''));
  const occupiedTasks=new Set(xs.filter(row=>occupiedStatuses.includes(row.status)).map(row=>row.taskId));
  const activeFailedExecs=xs.filter(x=>x.status==='发送前失败'&&!x.retriedAt&&!isNonBlockingErr(x.error)&&!occupiedTasks.has(x.taskId));
  const dyNowLoggedIn=j.provider==='douyin'&&Boolean(get('douyin-check')?.loggedIn);
  const xhsNowLoggedIn=j.provider==='executor'&&Boolean(get('executor-check')?.loggedIn);
  const rawColErr=j.error==='已达到本次请求上限'?'':j.error;
  const colErr=(rawColErr&&((dyNowLoggedIn&&/登录态失效|重新扫码/.test(rawColErr)&&leads.length>0)||(xhsNowLoggedIn&&/登录|扫码/.test(rawColErr)&&leads.length>0)))?'':rawColErr;
  const blockingIssues=targetCompleted
   ?[...xs.filter(x=>x.status==='结果未知').map(x=>x.error)].filter(Boolean)
   :[colErr,...analysisJobs.filter(a=>['失败','配置暂停','日预算暂停'].includes(a.status)).map(a=>a.error),...jobs.filter(w=>w.error&&!['已取消','发送前失败'].includes(w.status)&&!isNonBlockingErr(w.error)).map(w=>w.error),...xs.filter(x=>x.status==='结果未知').map(x=>x.error)].filter(Boolean);
  const issues=targetCompleted
   ?[...blockingIssues]
   :[...blockingIssues,...xs.filter(x=>x.status==='待发送'&&x.error&&!isNonBlockingErr(x.error)).map(x=>x.error),...activeFailedExecs.map(x=>x.error)].filter(Boolean);
  const historicalVerified=count('已核验成功',xs)-verified;
  const unresolved=replies.filter(x=>['结果未知','执行器报告成功'].includes(x.status)&&x.verificationClosedAt).length;const verifying=unknown-unresolved;
  const occupied=replies.filter(x=>occupiedStatuses.includes(x.status)).length;
  const visibilityReview=replies.filter(x=>x.status==='已核验成功'&&!confirmed(x)).length;
  const occupiedUnconfirmed=unresolved+visibilityReview;
  if(occupiedUnconfirmed)issues.push(occupiedUnconfirmed+' 条已占用名额，需查看发布记录并重新核验');
  const status=c?.paused?'已暂停':verifying?'系统自动确认中':target&&verified>=target?'目标已完成':occupiedUnconfirmed&&target&&occupied>=target?'名额已满 · 有发布待复核':count('发送中')?'正在发布评论':review?(replies.some(x=>x.status==='待发送'&&x.autoPublish)?'等待自动发布':replies.some(x=>x.status==='待发送'&&(!x.aiReview?.approved||x.aiReview.version!==reviewVersion(x)))?'AI 正在审核评论':'待发送评论'):j.status==='运行中'?'正在找客户':j.status==='排队中'?'排队等待采集':j.status==='已停止'?'采集已停止':j.status==='失败'?'采集失败':activePending?'正在分析客户':(pending&&analysisJobs.some(a=>['配置暂停','日预算暂停','失败'].includes(a.status)))?'分析等待恢复':blockingIssues.length?'需要处理异常':actionableValuable?(workflow?.enabled?'等待准备评论':workflow?.accountId?'自动发布已暂停':'等待扫码登录'):valuable?'本轮客户均已跟进':'本轮无合适客户';
  return {id:j.id,provider:j.provider||'tikhub',goal:j.goal||j.keyword,keyword:j.keyword,createdAt:j.createdAt,targetCount:target,paused:!!c?.paused,status,collectionStatus:j.status,notes:j.notes??null,readComments,excluded:leads.filter(l=>l.analysis&&['无效','洞察'].includes(l.analysis.value)).length,exclusionReasons:leads.filter(l=>l.analysis&&['无效','洞察'].includes(l.analysis.value)).slice(0,8).map(l=>({leadId:l.id,userId:l.userId,name:l.name,reason:l.analysis.reason})),requests:j.requests||0,occupied,visibilityReview,nextResumeAt:j.nextResumeAt,sourceCount:leads.length,newSourceCount:leads.filter(l=>l.collectionId===j.id).length,repeatedSourceCount:leads.filter(l=>l.collectionId!==j.id).length,customerCount:new Set(leads.map(l=>l.userId)).size,analyzed:leads.length-pending,pending,valuable,review,verified,historicalVerified,unknown,verifying,unresolved,failed:count('发送前失败',xs),replied:new Set(events.filter(e=>e.action==='收到回复').map(e=>e.responderUserId||get(e.leadId)?.userId)).size,consulting:new Set(events.filter(e=>e.action==='有效咨询').map(e=>get(e.leadId)?.userId)).size,issues:[...new Set(issues)],executionIds:xs.map(x=>x.id),leadIds:[...ids],shortfall:target?Math.max(0,target-verified):0};
 }).reverse()};}
 let toppingUp=false;
 async function tick(){
  const workflow=get('workflow-config');
  if(toppingUp||!workflow?.enabled)return;
  toppingUp=true;
  try{
   const {reachedUsers,feedBlocked}=routingContext(workflow,all('execution'));
   const busyPlats=new Set(all('collection').filter(j=>j.status==='运行中').map(j=>j.provider==='douyin'?'douyin':'xhs'));
   const analysisJobs=new Map(all('analysis-job').map(j=>[j.leadId,j]));
   for(const c of all('campaign').filter(c=>c.autoTopUp&&!c.paused)){
    const j=get(c.collectionId);
    if(!j||j.sourceExhausted||busyPlats.has(j.provider==='douyin'?'douyin':'xhs'))continue;
    const isFreeLocal=j.provider==='executor'||j.provider==='douyin';
    if(!['已完成','完成 · AI 部分失败','部分完成'].includes(j.status)||(isFreeLocal?j.pages>=6:(j.pages>=3||j.requests>=j.maxRequests))||!hasCapacity(c))continue;
    const leads=all('lead').filter(l=>campaignIds(l).includes(j.id)&&!isBlocked(l.userId));
    const waitingForAnalysis=leads.some(l=>{
     if(l.analysis)return false;
     const aj=analysisJobs.get(l.id);
     return Boolean(aj&&['排队中','分析中'].includes(aj.status));
    });
    const actionable=leads.some(l=>isCommentReplyTarget(l)&&hasCourseIntent(l)&&l.feedId&&(l.platform==='douyin'||l.xsecToken)&&
     !reachedUsers.has(l.userId)&&!feedBlocked(l)&&
     selectCampaign(l)===j.id&&!terminalWorkflow.has(get('workflow:'+l.userId)?.status));
    if(waitingForAnalysis||actionable)continue;
    await collector.route('/api/collect-extend',{id:j.id});
    put('campaign',{...get(c.id),topUpCount:(c.topUpCount||0)+1,lastTopUpAt:now()});
    break;
   }
  }finally{toppingUp=false;}
 }
 return {state,canPrepare,eligible,selectCampaign,tick,async start(b){
  const plan=validatePlan(b.plan||b),targetCount=Number(b.targetCount??5);
  if(!Number.isInteger(targetCount)||targetCount<0||targetCount>200)throw Error('每轮评论目标须为 0–200 条（0 表示不限）');
  // Capture intent before dispatch; the collector persists its ID before starting asynchronous work.
  const incremental=b.incremental!==undefined?b.incremental===true:b.plan?.incremental!==undefined?b.plan.incremental===true:true;
  const refreshHours=b.refreshHours??b.plan?.refreshHours??6;
  const result=await collector.route('/api/collect',{...plan,provider:b.provider||b.plan?.provider||plan.provider,includeAuthors:false,commentersOnly:true,autoAI:true,incremental,refreshHours,...(b.dispatchToken?{dispatchToken:b.dispatchToken}:{}),...(b.scheduleId?{scheduleId:b.scheduleId}:{})});
  put('campaign',{id:'campaign:'+result.id,collectionId:result.id,targetCount:targetCount||null,paused:false,autoTopUp:true,createdAt:now()});return result;
 },async setTarget(b){
  const j=get(b.id);if(!j||!all('collection').some(x=>x.id===b.id))throw Error('任务不存在');
  const targetCount=Number(b.targetCount??0);
  if(!Number.isInteger(targetCount)||targetCount<0||targetCount>200)throw Error('目标数须为 0–200（0 表示不限）');
  const old=config(b.id)||{id:'campaign:'+b.id,collectionId:b.id,paused:false,createdAt:now()};
  return put('campaign',{...old,targetCount:targetCount||null,updatedAt:now()});
 },async toggle(b){const j=get(b.id);if(!j||!all('collection').some(j=>j.id===b.id))throw Error('任务不存在');
  const old=config(b.id)||{id:'campaign:'+b.id,collectionId:b.id,targetCount:null,createdAt:now()};
  const row=put('campaign',{...old,paused:b.paused===true,updatedAt:now()});
  if(row.paused&&['运行中','排队中'].includes(j.status))await collector.route('/api/collect-stop',{id:j.id});
  if(!row.paused&&['已停止','已中断','部分完成','失败'].includes(j.status)&&(j.requests<j.maxRequests||j.provider==='executor'||j.provider==='douyin')){
   if(b.resume===true){
    const r=await collector.route('/api/collect-resume',{id:j.id});
    return {...row,resumed:true,queued:!!r?.queued};
   }
   const r=await collector.route('/api/collect-resume',{id:j.id}).catch(()=>null);
   if(r)return {...row,resumed:true,queued:!!r?.queued};
  }
  return row;
 },assertSend(x){const id=executionCampaign(x),c=config(id);if(c?.paused)throw Error('本轮任务已暂停，请先继续任务');if(c?.targetCount&&executions(id).filter(y=>y.id!==x.id&&targetReply(y)&&['发送中','结果未知','执行器报告成功','已核验成功'].includes(y.status)).length>=c.targetCount)throw Error('本轮评论目标已满，未核验评论也占用名额，不能重复补发');}};
}
