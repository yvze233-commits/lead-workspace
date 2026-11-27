export function installFeedback({all,get,put,now}){
 function sync(){
  const leads=new Map(all('lead').map(lead=>[lead.id,lead]));
  const customers=all('customer'),stopped=new Set(customers.filter(c=>['已拒绝','已成交','已流失'].includes(c.stage)).map(c=>c.userId));
  for(const lead of leads.values())if(['已拒绝','已成交'].includes(lead.status))stopped.add(lead.userId);
  for(const e of all('event').filter(e=>e.action==='收到回复')){
   const lead=leads.get(e.leadId),id='followup:reply:'+e.id;if(!lead||get(id)||stopped.has(lead.userId))continue;
   put('followup',{id,eventId:e.id,executionId:e.executionId||'',userId:lead.userId,leadId:lead.id,accountId:e.accountId,reason:'收到新回复',content:e.note,source:e.source,status:'待处理',dueAt:e.observedAt||e.at,createdAt:now()});
  }
  for(const c of customers){if(!c.nextFollowAt||Date.parse(c.nextFollowAt)>Date.parse(now())||stopped.has(c.userId))continue;const id='followup:due:'+c.userId+':'+c.nextFollowAt;if(!get(id))put('followup',{id,userId:c.userId,accountId:c.ownerAccountId,reason:'跟进已到期',status:'待处理',dueAt:c.nextFollowAt,createdAt:now()});}
  for(const t of all('followup').filter(t=>t.status==='待处理')){
   if(stopped.has(t.userId)){put('followup',{...t,status:'已停止',finishedAt:now()});continue;}
   if(String(t.id||'').startsWith('followup:due:')){
    const c=get('customer:'+t.userId);
    if(!c?.nextFollowAt||c.nextFollowAt!==t.dueAt){put('followup',{...t,status:'已更新',finishedAt:now()});continue;}
    if(c.ownerAccountId&&c.ownerAccountId!==t.accountId){put('followup',{...t,accountId:c.ownerAccountId});}
   }
  }
 }
 function state(){
  const accounts=new Map(all('account').map(a=>[a.id,a])),leads=new Map(all('lead').map(l=>[l.id,l]));
  const events=all('event'),executions=all('execution');
  const eventsById=new Map(events.map(event=>[event.id,event])),executionsByComment=new Map(),replies=new Map();
  for(const execution of executions){
   if(!execution.verifiedCommentId)continue;
   const key='verified-comment:'+execution.verifiedCommentId;
   if(!executionsByComment.has(key))executionsByComment.set(key,[]);
   executionsByComment.get(key).push(execution.id);
  }
  for(const event of events){
   if(event.action!=='收到回复')continue;
   const ids=new Set(executionsByComment.get(event.relatedEventId));
   if(event.executionId)ids.add(event.executionId);
   for(const id of ids){
    if(!replies.has(id))replies.set(id,[]);
    replies.get(id).push(event);
   }
  }
  return {feedback:executions.map(x=>{const a=accounts.get(x.accountId),l=leads.get(x.leadId),isDy=x.platform==='douyin'||l?.platform==='douyin';return {id:x.id,platform:isDy?'douyin':'xhs',accountId:x.accountId,accountName:a?.name||'未知账号',platformId:x.platformId||a?.platformId||'',operator:a?.operator||'',targetName:l?.name||'',targetUserId:l?.userId||'',feedId:x.feedId,url:(isDy?'https://www.douyin.com/video/':'https://www.xiaohongshu.com/explore/')+encodeURIComponent(x.feedId||''),kind:x.kind,targetCommentId:x.commentId,content:x.content,status:x.status,verificationClosedAt:x.verificationClosedAt,verificationReason:x.verificationReason,aiReview:x.aiReview,createdAt:x.createdAt,publishedAt:eventsById.get('verified-comment:'+x.verifiedCommentId)?.at,verifiedCommentId:x.verifiedCommentId,verifiedAt:x.verifiedAt,lastReadAt:x.lastReadAt,visible:x.lastCommentVisible,readCount:x.lastReadCount,error:x.releaseError||x.monitorError||x.verificationError||x.error||'',nextMonitorAt:x.nextMonitorAt,replies:(replies.get(x.id)||[]).map(e=>({id:e.id,userId:e.responderUserId||leads.get(e.leadId)?.userId,name:leads.get(e.leadId)?.name||'未知用户',content:e.note,at:e.at,source:e.source,commentId:e.commentId}))};}),followups:all('followup')};}
 return {sync,state,finish(b){const t=get(b.id);if(!t||!all('followup').some(x=>x.id===b.id))throw Error('待办不存在');if(t.status!=='待处理')return t;const note=String(b.note||'').trim().slice(0,2000),at=now();put('customer-note',{id:'followup-note:'+t.id,userId:t.userId,followupId:t.id,at,text:'完成跟进（'+t.reason+'）'+(note?'：'+note:'')});return put('followup',{...t,status:'已完成',note,finishedAt:at});}};
}
