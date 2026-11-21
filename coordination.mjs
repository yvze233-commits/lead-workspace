export function installCoordination({configuration,fetcher=fetch}){
 async function request(action,lead,taskId,accountId){
  const c=configuration();if(!c.enabled)return;
  const r=await fetcher(c.url,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:'Bearer '+c.token},body:JSON.stringify({action,deviceId:c.deviceId,userId:lead.userId,commentId:lead.commentId||'',operationId:taskId,accountId}),signal:AbortSignal.timeout(15000)});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.allowed){
   const error=Error(d.error||'总部协调 HTTP '+r.status+'，暂不执行');
   if(r.status===409)error.code='CONTACT_CONFLICT';
   throw error;
  }
 }
 return {reserve:(l,t,a)=>request('reserve-customer',l,t,a),begin:(l,t,a)=>request('begin-contact',l,t,a),release:(l,t,a)=>request('release-customer',l,t,a)};
}
