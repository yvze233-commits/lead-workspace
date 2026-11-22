export function installFeedback({all,get,put,now}){
 const terminal=uid=>['已拒绝','已成交','已流失'].includes(get('customer:'+uid)?.stage)||all('lead').some(l=>l.userId===uid&&['已拒绝','已成交'].includes(l.status));
 function sync(){
  for(const e of all('event').filter(e=>e.action==='收到回复')){
   const lead=get(e.leadId),id='followup:reply:'+e.id;if(!lead||get(id)||terminal(lead.userId))continue;
   put('followup',{id,eventId:e.id,executionId:e.executionId||'',userId:lead.userId,leadId:lead.id,accountId:e.accountId,reason:'收到新回复',content:e.note,source:e.source,status:'待处理',dueAt:e.observedAt||e.at,createdAt:now()});
  }
  for(const c of all('customer')){if(!c.nextFollowAt||Date.parse(c.nextFollowAt)>Date.parse(now())||terminal(c.userId))continue;const id='followup:due:'+c.userId+':'+c.nextFollowAt;if(!get(id))put('followup',{id,userId:c.userId,accountId:c.ownerAccountId,reason:'跟进已到期',status:'待处理',dueAt:c.nextFollowAt,createdAt:now()});}
  for(const t of all('followup').filter(t=>t.status==='待处理')){
   if(terminal(t.userId)){put('followup',{...t,status:'已停止',finishedAt:now()});continue;}
   if(String(t.id||'').startsWith('followup:due:')){
    const c=get('customer:'+t.userId);
    if(!c?.nextFollowAt||c.nextFollowAt!==t.dueAt){put('followup',{...t,status:'已更新',finishedAt:now()});continue;}
    if(c.ownerAccountId&&c.ownerAccountId!==t.accountId){put('followup',{...t,accountId:c.ownerAccountId});}
   }
  }
 }
 function state(){const accounts=new Map(all('account').map(a=>[a.id,a])),leads=new Map(all('lead').map(l=>[l.id,l])),events=all('event');return {feedback:all('execution').map(x=>{const a=accounts.get(x.accountId),l=leads.get(x.leadId),isDy=x.platform==='douyin'||l?.platform==='douyin';return {id:x.id,platform:isDy?'douyin':'xhs',accountId:x.accountId,accountName:a?.name||'未知账号',platformId:x.platformId||a?.platformId||'',operator:a?.operator||'',targetName:l?.name||'',targetUserId:l?.userId||'',feedId:x.feedId,url:(isDy?'https://www.douyin.com/video/':'https://www.xiaohongshu.com/explore/')+encodeURIComponent(x.feedId||''),kind:x.kind,targetCommentId:x.commentId,content:x.content,status:x.status,verificationClosedAt:x.verificationClosedAt,verificationReason:x.verificationReason,aiReview:x.aiReview,createdAt:x.createdAt,publishedAt:events.find(e=>e.id==='verified-comment:'+x.verifiedCommentId)?.at,verifiedCommentId:x.verifiedCommentId,verifiedAt:x.verifiedAt,lastReadAt:x.lastReadAt,visible:x.lastCommentVisible,readCount:x.lastReadCount,error:x.releaseError||x.monitorError||x.verificationError||x.error||'',nextMonitorAt:x.nextMonitorAt,replies:events.filter(e=>e.action==='收到回复'&&(e.executionId===x.id||(x.verifiedCommentId&&e.relatedEventId==='verified-comment:'+x.verifiedCommentId))).map(e=>({id:e.id,userId:e.responderUserId||leads.get(e.leadId)?.userId,name:leads.get(e.leadId)?.name||'未知用户',content:e.note,at:e.at,source:e.source,commentId:e.commentId}))};}),followups:all('followup')};}
 return {sync,state,finish(b){const t=get(b.id);if(!t||!all('followup').some(x=>x.id===b.id))throw Error('待办不存在');if(t.status!=='待处理')return t;const note=String(b.note||'').trim().slice(0,2000),at=now();put('customer-note',{id:'followup-note:'+t.id,userId:t.userId,followupId:t.id,at,text:'完成跟进（'+t.reason+'）'+(note?'：'+note:'')});return put('followup',{...t,status:'已完成',note,finishedAt:at});}};
}
