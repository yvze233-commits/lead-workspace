import {test} from 'node:test';
import assert from 'node:assert/strict';
import {insightData,demandType} from '../public/insights.js';
test('时间、账号筛选与下钻共用范围；触达去重，不将学习需求计为找机构',()=>{
 const signals=[{id:'l',userId:'u',createdAt:'2026-11-11T16:01:00Z'}];
 const cs=[{userId:'u',ownerAccountId:'a',signals,analysis:{value:'可跟进',intent:'高',demandType:'学习方法'}}];
 const state={leads:signals,customers:cs,executions:[1,2].map(id=>({id,leadId:'l',accountId:'a',status:'已核验成功',createdAt:'2026-11-12T01:00:00Z'})),events:[{leadId:'l',accountId:'a',action:'收到回复',at:'2026-11-12T02:00:00Z'}]};
 const opts={range:'today',account:'a',now:Date.parse('2026-11-12T04:00:00Z')};
 const d=insightData(state,opts);assert.equal(d.cs.length,1);assert.equal(d.targets.length,0);assert.equal(d.verified.length,2);assert.equal(d.touched.length,1);assert.equal(d.sets.touched.length,1);assert.equal(d.replies.length,1);
 assert.equal(insightData(state,{...opts,account:'b'}).cs.length,0);assert.equal(insightData(state,{...opts,account:'b'}).xs.length,0);
 assert.equal(demandType({analysis:{value:'可跟进',intent:'高'}}),'尚未细分');
 state.customers[0].analysis.demandType='寻找机构';assert.equal(insightData(state,opts).targets.length,1);
});
