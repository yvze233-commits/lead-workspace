const beijingDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'});
export const dateKey=value=>{const date=new Date(value);return value&&Number.isFinite(+date)?beijingDate.format(date):'';};
export function demandType(customer){
 const a=customer.analysis;
 return ['寻找机构','比较课程','费用试听','学习方法','非目标'].includes(a?.demandType)?a.demandType:'尚未细分';
}
export function insightData(state,{range='all',account='',now=Date.now()}={}){
 const day=dateKey(now),start=range==='today'?day:range==='7d'?dateKey(now-6*86400000):'';
 const within=t=>{const key=dateKey(t);return !!key&&(!start||key>=start)&&key<=day;};
 const leads=state.leads||[],customers=state.customers||[],allEvents=state.events||[];
 const uid=e=>e.responderUserId||leads.find(l=>l.id===e.leadId)?.userId;
 const assigned=c=>!account||c.ownerAccountId===account||(c.tasks||[]).some(t=>t.accountId===account);
 const firstSeen=c=>(c.signals||[]).map(l=>l.firstSeenAt||l.createdAt).filter(Boolean).sort()[0];
 const cs=customers.filter(c=>assigned(c)&&(range==='all'||within(firstSeen(c))));
 const xs=(state.executions||[]).filter(x=>(!account||x.accountId===account)&&(range==='all'||within(x.finishedAt||x.createdAt)));
 const es=allEvents.filter(e=>(!account||e.accountId===account)&&(range==='all'||within(e.at)));
 const verified=xs.filter(x=>x.status==='已核验成功');
 const targets=cs.filter(c=>['寻找机构','比较课程','费用试听'].includes(demandType(c))&&c.analysis?.value==='可跟进'&&['高','中'].includes(c.analysis.intent));
 const users=ids=>[...new Set(ids.filter(Boolean))].map(id=>customers.find(c=>c.userId===id)||{userId:id,name:id,signals:[]});
 const touched=users(verified.map(x=>leads.find(l=>l.id===x.leadId)?.userId));
 const replies=users(es.filter(e=>e.action==='收到回复').map(uid));
 const consulting=users(es.filter(e=>e.action==='有效咨询').map(uid));
 return {cs,xs,es,ls:leads,targets,verified,touched,replies,consulting,within,uid,users,
  sets:{all:cs,valuable:targets,touched,replied:replies,consulting},
  label:(range==='today'?'今日':range==='7d'?'近 7 天':'累计')+' · '+(account?(state.accounts||[]).find(a=>a.id===account)?.name||'指定账号':'全部账号')};
}
