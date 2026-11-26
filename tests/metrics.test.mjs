import {test} from 'node:test';
import assert from 'node:assert/strict';
import {metrics} from '../src/metrics.mjs';
test('统计区分核验与人工、评论和咨询去重，按北京时间跨日',()=>{
 const at='2026-11-11T16:01:00Z',event={at,accountId:'a',leadId:'l',action:'评论成功',source:'平台核验',commentId:'c'};
 const m=metrics({leads:[{id:'l',userId:'u'}],accounts:[{id:'a'}],executions:[],events:[event,event,{...event,source:'人工回填'},{...event,commentId:'old',at:'2026-11-11T15:59:00Z'},{...event,action:'有效咨询'},{...event,action:'有效咨询'}]},new Date(at));
 assert.equal(m.today.verifiedComments,1);assert.equal(m.today.manualComments,1);assert.equal(m.today.consultingUsers,1);
});
