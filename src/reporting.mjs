import {sanitizeReport} from './report-redaction.mjs';
import {existsSync,readFileSync} from 'node:fs';
import {diffData,sections} from './sync-protocol.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {mergeTeamRoster} from './whitelist.mjs';
import {validatedReportingUrl} from './reporting-url.mjs';
export function reportingData({all}){
 const leads=all('lead'),accounts=all('account'),campaigns=all('campaign'),history=all('analysis-history');
 const accountsById=new Map(accounts.map(row=>[row.id,row])),leadsById=new Map(leads.map(row=>[row.id,row]));
 const historyByLead=new Map(),campaignByCollection=new Map(),totals=new Map();
 for(const row of history){if(!historyByLead.has(row.leadId))historyByLead.set(row.leadId,[]);historyByLead.get(row.leadId).push(row);}
 for(const row of campaigns)if(!campaignByCollection.has(row.collectionId))campaignByCollection.set(row.collectionId,row);
 for(const lead of leads){
  const collectionIds=[...new Set([lead.collectionId,...(Array.isArray(lead.collectionIds)?lead.collectionIds:[])].filter(Boolean))];
  for(const collectionId of collectionIds){
   if(!totals.has(collectionId))totals.set(collectionId,{analyzed:0,valuable:0});
   const count=totals.get(collectionId);
   if(lead.analysis)count.analyzed++;
   if(['可跟进','潜在'].includes(lead.analysis?.value))count.valuable++;
  }
 }
 const account=id=>{const a=accountsById.get(id);return a?{id:a.id,operator:a.operator,name:a.name,platformId:a.platformId}:null;};
 const target=id=>{const l=leadsById.get(id);return l?{userId:l.userId,name:l.name,feedId:l.feedId||'',commentId:l.commentId||'',url:l.url,keyword:l.keyword,collectionId:l.collectionId}:null;};
 return sanitizeReport({leads:leads.map(l=>({id:l.id,userId:l.userId,name:l.name,sourceId:l.sourceId,content:l.content,context:l.context,url:l.url,createdAt:l.createdAt,sourcePublishedAt:l.sourcePublishedAt,firstSeenAt:l.firstSeenAt,analyzedAt:l.analyzedAt,status:l.status,analysis:l.analysis,keyword:l.keyword,collectionId:l.collectionId,collectionIds:l.collectionIds,analysisHistory:historyByLead.get(l.id)||[],feedId:l.feedId,commentId:l.commentId,sourceType:l.sourceType,comment:l.comment,draft:l.draft,summary:l.summary})),tasks:all('task'),followups:all('followup'),notes:all('customer-note'),accounts:accounts.map(a=>account(a.id)),events:all('event').map(e=>({...e,account:account(e.accountId),target:target(e.leadId)})),executions:all('execution').map(x=>({id:x.id,accountId:x.accountId,taskId:x.taskId,leadId:x.leadId,kind:x.kind,content:x.content,status:x.status==='发送中'&&(x.sendPhase==='preflight'||x.sendPhase==='coordinating')?'待发送':x.status,sendPhase:x.sendPhase,verificationClosedAt:x.verificationClosedAt,verificationReason:x.verificationReason,aiReview:x.aiReview,createdAt:x.createdAt,finishedAt:x.finishedAt,verifiedAt:x.verifiedAt,verifiedCommentId:x.verifiedCommentId,lastReadAt:x.lastReadAt,lastCommentVisible:x.lastCommentVisible,lastReadCount:x.lastReadCount,monitorError:x.monitorError,error:x.error,account:account(x.accountId),target:{...target(x.leadId),feedId:x.feedId,commentId:x.commentId}})),collections:all('collection').map(j=>({id:j.id,campaign:campaignByCollection.get(j.id),keyword:j.keyword,status:j.status,requests:j.requests,notes:j.notes,added:j.added,duplicates:j.duplicates,skipped:j.skipped,createdAt:j.createdAt,finishedAt:j.finishedAt,analyzed:totals.get(j.id)?.analyzed||0,valuable:totals.get(j.id)?.valuable||0})),customers:all('customer').map(c=>({userId:c.userId,stage:c.stage,ownerAccountId:c.ownerAccountId,tags:c.tags,lostReason:c.lostReason,nextFollowAt:c.nextFollowAt,updatedAt:c.updatedAt})),calls:all('calls').map(c=>({id:c.id,scene:c.scene,success:c.success,ms:c.ms,at:c.at,model:c.model}))});
}
export function installReporting({all,get,put,now,fetcher=fetch,managedDeployment=false,managedFile=new URL('../deployment/client.json',import.meta.url)}){
 const defaults={id:'reporting-config',deviceId:randomUUID(),deviceName:'运营电脑',url:'',token:'',enabled:false};
 if(!get(defaults.id))put('config',defaults);
 let managed=null;
 if(managedDeployment&&existsSync(managedFile)){
  try{const parsed=JSON.parse(readFileSync(managedFile,'utf8').replace(/^\uFEFF/,''));if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))managed=parsed;}catch{}
 }
 if(managed?.url&&managed.token&&!get(defaults.id).pairedAt){
  const c=get(defaults.id);
  if(c.url!==managed.url||c.token!==managed.token||managed.deviceId&&managed.deviceId!==c.deviceId){
   put('reporting-baseline',{id:'reporting-baseline',revision:0,data:{}});
   put('report-state',{id:'reporting-last',hash:'',revision:get('reporting-last')?.revision||0});
   const job=get('reporting-outbox');
   if(job)put('report-outbox',{...job,status:'待上报',recoveryBlocked:false,nextAttemptAt:null});
  }
  put('config',{...c,deviceId:managed.deviceId||c.deviceId,url:managed.url,logUrl:managed.logUrl||'',deviceName:String(managed.deviceName||c.deviceName||'运营电脑').slice(0,100),role:managed.role||c.role||'',token:managed.token,hubPublicKey:managed.hubPublicKey,hubFingerprint:managed.hubFingerprint||c.hubFingerprint||'',allowInsecureHttp:managed.allowInsecureHttp===true,enabled:true});
 }
 let busy=false;
 const config=()=>get(defaults.id);
 const safeRevision=value=>Number.isSafeInteger(value)&&value>=0?value:0;
 const validSnapshot=value=>value&&typeof value==='object'&&!Array.isArray(value)&&sections.every(section=>Array.isArray(value[section]));
 function capture(force=false){
  const c=config();if(!c.enabled||get('reporting-outbox')?.recoveryBlocked)return;
  const data=reportingData({all}),hash=createHash('sha256').update(JSON.stringify(data)).digest('hex');
  if(!force&&get('reporting-last')?.hash===hash)return;
  const baselineRow=force?null:get('reporting-baseline');
  const baseline=baselineRow&&safeRevision(baselineRow.revision)>0&&validSnapshot(baselineRow.data)?baselineRow:null;
  const item={protocol:2,id:randomUUID(),deviceId:c.deviceId,deviceName:c.deviceName,revision:safeRevision(get('reporting-last')?.revision)+1,at:now(),hash,...(baseline?{mode:'delta',baseRevision:baseline.revision,patch:diffData(baseline.data,data)}:{mode:'snapshot',data})};
  // Latest full snapshot supersedes older pending snapshots; database stores all business history.
  put('report-outbox',{id:'reporting-outbox',envelope:item,snapshot:data,status:'待上报',failures:get('reporting-outbox')?.failures||0});
  put('report-state',{id:'reporting-last',hash,revision:item.revision});
 }
 async function flush({force=false,retryNow=false}={}){
  if(busy)return {busy:true};busy=true;
  try{
   const previous=get('reporting-outbox');if(!force&&!retryNow&&Date.parse(previous?.nextAttemptAt)>Date.parse(now()))return {ok:false,deferred:true,error:previous.error};
   capture(force);const c=config(),job=get('reporting-outbox');if(!c.enabled)return {ok:false,error:'请先配置接收地址、设备凭证并启用上报'};if(job?.recoveryBlocked)return {ok:false,error:job.error};if(!job||job.status==='已上报')return {ok:true,idle:true};
   const response=await fetcher(validatedReportingUrl(c.url,{allowInsecureHttp:c.allowInsecureHttp===true}).href,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:'Bearer '+c.token},signal:AbortSignal.timeout(15000),body:JSON.stringify(job.envelope)});
   if(response.status===409){const conflict=await response.json().catch(()=>({}));if(['revision_regression','revision_conflict'].includes(conflict.code)){put('report-outbox',{...job,status:'恢复校验暂停',recoveryBlocked:true,error:'本机数据版本落后或与总部冲突。已暂停同步，保留两端数据；请管理员核对恢复记录。总部版本：'+conflict.revision});return {ok:false,error:'恢复版本冲突，未覆盖总部数据'};}put('report-outbox',{...job,envelope:{...job.envelope,mode:'snapshot',data:job.snapshot,patch:undefined,baseRevision:undefined},status:'待重试',error:'接收端版本缺失，下次发送完整快照'});return {ok:false,error:'接收端版本缺失，已准备完整快照'};}
   if(!response.ok)throw Error('接收端 HTTP '+response.status);
   const receipt=await response.json();if(receipt.acceptedId!==job.envelope.id)throw Error('接收端未确认这次上报');if(receipt.applied!==true||receipt.revision!==job.envelope.revision)throw Error('接收端尚未提供可靠版本确认，请升级 wind7 接收协议；本机保留待传数据');
   if(receipt.teamRoster)mergeTeamRoster({get,put,now},receipt.teamRoster);
   put('reporting-baseline',{id:'reporting-baseline',revision:job.envelope.revision,data:job.snapshot});
   put('report-outbox',{...job,status:'已上报',sentAt:now(),error:'',failures:0,nextAttemptAt:null});return {ok:true};
  }catch(e){const job=get('reporting-outbox');if(job)put('report-outbox',{...job,status:'待重试',error:e.message,failures:(job.failures||0)+1,nextAttemptAt:new Date(Date.parse(now())+Math.min(1800000,30000*2**Math.min(job.failures||0,6))).toISOString()});return {ok:false,error:e.message};}finally{busy=false;}
 }
 const isManaged=()=>!!(managed?.url&&managed.token&&!config()?.pairedAt);
 const isCoordEnabled=()=>{const c=config();return !!c?.enabled&&((isManaged()&&managed.coordinationEnabled!==false)||c.coordinationEnabled===true);};
 return {flush,coordination:()=>({...config(),enabled:isCoordEnabled()}),state(){const c=config(),j=get('reporting-outbox');return {reporting:{...c,managed:isManaged(),coordinationEnabled:isCoordEnabled(),token:undefined,hubPublicKey:undefined,hasToken:!!c.token,paired:!!c.hubPublicKey,status:j?.status||'尚未上报',sentAt:j?.sentAt,error:j?.error}};},configure(b){
  if(isManaged())throw Error('总部同步由部署统一管理，无需运营配置');
  if(busy)throw Error('上报中，请稍后修改配置');const c=config(),allowInsecureHttp=b.allowInsecureHttp!==undefined?b.allowInsecureHttp===true:c.allowInsecureHttp===true,u=validatedReportingUrl(b.url,{allowInsecureHttp});
  const token=String(b.token||c.token);if(!token)throw Error('需要设备凭证');
  const changedTarget=u.href!==c.url||token!==c.token;
  put('config',{...c,...(changedTarget?{hubId:'',hubPublicKey:undefined,logUrl:''}:{}),url:u.href,token,allowInsecureHttp,deviceName:String(b.deviceName||c.deviceName).slice(0,100),enabled:b.enabled===true,coordinationEnabled:b.coordinationEnabled===true});
  put('reporting-baseline',{id:'reporting-baseline',revision:0,data:{}});
  put('report-state',{id:'reporting-last',hash:'',revision:changedTarget?0:safeRevision(get('reporting-last')?.revision)});
  if(changedTarget&&get('reporting-outbox'))put('report-outbox',{...get('reporting-outbox'),status:'待上报',recoveryBlocked:false,error:'',failures:0,nextAttemptAt:null});
  return {ok:true};
 }};
}
