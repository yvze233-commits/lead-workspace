import {randomUUID} from 'node:crypto';
import {validatePlan} from './collection-plan.mjs';
export function installSchedules({all,get,put,now,collector}){
 const busy=new Set();
 const platform=provider=>collector.platformFor?.(provider)||(provider==='douyin'?'douyin':'xhs');
 return {state:()=>({schedules:all('collection-schedule')}),save(b){
  if(!b?.plan||typeof b.plan!=='object'||Array.isArray(b.plan))throw Error('缺少有效的采集计划');
  const intervalMinutes=Number(b.intervalMinutes);if(!Number.isInteger(intervalMinutes)||intervalMinutes<30||intervalMinutes>10080)throw Error('采集间隔须为30–10080分钟');
  const targetCount=Number(b.plan.targetCount??5);if(!Number.isInteger(targetCount)||targetCount<1||targetCount>30)throw Error('每轮评论目标须为1–30');const plan={...validatePlan(b.plan),...(b.provider&&!b.plan.provider&&['auto','tikhub','executor','douyin'].includes(b.provider)?{provider:b.provider}:{}),targetCount,incremental:b.plan.incremental===true,refreshHours:Number(b.plan.refreshHours||6)},old=b.id?get(b.id):null;if(!Number.isInteger(plan.refreshHours)||plan.refreshHours<1||plan.refreshHours>168)throw Error('重复笔记复查间隔1–168小时');if(b.id&&!all('collection-schedule').some(x=>x.id===b.id))throw Error('计划不存在');
  return put('collection-schedule',{...old,id:old?.id||randomUUID(),plan,intervalMinutes,enabled:b.enabled===undefined?old?.enabled===true:b.enabled===true,nextRunAt:old?.nextRunAt||now(),updatedAt:now()});
 },async tick(){
  const due=all('collection-schedule').filter(s=>s.enabled&&(s.pendingDispatch?.token||!Number.isFinite(Date.parse(s.nextRunAt))||Date.parse(s.nextRunAt)<=Date.parse(now()))).sort((a,b)=>String(a.nextRunAt||'').localeCompare(String(b.nextRunAt||'')));
  await Promise.all(['xhs','douyin'].map(async plat=>{
   if(busy.has(plat))return;
   const s=due.find(s=>platform(s.plan?.provider)===plat);
   if(!s)return;
   if(!s.pendingDispatch?.token&&all('collection').some(j=>j.status==='运行中'&&platform(j.provider)===plat))return;
   busy.add(plat);
   try{await dispatch(s);}finally{busy.delete(plat);}
  }));
 }};
 async function dispatch(s){
  const token=s.pendingDispatch?.token||randomUUID();
  const dispatchAt=Number.isFinite(Date.parse(s.pendingDispatch?.at))?s.pendingDispatch.at:now();
  const existing=all('collection').find(c=>c.dispatchToken===token);
  if(existing){
   put('collection-schedule',{...s,pendingDispatch:null,lastCollectionId:existing.id,lastRunAt:dispatchAt,nextRunAt:new Date(Date.parse(dispatchAt)+s.intervalMinutes*60000).toISOString(),error:'',dispatchFailures:0});
   return;
  }
  put('collection-schedule',{...s,pendingDispatch:{token,at:dispatchAt}});
  try{
   const r=await collector.route('/api/collect',{...s.plan,scheduleId:s.id,dispatchToken:token});
   put('collection-schedule',{...get(s.id),pendingDispatch:null,lastCollectionId:r.id,lastRunAt:dispatchAt,nextRunAt:new Date(Date.parse(dispatchAt)+s.intervalMinutes*60000).toISOString(),error:'',dispatchFailures:0});
  }catch(e){
   const landed=all('collection').find(c=>c.dispatchToken===token);
   if(landed){
    put('collection-schedule',{...get(s.id),pendingDispatch:null,lastCollectionId:landed.id,lastRunAt:dispatchAt,nextRunAt:new Date(Date.parse(dispatchAt)+s.intervalMinutes*60000).toISOString(),error:'',dispatchFailures:0});
    return;
   }
   const fails=(s.dispatchFailures||0)+1;
   put('collection-schedule',{...get(s.id),pendingDispatch:null,error:e.message,dispatchFailures:fails,nextRunAt:new Date(Date.parse(now())+Math.min(s.intervalMinutes*60000,60000*2**Math.min(fails,8))).toISOString()});
  }
 }
}
