import {payload} from './collector.mjs';

// TikHub can use a different account ID namespace. Match the platform receipt,
// exact body and reply target.
export async function readIndependentReply(x,{apiKey,fetcher=fetch,maxPages=3}){
 const reply=x.kind==='reply',douyin=x.platform==='douyin';
 if(!apiKey||!x.verifiedCommentId||!x.feedId||(reply&&!x.commentId)||(!reply&&x.kind!=='comment'))return null;
 if(x.platform&&!['douyin','xhs','xiaohongshu'].includes(x.platform))return null;
 const path=douyin
  ?'douyin/web/'+(reply?'fetch_video_comment_replies':'fetch_video_comments')
  :'xiaohongshu/app_v2/'+(reply?'get_note_sub_comments':'get_note_comments');
 let cursor=douyin?'0':'',index=reply?1:0,pageArea='UNFOLDED';
 const pages=[],seenCursors=new Set([cursor]);
 for(let page=0;page<maxPages;page++){
  const url=new URL('https://api.tikhub.io/api/v1/'+path);
  const params=douyin
   ?{[reply?'item_id':'aweme_id']:x.feedId,cursor,count:20}
   :{note_id:x.feedId,cursor,index,...(!reply?{pageArea,sort_strategy:'latest_v2'}:{})};
  if(reply)params.comment_id=x.commentId;
  for(const [k,v] of Object.entries(params))url.searchParams.set(k,String(v));
  const response=await fetcher(url,{headers:{Authorization:`Bearer ${apiKey}`},signal:AbortSignal.timeout(45000)});
  if(!response.ok)throw Error(`独立评论读取 HTTP ${response.status}`);
  const raw=await response.json(),data=payload(raw);
  if(douyin&&data.status_code!==undefined&&Number(data.status_code)!==0)throw Error('抖音独立评论读取失败');
  const exhausted=data.has_more===false||data.has_more===0||data.has_more==='0';
  const comments=douyin&&data.comments===null&&Number(data.status_code)===0&&exhausted?[]:data.comments;
  if(!Array.isArray(comments))throw Error('独立评论读取缺少列表');
  pages.push({requestId:raw.request_id||null,comments,hasMore:data.has_more});
  const match=comments.find(c=>{
   const directTarget=String(c.reply_to_reply_id||'');
   const target=douyin?(directTarget&&directTarget!=='0'?directTarget:x.commentId):c.target_comment?.id;
   return String(c.cid||c.id||c.comment_id)===String(x.verifiedCommentId)&&(c.content??c.text)===x.content
    &&(!reply||String(target||'')===String(x.commentId))&&c.hidden!==true;
  });
  if(match)return {visible:true,complete:true,pages,match};
  if(exhausted)return {visible:false,complete:true,pages};
  let next=douyin||!reply?{cursor:data.cursor,index:data.index}:data.cursor;
  try{if(typeof next==='string')next=JSON.parse(next);}catch{}
  const nextCursor=String(next?.cursor??'');
  if(!nextCursor||seenCursors.has(nextCursor))break;
  seenCursors.add(nextCursor);
  cursor=nextCursor;index=next.index??index+1;pageArea=data.pageArea||pageArea;
 }
 return {visible:null,complete:false,pages};
}
