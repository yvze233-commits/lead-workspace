import {randomUUID} from 'node:crypto';
export const stages=['待判断','可跟进','已触达','已回复','有效咨询','预约试听','已成交','已流失','已拒绝'];
export function installCustomers({all,get,put,now}){
 function state(userId){
  const leads=all('lead').filter(lead=>!userId||lead.userId===userId),eventRows=all('event'),notes=all('customer-note'),tasks=all('task');
  const savedCustomers=userId?null:new Map(all('customer').map(customer=>[customer.id,customer]));
  const byUser=(rows,key='userId')=>{const m=new Map();for(const r of rows){const k=r[key];if(!k)continue;let list=m.get(k);if(!list){list=[];m.set(k,list);}list.push(r);}return m;};
  const leadsByUser=byUser(leads),notesByUser=byUser(notes),tasksByUser=byUser(tasks),eventsByLead=byUser(eventRows,'leadId');
  const sequence=['待判断','可跟进','已触达','已回复','有效咨询','预约试听','已成交'];
  const stopped=['已拒绝','已成交','已流失'];
  return [...leadsByUser.keys()].map(userId=>{
   const signals=leadsByUser.get(userId)||[],events=signals.flatMap(l=>eventsByLead.get(l.id)||[]),saved=savedCustomers?savedCustomers.get('customer:'+userId):get('customer:'+userId);
   const lastStage=events.slice().sort((a,b)=>(b.at||'').localeCompare(a.at||'')).find(e=>['有效咨询','预约试听','已成交','已拒绝'].includes(e.action))?.action;
   const inferred=signals.some(l=>l.status==='已拒绝')?'已拒绝':signals.some(l=>l.status==='已成交')?'已成交':lastStage?lastStage:events.some(e=>e.action==='收到回复')?'已回复':events.some(e=>['评论成功','私信成功'].includes(e.action))?'已触达':signals.some(l=>l.analysis?.value==='可跟进')?'可跟进':'待判断';
   const stage=stopped.includes(inferred)?inferred:stopped.includes(saved?.stage)?saved.stage:sequence[Math.max(sequence.indexOf(inferred),sequence.indexOf(saved?.stage))]||inferred;
   const latest=signals.slice().sort((a,b)=>(b.sourcePublishedAt||b.createdAt||'').localeCompare(a.sourcePublishedAt||a.createdAt||'')).find(l=>l.analysis);
   const userTasks=tasksByUser.get(userId)||[];
   return {id:'customer:'+userId,userId,name:signals[0].name,stage:inferred,tags:[],nextFollowAt:'',...saved,stage,analysis:latest?.analysis,analyzedAt:latest?.analyzedAt,analysisLeadId:latest?.id,ownerAccountId:saved?.ownerAccountId||userTasks.filter(t=>t.status!=='已取消').at(-1)?.accountId||'',signals,events,notes:notesByUser.get(userId)||[],tasks:userTasks};
  });
 }
 return {state,route(url,b){
  const customer=b.userId&&state(b.userId)[0];if(!customer)throw Error('客户不存在');
  if(url==='/api/customers/remind'){
   const days=Number(b.days);if(![1,3].includes(days))throw Error('提醒时间无效');
   const saved=get(customer.id)||{id:customer.id,userId:b.userId};
   return put('customer',{...saved,nextFollowAt:new Date(Date.parse(now())+days*86400000).toISOString(),updatedAt:now()});
  }
  if(url==='/api/customers/save'){
   if(!stages.includes(b.stage))throw Error('客户阶段无效');
   if(['已拒绝','已成交'].includes(customer.stage)&&b.stage!==customer.stage)throw Error('已停止触达的客户不能通过修改阶段重新启用');
   if(b.nextFollowAt&&!Number.isFinite(Date.parse(b.nextFollowAt)))throw Error('跟进时间无效');
   if(b.ownerAccountId&&!all('account').some(a=>a.id===b.ownerAccountId))throw Error('跟进账号不存在');
   const row={id:customer.id,userId:b.userId,stage:b.stage,ownerAccountId:b.ownerAccountId||'',tags:String(b.tags||'').split(/[,，]/).map(t=>t.trim()).filter(Boolean).slice(0,20),nextFollowAt:b.nextFollowAt?new Date(b.nextFollowAt).toISOString():'',lostReason:String(b.lostReason||'').slice(0,1000),updatedAt:now()};
   if(b.stage==='已流失'&&!row.lostReason)throw Error('请填写流失原因');
   put('customer',row);put('customer-note',{id:randomUUID(),userId:b.userId,at:now(),text:'客户阶段：'+customer.stage+' → '+b.stage});return row;
  }
  if(url==='/api/customers/note'){const text=String(b.text||'').trim();if(!text||text.length>4000)throw Error('备注需为 1 至 4000 字');return put('customer-note',{id:randomUUID(),userId:b.userId,text,at:now()});}
  throw Error('客户接口不存在');
 }};
}
