import test from 'node:test';
import assert from 'node:assert/strict';
import {
 parsePostUrl,
 assertSeedingContentSafe,
 buildSeedingPlan,
 installMatrixSeeding
} from '../src/matrix-seeding.mjs';

test('parsePostUrl accurately parses Xiaohongshu and Douyin links', () => {
 const xhs = parsePostUrl('https://www.xiaohongshu.com/explore/67a1b2c3d4e5f60123456789?xsec_token=AB123_xyz&xsec_source=pc_feed');
 assert.equal(xhs.platform, 'xiaohongshu');
 assert.equal(xhs.feedId, '67a1b2c3d4e5f60123456789');
 assert.equal(xhs.xsecToken, 'AB123_xyz');

 const dy = parsePostUrl('https://www.douyin.com/video/7456789012345678901');
 assert.equal(dy.platform, 'douyin');
 assert.equal(dy.feedId, '7456789012345678901');
});

test('assertSeedingContentSafe blocks Chongya redlines and hard WeChat promotion', () => {
 assert.throws(() => assertSeedingContentSafe('他们家有麓山公证处3045号公证书'), /合规红线/);
 assert.throws(() => assertSeedingContentSafe('想学可以加我微信聊聊'), /合规红线/);
 assert.equal(
  assertSeedingContentSafe('正式合同里写明师资标准，80%以上硕博海归，省心很多'),
  '正式合同里写明师资标准，80%以上硕博海归，省心很多'
 );
});

test('buildSeedingPlan alternates accounts and schedules strictly staggered timestamps', () => {
 const accounts = [
  {id: 'x1', platform: 'xiaohongshu', name: '东京留子学姐·1号', slot: 'slot-1', persona: 'overseas_senior', enabled: true},
  {id: 'x2', platform: 'xiaohongshu', name: '日语逆袭学员·2号', slot: 'slot-2', persona: 'student', enabled: true}
 ];
 const plan = buildSeedingPlan({
  url: 'https://www.xiaohongshu.com/explore/67a1b2c3d4e5f60123456789?xsec_token=TOK1',
  templateId: 'senior-showcase',
  accounts,
  nowMs: Date.parse('2026-11-23T10:00:00.000Z'),
  randomFn: () => 0.5
 });
 assert.equal(plan.steps.length, 4);
 // Step 1 prefers student (x2), Step 2 prefers overseas_senior (x1), adjacent steps never collide
 assert.equal(plan.steps[0].accountId, 'x2');
 assert.equal(plan.steps[1].accountId, 'x1');
 assert.notEqual(plan.steps[1].accountId, plan.steps[2].accountId);
 assert.notEqual(plan.steps[2].accountId, plan.steps[3].accountId);
 // Strictly increasing staggered times
 for (let i = 1; i < plan.steps.length; i++) {
  assert.ok(Date.parse(plan.steps[i].scheduledAt) > Date.parse(plan.steps[i - 1].scheduledAt));
 }
});

test('installMatrixSeeding chains Step 1 verifiedCommentId into Step 2楼中楼 reply', async () => {
 const store = new Map();
 const put = (kind, row) => { store.set(row.id, {kind, row}); return row; };
 const get = id => store.get(id)?.row || null;
 const all = kind => [...store.values()].filter(x => x.kind === kind).map(x => x.row);

 put('account', {id: 'a1', platform: 'xiaohongshu', name: '学姐1号', slot: 'slot-1', persona: 'overseas_senior', enabled: true});
 put('account', {id: 'a2', platform: 'xiaohongshu', name: '学员2号', slot: 'slot-2', persona: 'student', enabled: true});

 const calls = [];
 const xhsExec = {
  async replyComment(args) {
   calls.push(args);
   return {ok: true, verifiedCommentId: `cid-${calls.length}`};
  }
 };

 const engine = installMatrixSeeding({
  all,
  get,
  put,
  now: () => '2026-11-23T10:00:00.000Z',
  xhsExec,
  douyinExec: null
 });

 const plan = engine.create({
  url: 'https://www.xiaohongshu.com/explore/67a1b2c3d4e5f60123456789?xsec_token=TOK9',
  templateId: 'senior-showcase'
 });

 // Execute Step 1 -> root comment (commentId = '')
 await engine.executeStep(plan.id, 1);
 assert.equal(calls.length, 1);
 assert.equal(calls[0].commentId, '');
 assert.equal(calls[0].account.id, 'a2');

 // Execute Step 2 -> automatically replies to Step 1's verifiedCommentId ('cid-1') using a1
 await engine.executeStep(plan.id, 2);
 assert.equal(calls.length, 2);
 assert.equal(calls[1].commentId, 'cid-1');
 assert.equal(calls[1].account.id, 'a1');
 assert.equal(get(plan.id).steps[0].commentId, 'cid-1');
 assert.equal(get(plan.id).steps[1].status, '已完成');
});
