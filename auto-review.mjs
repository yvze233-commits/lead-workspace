import {createHash} from 'node:crypto';
export const reviewVersion=x=>createHash('sha256').update(x.content||'').digest('hex');
export function installAutoReview({all,get,put,now,review,configured=()=>true}){
 let busy=false;
 return {async tick(){if(busy)return;busy=true;try{
  for(const x of all('execution').filter(x=>x.status==='待发送'&&!x.autoPublish&&x.aiReview?.version!==reviewVersion(x)&&(!x.aiReviewRetryAt||Date.parse(x.aiReviewRetryAt)<=Date.parse(now()))).slice(0,3)){
   const version=reviewVersion(x);if(x.aiReview?.version===version)continue;
   if(x.aiReviewRetryAt&&Date.parse(x.aiReviewRetryAt)>Date.parse(now()))continue;
   if(!configured()){put('execution',{...x,aiReviewError:'请先配置 AI 密钥和模型'});continue;}
   const day=new Date(now()).toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
   const used=all('audit-attempt').filter(a=>new Date(a.at).toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'})===day).length;
   if(used>=100){put('execution',{...x,aiReviewError:'今日 AI 审核达到100次上限，次日自动恢复',aiReviewRetryAt:new Date(Date.parse(day+'T00:00:00+08:00')+86400000).toISOString()});continue;}
   put('audit-attempt',{id:'audit:'+x.id+':'+now(),at:now()});
   try{const result=await review(x);if(get(x.id)?.status!=='待发送'||reviewVersion(get(x.id))!==version)continue;
    if(typeof result.approved!=='boolean'||typeof result.reason!=='string')throw Error('AI 审核返回格式无效');
    put('execution',{...get(x.id),aiReview:{...result,version,at:now()},...(result.approved?{}:{status:'已取消',releasePending:true,error:'AI 未通过：'+result.reason})});
   }catch(e){
    const cur=get(x.id);
    if(!cur||cur.status!=='待发送'||reviewVersion(cur)!==version)continue;
    put('execution',{...cur,aiReviewError:e.message,aiReviewRetryAt:new Date(Date.parse(now())+300000).toISOString()});
   }
  }
 }finally{busy=false;}}};
}
