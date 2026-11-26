import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installCollector,payload} from '../src/collector.mjs';
import {installCampaigns} from '../src/campaigns.mjs';
test('真实请求契约：认证、搜索与评论分页、原始响应、去重、AI串联',async()=>{
 const records=new Map(),requests=[];let analyzed=0;
 const all=k=>[...records.values()].filter(x=>x.kind===k).map(x=>x.body);
 const get=id=>records.get(id)?.body;
 const put=(kind,body)=>{records.set(body.id,{kind,body});return body};
 put('settings',{id:'settings',apiKey:'model-key',model:'test'});
 const collector=installCollector({all,get,put,now:()=>new Date().toISOString(),aiRoute:async()=>{analyzed++},fetcher:async(url,options)=>{
  assert.equal(options.headers.Authorization,'Bearer test-key');requests.push(url);
  const data=url.pathname.endsWith('search_notes')?{items:[{id:'n1',title:'日语课程',user:{user_id:'author'}}],search_id:'search',search_session_id:'session',has_more:true}:url.searchParams.get('cursor')?{comments:[{id:'c2',content:'有试听吗',user_info:{user_id:'u2'}}],has_more:false}:{comments:[{id:'c1',content:'多少钱',user_info:{user_id:'u1'}}],cursor:'next',index:20,pageArea:'FOLDED',has_more:true};
  return {ok:true,json:async()=>({code:200,data:{data}})};
 }});
 await collector.route('/api/tikhub/config',{apiKey:'test-key'});
 async function run(){const {id}=await collector.route('/api/collect',{keyword:'日语',pages:2,maxNotes:5,commentPages:2,maxRequests:8,autoAI:true});while(get(id).status==='运行中')await new Promise(r=>setTimeout(r,5));return get(id)}
 const first=await run();assert.equal(first.status,'已完成');assert.equal(first.added,3);assert.equal(analyzed,3);assert.equal(all('raw').length,4);
 assert.equal(requests[2].searchParams.get('cursor'),'next');assert.equal(requests[2].searchParams.get('index'),'20');assert.equal(requests[2].searchParams.get('pageArea'),'FOLDED');assert.equal(requests[3].searchParams.get('search_session_id'),'session');
 const second=await run();assert.equal(second.added,0);assert.equal(second.duplicates,3);assert.ok(all('lead').every(l=>l.collectionIds.includes(second.id)));assert.equal(analyzed,3);assert.equal(collector.state().tikhub.apiKey,undefined);
 assert.throws(()=>payload({code:200,data:{success:false}}));assert.throws(()=>payload({code:200,data:null}));
});

test('停止采集后记录已停止，且不会发出下一次请求', {timeout: 2000}, async () => {
 const records = new Map();
 const all = kind => [...records.values()].filter(record => record.kind === kind).map(record => structuredClone(record.body));
 const get = id => structuredClone(records.get(id)?.body);
 const put = (kind, body) => { records.set(body.id, {kind, body: structuredClone(body)}); return body; };
 const requestStarted = Promise.withResolvers();
 const releaseResponse = Promise.withResolvers();
 let requestCount = 0;
 const collector = installCollector({
  all, get, put, now: () => new Date().toISOString(),
  fetcher: async () => {
   requestCount++;
   requestStarted.resolve();
   await releaseResponse.promise;
   return new Response(JSON.stringify({code: 200, data: {items: [{id: 'note-1', title: '日语', user: {user_id: 'author'}}]}}));
  },
 });
 await collector.route('/api/tikhub/config', {apiKey: 'test-key'});
 const {id} = await collector.route('/api/collect', {keyword: '日语'});
 await requestStarted.promise;
 try {
  await collector.route('/api/collect-stop', {id});
 } finally {
  releaseResponse.resolve();
 }
 await new Promise(resolve => setImmediate(resolve));
 const job = get(id);
 assert.equal(job.status, '已停止');
 assert.equal(job.error, undefined);
 assert.equal(requestCount, 1);
 assert.equal(all('lead').length, 0);
});

test('采集与分析解耦，AI上限外入暂停队列，统计包含后补分析',async()=>{
 const records=new Map(),queued=[];
 const all=k=>[...records.values()].filter(x=>x.kind===k).map(x=>structuredClone(x.body)),get=id=>structuredClone(records.get(id)?.body),put=(kind,body)=>{records.set(body.id,{kind,body:structuredClone(body)});return body;};
 put('settings',{id:'settings',apiKey:'key',model:'model'});
 const collector=installCollector({all,get,put,now:()=>new Date().toISOString(),enqueueAnalysis:(id,options)=>queued.push({id,...options}),fetcher:async url=>({ok:true,json:async()=>({code:200,data:url.pathname.endsWith('search_notes')?{items:[{id:'n',title:'标题',user:{user_id:'a'}}]}:{comments:[{id:'c',content:'内容',user_info:{user_id:'b'}}]}})})});
 await collector.route('/api/tikhub/config',{apiKey:'key'});const {id}=await collector.route('/api/collect',{keyword:'日语',autoAI:true,maxAI:1});
 while(get(id).status==='运行中')await new Promise(r=>setTimeout(r,5));
 assert.equal(queued.length,2);assert.equal(queued[0].paused,false);assert.equal(queued[1].paused,true);
 for(const l of all('lead'))put('lead',{...l,analysis:{intent:'低'}});
 const job=collector.state().collections[0];assert.equal(job.analyzed,2);assert.equal(job.pending,0);
});

test('找客户任务只收留言者，排除发帖人自己的评论和无法核对作者的笔记',{timeout:2000},async()=>{
 const records=new Map();
 const all=kind=>[...records.values()].filter(row=>row.kind===kind).map(row=>structuredClone(row.body));
 const get=id=>structuredClone(records.get(id)?.body);
 const put=(kind,body)=>{records.set(body.id,{kind,body:structuredClone(body)});return body;};
 const deps={all,get,put,now:()=>new Date().toISOString()};
 const queued=[];
 const collector=installCollector({...deps,enqueueAnalysis:id=>queued.push(id),fetcher:async url=>{
  const data=url.pathname.endsWith('search_notes')?{items:[
   {id:'note-1',title:'找日语班',user:{userid:'author'}},
   {id:'note-2',title:'找日语班'}
  ]}:{comments:[
   {id:'owner-comment',content:'我也想问价格',user_info:{user_id:'author'}},
   {id:'client-comment',content:'现在还在找零基础课程',user_info:{user_id:'client'},sub_comments:[
    {id:'owner-reply',content:'还没找到',user_info:{user_id:'author'}}
   ]}
  ]};
  return new Response(JSON.stringify({code:200,data}));
 }});
 put('settings',{id:'settings',apiKey:'fixture',model:'fixture'});
 await collector.route('/api/tikhub/config',{apiKey:'fixture'});
 const campaign=installCampaigns({...deps,collector});
 const {id}=await campaign.start({plan:{
  keyword:'日语班',pages:1,maxNotes:2,commentPages:1,maxRequests:3,maxAI:3,
  sort:'general',timeFilter:'一周内',noteType:'不限',commentSort:'latest_v2',includeAuthors:true
 }});
 while(get(id).status==='运行中')await new Promise(resolve=>setTimeout(resolve,5));
 assert.equal(get(id).status,'已完成');
 assert.equal(get(id).includeAuthors,false);
 const leads=all('lead');
 assert.deepEqual(leads.map(l=>[l.sourceType,l.commentId,l.userId,l.noteAuthorId]),[['comment','client-comment','client','author']]);
 assert.deepEqual(queued,[leads[0].id]);

 // Legacy workspaces can recover the note author from their cached search response.
 put('lead',{...leads[0],noteAuthorId:undefined});
 installCollector(deps);
 assert.equal(get(leads[0].id).noteAuthorId,'author');
});
