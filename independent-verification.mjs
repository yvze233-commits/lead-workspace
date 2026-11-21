import {payload} from './collector.mjs';

// Main comment lists embed only a sample of replies. Read the target thread itself.
// TikHub's app user IDs differ from web IDs; match the web-verified comment ID,
// exact body and target instead of guessing an identity mapping.
export async function readIndependentReply(x,{apiKey,fetcher=fetch,maxPages=3}){
 if(!apiKey||!x.verifiedCommentId||x.kind!=='reply'||(x.platform&&x.platform!=='xhs'))return null;
 let cursor='',index=1;const pages=[];
 for(let page=0;page<maxPages;page++){
  const url=new URL('https://api.tikhub.io/api/v1/xiaohongshu/app_v2/get_note_sub_comments');
  for(const [k,v] of Object.entries({note_id:x.feedId,comment_id:x.commentId,cursor,index}))url.searchParams.set(k,String(v));
  const response=await fetcher(url,{headers:{Authorization:`Bearer ${apiKey}`},signal:AbortSignal.timeout(45000)});
  if(!response.ok)throw Error(`独立评论读取 HTTP ${response.status}`);
  const raw=await response.json(),data=payload(raw);
  if(!Array.isArray(data.comments))throw Error('独立评论读取缺少列表');
  pages.push({requestId:raw.request_id||null,comments:data.comments,hasMore:data.has_more});
  const match=data.comments.find(c=>String(c.id||c.comment_id)===x.verifiedCommentId&&c.content===x.content&&String(c.target_comment?.id||'')===x.commentId&&c.hidden!==true);
  if(match)return {visible:true,complete:true,pages,match};
  if(data.has_more===false)return {visible:false,complete:true,pages};
  let next=data.cursor;try{if(typeof next==='string')next=JSON.parse(next);}catch{}
  if(!next?.cursor||next.cursor===cursor)return {visible:null,complete:false,pages};
  cursor=next.cursor;index=next.index??index+1;
 }
 return {visible:null,complete:false,pages};
}
