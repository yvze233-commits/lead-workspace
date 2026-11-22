export function metrics({leads,events,accounts,executions},at=new Date()){
  const day=x=>new Date(x).toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
  const todays=events.filter(e=>day(e.at)===day(at));
  const execById=new Map((executions||[]).map(x=>[x.id,x]));
  const isCurrentlyValid=e=>{
    const ex=e.executionId?execById.get(e.executionId):(e.commentId?(executions||[]).find(x=>x.verifiedCommentId===e.commentId):null);
    if(!ex)return true;
    return ex.lastCommentVisible!==false&&ex.independentVisible!==false&&!ex.visibilityReadError;
  };
  function count(accountId){
    const rows=todays.filter(e=>!accountId||e.accountId===accountId);
    const verifiedRows=rows.filter(e=>e.action==='评论成功'&&e.source==='平台核验');
    return {
      verifiedComments:new Set(verifiedRows.filter(isCurrentlyValid).map(e=>e.commentId||e.id)).size,
      historicalVerifiedComments:new Set(verifiedRows.map(e=>e.commentId||e.id)).size,
      manualComments:rows.filter(e=>e.action==='评论成功'&&e.source!=='平台核验').length,
      consultingUsers:new Set(rows.filter(e=>e.action==='有效咨询').map(e=>leads.find(l=>l.id===e.leadId)?.userId||e.leadId)).size,
      unverified:executions.filter(e=>(!accountId||e.accountId===accountId)&&['结果未知','执行器报告成功'].includes(e.status)).length,
    };
  }
  return {today:count(),accounts:accounts.map(a=>({accountId:a.id,...count(a.id)}))};
}
