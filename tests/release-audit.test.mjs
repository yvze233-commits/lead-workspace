import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateLocalRequest} from '../src/http-guard.mjs';
import {installAnalysisQueue} from '../src/analysis-queue.mjs';
test('本机接口拒绝伪造Host、跨站请求和表单写入',()=>{
 const req={method:'POST',headers:{host:'127.0.0.1:8770','content-type':'application/json'},socket:{remoteAddress:'127.0.0.1'}};
 assert.doesNotThrow(()=>validateLocalRequest(req));
 for(const headers of [{host:'evil.example:8770'},{origin:'https://evil.example'},{'sec-fetch-site':'cross-site'},{'content-type':'text/plain'}])assert.throws(()=>validateLocalRequest({...req,headers:{...req.headers,...headers}}));
 assert.doesNotThrow(()=>validateLocalRequest({...req,method:'GET',headers:{host:'localhost:8770'}}));
});
test('待处理计数包含预算暂停的重新分析，保留历史判断且不重复计算',()=>{
 const rows=new Map(),d={all:k=>[...rows.values()].filter(r=>r.k===k).map(r=>r.b),get:id=>rows.get(id)?.b,put:(k,b)=>rows.set(b.id,{k,b}),now:()=>new Date().toISOString(),configured:()=>false,analyze:async()=>{}};
 d.put('lead',{id:'new'});d.put('lead',{id:'old',analysis:{value:'潜在'}});d.put('lead',{id:'done',analysis:{value:'可跟进'}});
 d.put('analysis-job',{id:'analysis:old',leadId:'old',force:true,status:'日预算暂停'});
 d.put('analysis-job',{id:'analysis:done',leadId:'done',force:false,status:'已完成'});
 const q=installAnalysisQueue(d);
 assert.equal(q.configuration().unanalysed,1);assert.equal(q.configuration().reanalysis,1);assert.equal(q.configuration().pendingTotal,2);
 d.put('analysis-job',{id:'analysis:old',leadId:'old',force:false,status:'已完成'});
 assert.equal(q.configuration().pendingTotal,1);
});
