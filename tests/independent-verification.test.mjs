import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readIndependentReply} from '../src/independent-verification.mjs';
const x={kind:'reply',feedId:'f',commentId:'parent',verifiedCommentId:'new',content:'正文'};
test('独立核验读取楼中楼分页，匹配已验证ID、正文及目标',async()=>{
 let count=0;
 const result=await readIndependentReply(x,{apiKey:'test',fetcher:async url=>{count++;assert.equal(url.searchParams.get('comment_id'),'parent');if(count===2){assert.equal(url.searchParams.get('cursor'),'next');assert.equal(url.searchParams.get('index'),'2');}return {ok:true,json:async()=>({data:{data:count===1?{comments:[],has_more:true,cursor:JSON.stringify({cursor:'next',index:2})}:{comments:[{id:'new',content:'正文',target_comment:{id:'parent'},hidden:false}],has_more:false}}})};}});
 assert.equal(result.visible,true);assert.equal(count,2);
});
test('独立核验不把截断、错误响应、其他回复或隐藏评论当成功',async()=>{
 const check=data=>readIndependentReply(x,{apiKey:'test',fetcher:async()=>({ok:true,json:async()=>({data:{data}})})});
 assert.equal((await check({comments:[],has_more:true})).visible,null);
 assert.equal((await check({comments:[{id:'new',content:'正文',target_comment:{id:'other'}}],has_more:false})).visible,false);
 assert.equal((await check({comments:[{id:'new',content:'正文',target_comment:{id:'parent'},hidden:true}],has_more:false})).visible,false);
 await assert.rejects(check({}),/缺少列表/);
});

test('P0-04 抖音独立回复核验翻页并匹配目标，跳过对同楼其他用户的回复',async()=>{
 const calls=[];
 const result=await readIndependentReply({...x,platform:'douyin'},{apiKey:'test',fetcher:async(url,opts)=>{
  calls.push(url.searchParams.get('cursor'));
  assert.equal(url.pathname,'/api/v1/douyin/web/fetch_video_comment_replies');
  assert.equal(url.searchParams.get('item_id'),'f');
  assert.equal(url.searchParams.get('comment_id'),'parent');
  assert.equal(opts.headers.Authorization,'Bearer test');
  const first=calls.length===1;
  return {ok:true,json:async()=>({code:200,data:{
   status_code:0,has_more:first?1:0,cursor:20,
   comments:[{cid:'new',text:'正文',reply_to_reply_id:first?'other':'0'}]
  }})};
 }});
 assert.deepEqual(calls,['0','20']);
 assert.equal(result.visible,true);
 assert.equal(result.pages.length,2);
});

test('P0-04 抖音与小红书一级评论使用各自的 TikHub 列表验证',async()=>{
 for(const [platform,path,idParam,comment] of [
  ['douyin','/api/v1/douyin/web/fetch_video_comments','aweme_id',{cid:'new',text:'正文'}],
  ['xhs','/api/v1/xiaohongshu/app_v2/get_note_comments','note_id',{id:'new',content:'正文'}]
 ]){
  const result=await readIndependentReply({...x,platform,kind:'comment'},{apiKey:'test',fetcher:async url=>{
   assert.equal(url.pathname,path);
   assert.equal(url.searchParams.get(idParam),'f');
   assert.equal(url.searchParams.has('comment_id'),false);
   return {ok:true,json:async()=>({data:{comments:[comment],has_more:false}})};
  }});
  assert.equal(result.visible,true);
 }
});
