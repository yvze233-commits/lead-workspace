import {validatedReportingUrl} from './reporting-url.mjs';
export function installCoordination({configuration,fetcher=fetch}){
 async function request(action,lead,taskId,accountId,extra={}){
  const c=configuration();if(!c.enabled)return;
  const r=await fetcher(validatedReportingUrl(c.url,{allowInsecureHttp:c.allowInsecureHttp===true}).href,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:'Bearer '+c.token},body:JSON.stringify({action,deviceId:c.deviceId,userId:lead.userId,commentId:lead.commentId||'',operationId:taskId,accountId,...extra}),signal:AbortSignal.timeout(15000)});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.allowed){
   const error=Error(d.error||'总部协调 HTTP '+r.status+'，暂不执行');
   if(r.status===409)error.code='CONTACT_CONFLICT';
   throw error;
  }
 }
 return {reserve:(l,t,a)=>request('reserve-customer',l,t,a),begin:(l,t,a,opts)=>request('begin-contact',l,t,a,opts||{}),release:(l,t,a)=>request('release-customer',l,t,a)};
}
