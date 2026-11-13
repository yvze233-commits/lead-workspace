export function metrics({leads,events,accounts,executions},at=new Date()){
  const day=x=>new Date(x).toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
  const todays=events.filter(e=>day(e.at)===day(at));
  function count(accountId){
    const rows=todays.filter(e=>!accountId||e.accountId===accountId);
    return {
      verifiedComments:new Set(rows.filter(e=>e.action==='评论成功'&&e.source==='平台核验').map(e=>e.commentId||e.id)).size,
      manualComments:rows.filter(e=>e.action==='评论成功'&&e.source!=='平台核验').length,
      consultingUsers:new Set(rows.filter(e=>e.action==='有效咨询').map(e=>leads.find(l=>l.id===e.leadId)?.userId||e.leadId)).size,
      unverified:executions.filter(e=>(!accountId||e.accountId===accountId)&&['结果未知','执行器报告成功'].includes(e.status)).length,
    };
  }
  return {today:count(),accounts:accounts.map(a=>({accountId:a.id,...count(a.id)}))};
}
