import {reviewVersion} from './auto-review.mjs';
import {payload} from './collector.mjs';
import {validatePlan} from './collection-plan.mjs';
import {hasCourseIntent,isCommentReplyTarget} from './contact-policy.mjs';
export const occupiedStatuses=['待发送','发送中','结果未知','执行器报告成功','已核验成功'];
export function installCampaigns({all,get,put,now,collector}){
 const config=id=>get('campaign:'+id);
 const leadFor=x=>get(x.leadId)||get(get(x.taskId)?.leadId);
 function executions(id){return all('execution').filter(x=>leadFor(x)?.collectionId===id);}
 function targetReply(x){
  const lead=leadFor(x);
  return isCommentReplyTarget(lead)&&x.kind==='reply'&&x.commentId===lead.commentId&&x.feedId===lead.feedId;
 }
 function canPrepare(lead){const c=config(lead.collectionId);if(!c)return true;
  if(c.paused)return false;
  return !c.targetCount||executions(lead.collectionId).filter(x=>targetReply(x)&&occupiedStatuses.includes(x.status)).length<c.targetCount;
 }
 function eligible(lead){return !!lead&&!config(lead.collectionId)?.paused;}
 function state(){return {campaigns:all('collection').map(j=>{
  const raw=all('raw').filter(r=>r.jobId===j.id&&r.endpoint?.includes('comment'));let readComments=null;if(raw.length){const keys=new Set();for(const r of raw){try{const data=payload(r.response);const walk=items=>{for(const c of items||[]){if(c.id||c.comment_id)keys.add(String(c.id||c.comment_id));walk(c.sub_comments||c.subComments||[]);}};walk(data.comments||[]);}catch{}}readComments=keys.size;}
  const c=config(j.id),leads=all('lead').filter(l=>l.collectionId===j.id||l.collectionIds?.includes(j.id)),ids=new Set(leads.map(l=>l.id)),xs=executions(j.id),xids=new Set(xs.map(x=>x.id));
  const events=all('event').filter(e=>ids.has(e.leadId)||xids.has(e.executionId));
  const replies=xs.filter(targetReply);
  const count=(status,rows=replies)=>rows.filter(x=>x.status===status).length;
  const pending=leads.filter(l=>!l.analysis).length,valuable=new Set(leads.filter(l=>isCommentReplyTarget(l)&&hasCourseIntent(l)).map(l=>l.userId)).size;
  const verified=replies.filter(x=>x.status==='已核验成功'&&x.lastCommentVisible!==false&&x.independentVisible!==false).length,review=count('待发送'),unknown=count('结果未知')+count('执行器报告成功');
  const jobs=all('workflow-job').filter(w=>ids.has(w.leadId));
  const analysisJobs=all('analysis-job').filter(a=>ids.has(a.leadId));
  const issues=[j.error,...analysisJobs.filter(a=>['失败','配置暂停','日预算暂停'].includes(a.status)).map(a=>a.error),...jobs.filter(w=>w.error).map(w=>w.error),...xs.filter(x=>['结果未知','发送前失败'].includes(x.status)).map(x=>x.error)].filter(Boolean);
  const historicalVerified=count('已核验成功',xs)-verified;
  const target=c?.targetCount||null;const unresolved=replies.filter(x=>['结果未知','执行器报告成功'].includes(x.status)&&x.verificationClosedAt).length;const verifying=unknown-unresolved;
  const workflow=get('workflow-config');
  const status=c?.paused?'已暂停':verifying?'系统自动确认中':unresolved?'本轮结束 · 有未确认成功记录':target&&verified>=target?'目标已完成':count('发送中')?'正在发布评论':review?(replies.some(x=>x.status==='待发送'&&x.autoPublish)?'等待自动发布':replies.some(x=>x.status==='待发送'&&(!x.aiReview?.approved||x.aiReview.version!==reviewVersion(x)))?'AI 正在审核评论':'待发送评论'):j.status==='运行中'?'正在找客户':pending?(analysisJobs.some(a=>['配置暂停','日预算暂停','失败'].includes(a.status))?'分析等待恢复':'正在分析客户'):issues.length?'需要处理异常':valuable?(workflow?.enabled?'等待准备评论':workflow?.accountId?'自动发布已暂停':'等待扫码登录'):'本轮无合适客户';
  return {id:j.id,goal:j.goal||j.keyword,keyword:j.keyword,createdAt:j.createdAt,targetCount:target,paused:!!c?.paused,status,collectionStatus:j.status,notes:j.notes??null,readComments,excluded:leads.filter(l=>l.analysis&&['无效','洞察'].includes(l.analysis.value)).length,exclusionReasons:leads.filter(l=>l.analysis&&['无效','洞察'].includes(l.analysis.value)).slice(0,8).map(l=>({leadId:l.id,userId:l.userId,name:l.name,reason:l.analysis.reason})),requests:j.requests||0,sourceCount:leads.length,newSourceCount:leads.filter(l=>l.collectionId===j.id).length,repeatedSourceCount:leads.filter(l=>l.collectionId!==j.id).length,customerCount:new Set(leads.map(l=>l.userId)).size,analyzed:leads.length-pending,pending,valuable,review,verified,historicalVerified,unknown,verifying,unresolved,failed:count('发送前失败',xs),replied:new Set(events.filter(e=>e.action==='收到回复').map(e=>e.responderUserId||get(e.leadId)?.userId)).size,consulting:new Set(events.filter(e=>e.action==='有效咨询').map(e=>get(e.leadId)?.userId)).size,issues:[...new Set(issues)],executionIds:xs.map(x=>x.id),leadIds:[...ids],shortfall:target?Math.max(0,target-verified-review-unknown):0};
 }).reverse()};}
 let toppingUp=false;
 async function tick(){if(toppingUp||!get('workflow-config')?.enabled)return;toppingUp=true;try{if(all('collection').some(j=>j.status==='运行中'))return;for(const c of all('campaign').filter(c=>c.autoTopUp&&!c.paused)){const j=get(c.collectionId);if(!j||!['已完成','完成 · AI 部分失败'].includes(j.status)||j.pages>=3||j.requests>=j.maxRequests)continue;const ls=all('lead').filter(l=>l.collectionId===j.id);if(ls.some(l=>!l.analysis))continue;if(executions(j.id).filter(x=>targetReply(x)&&occupiedStatuses.includes(x.status)).length>=c.targetCount)continue;const actionable=ls.some(l=>isCommentReplyTarget(l)&&hasCourseIntent(l)&&!['发送前失败','已取消','失败','已跳过','已触达','等待核验'].includes(get('workflow:'+l.userId)?.status));if(actionable)continue;await collector.route('/api/collect-extend',{id:j.id});put('campaign',{...c,topUpCount:(c.topUpCount||0)+1,lastTopUpAt:now()});break;}}finally{toppingUp=false;}}
 return {state,canPrepare,eligible,tick,async start(b){
  const plan=validatePlan(b.plan||b),targetCount=Number(b.targetCount??5);
  if(!Number.isInteger(targetCount)||targetCount<1||targetCount>30)throw Error('每轮评论目标须为 1–30 条');
  // Capture intent before dispatch; the collector persists its ID before starting asynchronous work.
  const result=await collector.route('/api/collect',{...plan,includeAuthors:false,commentersOnly:true,autoAI:true,incremental:true,refreshHours:6});
  put('campaign',{id:'campaign:'+result.id,collectionId:result.id,targetCount,paused:false,autoTopUp:true,createdAt:now()});return result;
 },async toggle(b){const j=get(b.id);if(!j||!all('collection').some(j=>j.id===b.id))throw Error('任务不存在');
  const old=config(b.id)||{id:'campaign:'+b.id,collectionId:b.id,targetCount:null,createdAt:now()};
  const row=put('campaign',{...old,paused:b.paused===true,updatedAt:now()});
  if(row.paused&&j.status==='运行中')await collector.route('/api/collect-stop',{id:j.id});
  return row;
 },assertSend(x){const l=leadFor(x),c=config(l?.collectionId);if(c?.paused)throw Error('本轮任务已暂停，请先继续任务');if(c?.targetCount&&executions(l.collectionId).filter(y=>y.id!==x.id&&targetReply(y)&&['发送中','结果未知','执行器报告成功','已核验成功'].includes(y.status)).length>=c.targetCount)throw Error('本轮评论目标已满，未核验评论也占用名额，不能重复补发');}};
}
