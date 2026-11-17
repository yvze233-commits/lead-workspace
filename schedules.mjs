import {randomUUID} from 'node:crypto';
import {validatePlan} from './collection-plan.mjs';
export function installSchedules({all,get,put,now,collector}){
 let busy=false;
 return {state:()=>({schedules:all('collection-schedule')}),save(b){
  const intervalMinutes=Number(b.intervalMinutes);if(!Number.isInteger(intervalMinutes)||intervalMinutes<30||intervalMinutes>10080)throw Error('采集间隔须为30–10080分钟');
  const targetCount=Number(b.plan.targetCount??5);if(!Number.isInteger(targetCount)||targetCount<1||targetCount>30)throw Error('每轮评论目标须为1–30');const plan={...validatePlan(b.plan),targetCount,incremental:b.plan.incremental===true,refreshHours:Number(b.plan.refreshHours||6)},old=b.id?get(b.id):null;if(!Number.isInteger(plan.refreshHours)||plan.refreshHours<1||plan.refreshHours>168)throw Error('重复笔记复查间隔1–168小时');if(b.id&&!all('collection-schedule').some(x=>x.id===b.id))throw Error('计划不存在');
  return put('collection-schedule',{...old,id:old?.id||randomUUID(),plan,intervalMinutes,enabled:b.enabled===true,nextRunAt:old?.nextRunAt||now(),updatedAt:now()});
 },async tick(){if(busy)return;busy=true;try{
  if(all('collection').some(j=>j.status==='运行中'))return;
  const s=all('collection-schedule').filter(s=>s.enabled&&(!Number.isFinite(Date.parse(s.nextRunAt))||Date.parse(s.nextRunAt)<=Date.parse(now()))).sort((a,b)=>String(a.nextRunAt||'').localeCompare(String(b.nextRunAt||'')))[0];if(!s)return;
  // Reserve the next slot before dispatch. Restart never replays missed intervals in a burst.
  put('collection-schedule',{...s,nextRunAt:new Date(Date.parse(now())+s.intervalMinutes*60000).toISOString(),lastRunAt:now()});
  try{const r=await collector.route('/api/collect',s.plan);put('collection-schedule',{...get(s.id),lastCollectionId:r.id,error:'',dispatchFailures:0});}catch(e){put('collection-schedule',{...get(s.id),error:e.message,dispatchFailures:(s.dispatchFailures||0)+1,nextRunAt:new Date(Date.parse(now())+Math.min(s.intervalMinutes*60000,60000*2**Math.min((s.dispatchFailures||0)+1,8))).toISOString()});}
 }finally{busy=false;}}};
}
