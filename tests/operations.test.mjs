import {test} from 'node:test';import assert from 'node:assert/strict';import {installReporting,reportingData} from '../src/reporting.mjs';import {installCustomers} from '../src/customers.mjs';
function fixture(){const records=new Map();return {all:k=>[...records.values()].filter(r=>r.kind===k).map(r=>structuredClone(r.x)),get:id=>structuredClone(records.get(id)?.x),put:(kind,x)=>{records.set(x.id,{kind,x:structuredClone(x)});return x;},now:()=>new Date().toISOString()};}
test('数据上报不泄露密钥，失败重试同一记录，成功无重复上报',async()=>{const d=fixture();d.put('lead',{id:'l',userId:'u',feedId:'f',xsecToken:'secret-token'});d.put('execution',{id:'x',leadId:'l',xsecToken:'secret-token',receipt:{cookie:'secret'}});d.put('settings',{id:'settings',apiKey:'secret'});let calls=0,fail=true,ids=[];const r=installReporting({...d,fetcher:async(_,o)=>{calls++;const body=JSON.parse(o.body);ids.push(body.id);assert.ok(!o.body.includes('secret'));if(fail)throw Error('offline');return {ok:true,json:async()=>({acceptedId:body.id,applied:true,revision:body.revision})};}});r.configure({url:'http://127.0.0.1:8780/api/ingest',token:'test',enabled:true});assert.equal((await r.flush()).ok,false);fail=false;assert.equal((await r.flush()).deferred,true);assert.equal(calls,1);assert.equal((await r.flush({retryNow:true})).ok,true);assert.equal(ids[0],ids[1]);await r.flush();assert.equal(calls,2);assert.equal(r.state().reporting.token,undefined);assert.throws(()=>r.configure({url:'http://example.com',token:'test'}));});
test('客户聚合信号、保留备注、跟进时间与停止触达阶段',()=>{const d=fixture();for(const id of ['l1','l2'])d.put('lead',{id,userId:'u',name:'客户'});const c=installCustomers(d);assert.equal(c.state().length,1);assert.equal(c.state()[0].signals.length,2);c.route('/api/customers/note',{userId:'u',text:'准备试听'});assert.equal(c.state()[0].notes.length,1);assert.throws(()=>c.route('/api/customers/save',{userId:'u',stage:'已流失'}));c.route('/api/customers/save',{userId:'u',stage:'已拒绝'});assert.throws(()=>c.route('/api/customers/save',{userId:'u',stage:'可跟进'}));});

test('快捷提醒不固定阶段，后续回复自动更新，负责人沿用任务',()=>{const d=fixture();d.put('lead',{id:'l',userId:'u',name:'客户',analysis:{value:'可跟进'}});d.put('task',{id:'t',userId:'u',accountId:'a',status:'待跟进'});const c=installCustomers(d);assert.equal(c.state()[0].ownerAccountId,'a');c.route('/api/customers/remind',{userId:'u',days:1});assert.equal(d.get('customer:u').stage,undefined);d.put('event',{id:'e',leadId:'l',action:'收到回复',at:'2026-11-12T00:00:00Z'});assert.equal(c.state()[0].stage,'已回复');assert.ok(c.state()[0].nextFollowAt);assert.throws(()=>c.route('/api/customers/remind',{userId:'u',days:0}));});

test('客户意向引用本人原话，拒绝把笔记作者的试听经历归给留言者',async()=>{
 const {groundIntent}=await import('../src/customer-intent.mjs');
 const result={intent:'高',value:'可跟进',need:'找网课',evidence:'试听了一节课'};
 assert.equal(groundIntent({content:'Dd',context:'试听了一节课'},result).value,'待复核');
 assert.equal(groundIntent({content:'Dd'},{...result,evidence:'Dd'}).intent,'未知');
 const valid={...result,evidence:'求推荐'};
 assert.equal(groundIntent({content:'求推荐谢谢你！'},valid),valid);
});

test('发送前检查上报不冒充已触达，提交阶段保留防重',()=>{const d=fixture();d.put('execution',{id:'x',status:'发送中',sendPhase:'preflight'});assert.equal(reportingData(d).executions[0].status,'待发送');d.put('execution',{id:'x',status:'发送中',sendPhase:'submitting'});assert.equal(reportingData(d).executions[0].status,'发送中');});
