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
