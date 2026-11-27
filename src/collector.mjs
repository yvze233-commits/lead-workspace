import {capabilities} from './collection-plan.mjs';
import {isLowValueComment} from './contact-policy.mjs';
import {isTeamAccount,findTeamReplyInSubComments,collisionReason} from './whitelist.mjs';
import {randomUUID} from 'node:crypto';
import {sourceTime} from './source-time.mjs';
export function payload(raw){
 if(raw.code!==undefined&&![0,200,'0','200'].includes(raw.code))throw Error(`TikHub 业务错误 ${raw.code}`);
 let d=raw.data;for(let i=0;i<3;i++){if(!d||typeof d!=='object')throw Error('TikHub 返回空数据或未知结构');if(d.success===false||(d.code!==undefined&&![0,200,'0','200'].includes(d.code)))throw Error('TikHub 上游返回失败');if(d.items||d.notes||d.comments||Array.isArray(d))return d;if(d.data){d=d.data;continue}return d;}throw Error('无法解析 TikHub 响应');
}
const authorOf=item=>item.user_info||item.user||item.author||{};
const authorIdOf=item=>{
 const author=authorOf(item);
 return String(author.user_id||author.userid||author.id||author.userId||'');
};

function restoreNoteAuthors(all,put){
 const leads=all('lead');
 const missing=leads.filter(lead=>lead.sourceType==='comment'&&lead.feedId&&!lead.noteAuthorId);
 if(!missing.length)return;
 const authors=new Map(leads.filter(lead=>lead.sourceType==='note'&&lead.feedId&&lead.userId).map(lead=>[lead.feedId,lead.userId]));
 for(const record of all('raw').filter(row=>row.endpoint==='search_notes')){
  let data;
  try{data=payload(record.response);}catch{continue;}
  const items=Array.isArray(data)?data:data.items||data.notes;
  if(!Array.isArray(items))continue;
  for(const item of items){
   const note=item.note_card||item.note||item, id=note.note_id||note.id||item.id, authorId=authorIdOf(note);
   if(id&&authorId)authors.set(String(id),authorId);
  }
 }
 for(const lead of missing){
  const noteAuthorId=authors.get(lead.feedId);
  if(noteAuthorId)put('lead',{...lead,noteAuthorId});
 }
}
export function installCollector({all,get,put,aiRoute,enqueueAnalysis,now,fetcher=fetch,executorSource=null,douyinSource=null,sleep=ms=>new Promise(r=>setTimeout(r,ms))}){
 const config=()=>get('tikhub-config')||{id:'tikhub-config',apiKey:''};
 const collectorConfig=()=>{const c=get('collector-config');return {id:'collector-config',provider:c?.provider||'auto',minDelaySec:c?.minDelaySec??3,maxDelaySec:c?.maxDelaySec??7};};
 const resolveProvider=requested=>{
  const pref=['tikhub','executor','douyin','auto'].includes(requested)?requested:collectorConfig().provider;
  if(pref==='tikhub')return 'tikhub';
  if(pref==='executor')return 'executor';
  if(pref==='douyin')return 'douyin';
  if(config().apiKey)return 'tikhub';
  return executorSource?'executor':'tikhub';
 };
 const platformOf=provider=>provider==='douyin'?'douyin':'xhs';
 const isPlatformBusy=provider=>all('collection').some(j=>j.status==='运行中'&&platformOf(j.provider)===platformOf(provider));
 const dispatchNextQueued=provider=>{
  const plat=platformOf(provider);
  if(isPlatformBusy(plat))return;
  const next=all('collection')
   .filter(j=>j.status==='排队中'&&platformOf(j.provider)===plat&&!j.cancelRequested&&!get('campaign:'+j.id)?.paused)
   .sort((a,b)=>String(a.createdAt||'').localeCompare(String(b.createdAt||'')))[0];
  if(!next)return;
  const useExec=next.provider==='executor',useDy=next.provider==='douyin',key=config().apiKey;
  if(useDy?!douyinSource:useExec?!executorSource:!key)return;
  const started=put('collection',{...next,status:'运行中',error:'',nextResumeAt:null});
  setImmediate(()=>run(started,key));
 };
 restoreNoteAuthors(all,put);
 const retryable=error=>['TimeoutError','AbortError'].includes(error.name)||/HTTP (?:408|425|429|5\d\d)|fetch failed|ECONN|timeout|浏览器正在执行其他任务/i.test(error.message);
 const resumedAt=(failures=0)=>new Date(Date.parse(now())+Math.min(300000,30000*2**failures)).toISOString();
 for(const j of all('collection').filter(x=>x.status==='运行中')){
  put('collection',{...j,status:j.cancelRequested?'已停止':'已中断',
   nextResumeAt:j.cancelRequested?null:now(),error:j.cancelRequested?'':'服务重启，等待从已保存响应继续'});
 }
 async function run(job,key){
  let savedJob={...job};
  job.notes=0;job.cachedNotes=0;
  const useDouyin=job.provider==='douyin';
  const useExecutor=job.provider==='executor'||useDouyin;
  const cached=all('raw').filter(r=>r.jobId===job.id);let replay=false;
  const save=()=>{
   const changes=Object.fromEntries(Object.entries(job).filter(([field,value])=>field!=='cancelRequested'&&!Object.is(value,savedJob[field])));
   const saved=put('collection',{...(get(job.id)||job),...changes});
   savedJob={...job};
   return saved;
  };const seen=new Set();
  async function paceDelay(){
   if(!useExecutor||replay)return;
   const c=collectorConfig(),min=Math.max(0,Number(c.minDelaySec)||0),max=Math.max(min,Number(c.maxDelaySec)||0);
   if(max<=0)return;
   const ms=Math.round((min+Math.random()*(max-min))*1000);
   if(ms>0)await sleep(ms);
  }
  async function request(endpoint,params,extra={}){
   if(get(job.id)?.cancelRequested)throw Error('已停止采集');
   const saved=cached.find(r=>r.endpoint===endpoint&&JSON.stringify(r.params)===JSON.stringify(params));replay=!!saved;if(saved)return useExecutor&&saved.response?.executorData?saved.response.executorData:payload(saved.response);
   if(extra.pace&&job.requests<job.maxRequests)await paceDelay();
   if(get(job.id)?.cancelRequested)throw Error('已停止采集');
   if(job.requests>=job.maxRequests)throw Error('已达到本次请求上限');job.requests++;save();
   if(useDouyin){
    if(!douyinSource)throw Error('未启用抖音本机 Edge 采集');
    const data=endpoint==='search_notes'
     ?await douyinSource.searchVideos({keyword:params.keyword,maxNotes:job.maxNotes,page:params.page||1})
     :await douyinSource.videoComments({awemeId:params.note_id});
    put('raw',{id:randomUUID(),jobId:job.id,endpoint,params,at:now(),response:{code:0,data,executorData:data}});
    return data;
   }
   if(useExecutor){
    if(!executorSource)throw Error('未启用本机执行器采集');
    const data=endpoint==='search_notes'
     ?await executorSource.searchFeeds({keyword:params.keyword,sort:params.sort_type,timeFilter:params.time_filter,noteType:params.note_type,maxNotes:Math.max(20,job.maxNotes||20),page:params.page||1})
     :await executorSource.feedDetail({feedId:params.note_id,xsecToken:extra.xsecToken||''});
    put('raw',{id:randomUUID(),jobId:job.id,endpoint,params,at:now(),response:{code:0,data,executorData:data}});
    return data;
   }
   const url=new URL('https://api.tikhub.io/api/v1/xiaohongshu/app_v2/'+endpoint);Object.entries(params).forEach(([k,v])=>url.searchParams.set(k,String(v??'')));
   try{const r=await fetcher(url,{headers:{Authorization:`Bearer ${key}`},signal:AbortSignal.timeout(45000)});if(!r.ok)throw Error(`TikHub HTTP ${r.status}`);
   const raw=await r.json();const parsed=payload(raw);put('raw',{id:randomUUID(),jobId:job.id,endpoint,params,at:now(),response:raw});put('check',{id:'tikhub-connection',success:true,at:now()});return parsed;}catch(e){put('check',{id:'tikhub-connection',success:false,at:now(),error:'数据接口调用失败，请联系管理员检查服务或额度'});throw e;}
  }
  const associate=(lead,metadata={})=>put('lead',{...lead,...metadata,
   collectionIds:[...new Set([...(lead.collectionIds||[]),lead.collectionId,job.id].filter(Boolean))]});
  async function add(item,note,kind,parent='',rank=0,teamReplier=''){
   if(get(job.id)?.cancelRequested)throw Error('已停止采集');
   const user=authorOf(item),userId=authorIdOf(item),noteAuthorId=authorIdOf(note),nick=user.nickname||user.nick_name||'';const source=item.comment_id||item.id||item.note_id;const content=kind==='note'?[item.title||item.display_title,item.desc||item.content].filter(Boolean).join('\n'):item.content||item.text;
   if(!userId||!source||!content){job.skipped++;return}
   if(job.commentersOnly&&(!noteAuthorId||userId===noteAuthorId)){job.skipped++;return}
   // 团队自己的账号发出的评论，直接跳过不作为客户线索入库
   if(kind==='comment'&&isTeamAccount({all,get},{userId,name:nick})){job.skipped++;return}
   const collision=kind==='comment'?(teamReplier?`团队账号「${teamReplier}」已在该评论下回复过`:collisionReason({all,get},{userId,name:nick,commentId:String(source)})):'';
   const prefix=useDouyin?'dy':'xhs',sourceId=`${prefix}:${kind}:${source}`,existing=all('lead').find(l=>l.sourceId===sourceId);if(existing){if(!replay)job.duplicates++;const context=[note.title||note.display_title,note.desc,parent].filter(Boolean).join('\n');const changed=existing.content!==String(content)||existing.context!==context;
    if(changed&&existing.analysis)put('analysis-history',{id:randomUUID(),leadId:existing.id,analysis:existing.analysis,analyzedAt:existing.analyzedAt,replacedAt:now(),reason:'来源原文更新'});
    const collisionPatch=collision&&existing.status==='待处理'?{analysis:{demandType:'非目标',identity:'潜在学员',need:'团队已触达或白名单免打扰',intent:'无',value:'无效',evidence:String(content).slice(0,40),reason:'防撞车/白名单拦截：'+collision},analyzedAt:now(),model:'team-collision-guard'}:{};
    associate(existing,{content:String(content),context,...(changed?{analysis:null,analyzedAt:null,reviewed:false,comment:'',commentVersion:null}:{}),...collisionPatch,sourcePublishedAt:existing.sourcePublishedAt||sourceTime(item),lastSeenAt:now(),xsecToken:note.xsec_token||note.xsecToken||existing.xsecToken,noteAuthorId:noteAuthorId||existing.noteAuthorId,...(rank?{commentRank:rank}:{})});if(changed&&!collision&&enqueueAnalysis)enqueueAnalysis(existing.id,{force:true});return}
   const noteUrl=useDouyin?`https://www.douyin.com/video/${note.id||note.note_id}`:`https://www.xiaohongshu.com/explore/${note.id||note.note_id}`;
   const context=[note.title||note.display_title,note.desc,parent].filter(Boolean).join('\n');
   const lowValue=kind==='comment'&&isLowValueComment(content,{name:nick,context});
   const skipAI=lowValue||!!collision;
   const l={id:randomUUID(),platform:useDouyin?'douyin':'xhs',userId,name:nick||userId,sourceId,content:String(content),context,url:noteUrl,sourcePublishedAt:sourceTime(item),firstSeenAt:now(),createdAt:now(),status:'待处理',analysis:collision?{demandType:'非目标',identity:'潜在学员',need:'团队已触达或白名单免打扰',intent:'无',value:'无效',evidence:String(content).slice(0,40),reason:'防撞车/白名单拦截：'+collision}:lowValue?{demandType:'非目标',identity:'其他',need:'互动水词或非选课留言',intent:'无',value:'无效',evidence:String(content).slice(0,40),reason:'本地预筛：纯表情、打卡水词、求免费资料或同行引流，跳过 AI 计费'}:null,...(skipAI?{analyzedAt:now(),model:collision?'team-collision-guard':'local-prefilter'}:{}),keyword:job.keyword,collectionId:job.id,feedId:String(note.id||note.note_id),xsecToken:note.xsec_token||note.xsecToken||'',commentId:kind==='comment'?String(source):'',sourceType:kind,noteAuthorId,collectionGoal:job.goal,excludeCriteria:job.exclude,...(rank?{commentRank:rank}:{})};put('lead',l);job.added++;save();if(skipAI)return;
   if(job.autoAI&&enqueueAnalysis){const paused=(job.aiQueued||0)>=job.maxAI;enqueueAnalysis(l.id,{paused,reason:paused?'首批分析已入队，剩余原文按每日预算自动处理':''});if(!paused)job.aiQueued=(job.aiQueued||0)+1;save();return;}
   if(job.autoAI&&job.analyzed+job.aiErrors<job.maxAI){try{await aiRoute('POST','/api/ai',{scene:'classify',leadId:l.id});job.analyzed++}catch(e){job.aiErrors++;job.lastAIError=e.message}save()}
  }
  try{
   let searchId='',sessionId='';
   for(let page=1;page<=job.pages;page++){
    const d=await request('search_notes',{keyword:job.keyword,page,sort_type:job.sort,time_filter:job.timeFilter,note_type:job.noteType,search_id:searchId,search_session_id:sessionId});
    const list=Array.isArray(d)?d:d.items||d.notes;if(!Array.isArray(list))throw Error('搜索响应中未找到笔记列表，原始响应已保存');
    searchId=d.search_id||searchId;sessionId=d.search_session_id||sessionId;
    for(const item of list){const note=item.note_card||item.note||item;const id=note.note_id||note.id||item.id;if(!id||seen.has(id)||job.notes>=job.maxNotes)continue;if(item.model_type&&item.model_type!=='note')continue;const declaredComments=note.comments_count??note.comment_count??note.interact_info?.comment_count??item.comments_count;if(job.commentersOnly&&declaredComments!==undefined&&declaredComments!==null&&String(declaredComments).trim()!==''&&Number(declaredComments)===0){seen.add(id);job.skipped++;continue;}seen.add(id);note.id=id;note.xsec_token=note.xsec_token||item.xsec_token||item.xsecToken;job.notes++;const checkpoint=get('note-scan:'+id);const cpPlatform=checkpoint?.platform||'xhs',curPlatform=useDouyin?'douyin':'xhs';if(job.incremental&&checkpoint&&checkpoint.jobId!==job.id&&cpPlatform===curPlatform&&checkpoint.commentSort===job.commentSort&&checkpoint.complete!==false&&checkpoint.commentPages>=job.commentPages&&Date.parse(checkpoint.at)>Date.parse(now())-job.refreshHours*3600000){job.cachedNotes=(job.cachedNotes||0)+1;
     const sourceIds=checkpoint.sourceIds&&new Set(checkpoint.sourceIds);
     for(const lead of all('lead')){
      const wasScanned=sourceIds?sourceIds.has(lead.id):lead.collectionId===checkpoint.jobId||lead.collectionIds?.includes(checkpoint.jobId);
      if(lead.feedId===String(id)&&lead.sourceType==='comment'&&wasScanned){
       associate(lead,{lastSeenAt:now(),xsecToken:note.xsec_token||lead.xsecToken,noteAuthorId:authorIdOf(note)||lead.noteAuthorId});
       job.duplicates++;
      }
     }
     continue;}if(job.includeAuthors&&!job.commentersOnly)await add(note,note,'note');
     let cursor='',index=0,pageArea='UNFOLDED',completedPages=0,reachedEnd=false,cursorBroken=false;
     for(let cp=0;cp<job.commentPages;cp++){
      const comments=await request('get_note_comments',{note_id:id,cursor,index,pageArea,sort_strategy:job.commentSort},{xsecToken:note.xsec_token,pace:cp===0&&job.notes>1});
      if(useExecutor&&comments?.note){
       if(!authorIdOf(note)&&authorIdOf(comments.note))note.user_info=comments.note.user_info;
       if(!note.display_title&&comments.note.title)note.display_title=comments.note.title;
       if(!note.desc&&comments.note.desc)note.desc=comments.note.desc;
      }
      const rows=Array.isArray(comments)?comments:comments.comments;if(!Array.isArray(rows))throw Error('评论响应中未找到评论列表，原始响应已保存');
      completedPages++;
      let rank=0;
      for(const c of rows){
       rank++;
       const teamReplier=findTeamReplyInSubComments({all,get},c.sub_comments||[]);
       await add(c,note,'comment','',rank,teamReplier);
       for(const sub of c.sub_comments||[]){rank++;await add(sub,note,'comment',c.content,rank,teamReplier);}
      }
      save();
      if(!comments.has_more){reachedEnd=true;break;}
      if(!comments.cursor||comments.cursor===cursor){cursorBroken=true;break;}
      cursor=comments.cursor;index=comments.index??index;pageArea=comments.pageArea||pageArea;
     }
     if(!cursorBroken){
      put('note-scan',{id:'note-scan:'+id,platform:curPlatform,jobId:job.id,commentSort:job.commentSort,commentPages:reachedEnd?job.commentPages:completedPages,reachedEnd,complete:true,at:now()});
     }
    }
    save();if(job.notes>=job.maxNotes||!list.length||d.has_more===false){if(d.has_more===false||!list.length)job.sourceExhausted=true;break;}
    if(!useExecutor&&page<job.pages&&(!searchId||!sessionId))throw Error('缺少搜索分页标识，已停止翻页避免重复计费');
   }
   job.status = get(job.id)?.cancelRequested ? '已停止' : job.aiErrors ? '完成 · AI 部分失败' : '已完成';
   job.nextResumeAt=null;
   job.resumeFailures=0;
  } catch (error) {
   if (get(job.id)?.cancelRequested) {
    job.nextResumeAt=null;
    job.status = '已停止';
   } else if (error?.message === '已达到本次请求上限' && (job.notes > 0 || job.added > 0)) {
    job.status = job.aiErrors ? '完成 · AI 部分失败' : '已完成';
    job.error = '';
    job.nextResumeAt = null;
    job.resumeFailures = 0;
   } else {
    job.status = job.added ? '部分完成' : '失败';
    job.error = error.message;
    job.resumeFailures=(job.resumeFailures||0)+1;
    job.nextResumeAt=retryable(error)&&job.resumeFailures<=3&&job.requests<job.maxRequests?resumedAt(job.resumeFailures):null;
   }
  } finally {
   job.finishedAt = now();
   save();
   dispatchNextQueued(job.provider);
  }
 }
 return {
  platformFor:requested=>platformOf(resolveProvider(requested)),
  state:()=>{
   const jobByLead=new Map(all('analysis-job').map(row=>[row.leadId,row])),counts=new Map();
   for(const lead of all('lead'))for(const id of new Set([lead.collectionId,...(lead.collectionIds||[])])){
    if(!id)continue;
    if(!counts.has(id))counts.set(id,{analyzed:0,pending:0,aiErrors:0,hasJobs:false});
    const count=counts.get(id),job=jobByLead.get(lead.id);
    if(lead.analysis)count.analyzed++;else count.pending++;
    if(job){count.hasJobs=true;if(job.status==='失败'&&!lead.analysis)count.aiErrors++;}
   }
   return {tikhub:{hasKey:!!config().apiKey,lastCall:get('tikhub-connection')||null},collectorConfig:collectorConfig(),collections:all('collection').map(job=>{
    const count=counts.get(job.id);
    return {...job,autoAnalyzed:job.analyzed,analyzed:count?.analyzed||0,pending:count?.pending||0,aiErrors:count?.hasJobs?count.aiErrors:job.aiErrors};
   })};
  },
  async recover(){
   for(const plat of ['xhs','douyin']){
    if(isPlatformBusy(plat))continue;
    dispatchNextQueued(plat);
    if(isPlatformBusy(plat))continue;
    const job=all('collection').find(j=>{
     if(platformOf(j.provider)!==plat)return false;
     const campaign=get('campaign:'+j.id);
     const useExec=j.provider==='executor',useDy=j.provider==='douyin';
     if(useDy?!douyinSource:useExec?!executorSource:!config().apiKey)return false;
     return campaign&&!campaign.paused&&j.nextResumeAt&&!j.cancelRequested&&
      ['已中断','部分完成','失败'].includes(j.status)&&j.requests<j.maxRequests&&Date.parse(j.nextResumeAt)<=Date.parse(now());
    });
    if(job)await this.route('/api/collect-resume',{id:job.id,automatic:true});
   }
  },
  async route(url,b){
   if(url==='/api/collector/config'){
    const provider=['auto','tikhub','executor','douyin'].includes(b.provider)?b.provider:'auto';
    const minDelaySec=Number(b.minDelaySec??3),maxDelaySec=Number(b.maxDelaySec??7);
    if(!Number.isFinite(minDelaySec)||minDelaySec<0||minDelaySec>60||!Number.isFinite(maxDelaySec)||maxDelaySec<minDelaySec||maxDelaySec>120)throw Error('采集停顿间隔需为 0–120 秒，且上限不小于下限');
    return put('config',{id:'collector-config',provider,minDelaySec:Math.round(minDelaySec),maxDelaySec:Math.round(maxDelaySec)});
   }
   if(url==='/api/collect-extend'){
    const j=get(b.id);
    if(!j||!['已完成','完成 · AI 部分失败','部分完成'].includes(j.status))throw Error('采集尚未完成');
    if(j.sourceExhausted)throw Error('该来源已无更多新结果可补采');
    const isFreeLocal=j.provider==='executor'||j.provider==='douyin';
    if(!isFreeLocal&&(j.requests>=j.maxRequests||j.pages>=3))throw Error('补采达到预算或页数上限');
    if(isFreeLocal&&j.pages>=6)throw Error('补采已达最大翻页上限');
    const nextMaxReq=isFreeLocal?Math.min(200,Math.max(j.maxRequests||20,j.requests+20)):j.maxRequests;
    const nextMaxAi=isFreeLocal?Math.min(200,Math.max(j.maxAI||30,(j.aiQueued||0)+40)):j.maxAI;
    put('collection',{...j,pages:j.pages+1,maxNotes:Math.min(100,j.maxNotes+10),maxRequests:nextMaxReq,maxAI:nextMaxAi,error:'',status:'已中断'});
    return this.route('/api/collect-resume',{id:j.id});
   }
   if(url==='/api/collect-resume'){
    const j=get(b.id),useExec=j?.provider==='executor',useDy=j?.provider==='douyin',key=config().apiKey;
    if(j?.status==='运行中')return {id:j.id,alreadyRunning:true};
    if(!useExec&&!useDy&&!key)throw Error('请先配置 TikHub');
    if(useExec&&!executorSource)throw Error('本机执行器采集未启用');
    if(useDy&&!douyinSource)throw Error('抖音本机 Edge 采集未启用');
    if(!j||!['已中断','部分完成','失败','已停止','排队中'].includes(j.status))throw Error('该采集不能恢复');
    if(j.requests>=j.maxRequests){
     if(useExec||useDy){
      put('collection',{...j,maxRequests:Math.min(200,j.requests+20),maxNotes:Math.min(100,Math.max(j.maxNotes||15,(j.notes||0)+10)),maxAI:Math.min(200,Math.max(j.maxAI||30,(j.aiQueued||0)+40)),error:''});
     }else{
      throw Error('本轮请求预算已耗尽，请建立新计划');
     }
    }
    const fresh=get(b.id);
    const commentersOnly=fresh.commentersOnly===true||!!get('campaign:'+fresh.id);
    if(isPlatformBusy(fresh.provider)){
     put('collection',{...fresh,commentersOnly,includeAuthors:!commentersOnly&&fresh.includeAuthors,status:'排队中',cancelRequested:false,error:'',finishedAt:null,nextResumeAt:null});
     return {id:fresh.id,queued:true};
    }
    const resumed=put('collection',{...fresh,commentersOnly,includeAuthors:!commentersOnly&&fresh.includeAuthors,status:'运行中',cancelRequested:false,error:'',finishedAt:null,nextResumeAt:null,resumeFailures:b.automatic?(fresh.resumeFailures||0):0});
    setImmediate(()=>run(resumed,key));
    return {id:fresh.id};
   }
   if(url==='/api/collect-stop'){
    const j=get(b.id);
    if(!j||!['运行中','排队中'].includes(j.status))throw Error('任务未在运行或排队');
    if(j.status==='排队中'){put('collection',{...j,status:'已停止',cancelRequested:true,finishedAt:now()});return {ok:true};}
    put('collection',{...j,cancelRequested:true});return {ok:true};
   }
   if(url==='/api/tikhub/config'){const old=config();put('config',{id:'tikhub-config',apiKey:b.clearKey?'':String(b.apiKey||old.apiKey).trim()});return {ok:true}}
   if(url==='/api/collect'){
    const provider=resolveProvider(b.provider),key=config().apiKey;
    if(provider==='tikhub'&&!key)throw Error('请先保存 TikHub API Key');
    if(provider==='executor'&&!executorSource)throw Error('本机执行器未就绪，请先启动并扫码登录执行器');
    if(provider==='douyin'&&!douyinSource)throw Error('抖音本机 Edge 采集未启用');
    const keyword=String(b.keyword||'').trim();if(!keyword||keyword.length>100)throw Error('请输入1至100字关键词');
    const integer=(v,d,max)=>{const n=Number(v??d);if(!Number.isInteger(n)||n<1||n>max)throw Error('采集数量超出允许范围');return n};
    if(b.autoAI&&!(get('settings')?.apiKey&&get('settings')?.model))throw Error('自动清洗需要先配置 AI');
    const queued=isPlatformBusy(provider);
    const job={id:randomUUID(),provider,keyword,goal:String(b.goal||'').slice(0,2000),exclude:String(b.exclude||'').slice(0,2000),noteType:b.noteType||'不限',commentSort:b.commentSort||'latest_v2',includeAuthors:b.includeAuthors!==false,incremental:b.incremental===true,refreshHours:integer(b.refreshHours,6,168),maxAI:integer(b.maxAI,30,200),pages:integer(b.pages,1,10),maxNotes:integer(b.maxNotes,5,100),commentPages:integer(b.commentPages,1,10),maxRequests:integer(b.maxRequests,20,200),sort:b.sort||'general',timeFilter:b.timeFilter||'一周内',autoAI:!!b.autoAI,status:queued?'排队中':'运行中',requests:0,notes:0,added:0,duplicates:0,skipped:0,analyzed:0,aiErrors:0,createdAt:now(),...(b.dispatchToken?{dispatchToken:String(b.dispatchToken)}:{})};
    if(b.commentersOnly===true){job.commentersOnly=true;job.includeAuthors=false;}
    if(!capabilities.noteType.includes(job.noteType)||!capabilities.commentSort.includes(job.commentSort))throw Error('笔记或评论筛选无效');
    if(!['general','time_descending','comment_descending'].includes(job.sort)||!['不限','一天内','一周内','半年内'].includes(job.timeFilter))throw Error('筛选参数无效');
    put('collection',job);
    if(!queued)setImmediate(()=>run(job,key));
    return {id:job.id,queued};
   }throw Error('采集接口不存在');
  }
 };
}
