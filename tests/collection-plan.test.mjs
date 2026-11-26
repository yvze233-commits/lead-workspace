import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validatePlan} from '../src/collection-plan.mjs';
test('AI计划仅接受支持的参数和预算，剔除模型附加动作',()=>{
 const p={keyword:'N2 试听',goal:'找学员',exclude:'机构',rationale:'先小样本',pages:1,maxNotes:5,commentPages:1,maxRequests:20,maxAI:30,sort:'general',timeFilter:'一周内',noteType:'不限',commentSort:'latest_v2',autoAI:true,endpoint:'send_private_message'};
 assert.equal(validatePlan(p).endpoint,undefined);
 assert.throws(()=>validatePlan({...p,maxRequests:9999}));
 assert.throws(()=>validatePlan({...p,sort:'invented'}));
 assert.throws(()=>validatePlan({...p,keyword:''}));
});
