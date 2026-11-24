import {assertCommentStyle,commentProfile,recentComments} from './comment-style.mjs';
import {assertContactable,evidenceVersion,hasCourseIntent,isCommentReplyTarget} from './contact-policy.mjs';
import {collisionReason,isTeamAccount} from './whitelist.mjs';
import {recordReplies} from './automation.mjs';
import {randomUUID} from 'node:crypto';
export function installExecutor({all,get,put,now,isBlocked=()=>false,assertSend=()=>{},coordinator={reserve:async()=>{},begin:async()=>{},release:async()=>{}},onLead=()=>{},fetcher=fetch,managedConnection=null,independentRead=async()=>null,douyinExec=null,xhsExec=null}){
 let maintaining=false;
 const readingPlatforms=new Set();
 const platOf=x=>(x?.platform==='douyin'||get(x?.leadId)?.platform==='douyin')?'douyin':'xhs';
 const isReading=p=>p?readingPlatforms.has(p):readingPlatforms.size>0;
 const isSending=p=>all('execution').some(t=>t.status==='发送中'&&(!p||platOf(t)===p));
 const preparing=new Set();
 const checkLead=lead=>assertContactable(lead,all('analysis-job'));
 function checkAutomaticReply(x,lead,profile){
  if(!isCommentReplyTarget(lead)||x.kind!=='reply'||x.commentId!==lead.commentId||x.feedId!==lead.feedId)
   throw Error('自动发布仅回复客户本人的评论区留言');
  if(!hasCourseIntent(lead))throw Error('该留言没有明确的选课意向');
  if(x.commentVersion!==profile.version)throw Error('评论风格或账号亲历已更新，请重新生成评论');
 }
 function checkDraft(x){
  const lead=get(x.leadId),acc=get(x.accountId);
  const profile=commentProfile(get('workflow-config'),x.accountId,acc);
  if(x.autoPublish)checkAutomaticReply(x,lead,profile);
  assertCommentStyle(x.content,{automatic:x.autoPublish,experience:profile.experience,persona:profile.persona,leadContent:lead.content,leadContext:lead.context,recent:recentComments(all('execution'),x.accountId,{excludeId:x.id,excludeTaskId:x.taskId})});
  checkLead(lead);
  if(x.evidenceVersion!==evidenceVersion(lead))throw Error('客户信息或意向已变化，请重新生成评论');
  const hit=collisionReason({all,get},{userId:lead?.userId,name:lead?.name,commentId:x.commentId,excludeTaskId:x.taskId,excludeExecutionId:x.id});
  if(hit)throw Error('防撞车拦截：'+hit);
 }
 async function release(x){
  if(preparing.has(x.taskId))return;
  if(all('execution').some(y=>y.id!==x.id&&y.taskId===x.taskId&&['待发送','发送中','结果未知','执行器报告成功','已核验成功'].includes(y.status)))return;
  preparing.add(x.taskId);try{await coordinator.release(get(x.leadId),x.taskId,x.accountId);put('execution',{...get(x.id),releasePending:false,releaseError:''});}
  catch(e){put('execution',{...get(x.id),releasePending:true,releaseError:'总部占用释放待重试：'+e.message});}finally{preparing.delete(x.taskId);}
 }
 async function maintain(){if(maintaining)return;maintaining=true;try{
  for(const x of all('execution').filter(x=>x.status==='待发送')){try{checkDraft(x);}catch(e){put('execution',{...x,status:'已取消',error:e.message,releasePending:true});}}
  for(const r of all('reservation').filter(r=>r.pending&&!preparing.has(r.taskId))){
   if(all('execution').some(x=>x.taskId===r.taskId&&['待发送','发送中','结果未知','执行器报告成功','已核验成功'].includes(x.status)))continue;
   preparing.add(r.taskId);try{await coordinator.release(get(r.leadId),r.taskId,r.accountId);put('reservation',{...r,pending:false,error:''});}catch(e){put('reservation',{...r,error:e.message});}finally{preparing.delete(r.taskId);}
  }
  for(const x of all('execution').filter(x=>x.releasePending&&['已取消','发送前失败'].includes(x.status)))await release(x);
 }finally{maintaining=false;}}

 const config=()=>managedConnection||get('executor-config')||{id:'executor-config',baseUrl:'http://127.0.0.1:18060',token:''};
 for(const x of all('execution').filter(x=>x.status==='发送中'))put('execution',{...x,status:x.sendPhase==='preflight'?'待发送':x.sendPhase==='coordinating'?'发送前失败':'结果未知',error:x.sendPhase==='preflight'?'发送前服务重启，恢复待发送':x.sendPhase==='coordinating'?'总部占用确认期间重启，请核对总部记录后处理':'执行期间服务重启，需核对平台结果，不自动重发'});
 const checkUrl=value=>{const u=new URL(value);if(u.protocol!=='http:'||!['127.0.0.1','localhost'].includes(u.hostname)||u.username||u.password||u.search||u.hash||u.pathname!=='/')throw Error('当前仅支持本机 HTTP 执行服务，如 http://127.0.0.1:18060');return u.origin};
 let xhsSerial=Promise.resolve();
 function withXhsSerial(fn){const run=xhsSerial.then(fn,fn);xhsSerial=run.then(()=>{},()=>{});return run;}
 async function request(endpoint,body,retried=false){
  if(retried)return requestInner(endpoint,body,true);
  return withXhsSerial(()=>requestInner(endpoint,body,false));
 }
 async function requestInner(endpoint,body,retried=false){
  const c=config();let r;
  try{r=await fetcher(c.baseUrl+endpoint,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(c.token?{Authorization:'Bearer '+c.token}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(endpoint.includes('/login/')?75000:endpoint==='/api/v1/feeds/comment/reply'||endpoint==='/api/v1/feeds/detail'?330000:90000)});}
  catch(e){if(e.name==='TimeoutError')throw Error(endpoint==='/api/v1/feeds/detail'?'读取评论超时，尚未完成平台读取':endpoint.includes('/login/')?'执行器打开小红书登录页超时（75秒），请检查当前网络/代理能否正常访问小红书后重试':'执行服务响应超时，提交结果需核验');throw Error('无法连接小红书执行服务 '+c.baseUrl);}
  let d;try{d=await r.json();}catch{}
  if(!r.ok||d?.success!==true){
   const detail=typeof d?.details==='string'?d.details:'';
   // These upstream errors are emitted before text entry or submit. Reload the same
   // reply target once; ambiguous transport/submit errors must never be retried.
   if(!retried&&endpoint==='/api/v1/feeds/comment/reply'&&r.status===500&&/^(无法找到回复按钮|点击回复按钮失败|无法找到回复输入框|回复提交后未在评论区渲染):/.test(detail))return request(endpoint,body,true);
   const clean=value=>String(value||'').replace(/(xsec_token[=\s:]+)[^\s&"}]+/gi,'$1[已隐藏]').split(c.token||'__no_token__').join('[已隐藏]').slice(0,800);
   if(r.status===500&&endpoint.includes('/login/')&&/context deadline exceeded|服务器内部错误/i.test(String(d?.error||'')+' '+detail))throw Error('执行器打开小红书超时（HTTP 500）：请检查系统代理/VPN 是否阻断了 xiaohongshu.com（建议将小红书设为直连或关闭代理后重试）');
   throw Error(['执行服务 HTTP '+r.status,clean(d?.error),clean(detail)].filter(Boolean).join(' · '));
  }
  return d.data;
 }


 const userId=x=>String(x?.user_id||x?.userId||'');
 const targetId=c=>String(c.targetComment?.id||c.target_comment?.id||c.targetCommentId||c.target_comment_id||c.parentId||'');
 const matchesTarget=(x,c)=>x.kind==='reply'?targetId(c)===x.commentId:!c.parentId;
 function preflightHold(error,attempt){
  if(error.code==='LOGIN_REQUIRED'||error.code==='ACCOUNT_MISMATCH')return 300000;
  if(attempt<=5&&(/HTTP (?:408|425|429|5\d\d)|timeout|timed out|超时|连接|fetch failed|ECONN/i.test(error.message)||['TimeoutError','AbortError'].includes(error.name)))
   return Math.min(600000,15000*2**attempt);
  return 0;
 }
 const verificationDelays=[15000,30000];
 const replyCache=new Map();
 const replyCacheKey=x=>JSON.stringify([config().baseUrl,config().token,x.accountId,x.feedId,x.xsecToken]);
 async function comments(x){
  const account=x.accountId?get(x.accountId):null;
  if(x.platform==='douyin'){
   if(!douyinExec?.readThread)throw Error('未启用抖音本机 Edge 执行器，无法读取抖音评论');
   return douyinExec.readThread({awemeId:x.feedId,commentId:x.kind==='reply'?x.commentId:'',account});
  }
  if(xhsExec?.readThread){
   return xhsExec.readThread({feedId:x.feedId,xsecToken:x.xsecToken,commentId:x.kind==='reply'?x.commentId:'',account});
  }
  const result=await request('/api/v1/feeds/detail',{feed_id:x.feedId,xsec_token:x.xsecToken,load_all_comments:false});
  if(result.feed_id&&String(result.feed_id)!==x.feedId)throw Error('核验返回了其他笔记');
  const data=result.data||result,rows=data.comments?.list||data.comments;
  if(!Array.isArray(rows))throw Error('无法读取评论列表，不能确认结果');
  const out=[];
  const walk=(items,parent='')=>{for(const c of items){out.push({...c,parentId:parent});walk(c.subComments||c.sub_comments||[],String(c.id||c.comment_id||''));}};
  walk(rows);return out;
 }
 async function verify(x){
  let readCompleted=false;
  try{
   const rows=await comments(x),expected=x.platformId||get(x.accountId)?.platformId;
   replyCache.clear();replyCache.set(replyCacheKey(x),{at:Date.parse(now()),rows});
   const hits=rows.filter(c=>{
    const id=String(c.id||c.comment_id||''),stamp=Number(c.createTime||c.create_time||0),ms=stamp<1e12?stamp*1000:stamp;
    const authorMatch=userId(c.userInfo||c.user_info)===expected||(x.verifiedCommentId&&id===String(x.verifiedCommentId));
    return id&&c.content===x.content&&authorMatch&&ms>=Date.parse(x.startedAt)-5000&&ms<=Date.parse(x.finishedAt||now())+60000&&!(x.beforeIds||[]).includes(id)&&matchesTarget(x,c);
   });
   readCompleted=true;
   const observedAt=now();
   put('verification-evidence',{id:randomUUID(),executionId:x.id,observedAt,feedId:x.feedId,scope:'当前登录账号读取',rowCount:rows.length,expectedCommentId:x.verifiedCommentId||null,matches:hits.map(c=>({id:c.id||c.comment_id,content:c.content,authorId:userId(c.userInfo||c.user_info),createTime:c.createTime||c.create_time,parentId:c.parentId,targetCommentId:c.targetComment?.id||c.target_comment?.id||c.targetCommentId||c.target_comment_id||''}))});
   put('execution',{...get(x.id),lastVisibilityAt:observedAt,visibilityStatus:hits.length===1?'当前账号可见':'本次读取未匹配',visibilityReadError:'',lastCommentVisible:hits.length===1});
   if(hits.length!==1)throw Error('暂未找到唯一匹配的评论（正文、作者、时间及回复位置）；可再次核验，不会重发');
   const c=hits[0],commentId=String(c.id||c.comment_id),id='verified-comment:'+commentId;
   let addedReplies=recordReplies({execution:{...x,verifiedCommentId:commentId},rows,all,get,put,now,onLead});
   for(const peer of all('execution').filter(y=>y.id!==x.id&&y.feedId===x.feedId&&y.status==='已核验成功'&&y.verifiedCommentId))
    addedReplies+=recordReplies({execution:peer,rows,all,get,put,now,onLead});
   const prior=get(id),stamp=Number(c.createTime||c.create_time),publishedAt=new Date(stamp<1e12?stamp*1000:stamp).toISOString();
   if(!prior||prior.source!=='平台核验')put('event',{id,previousSource:prior?.source,taskId:x.taskId,leadId:x.leadId,accountId:x.accountId,executionId:x.id,commentId,action:'评论成功',note:x.content,source:'平台核验',at:publishedAt,verifiedAt:now()});
   const lead=get(x.leadId),task=get(x.taskId);
   if(lead&&!isBlocked(lead.userId)&&!['已拒绝','已成交'].includes(lead.status)){
    if(!lead.status||lead.status==='待处理')put('lead',{...lead,status:'评论成功'});
    if(task?.status==='待处理')put('task',{...task,status:'跟进中'});
   }
   const saved=put('execution',{...get(x.id),status:'已核验成功',verificationClosedAt:null,verificationOutcome:'已确认成功',verificationReason:'当前登录账号读取匹配作者、正文、时间与回复位置；未验证其他账号可见性',verifiedCommentId:commentId,verifiedAt:now(),error:'',verificationError:''});
   return addedReplies?{...saved,addedReplies}:saved;
  }catch(e){const latest=get(x.id);return put('execution',{...latest,...(!readCompleted?{visibilityStatus:'本次读取失败',visibilityReadError:e.message}:{}),verificationError:e.message,lastVerifiedAt:now()});}
 }
 async function verifyPublication(execution){
  const plat=platOf(execution);
  readingPlatforms.add(plat);
  try{
   let result=await verify(execution);const at=now();
   if(result.verifiedCommentId&&execution.status==='已核验成功'){try{const independent=await independentRead(result);if(independent){put('verification-evidence',{id:randomUUID(),executionId:result.id,observedAt:now(),scope:'TikHub 独立二级评论接口',...independent});result={...result,independentVisible:independent.visible,independentReadAt:now(),independentReadError:'',independentReadComplete:independent.complete};}}catch(error){result={...result,independentVisible:null,independentReadAt:now(),independentReadError:error.message};}}
   const attempts=Math.min((execution.autoVerifyAttempts||0)+1,verificationDelays.length+1);
   const delay=verificationDelays[attempts-1];
   const verified=result.status==='已核验成功'&&result.lastCommentVisible!==false;
   const closed=!verified&&delay===undefined;
   const addedReplies=result.addedReplies||0;
   delete result.addedReplies;
   const saved=put('execution',{
    ...result,
    ...(closed&&!verified?{status:'结果未知'}:{}),
    autoVerifyAttempts:attempts,...(verified?{lastMonitorAt:at,nextMonitorAt:new Date(Date.parse(now())+(get('automation-config')?.intervalMinutes||10)*60000).toISOString()}:{}),...(verified&&!execution.visibilityAuditStartedAt?{visibilityAuditStartedAt:at,visibilityAuditCount:0,nextVisibilityAuditAt:new Date(Date.parse(at)+120000).toISOString()}:{}),
    nextVerificationAt:!verified&&delay!==undefined?new Date(Date.parse(at)+delay).toISOString():null,
    verificationClosedAt:closed?execution.verificationClosedAt||at:null,
    ...(closed?{verificationOutcome:'未确认成功',verificationReason:result.verificationError}:{}),
    monitorError:verified?'':result.verificationError
   });
   return addedReplies?{...saved,addedReplies}:saved;
  }finally{readingPlatforms.delete(plat);}
 }
 async function waitBrowserIdle(timeoutMs=25000,plat='xhs'){
  const deadline=Date.now()+timeoutMs;
  while(isReading(plat)||isSending(plat)){
   if(Date.now()>=deadline)throw Error('浏览器正在执行其他任务，请稍后重试');
   await new Promise(r=>setTimeout(r,500));
  }
 }
 async function searchFeeds({keyword,sort='general',timeFilter='不限',noteType='不限'}={}){
  await waitBrowserIdle(25000,'xhs');
  readingPlatforms.add('xhs');
  try{
   if(xhsExec?.searchFeeds)return await xhsExec.searchFeeds({keyword,sort,timeFilter,noteType});
   const sortMap={general:'综合',time_descending:'最新',comment_descending:'最多评论'};
   const timeMap={'不限':'不限','一天内':'一天内','一周内':'一周内','半年内':'半年内'};
   const typeMap={'不限':'不限','图文':'图文','视频':'视频','普通笔记':'图文','视频笔记':'视频'};
   const body={keyword,filters:{sort_by:sortMap[sort]||'综合',publish_time:timeMap[timeFilter]||'不限',note_type:typeMap[noteType]||'不限'}};
   const result=await request('/api/v1/feeds/search',body);
   const data=result?.data||result||{};
   const rawList=Array.isArray(data)?data:data.feeds||data.items||data.notes||[];
   const items=rawList.map(item=>{
    const card=item.noteCard||item.note_card||item.note||item;
    const id=String(item.id||item.feed_id||card.note_id||card.id||'');
    const user=card.user||card.user_info||item.user||{};
    const interact=card.interactInfo||card.interact_info||item.interact_info||{};
    return {
     id,
     model_type:item.modelType||item.model_type||'note',
     xsec_token:item.xsecToken||item.xsec_token||card.xsecToken||card.xsec_token||'',
     note_card:{
      note_id:id,
      id,
      display_title:card.displayTitle||card.display_title||card.title||'',
      desc:card.desc||'',
      xsec_token:item.xsecToken||item.xsec_token||card.xsecToken||card.xsec_token||'',
      user:{user_id:String(user.userId||user.user_id||user.id||''),nickname:user.nickname||user.nickName||user.nick_name||''},
      interact_info:{comment_count:interact.commentCount??interact.comment_count}
     }
    };
   }).filter(x=>x.id);
   return {items,has_more:false,raw:result};
  }finally{readingPlatforms.delete('xhs');}
 }
 async function feedDetail({feedId,xsecToken,maxComments=40}={}){
  await waitBrowserIdle(25000,'xhs');
  readingPlatforms.add('xhs');
  try{
   if(xhsExec?.feedDetail)return await xhsExec.feedDetail({feedId,xsecToken,maxComments});
   const result=await request('/api/v1/feeds/detail',{feed_id:feedId,xsec_token:xsecToken,load_all_comments:false});
   const data=result?.data||result||{};
   const noteRaw=data.note||data.feed||data.note_card||{};
   const user=noteRaw.user||noteRaw.user_info||data.user||{};
   const rawComments=data.comments?.list||data.comments||[];
   const normalizeComment=c=>{
    const u=c.userInfo||c.user_info||c.user||{};
    return {
     id:String(c.id||c.comment_id||''),
     comment_id:String(c.id||c.comment_id||''),
     content:c.content||c.text||'',
     create_time:c.createTime||c.create_time||0,
     user_info:{user_id:String(u.userId||u.user_id||u.id||''),nickname:u.nickname||u.nickName||u.nick_name||''},
     sub_comments:(c.subComments||c.sub_comments||[]).map(normalizeComment)
    };
   };
   return {
    note:{
     id:String(noteRaw.noteId||noteRaw.note_id||noteRaw.id||feedId),
     title:noteRaw.title||noteRaw.displayTitle||noteRaw.display_title||'',
     desc:noteRaw.desc||'',
     user_info:{user_id:String(user.userId||user.user_id||user.id||''),nickname:user.nickname||user.nickName||user.nick_name||''}
    },
    comments:Array.isArray(rawComments)?rawComments.map(normalizeComment):[],
    has_more:false,
    raw:result
   };
  }finally{readingPlatforms.delete('xhs');}
 }
 return {maintain,checkLead,isReading:()=>isReading(),searchFeeds,feedDetail,state:()=>({executor:{baseUrl:config().baseUrl,hasToken:!!config().token,managed:!!managedConnection||!!xhsExec,engine:xhsExec?'edge':'mcp',lastCheck:get('executor-check')},executions:all('execution')}),async route(url,b,{automatic=false}={}){
  if(url==='/api/executor/config'){if(managedConnection||xhsExec)throw Error('内置执行服务由启动器管理，无需手动配置');if(all('execution').some(x=>x.status==='发送中'))throw Error('发送中不能修改执行器');const c=config();put('config',{id:c.id,baseUrl:checkUrl(b.baseUrl),token:String(b.token||c.token)});return {ok:true}}
  if(url==='/api/executor/status'){
   if(xhsExec?.checkLogin)return xhsExec.checkLogin({launch:true});
   try{const result=await request('/api/v1/login/status');return put('check',{id:'executor-check',connected:true,loggedIn:result?.is_logged_in===true,platformId:String(result?.user_id||result?.userId||''),username:result?.username||'',at:now()})}
   catch(e){
    let healthy=false;
    try{const h=await fetcher(config().baseUrl+'/health',{signal:AbortSignal.timeout(3000)});healthy=h.ok;}catch{}
    return put('check',{id:'executor-check',connected:healthy,loggedIn:false,error:healthy?'本机执行器已连接，但小红书网页加载超时（当前网络访问 rednotecdn 图片资源较慢，导致页面 onload 超过 30 秒）':e.message,at:now()});
   }
  }
  if(url==='/api/executor/replies'){const x=get(b.id);if(x?.status!=='已核验成功')throw Error('仅检查已核验评论的回复');const plat=platOf(x);if(isReading(plat)||isSending(plat))throw Error('浏览器正在执行其他任务');readingPlatforms.add(plat);try{const key=replyCacheKey(x),cached=replyCache.get(key);const rows=cached&&Date.parse(now())-cached.at<30000?cached.rows:await comments(x);if(rows!==cached?.rows){replyCache.clear();replyCache.set(key,{at:Date.parse(now()),rows});}const matched=rows.some(c=>String(c.id||c.comment_id||'')===x.verifiedCommentId);const foldedReply=!matched&&x.kind==='reply'&&Boolean(x.verifiedCommentId)&&plat==='xhs';put('execution',{...get(x.id),lastReadAt:now(),verificationError:'',monitorError:'',lastReadCount:rows.length,lastVisibilityAt:now(),visibilityStatus:matched?'当前账号可见':foldedReply?'楼中楼折叠未展开':'本次读取未匹配',lastCommentVisible:matched?true:foldedReply?(get(x.id)?.lastCommentVisible??true):false});return {added:recordReplies({execution:x,rows,all,get,put,now,onLead})};}finally{readingPlatforms.delete(plat);}}
  if(url==='/api/executor/verify'){const x=get(b.id);if(!x||!['结果未知','执行器报告成功','已核验成功'].includes(x.status))throw Error('该记录不支持核验');const plat=platOf(x);if(isReading(plat)||isSending(plat))throw Error('浏览器正在执行其他任务');return verifyPublication(x);}
  if(url==='/api/executor/qrcode')return xhsExec?.getLoginQrcode?xhsExec.getLoginQrcode():request('/api/v1/login/qrcode');
  if(url==='/api/executor/prepare'){
   const task=get(b.taskId),lead=task&&get(task.leadId);if(!lead||!task.accountId)throw Error('任务或线索不存在');if((isBlocked(lead.userId)||['已拒绝','已成交'].includes(lead.status)))throw Error('该线索已停止触达');
   checkLead(lead);
   const version=evidenceVersion(lead);if(b.evidenceVersion&&b.evidenceVersion!==version)throw Error('生成期间客户信息发生变化，请重新生成评论');
   for(const rx of all('execution').filter(x=>x.taskId===task.id&&x.releasePending))await release(rx);
   if(all('execution').some(x=>x.taskId===task.id&&x.releasePending))throw Error('总部占用正在释放，请稍后重新准备');
   const content=String(b.content||'').trim();if(!content||content.length>1000)throw Error('评论需为1至1000字');
   const acc=get(task.accountId);
   const profile=commentProfile(get('workflow-config'),task.accountId,acc);
   assertCommentStyle(content,{automatic,experience:profile.experience,persona:profile.persona,leadContent:lead.content,leadContext:lead.context,recent:recentComments(all('execution'),task.accountId,{excludeTaskId:task.id})});
   const isDouyin=lead.platform==='douyin';
   const feedId=String(b.feedId||lead.feedId||'').trim(),xsecToken=String(b.xsecToken||lead.xsecToken||'').trim();if(!feedId||(!isDouyin&&!xsecToken))throw Error(isDouyin?'缺少抖音视频 ID':'缺少笔记ID或xsec_token，请从有效笔记链接补充');
   const kind=b.kind==='reply'?'reply':'comment';const commentId=String(b.commentId||lead.commentId||'');if(kind==='reply'&&!commentId)throw Error('回复评论需要目标评论ID');
   if(automatic)checkAutomaticReply({kind,commentId,feedId,commentVersion:profile.version},lead,profile);
   const hit=collisionReason({all,get},{userId:lead.userId,name:lead.name,commentId,excludeTaskId:task.id});
   if(hit)throw Error('防撞车拦截：'+hit);
   if(all('execution').some(x=>x.taskId===task.id&&['待发送','发送中','执行器报告成功','已核验成功','结果未知'].includes(x.status)))throw Error('该任务已有评论执行记录，请先核对，不能重复提交');
   if(preparing.has(task.id))throw Error('任务正在准备，请稍后刷新');
   preparing.add(task.id);const reservation={id:'reservation:'+task.id,taskId:task.id,leadId:lead.id,accountId:task.accountId,pending:true};put('reservation',reservation);
   try{await coordinator.reserve(lead,task.id,task.accountId).catch(error=>{
    if(error.code==='CONTACT_CONFLICT')put('reservation',{...reservation,pending:false,error:error.message});
    throw error;
   });
   if(all('execution').some(x=>x.taskId===task.id&&['待发送','发送中','执行器报告成功','已核验成功','结果未知'].includes(x.status)))throw Error('该任务已准备，请刷新');
   checkLead(get(lead.id));if(version!==evidenceVersion(get(lead.id)))throw Error('客户信息已变化，请重新生成评论');
   return put('execution',{evidenceVersion:version,id:randomUUID(),platform:isDouyin?'douyin':'xhs',taskId:task.id,leadId:lead.id,accountId:task.accountId,feedId,xsecToken,commentId,kind,content,status:'待发送',createdAt:now(),...(automatic?{autoPublish:true,commentVersion:profile.version,campaignId:b.campaignId}:{})});
   }finally{preparing.delete(task.id);}
  }
  if(url==='/api/executor/edit'){const x=get(b.id),content=String(b.content||'').trim();if(x?.status!=='待发送')throw Error('只能编辑待发送评论');if(!content||content.length>1000)throw Error('评论需为1至1000字');if(b.evidenceVersion){checkLead(get(x.leadId));if(b.evidenceVersion!==evidenceVersion(get(x.leadId)))throw Error('客户信息已变化，请重新生成评论');}return put('execution',{...x,content,...(b.evidenceVersion?{evidenceVersion:b.evidenceVersion}:{})});}
  if(url==='/api/executor/cancel'){const x=get(b.id);if(!x||x.status!=='待发送')throw Error('只能取消待发送任务');put('execution',{...x,status:'已取消',releasePending:true});await release(x);return get(x.id)}
  if(url==='/api/executor/send'){
   const x=get(b.id);if(!x||x.status!=='待发送')throw Error('任务已处理或状态不允许发送');
   if(automatic&&!x.autoPublish)throw Error('该评论需要通过对应的发布流程发送');
   const plat=platOf(x);
   if(isReading(plat)||isSending(plat)){if(automatic)return null;throw Error('本机已有评论正在发送');}
   const l=get(x.leadId);if((isBlocked(l.userId)||['已拒绝','已成交'].includes(l.status)))throw Error('该用户已停止触达');
   if(!automatic&&b.confirmedAccountId!==x.accountId)throw Error('请确认当前浏览器登录账号与任务账号一致');
   const isDouyin=x.platform==='douyin'||l?.platform==='douyin';
   if(!isDouyin&&!xhsExec){const seenAt=Date.parse(l?.lastSeenAt||l?.createdAt||'');if(Number.isFinite(seenAt)&&Date.parse(now())-seenAt>12*3600000)throw Error('该小红书笔记的 xsec_token 已超过 12 小时可能失效，请先重新采集刷新后再发送（防止触发小红书风控掉线）');}
   checkDraft(x);assertSend(x);replyCache.clear();const freshToken=get(x.leadId)?.xsecToken;if(freshToken&&get(x.leadId)?.feedId===x.feedId)x.xsecToken=freshToken;put('execution',{...x,status:'发送中',sendPhase:'preflight',startedAt:now()});
   let sent=false,coordinating=false,updated;
   if(isDouyin){
    try{
     if(!douyinExec)throw Error('未启用抖音本机 Edge 执行器');
     const account=get(x.accountId);
     if(!account)throw Object.assign(Error('该待发评论绑定的旧账号已移除，已取消该条记录'),{definitelyUnsent:true});
     if(account.enabled===false)throw Object.assign(Error(`账号「${account.name||account.slot}」已停用，已取消该条待发评论`),{definitelyUnsent:true});
     const login=await douyinExec.checkLogin({launch:true,account});
     if(!login?.loggedIn)throw Object.assign(Error('抖音未登录，请到「账号与扫码」页点击「获取抖音登录二维码」扫码登录'),{code:'LOGIN_REQUIRED'});
     const actual=String(login.platformId||'');
     const normPid=v=>String(v||'').replace(/^(?:xhs|dy):/i,'').trim();
     const isPendingPid=v=>/^(?:xhs|dy):pending-/i.test(String(v||''));
     if(account?.platformId&&!isPendingPid(account.platformId)&&actual&&normPid(actual)!==normPid(account.platformId))throw Object.assign(Error('当前抖音登录账号与任务账号不一致，已阻止发送'),{code:'ACCOUNT_MISMATCH'});
     if(account&&actual&&(isPendingPid(account.platformId)||!account.platformId))put('account',{...account,platformId:actual,status:'已验证登录',verifiedAt:now()});
     if(isBlocked(get(x.leadId).userId))throw Error('该用户已停止触达');
     checkDraft(get(x.id));assertSend(get(x.id));
     const before=[];
     put('execution',{...get(x.id),platform:'douyin',platformId:actual||account?.platformId||'',beforeIds:[]});
     coordinating=true;put('execution',{...get(x.id),sendPhase:'coordinating'});
     await coordinator.begin(get(x.leadId),x.taskId,x.accountId,{stage:'coordinating'});
     checkDraft(get(x.id));assertSend(get(x.id));
     if(isBlocked(get(x.leadId).userId))throw Error('该用户已停止触达');
     await coordinator.begin(get(x.leadId),x.taskId,x.accountId);
     put('execution',{...get(x.id),sendPhase:'submitting',submittedAt:now(),nextSendAt:null,error:''});
     sent=true;
     const result=await douyinExec.replyComment({awemeId:x.feedId,replyId:x.kind==='reply'?x.commentId:'',content:x.content,account});
     const verifiedAt=result?.cid?now():'';
     updated=put('execution',{...get(x.id),platform:'douyin',platformId:actual||account?.platformId||'',status:verifiedAt?'已核验成功':'执行器报告成功',sendPhase:'submitted',finishedAt:now(),verifiedAt,verifiedCommentId:result?.cid||'',...(verifiedAt?{verificationOutcome:'已确认成功',verificationReason:'抖音发布接口返回官方评论 ID 回执',lastCommentVisible:true,lastVisibilityAt:verifiedAt,visibilityStatus:'当前账号可见',nextMonitorAt:new Date(Date.parse(now())+(get('automation-config')?.intervalMinutes||10)*60000).toISOString()}:{}),receipt:result});
     put('event',{id:randomUUID(),taskId:x.taskId,leadId:x.leadId,accountId:x.accountId,action:'抖音评论提交回执',note:x.content,source:'抖音本机 Edge 执行器',at:now()});
     if(verifiedAt){
      const cid=String(result.cid),evId='verified-comment:'+cid;
      if(!get(evId))put('event',{id:evId,taskId:x.taskId,leadId:x.leadId,accountId:x.accountId,executionId:x.id,commentId:cid,action:'评论成功',note:x.content,source:'平台核验',at:now(),verifiedAt});
      const lead=get(x.leadId),task=get(x.taskId);
      if(lead&&!isBlocked(lead.userId)&&!['已拒绝','已成交'].includes(lead.status)){
       if(!lead.status||lead.status==='待处理')put('lead',{...lead,status:'评论成功'});
       if(task?.status==='待处理')put('task',{...task,status:'跟进中'});
      }
     }
    }catch(e){
     const current=get(x.id),attempt=(current.preflightAttempts||0)+1;
     const definitelyUnsent=e.definitelyUnsent===true||/未找到抖音评论输入框|抖音明确拒绝发布|抖音触发评论二次身份验证|缺少抖音/.test(e.message||'');
     const submitted=sent&&!definitelyUnsent;
     const delay=automatic&&!submitted&&!coordinating?preflightHold(e,attempt):0;
     updated=put('execution',{...current,platform:'douyin',status:delay?'待发送':submitted?'结果未知':'发送前失败',finishedAt:now(),error:e.message,preflightAttempts:attempt,nextSendAt:delay?new Date(Date.parse(now())+delay).toISOString():null,releasePending:!submitted&&!delay&&e.code!=='CONTACT_CONFLICT'});
     if(updated.releasePending){await release(updated);updated=get(x.id);}
    }
    return updated.status==='发送前失败'||updated.status==='待发送'||updated.status==='已核验成功'?updated:verifyPublication(updated);
   }
   if(xhsExec?.replyComment){
    try{
     const account=get(x.accountId);
     if(!account)throw Object.assign(Error('该待发评论绑定的旧账号已移除，已取消该条记录'),{definitelyUnsent:true});
     if(account.enabled===false)throw Object.assign(Error(`账号「${account.name||account.slot}」已停用，已取消该条待发评论`),{definitelyUnsent:true});
     const login=await xhsExec.checkLogin({launch:true,account});
     if(!login?.loggedIn)throw Object.assign(Error('小红书未登录，请到「账号与扫码」页点击「获取小红书二维码」扫码登录'),{code:'LOGIN_REQUIRED'});
     const actual=String(login.platformId||'');
     if(!actual)throw Error('小红书未返回平台账号 ID，无法安全校验账号');
     const normPid=v=>String(v||'').replace(/^(?:xhs|dy):/i,'').trim();
     const isPendingPid=v=>/^(?:xhs|dy):pending-/i.test(String(v||''));
     if(account?.platformId&&!isPendingPid(account.platformId)&&normPid(actual)!==normPid(account.platformId))throw Object.assign(Error('当前登录账号与任务账号不一致，已阻止发送'),{code:'ACCOUNT_MISMATCH'});
     put('account',{...account,...(isPendingPid(account?.platformId)||!account?.platformId?{platformId:actual}:{}),status:'已验证登录',verifiedAt:now()});
     put('execution',{...get(x.id),platformId:actual,beforeIds:[]});
     if(isBlocked(get(x.leadId).userId))throw Error('该用户已停止触达');
     checkDraft(get(x.id));assertSend(get(x.id));
     coordinating=true;put('execution',{...get(x.id),sendPhase:'coordinating'});
     await coordinator.begin(get(x.leadId),x.taskId,x.accountId,{stage:'coordinating'});
     checkDraft(get(x.id));assertSend(get(x.id));
     if(isBlocked(get(x.leadId).userId))throw Error('该用户已停止触达');
     await coordinator.begin(get(x.leadId),x.taskId,x.accountId);
     put('execution',{...get(x.id),sendPhase:'submitting',submittedAt:now(),nextSendAt:null,error:''});
     sent=true;
     const result=await xhsExec.replyComment({feedId:x.feedId,xsecToken:x.xsecToken,commentId:x.kind==='reply'?x.commentId:'',content:x.content,account});
     const verifiedAt=result?.cid?now():'';
     updated=put('execution',{...get(x.id),platform:'xhs',platformId:actual,status:verifiedAt?'已核验成功':'执行器报告成功',sendPhase:'submitted',finishedAt:now(),verifiedAt,verifiedCommentId:result?.cid||'',...(verifiedAt?{verificationOutcome:'已确认成功',verificationReason:'小红书发布接口返回官方评论 ID 回执',lastCommentVisible:true,lastVisibilityAt:verifiedAt,visibilityStatus:'当前账号可见',nextMonitorAt:new Date(Date.parse(now())+(get('automation-config')?.intervalMinutes||10)*60000).toISOString()}:{}),receipt:result});
     put('event',{id:randomUUID(),taskId:x.taskId,leadId:x.leadId,accountId:x.accountId,action:'评论提交回执',note:x.content,source:'小红书本机 Edge 执行器',at:now()});
     if(verifiedAt){
      const cid=String(result.cid),evId='verified-comment:'+cid;
      if(!get(evId))put('event',{id:evId,taskId:x.taskId,leadId:x.leadId,accountId:x.accountId,executionId:x.id,commentId:cid,action:'评论成功',note:x.content,source:'平台核验',at:now(),verifiedAt});
      const lead=get(x.leadId),task=get(x.taskId);
      if(lead&&!isBlocked(lead.userId)&&!['已拒绝','已成交'].includes(lead.status)){
       if(!lead.status||lead.status==='待处理')put('lead',{...lead,status:'评论成功'});
       if(task?.status==='待处理')put('task',{...task,status:'跟进中'});
      }
     }
    }catch(e){
     const current=get(x.id),attempt=(current.preflightAttempts||0)+1;
     const definitelyUnsent=e.definitelyUnsent===true||/无法找到目标评论|无法找到小红书评论|触发安全验证|已删除|明确拒绝发布|缺少小红书/.test(e.message||'');
     const submitted=sent&&!definitelyUnsent;
     const delay=automatic&&!submitted&&!coordinating?preflightHold(e,attempt):0;
     updated=put('execution',{...current,platform:'xhs',status:delay?'待发送':submitted?'结果未知':'发送前失败',finishedAt:now(),error:e.message,preflightAttempts:attempt,nextSendAt:delay?new Date(Date.parse(now())+delay).toISOString():null,releasePending:!submitted&&!delay&&e.code!=='CONTACT_CONFLICT'});
     if(updated.releasePending){await release(updated);updated=get(x.id);}
    }
    return updated.status==='发送前失败'||updated.status==='待发送'||updated.status==='已核验成功'?updated:verifyPublication(updated);
   }
   try{const login=await request('/api/v1/login/status');if(login?.is_logged_in!==true)throw Object.assign(Error('执行器未登录，请先扫码'),{code:'LOGIN_REQUIRED'});const account=get(x.accountId),actual=userId(login);if(!actual)throw Error('执行器未返回平台账号 ID，无法安全校验账号，请升级执行器');if(actual!==account?.platformId)throw Object.assign(Error('当前登录账号与任务账号不一致，已阻止发送'),{code:'ACCOUNT_MISMATCH'});put('account',{...account,status:'已验证登录',verifiedAt:now()});const before=await comments(x);if(before.some(c=>c.content===x.content&&userId(c.userInfo||c.user_info)===actual&&matchesTarget(x,c)))throw Error('此账号已发布相同正文，请核对已有评论');if(x.kind==='reply'&&before.some(c=>(matchesTarget(x,c)||c.parentId===x.commentId)&&(userId(c.userInfo||c.user_info)===actual||isTeamAccount({all,get},{userId:userId(c.userInfo||c.user_info),name:(c.userInfo||c.user_info)?.nickname||(c.userInfo||c.user_info)?.nick_name||''}))))throw Error('防撞车拦截：团队账号已在该评论下回复过，已阻止重复评论');put('execution',{...get(x.id),platformId:actual,beforeIds:before.map(c=>String(c.id||c.comment_id||''))});if(isBlocked(get(x.leadId).userId))throw Error('该用户已停止触达');checkDraft(get(x.id));assertSend(get(x.id));coordinating=true;put('execution',{...get(x.id),sendPhase:'coordinating'});await coordinator.begin(get(x.leadId),x.taskId,x.accountId,{stage:'coordinating'});checkDraft(get(x.id));assertSend(get(x.id));if(isBlocked(get(x.leadId).userId))throw Error('该用户已停止触达');await coordinator.begin(get(x.leadId),x.taskId,x.accountId);put('execution',{...get(x.id),sendPhase:'submitting',submittedAt:now(),nextSendAt:null,error:''});sent=true;const result=await request(x.kind==='reply'?'/api/v1/feeds/comment/reply':'/api/v1/feeds/comment',{feed_id:x.feedId,xsec_token:x.xsecToken,content:x.content,...(x.kind==='reply'?{comment_id:x.commentId,user_id:l.userId}:{})});updated=put('execution',{...get(x.id),status:'执行器报告成功',sendPhase:'submitted',finishedAt:now(),receipt:result});put('event',{id:randomUUID(),taskId:x.taskId,leadId:x.leadId,accountId:x.accountId,action:'评论提交回执',note:x.content,source:'本机执行器 · 页面校验，未独立确认归属',at:now()});}
   catch(e){
    const current=get(x.id),attempt=(current.preflightAttempts||0)+1;
    const definitelyUnsent=/无法找到评论|评论区过大/.test(e.message||'');
    const submitted=sent&&!definitelyUnsent;
    const delay=automatic&&!submitted&&!coordinating?preflightHold(e,attempt):0;
    updated=put('execution',{...current,status:delay?'待发送':submitted?'结果未知':'发送前失败',
     finishedAt:now(),error:e.message,preflightAttempts:attempt,
     nextSendAt:delay?new Date(Date.parse(now())+delay).toISOString():null,
     releasePending:!submitted&&!delay&&e.code!=='CONTACT_CONFLICT'});
    if(updated.releasePending){await release(updated);updated=get(x.id);}
   }
   return updated.status==='发送前失败'||updated.status==='待发送'?updated:verifyPublication(updated);
  }
  throw Error('执行器接口不存在');
 }};
}
