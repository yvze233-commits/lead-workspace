import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';

import {detectWorkspaceRole, ensureLocalHubSetup} from '../src/hub-bridge.mjs';
import {mergeTeamRoster, collisionReason} from '../src/whitelist.mjs';
import {installExecutor} from '../src/executor.mjs';
import {installWorkflow} from '../src/workflow.mjs';
import {installSchedules} from '../src/schedules.mjs';
import {installCampaigns} from '../src/campaigns.mjs';
import {installCollector} from '../src/collector.mjs';
import {installAnalysisQueue} from '../src/analysis-queue.mjs';
import {installAutoReview} from '../src/auto-review.mjs';
import {installHotPosts} from '../src/hot-posts.mjs';
import {metrics} from '../src/metrics.mjs';
import {recordReplies, installAutomation} from '../src/automation.mjs';
import {installFeedback} from '../src/feedback.mjs';
import {installReporting} from '../src/reporting.mjs';
import {installNotifier} from '../src/notifier.mjs';
import {installLogShipper} from '../src/log-shipper.mjs';

function memDb() {
 const rows = new Map();
 return {
  get: id => rows.get(id)?.x,
  all: k => [...rows.values()].filter(r => r.k === k).map(r => r.x),
  put: (k, x) => { rows.set(x.id, {k, x}); return x; }
 };
}

test('P0-01: SQLite 已有远端上报且无 client.json 时保持 client 角色不覆写本机；空库正常初始化 master', () => {
 const dir = mkdtempSync(path.join(tmpdir(), 'p0-01-remote-'));
 mkdirSync(path.join(dir, 'data'), {recursive: true});
 const db = new DatabaseSync(path.join(dir, 'data', 'leads.db'));
 db.exec('CREATE TABLE records(id TEXT PRIMARY KEY, kind TEXT, body TEXT)');
 db.prepare('INSERT INTO records VALUES(?,?,?)').run('reporting-config', 'config', JSON.stringify({
  id: 'reporting-config', deviceId: 'dev-remote-1', url: 'https://wind7.cn/lead-ingest', token: 'secret-tok', enabled: true
 }));
 db.close();

 assert.equal(detectWorkspaceRole(dir), 'client');
 const setup1 = ensureLocalHubSetup(dir);
 const setup2 = ensureLocalHubSetup(dir);
 assert.equal(setup1.role, 'client');
 assert.equal(setup2.isMaster, false);
 assert.equal(existsSync(path.join(dir, 'deployment', 'client.json')), false);

 const emptyDir = mkdtempSync(path.join(tmpdir(), 'p0-01-empty-'));
 const emptySetup = ensureLocalHubSetup(emptyDir, {hubPort: 18780});
 assert.equal(emptySetup.role, 'master');
 assert.equal(emptySetup.isMaster, true);
 assert.equal(existsSync(path.join(emptyDir, 'deployment', 'client.json')), true);
});

test('P0-02 & P0-03: 抖音 HTTP 500 触发立即回读保留占用；协调阶段停止触达安全释放且平台写入为 0', async () => {
 const db = memDb();
 let t = Date.parse('2026-11-22T02:00:00.000Z');
 const now = () => new Date(t).toISOString();
 db.put('account', {id: 'acc-dy', platform: 'douyin', platformId: 'dy-1', name: '抖音号'});
 db.put('lead', {
  id: 'l1', platform: 'douyin', userId: 'u1', name: '用户1', noteAuthorId: 'author-1', sourceType: 'comment',
  feedId: '777111', commentId: 'c1', content: '零基础想报日语网课求推荐',
  analysis: {demandType: '寻找机构', identity: '潜在学员', intent: '高', value: '可跟进', evidence: '求推荐', reason: '找课'}
 });
 db.put('task', {id: 't1', leadId: 'l1', userId: 'u1', accountId: 'acc-dy', status: '待处理', source: '自动分配'});

 // 场景 A: 抖音提交返回 HTTP 500（响应异常），但平台实际已写入，立即回读匹配成功
 let writeCalls = 0, readCalls = 0;
 const douyinExec = {
  async checkLogin() { return {connected: true, loggedIn: true, platformId: 'dy-1', username: '抖音号'}; },
  async replyComment() { writeCalls++; throw Object.assign(Error('抖音提交响应异常：HTTP 500（可能已写入平台，需回读核验）'), {uncertain: true}); },
  async readThread() {
   readCalls++;
   if (writeCalls === 0) return [];
   return [{
    id: 'dy-real-1', comment_id: 'dy-real-1', content: '我之前也挑花眼了，后来跟的老师带零基础节奏挺稳。',
    create_time: Math.floor(t / 1000), parentId: 'c1', target_comment_id: 'c1',
    user_info: {user_id: 'dy-1', nickname: '抖音号'}
   }];
  }
 };
 const exec = installExecutor({...db, now, douyinExec});
 const prep = await exec.route('/api/executor/prepare', {taskId: 't1', kind: 'reply', content: '我之前也挑花眼了，后来跟的老师带零基础节奏挺稳。'}, {automatic: true});
 const res = await exec.route('/api/executor/send', {id: prep.id}, {automatic: true});
 assert.equal(writeCalls, 1);
 assert.ok(readCalls >= 1);
 assert.equal(res.status, '已核验成功');
 assert.equal(res.verifiedCommentId, 'dy-real-1');

 // 场景 B: 协调阶段客户停止触达，平台写入为 0 且调用 release 释放占用
 const db2 = memDb();
 db2.put('account', {id: 'acc-dy', platform: 'douyin', platformId: 'dy-1', name: '抖音号'});
 db2.put('lead', {
  id: 'l2', platform: 'douyin', userId: 'u2', name: '用户2', noteAuthorId: 'author-2', sourceType: 'comment',
  feedId: '777222', commentId: 'c2', content: '想报日语班怎么选',
  analysis: {demandType: '寻找机构', identity: '潜在学员', intent: '高', value: '可跟进', evidence: '想报日语班', reason: '找课'}
 });
 db2.put('task', {id: 't2', leadId: 'l2', userId: 'u2', accountId: 'acc-dy', status: '待处理', source: '自动分配'});
 let blocked = false, released = 0, dyWrites = 0, coordStages = [];
 const coordinator = {
  async reserve() {},
  async begin(_l, _t, _a, opts) { coordStages.push(opts?.stage || 'attempted'); if (opts?.stage === 'coordinating') blocked = true; },
  async release() { released++; }
 };
 const exec2 = installExecutor({
  ...db2, now, isBlocked: () => blocked, coordinator,
  douyinExec: {
   async checkLogin() { return {connected: true, loggedIn: true, platformId: 'dy-1'}; },
   async replyComment() { dyWrites++; return {ok: true, cid: 'x'}; },
   async readThread() { return []; }
  }
 });
 const prep2 = await exec2.route('/api/executor/prepare', {taskId: 't2', kind: 'reply', content: '我之前也挑花眼了，后来跟的老师带零基础节奏挺稳。'}, {automatic: true});
 const res2 = await exec2.route('/api/executor/send', {id: prep2.id}, {automatic: true});
 assert.equal(dyWrites, 0);
 assert.deepEqual(coordStages, ['coordinating']);
 assert.equal(res2.status, '发送前失败');
 assert.equal(released, 1);
});

test('P0-04: 完整名册替换释放已解除的占用，且忽略乱序旧名册', () => {
 const db = memDb();
 const now = () => '2026-11-22T02:00:00.000Z';
 mergeTeamRoster({...db, now}, {
  full: true, generatedAt: '2026-11-22T02:00:00.000Z',
  accounts: [], contactedUserIds: ['u-locked'], contactedCommentIds: ['c-locked']
 });
 assert.ok(collisionReason(db, {userId: 'u-locked', commentId: 'c-locked'}));
 // 新完整名册已移除占用
 mergeTeamRoster({...db, now}, {
  full: true, generatedAt: '2026-11-22T02:05:00.000Z',
  accounts: [], contactedUserIds: [], contactedCommentIds: []
 });
 assert.equal(collisionReason(db, {userId: 'u-locked', commentId: 'c-locked'}), '');
 // 乱序旧名册不能恢复已释放占用
 mergeTeamRoster({...db, now}, {
  full: true, generatedAt: '2026-11-22T02:01:00.000Z',
  accounts: [], contactedUserIds: ['u-locked'], contactedCommentIds: ['c-locked']
 });
 assert.equal(collisionReason(db, {userId: 'u-locked', commentId: 'c-locked'}), '');
});

test('P1-01 & P1-03: 定时计划保留抖音平台/增量开关/48小时复查周期，重启不漏轮也不重发', async () => {
 const db = memDb();
 const now = () => '2026-11-22T02:00:00.000Z';
 const dispatched = [];
 const schedules = installSchedules({
  ...db, now,
  collector: {
   async route(_url, plan) {
    dispatched.push(plan);
    const id = 'col-' + dispatched.length;
    db.put('collection', {id, dispatchToken: plan.dispatchToken, provider: plan.provider, status: '已完成'});
    return {id};
   }
  }
 });
 const saved = schedules.save({
  intervalMinutes: 60, enabled: true,
  plan: {provider: 'douyin', keyword: '日语网课', sort: 'general', timeFilter: '一周内', noteType: '不限', commentSort: 'latest_v2', pages: 1, maxNotes: 5, commentPages: 1, maxRequests: 10, maxAI: 10, incremental: false, refreshHours: 48, targetCount: 3}
 });
 assert.equal(saved.plan.provider, 'douyin');
 assert.equal(saved.plan.incremental, false);
 assert.equal(saved.plan.refreshHours, 48);
 await schedules.tick();
 assert.equal(dispatched.length, 1);
 assert.equal(dispatched[0].provider, 'douyin');
 assert.equal(dispatched[0].incremental, false);
 assert.equal(dispatched[0].refreshHours, 48);

 // 模拟派发后已创建 collection 但回执未落盘重启，再次 tick 应关联原记录且不重复派发
 db.put('collection-schedule', {...db.get(saved.id), pendingDispatch: {token: dispatched[0].dispatchToken, at: now()}, lastCollectionId: ''});
 await schedules.tick();
 assert.equal(dispatched.length, 1);
 assert.equal(db.get(saved.id).lastCollectionId, 'col-1');
});

test('P1-04 & P1-07 & P1-08 & P1-09: 暂停任务不占分析容量、无抖音号不错绑、发送前失败不冷却、缺AI不扣审核额度', async () => {
 const db = memDb();
 const now = () => '2026-11-22T02:00:00.000Z';
 // P1-04: 2条暂停任务不占可用入队容量
 db.put('lead', {id: 'p1', collectionId: 'c-paused', userId: 'up1', content: 'a', analysis: null});
 db.put('lead', {id: 'p2', collectionId: 'c-paused', userId: 'up2', content: 'b', analysis: null});
 db.put('lead', {id: 'a1', collectionId: 'c-active', userId: 'ua1', content: 'c', analysis: null});
 db.put('analysis-job', {id: 'analysis:p1', leadId: 'p1', status: '排队中'});
 db.put('analysis-job', {id: 'analysis:p2', leadId: 'p2', status: '排队中'});
 db.put('config', {id: 'analysis-config', concurrency: 1, dailyLimit: 2, autoBacklog: true});
 const analyzedIds = [];
 const aq = installAnalysisQueue({
  ...db, now, configured: () => true, autoBacklog: true,
  eligible: l => l?.collectionId === 'c-active',
  analyze: async id => { analyzedIds.push(id); db.put('lead', {...db.get(id), analysis: {value: '可跟进'}}); }
 });
 await aq.tick();
 assert.deepEqual(analyzedIds, ['a1']);
 assert.throws(() => aq.resume({collectionId: 'c-paused'}), /暂停/);

 // P1-07 & P1-08: 无抖音号不错绑小红书号；发送前失败不更新冷却
 const dbW = memDb();
 dbW.put('account', {id: 'acc-xhs', platform: 'xhs', platformId: 'xhs-1', name: '小红书号'});
 dbW.put('lead', {
  id: 'ld-dy', platform: 'douyin', userId: 'u-dy', name: '抖客', noteAuthorId: 'author-dy', sourceType: 'comment',
  feedId: '799', commentId: 'cm-1', content: '想报日语网课求推荐',
  analysis: {demandType: '寻找机构', identity: '潜在学员', intent: '高', value: '可跟进', evidence: '求推荐', reason: '找课'}
 });
 dbW.put('lead', {
  id: 'ld-xhs', platform: 'xhs', userId: 'u-xhs', name: '红客', noteAuthorId: 'author-xhs', sourceType: 'comment',
  feedId: 'f-1', xsecToken: 'tok-1', commentId: 'cm-2', content: '求推荐日语一对一网课',
  analysis: {demandType: '寻找机构', identity: '潜在学员', intent: '高', value: '可跟进', evidence: '求推荐', reason: '找课'}
 });
 let draftCalls = 0;
 const wf = installWorkflow({
  ...dbW, now, isBlocked: () => false,
  draft: async () => { draftCalls++; return {content: '之前也对比了几家，后来跟的老师专带零基础，节奏稳。'}; },
  prepare: async b => dbW.put('execution', {id: 'ex-' + b.taskId, taskId: b.taskId, leadId: dbW.get(b.taskId).leadId, autoPublish: true, status: '待发送'}),
  publish: async id => dbW.put('execution', {...dbW.get(id), status: '发送前失败', error: '模拟失败'})
 });
 wf.configure({enabled: true, accountId: 'acc-xhs', dailyDraftLimit: 10, minIntervalSeconds: 60, maxIntervalSeconds: 120});
 await wf.tick();
 assert.equal(dbW.get('workflow:u-dy').status, '等待配置');
 assert.match(dbW.get('workflow:u-dy').error, /抖音/);
 assert.equal(draftCalls, 1); // 只给小红书线索生了草稿，抖音未消耗草稿额度
 assert.equal(dbW.get('workflow-pace')?.lastPublishedAt || '', ''); // 发送前失败未触发冷却

 // P1-09: 缺少 AI 配置不消耗审核额度
 const dbR = memDb();
 dbR.put('execution', {id: 'ex1', status: '待发送', autoPublish: false, content: '测试评论内容'});
 let reviewCalls = 0;
 const ar = installAutoReview({...dbR, now, configured: () => false, review: async () => { reviewCalls++; return {approved: true, reason: 'ok'}; }});
 await ar.tick();
 assert.equal(reviewCalls, 0);
 assert.equal(dbR.all('audit-attempt').length, 0);
});

test('P1-11 & P1-12 & P1-13 & P1-14 & P1-15 & P1-16 & P2-01 & P2-02 & P2-05 综合回归', async () => {
 const now = () => '2026-11-22T02:00:00.000Z';

 // P1-11: 热帖缺作者不入库，避免把发帖人当客户
 const dbH = memDb();
 dbH.put('hot-post', {id: 'hot-post:f999', feedId: 'f999', platform: 'douyin', pinned: true});
 const hp = installHotPosts({
  ...dbH, now,
  douyinSource: {
   async videoComments() {
    return {note: {id: 'f999', user_info: {user_id: ''}}, comments: [{id: 'c1', content: '想报日语一对一网课求推荐', user_info: {user_id: 'author-real', nickname: '发帖人'}}]};
   }
  }
 });
 const rHp = await hp.poll({feedId: 'f999'});
 assert.equal(rHp.added, 0);

 // P1-12: 核验失效时今日有效统计降为 0，历史口径保留 1
 const m = metrics({
  leads: [{id: 'l1', userId: 'u1'}],
  accounts: [{id: 'a1'}],
  events: [{id: 'e1', executionId: 'x1', accountId: 'a1', leadId: 'l1', action: '评论成功', source: '平台核验', commentId: 'cm1', at: now()}],
  executions: [{id: 'x1', accountId: 'a1', status: '已核验成功', verifiedCommentId: 'cm1', lastCommentVisible: false}]
 }, now());
 assert.equal(m.today.verifiedComments, 0);
 assert.equal(m.today.historicalVerifiedComments, 1);

 // P1-13: 隐藏回复与非法时间戳不中断整批正常回复回收
 const dbA = memDb();
 const added = recordReplies({
  execution: {id: 'x1', platform: 'xhs', feedId: 'f1', taskId: 't1', accountId: 'a1', platformId: 'me', verifiedCommentId: 'our1', kind: 'reply', startedAt: '2026-11-22T01:00:00.000Z', content: '我方回复'},
  rows: [
   {id: 'r-hidden', hidden: true, content: '隐藏回复', create_time: 1795312800, target_comment_id: 'our1', user_info: {user_id: 'u1', nickname: '隐藏'}},
   {id: 'r-badtime', content: '坏时间', create_time: 9e20, target_comment_id: 'our1', user_info: {user_id: 'u2', nickname: '坏时间'}},
   {id: 'r-good', content: '正常追问求推荐', create_time: Math.floor(Date.parse(now()) / 1000), target_comment_id: 'our1', user_info: {user_id: 'u3', nickname: '正常客户'}}
  ],
  ...dbA, now
 });
 assert.equal(added, 1);
 assert.equal(dbA.all('lead').length, 1);
 assert.equal(dbA.all('lead')[0].userId, 'u3');

 // P1-14: 改总控地址清除旧版本冲突锁
 const dbRep = memDb();
 dbRep.put('config', {id: 'reporting-config', deviceId: 'd1', deviceName: '机1', url: 'https://old.example.com/api/ingest', token: 't1', enabled: true});
 dbRep.put('report-outbox', {id: 'reporting-outbox', status: '恢复校验暂停', recoveryBlocked: true, error: '旧冲突'});
 let calledUrl = '';
 const rep = installReporting({...dbRep, now, fetcher: async u => { calledUrl = u; return {ok: true, status: 200, json: async () => ({acceptedId: dbRep.get('reporting-outbox').envelope.id, applied: true, revision: 1})}; }});
 rep.configure({url: 'https://new.example.com/api/ingest', token: 't2', enabled: true});
 const fl = await rep.flush({force: true});
 assert.equal(fl.ok, true);
 assert.equal(calledUrl, 'https://new.example.com/api/ingest');

 // P1-15: Webhook 连续 503 三次不记为已发送
 const dbN = memDb();
 dbN.put('config', {id: 'notification-config', enabled: true, webhookUrl: 'https://hook.example.com/send', desktopNotify: false});
 dbN.put('lead', {id: 'l1', userId: 'u1', name: '客户1', content: '求推荐'});
 dbN.put('event', {id: 'ev1', leadId: 'l1', action: '收到回复', note: '哪位老师？', at: now()});
 const notifier = installNotifier({...dbN, now, fetcher: async () => ({ok: false, status: 503, json: async () => ({})})});
 for (let i = 0; i < 3; i++) assert.equal((await notifier.tick()).sent, 0);
 assert.equal(dbN.all('notification-receipt').length, 0);

 // P1-16 & P2-05: 非法日期日志不阻塞后续有效日志；诊断快照精确返回 250 条
 const logDir = mkdtempSync(path.join(tmpdir(), 'p1-16-log-'));
 mkdirSync(path.join(logDir, 'logs'), {recursive: true});
 const lines = ['2026-11-22 10:00:00 normal line 1', '2026-99-99 25:99:99 invalid date line', '2026-11-22 10:00:02 normal line 2'];
 for (let i = 0; i < 300; i++) lines.push(`2026-11-22 10:01:00 bulk log ${i}`);
 writeFileSync(path.join(logDir, 'logs', 'app.log'), lines.join('\n') + '\n');
 const dbL = memDb();
 const shipped = [];
 const shipper = installLogShipper({
  root: logDir, dataDir: logDir, ...dbL, now,
  config: () => ({enabled: true, deviceId: 'd1', deviceName: '机1', url: 'http://127.0.0.1:8780/api/ingest', token: 'tok'}),
  fetcher: async (_u, opts) => {
   const b = JSON.parse(opts.body);
   shipped.push(b);
   return {ok: true, status: 200, json: async () => ({accepted: b.entries.length})};
  }
 });
 const diagRes = await shipper.uploadDiagnostics({note: 'test'});
 assert.equal(diagRes.snapshotCount, 250);
 assert.equal(diagRes.sent, 250);
 assert.ok(shipped.some(b => b.entries.some(e => e.msg.includes('normal line 2'))));

 // P2-02: 客户延期清理旧到期提醒
 const dbF = memDb();
 dbF.put('customer', {id: 'customer:u1', userId: 'u1', ownerAccountId: 'a1', nextFollowAt: '2026-11-22T01:00:00.000Z'});
 const fb = installFeedback({...dbF, now});
 fb.sync();
 assert.equal(dbF.all('followup').filter(f => f.status === '待处理').length, 1);
 dbF.put('customer', {id: 'customer:u1', userId: 'u1', ownerAccountId: 'a1', nextFollowAt: '2026-11-25T01:00:00.000Z'});
 fb.sync();
 assert.equal(dbF.all('followup').filter(f => f.status === '待处理').length, 0);
});
