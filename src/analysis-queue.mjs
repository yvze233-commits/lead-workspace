import {leadPriorityScore} from './contact-policy.mjs';
export function installAnalysisQueue({all,get,put,now,analyze,configured,autoBacklog=false,eligible=()=>true,onError=console.warn}) {
  let running=false;
  const config=()=>({autoBacklog,...(get('analysis-config')||{id:'analysis-config',concurrency:2,dailyLimit:200})});
  const day=t=>new Date(t).toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
  const used=()=>all('analysis-attempt').filter(x=>day(x.at)===day(now())).length;
  for(const item of all('analysis-job')) {
    if(['排队中','分析中'].includes(item.status)) put('analysis-job',{...item,status:'排队中',error:'服务重启，恢复分析'});
  }
  const scheduleDrain=()=>setImmediate(()=>{drain().catch(onError);});
  scheduleDrain();
  const idFor=id=>'analysis:'+id;
  function pendingCounts(){
    const leads=all('lead'),jobs=all('analysis-job');
    const unanalysed=leads.filter(l=>!l.analysis).length;
    const forced=new Set(jobs.filter(j=>j.force&&j.status!=='已完成').map(j=>j.leadId));
    const reanalysis=leads.filter(l=>l.analysis&&forced.has(l.id)).length;
    return {unanalysed,reanalysis,pendingTotal:unanalysed+reanalysis};
  }
  function enqueue(leadId,{paused=false,reason='',force=false,automatic=false}={}) {
    const lead=get(leadId),old=get(idFor(leadId));
    if(!lead || (lead.analysis&&!force) || ['排队中','分析中'].includes(old?.status)) return false;
    put('analysis-job',{id:idFor(leadId),leadId,force,automatic,status:paused?'额度暂停':'排队中',error:reason,attempts:0,updatedAt:now()});
    if(!paused) scheduleDrain();
    return true;
  }
  async function drain() {
    if(running)return;
    running=true;
    try {
      await Promise.all(Array.from({length:config().concurrency},async()=>{for(;;){
        const job=all('analysis-job').filter(x=>x.status==='排队中'&&(!x.automatic||config().autoBacklog)&&eligible(get(x.leadId))).sort((a,b)=>leadPriorityScore(get(b.leadId),now())-leadPriorityScore(get(a.leadId),now()))[0];if(!job)break;
        if(get(job.leadId)?.analysis&&!job.force){put('analysis-job',{...job,status:'已完成',error:''});continue;}
        if(!configured()){put('analysis-job',{...job,status:'配置暂停',error:'请配置 AI 密钥和模型'});continue;}
        if(config().dailyLimit>0&&used()>=config().dailyLimit){put('analysis-job',{...job,status:'日预算暂停',error:'达到每日分析调用上限，次日恢复'});continue;}
        put('analysis-attempt',{id:'analysis-attempt:'+job.id+':'+now()+':'+(job.attempts||0),at:now(),leadId:job.leadId});
        put('analysis-job',{...job,status:'分析中',attempts:(job.attempts||0)+1,updatedAt:now()});
        try{await analyze(job.leadId);put('analysis-job',{...get(job.id),force:false,status:'已完成',error:'',updatedAt:now()});}
        catch(e){const current=get(job.id),maxRetries=process.env.NODE_ENV==='test'?3:6,retry=/429|500|502|503|504|timeout|超时|fetch failed|原文已更新/i.test(e.message)&&current.attempts<maxRetries;put('analysis-job',{...current,status:retry?'等待重试':'失败',error:e.message,nextAttemptAt:retry?new Date(Date.parse(now())+30000*Math.min(8,2**Math.min(current.attempts,3))).toISOString():'',updatedAt:now()});}
      }}));
    }finally{running=false;}
  }
  return {configuration:()=>({...config(),...pendingCounts(),usedToday:used(),remainingToday:(config().dailyLimit===0?null:Math.max(0,config().dailyLimit-used())),backlog:all('lead').filter(l=>!l.analysis||(l.analysis.value==='待复核'&&!l.autoReviewAt)).length,nextResetAt:new Date(Date.parse(now())+86400000).toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'})+' 00:00（北京时间）'}),configure(b){const concurrency=Number(b.concurrency),dailyLimit=Number(b.dailyLimit);if(!Number.isInteger(concurrency)||concurrency<1||concurrency>5||!Number.isInteger(dailyLimit)||dailyLimit<0||dailyLimit>2000)throw Error('并发1–5，每日调用上限0–2000，0表示不限');return put('config',{id:'analysis-config',concurrency,dailyLimit,autoBacklog:b.autoBacklog===undefined?config().autoBacklog:b.autoBacklog===true});},tick(){for(const j of all('analysis-job')){const transientFail=process.env.NODE_ENV!=='test'&&j.status==='失败'&&/429|500|502|503|504|timeout|超时|fetch failed/i.test(String(j.error||''))&&(Date.parse(now())-Date.parse(j.updatedAt||0)>=180000);if((j.status==='日预算暂停'&&(config().dailyLimit===0||used()<config().dailyLimit))||(j.status==='等待重试'&&Date.parse(j.nextAttemptAt)<=Date.parse(now()))||(j.status==='配置暂停'&&configured())||transientFail)put('analysis-job',{...j,status:'排队中',...(transientFail?{attempts:0,error:''}:{})});}if(config().autoBacklog&&configured()){
 const available=config().dailyLimit===0?Infinity:Math.max(0,config().dailyLimit-used());
 let queued=all('analysis-job').filter(j=>['排队中','分析中'].includes(j.status)&&eligible(get(j.leadId))).length;
 for(const l of all('lead').sort((a,b)=>leadPriorityScore(b,now())-leadPriorityScore(a,now())||(b.sourcePublishedAt||b.createdAt||'').localeCompare(a.sourcePublishedAt||a.createdAt||''))){
  if(queued>=available)break;
  const j=get(idFor(l.id));
  if(l.analysis&&!l.analysis.demandType&&!l.autoDemandAt&&eligible(l)){if(enqueue(l.id,{force:true,automatic:true})){put('lead',{...get(l.id),autoDemandAt:now()});queued++;}continue;}
  if(l.analysis?.value==='待复核'&&!l.autoReviewAt&&eligible(l)){if(enqueue(l.id,{force:true,automatic:true})){put('lead',{...get(l.id),autoReviewAt:now()});queued++;}continue;}
  if(!l.analysis&&eligible(l)&&(!j||['额度暂停','配置暂停','日预算暂停'].includes(j.status))&&enqueue(l.id,{automatic:true}))queued++;
 }
}return drain();},enqueue,state:()=>all('analysis-job').map(x=>get(x.leadId)?.analysis&&!x.force?{...x,status:'已完成',error:''}:x),resume({collectionId,userIds,leadIds,force=false,limit=30}={}){
    if(!Number.isInteger(Number(limit))||Number(limit)<1||Number(limit)>200)throw Error('本次分析上限应为 1 至 200');
    if(!configured())throw Error('请先配置 AI 密钥和模型');
    const users=userIds&&new Set(userIds);
    const idSet=leadIds&&new Set(leadIds);
    let queued=0,skippedPaused=0;
    for(const lead of all('lead')){
      if(queued>=Number(limit))break;
      if((!idSet||idSet.has(lead.id))&&(!users||users.has(lead.userId))&&(!collectionId||lead.collectionId===collectionId||lead.collectionIds?.includes(collectionId))){
       if(!eligible(lead)){skippedPaused++;continue;}
       if(enqueue(lead.id,{force}))queued++;
      }
    }
    if(!queued&&skippedPaused)throw Error('该任务已暂停，请先恢复任务后再分析');
    return {queued};
  }};
}
