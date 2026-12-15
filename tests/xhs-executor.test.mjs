import {test} from 'node:test';
import assert from 'node:assert/strict';
import {flattenXhsComments, normalizeXhsCommentsPayload, normalizeXhsSearchPayload} from '../src/xhs-executor.mjs';
import {installExecutor} from '../src/executor.mjs';
import {evidenceVersion} from '../src/contact-policy.mjs';

function mem() {
 const map = new Map();
 const put = (_k, x) => { map.set(x.id, structuredClone(x)); return map.get(x.id); };
 const get = id => map.get(id) ? structuredClone(map.get(id)) : null;
 const all = kind => [...map.values()].filter(x => x._kind === kind);
 return {
  map,
  put: (k, x) => put(k, {...x, _kind: k}),
  get,
  all,
  now: () => '2026-11-22T09:00:00.000Z'
 };
}

test('小红书持久化 Edge 解析：搜索笔记提取新鲜 xsec_token，评论树与楼中楼扁平化正确', () => {
 const notes = normalizeXhsSearchPayload({
  data: {
   items: [
    {id: 'note-1', model_type: 'note', xsec_token: 'tok-fresh-1', note_card: {display_title: '日语网课怎么选', user: {user_id: 'u1', nickname: '作者A'}, interact_info: {comment_count: 32}}},
    {id: 'ad-1', model_type: 'rec_query', note_card: {display_title: '推荐词'}}
   ]
  }
 });
 assert.equal(notes.length, 1);
 assert.equal(notes[0].id, 'note-1');
 assert.equal(notes[0].xsec_token, 'tok-fresh-1');
 assert.equal(notes[0].note_card.user.nickname, '作者A');

 const tree = normalizeXhsCommentsPayload({
  data: {
   comments: [
    {
     id: 'c1', content: '求推荐日语老师', create_time: 1700000000000,
     user_info: {user_id: 'buyer1', nickname: '买方1'},
     sub_comments: [
      {id: 'c1-1', content: '可以了解下小班纠音', create_time: 1700000005000, user_info: {user_id: 'acc1', nickname: '雨泽'}, target_comment: {id: 'c1'}}
     ]
    }
   ]
  }
 });
 assert.equal(tree.length, 1);
 assert.equal(tree[0].sub_comments.length, 1);
 const flat = flattenXhsComments(tree);
 assert.equal(flat.length, 2);
 assert.equal(flat[1].parentId, 'c1');
 assert.equal(flat[1].target_comment_id, 'c1');
});

test('executor 接入小红书持久化 Edge 引擎：发评拿官方 cid 并回读核验成功；明确拒绝安全释放占用', async () => {
 const d = mem();
 d.put('account', {id: 'acc-xhs', platform: 'xiaohongshu', name: '雨泽', platformId: 'uid-xhs-1', status: '已验证登录'});
 const lead = d.put('lead', {
  id: 'lead-1', platform: 'xiaohongshu', userId: 'buyer-1', name: '买方1',
  content: '请问日语网课怎么选', context: '日语网课讨论', feedId: 'note-1', xsecToken: 'tok-fresh-1', commentId: 'c1',
  createdAt: '2026-11-22T08:30:00.000Z', lastSeenAt: '2026-11-22T08:30:00.000Z',
  analysis: {intent: '高', value: '可跟进', demandType: '寻找机构', identity: '潜在学员', evidence: '请问日语网课怎么选', reason: '明确选课需求'}
 });
 d.put('task', {id: 'task-1', leadId: 'lead-1', userId: 'buyer-1', accountId: 'acc-xhs', status: '待处理'});

 let posted = false;
 let released = 0;
 const xhsExec = {
  checkLogin: async () => ({id: 'executor-check', connected: true, loggedIn: true, platformId: 'uid-xhs-1', username: '雨泽', at: d.now()}),
  getLoginQrcode: async () => ({is_logged_in: false, img: 'data:image/png;base64,abc', timeout: '4m0s'}),
  readThread: async () => posted
   ? [{id: 'new-cid-888', comment_id: 'new-cid-888', content: '选线上日语课建议重点看五十音纠音和分阶段排课节奏，学下来更稳。', create_time: Date.parse(d.now()), parentId: 'c1', target_comment_id: 'c1', user_info: {user_id: 'uid-xhs-1', nickname: '雨泽'}}]
   : [],
  replyComment: async () => { posted = true; return {ok: true, cid: 'new-cid-888'}; }
 };

 const exec = installExecutor({
  ...d,
  xhsExec,
  coordinator: {reserve: async () => {}, begin: async () => {}, release: async () => { released++; }}
 });

 const qr = await exec.route('/api/executor/qrcode', {});
 assert.equal(qr.is_logged_in, false);
 assert.ok(qr.img.startsWith('data:image/png'));

 const prep = await exec.route('/api/executor/prepare', {
  taskId: 'task-1', kind: 'reply',
  content: '选线上日语课建议重点看五十音纠音和分阶段排课节奏，学下来更稳。',
  evidenceVersion: evidenceVersion(lead)
 });
 assert.equal(prep.status, '待发送');

 const sent = await exec.route('/api/executor/send', {id: prep.id, confirmedAccountId: 'acc-xhs'});
 assert.equal(sent.status, '已核验成功');
 assert.equal(sent.verifiedCommentId, 'new-cid-888');
 assert.equal(released, 0);

 // 再测一条明确拒绝（definitelyUnsent）应安全释放占用并标记 发送前失败
 d.put('lead', {...lead, id: 'lead-2', userId: 'buyer-2', feedId: 'note-2', commentId: 'c2'});
 d.put('task', {id: 'task-2', leadId: 'lead-2', userId: 'buyer-2', accountId: 'acc-xhs', status: '待处理'});
 xhsExec.replyComment = async () => { throw Object.assign(Error('小红书明确拒绝发布：内容受限'), {definitelyUnsent: true}); };
 const prep2 = await exec.route('/api/executor/prepare', {taskId: 'task-2', kind: 'reply', content: '零基础入门可以先看老师发音纠音和课后答疑安排。'});
 const failed = await exec.route('/api/executor/send', {id: prep2.id, confirmedAccountId: 'acc-xhs'});
 assert.equal(failed.status, '发送前失败');
 assert.equal(released, 1);
});
