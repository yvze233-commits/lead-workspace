export function metrics({leads,events,accounts,executions},at=new Date()){
  const format=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'});
  const day=x=>{const date=new Date(x);return Number.isNaN(+date)?'Invalid Date':format.format(date);};
  const today=day(at),todays=[],eventsByAccount=new Map();
  for(const e of events){
    if(day(e.at)!==today)continue;
    todays.push(e);
    if(!eventsByAccount.has(e.accountId))eventsByAccount.set(e.accountId,[]);
    eventsByAccount.get(e.accountId).push(e);
  }
  const execById=new Map(),execByComment=new Map(),unverifiedByAccount=new Map();
  const leadUsers=new Map(leads.map(l=>[l.id,l.userId]));
  let unverifiedTotal=0;
  for(const x of executions){
    execById.set(x.id,x);
    if(x.verifiedCommentId&&!execByComment.has(x.verifiedCommentId))execByComment.set(x.verifiedCommentId,x);
    if(['结果未知','执行器报告成功'].includes(x.status)){
      unverifiedTotal++;
      unverifiedByAccount.set(x.accountId,(unverifiedByAccount.get(x.accountId)||0)+1);
    }
  }
  const isCurrentlyValid=e=>{
    const ex=e.executionId?execById.get(e.executionId):execByComment.get(e.commentId);
    if(!ex)return true;
    return ex.lastCommentVisible!==false&&ex.independentVisible!==false;
  };
  function count(accountId){
    const rows=accountId?eventsByAccount.get(accountId)||[]:todays;
    const verifiedRows=rows.filter(e=>e.action==='评论成功'&&e.source==='平台核验');
    return {
      verifiedComments:new Set(verifiedRows.filter(isCurrentlyValid).map(e=>e.commentId||e.id)).size,
      historicalVerifiedComments:new Set(verifiedRows.map(e=>e.commentId||e.id)).size,
      manualComments:rows.filter(e=>e.action==='评论成功'&&e.source!=='平台核验').length,
      consultingUsers:new Set(rows.filter(e=>e.action==='有效咨询').map(e=>leadUsers.get(e.leadId)||e.leadId)).size,
      unverified:accountId?unverifiedByAccount.get(accountId)||0:unverifiedTotal,
    };
  }
  return {today:count(),accounts:accounts.map(a=>({accountId:a.id,...count(a.id)}))};
}
