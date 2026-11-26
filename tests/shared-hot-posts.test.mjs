import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {installHotPosts, detectPostLanguage} from '../src/hot-posts.mjs';
import {mergeTeamRoster} from '../src/whitelist.mjs';
import {installWorkflow} from '../src/workflow.mjs';

function makeStore() {
 const map = new Map();
 const get = id => structuredClone(map.get(id)?.body);
 const all = kind => [...map.values()].filter(x => x.kind === kind).map(x => structuredClone(x.body));
 const put = (kind, body) => { map.set(body.id, {kind, body: structuredClone(body)}); return body; };
 return {get, all, put};
}

async function waitForHealth(url, timeoutMs = 8000) {
 const end = Date.now() + timeoutMs;
 while (Date.now() < end) {
  try {
   const r = await fetch(url, {signal: AbortSignal.timeout(800)});
   if (r.ok || r.status === 403) return true;
  } catch {}
  await new Promise(r => setTimeout(r, 150));
 }
 throw new Error('服务启动超时：' + url);
}

test('团队共享热帖互通、语种过滤、Token 保鲜与全团队上限拦截', async () => {
 assert.equal(detectPostLanguage('零基础韩语四十音避雷帖'), 'ko');
 assert.equal(detectPostLanguage('日语N2网课怎么选'), 'ja');
 assert.equal(detectPostLanguage('外语选课通用经验'), 'all');

 // 模拟分机 B 的本地库
 const store = makeStore();
 const polledFeeds = [];
 const hp = installHotPosts({
  ...store,
  now: () => '2026-11-23T03:00:00Z',
  executorSource: {
   feedDetail: async ({feedId, xsecToken}) => {
    polledFeeds.push({feedId, xsecToken});
    return {note: {title: feedId, user_info: {user_id: 'author'}}, comments: []};
   }
  }
 });

 // 模拟主控台下发 3 篇团队共享热帖：1 篇韩语可评、1 篇日语可评、1 篇韩语已吃满
 mergeTeamRoster({...store, now: () => '2026-11-23T03:00:00Z'}, {
  full: true,
  generatedAt: '2026-11-23T03:00:00Z',
  accounts: [],
  contactedUserIds: [],
  contactedCommentIds: [],
  sharedHotPosts: [
   {feedId: 'ko_open', platform: 'xhs', xsecToken: 'fresh_tok_2', title: '韩语四十音纠音爆帖', language: 'ko', submittedBy: '运营A', maxTeamComments: 6, teamCommentCount: 2, updatedAt: '2026-11-23T02:59:00Z'},
   {feedId: 'ja_open', platform: 'xhs', xsecToken: 'ja_tok', title: '日语一对一避雷帖', language: 'ja', submittedBy: '运营A', maxTeamComments: 6, teamCommentCount: 1, updatedAt: '2026-11-23T02:58:00Z'},
   {feedId: 'ko_full', platform: 'xhs', xsecToken: 'full_tok', title: '韩语TOPIK吃满爆帖', language: 'ko', submittedBy: '运营C', maxTeamComments: 4, teamCommentCount: 4, updatedAt: '2026-11-23T02:57:00Z'}
  ]
 });

 // 分机 B 仅认领韩语热帖
 hp.configure({enabled: true, intervalMinutes: 30, maxPostsPerRun: 5, minBuyers: 1, languageFilter: 'ko'});
 const list = hp.state().hotPosts;
 assert.equal(list.length, 3);
 assert.equal(list.find(p => p.feedId === 'ko_open').shared, true);
 assert.equal(list.find(p => p.feedId === 'ko_open').submittedBy, '运营A');
 assert.equal(list.find(p => p.feedId === 'ko_full').teamFull, true);

 // 自动巡检：只应刷 ko_open（跳过 ja_open 语种不符，跳过 ko_full 全团队已吃满）
 await hp.poll();
 assert.deepEqual(polledFeeds, [{feedId: 'ko_open', xsecToken: 'fresh_tok_2'}]);

 // workflow 兜底：已吃满的 ko_full 不再自动派单
 store.put('account', {id: 'acc1', platformId: 'p1'});
 store.put('lead', {id: 'l_full', userId: 'u_full', feedId: 'ko_full', xsecToken: 'full_tok', commentId: 'c_full', sourceType: 'comment', content: '求推荐韩语网课老师', noteAuthorId: 'au', analysis: {value: '可跟进', intent: '高', demandType: '寻找机构'}});
 store.put('lead', {id: 'l_open', userId: 'u_open', feedId: 'ko_open', xsecToken: 'fresh_tok_2', commentId: 'c_open', sourceType: 'comment', content: '求推荐韩语一对一老师', noteAuthorId: 'au', analysis: {value: '可跟进', intent: '高', demandType: '寻找机构'}});
 let prepared = [];
 const wf = installWorkflow({
  ...store,
  now: () => '2026-11-23T03:00:00Z',
  isBlocked: () => false,
  draft: async () => ({content: '自然回复'}),
  prepare: async b => { const t = store.get(b.taskId); prepared.push(store.get(t.leadId).feedId); return store.put('execution', {id: 'ex-' + prepared.length, taskId: b.taskId, feedId: store.get(t.leadId).feedId, status: '待发送'}); }
 });
 wf.configure({enabled: true, accountId: 'acc1', dailyDraftLimit: 0, maxCommentsPerFeed: 2});
 await wf.tick();
 assert.deepEqual(prepared, ['ko_open'], '全团队已吃满的 ko_full 必须被 workflow 跳过');
});

test('hub.mjs /api/hot-posts/share 端到端共享与 Token 接力保鲜', async () => {
 const dir = mkdtempSync(path.join(tmpdir(), 'lead-hotshare-'));
 const hubPort = 18650 + Math.floor(Math.random() * 400);
 let child;
 try {
  child = spawn(process.execPath, [path.resolve('src/hub.mjs')], {
   cwd: dir,
   env: {...process.env, HUB_PORT: String(hubPort), HUB_HOST: '127.0.0.1', HUB_DATA_DIR: path.join(dir, 'hub-data')},
   stdio: 'ignore'
  });
  await waitForHealth(`http://127.0.0.1:${hubPort}/api/dashboard`);

  // 运营 A 提交小红书韩语热帖
  const r1 = await fetch(`http://127.0.0.1:${hubPort}/api/hot-posts/share`, {
   method: 'POST',
   headers: {'Content-Type': 'application/json'},
   body: JSON.stringify({deviceName: '运营A', post: {feedId: 'xhs_ko_1', platform: 'xhs', xsecToken: 'tok_v1', title: '韩语零基础报班避雷', maxTeamComments: 6}})
  });
  assert.equal(r1.status, 200);
  const d1 = await r1.json();
  assert.equal(d1.ok, true);
  assert.equal(d1.teamRoster.sharedHotPosts.length, 1);
  assert.equal(d1.teamRoster.sharedHotPosts[0].language, 'ko');
  assert.equal(d1.teamRoster.sharedHotPosts[0].xsecToken, 'tok_v1');

  // 运营 B 接力提交更新的 xsecToken，保留首次提交人运营 A
  const r2 = await fetch(`http://127.0.0.1:${hubPort}/api/hot-posts/share`, {
   method: 'POST',
   headers: {'Content-Type': 'application/json'},
   body: JSON.stringify({deviceName: '运营B', post: {feedId: 'xhs_ko_1', platform: 'xhs', xsecToken: 'tok_v2'}})
  });
  const d2 = await r2.json();
  assert.equal(d2.teamRoster.sharedHotPosts[0].xsecToken, 'tok_v2');
  assert.equal(d2.teamRoster.sharedHotPosts[0].submittedBy, '运营A');
 } finally {
  child?.kill();
  await new Promise(r => setTimeout(r, 200));
  rmSync(dir, {recursive: true, force: true});
 }
});
