import test from 'node:test';
import assert from 'node:assert/strict';
import {installCampaigns} from './campaigns.mjs';
import {installHotPosts} from './hot-posts.mjs';
import {createUpdateBackoff} from './lan-updater.mjs';
import {isDouyinVerifyPage} from './douyin-executor.mjs';

process.env.NODE_ENV = 'test'; // 关闭热帖巡检随机错峰，便于断言间隔

const fixture = (clock = '2026-11-26T03:00:00Z') => {
 const rows = new Map();
 const d = {
  get: id => structuredClone(rows.get(id)?.b),
  all: k => [...rows.values()].filter(x => x.k === k).map(x => structuredClone(x.b)),
  put: (k, b) => { rows.set(b.id, {k, b: structuredClone(b)}); return b; },
  clock,
  now: () => d.clock
 };
 return d;
};

test('抖音/本机执行器免费来源：请求预算用尽仍可自动补采（与 collect-extend 一致，最多 6 页）', async () => {
 const d = fixture();
 let calls = 0;
 const c = installCampaigns({...d, collector: {route: async () => { calls++; }}});
 d.put('config', {id: 'workflow-config', enabled: true});
 d.put('collection', {id: 'dy', provider: 'douyin', status: '已完成', pages: 1, requests: 20, maxRequests: 20});
 d.put('campaign', {id: 'campaign:dy', collectionId: 'dy', autoTopUp: true, targetCount: 5});
 await c.tick();
 assert.equal(calls, 1, '抖音 requests>=maxRequests 不应阻止补采');
 d.put('collection', {...d.get('dy'), pages: 6});
 await c.tick();
 assert.equal(calls, 1, '抖音达到 6 页后停止补采');
 // 付费 TikHub 来源仍受预算与 3 页限制
 d.put('collection', {id: 'paid', status: '已完成', pages: 1, requests: 20, maxRequests: 20});
 d.put('campaign', {id: 'campaign:paid', collectionId: 'paid', autoTopUp: true, targetCount: 5});
 d.put('campaign', {...d.get('campaign:dy'), paused: true});
 await c.tick();
 assert.equal(calls, 1, '付费来源预算耗尽不补采');
});

test('热帖蹲守：连续无新增评论自动降频，刷出新评论恢复原间隔', async () => {
 const d = fixture();
 let comments = [];
 const hp = installHotPosts({...d, douyinSource: {videoComments: async () => ({note: {title: 't', user_info: {user_id: 'author'}}, comments})}});
 hp.configure({enabled: true, intervalMinutes: 30, maxPostsPerRun: 3, minBuyers: 1});
 hp.pin({url: 'https://www.douyin.com/video/7323204960601132329'});
 const gap = () => (Date.parse(d.get('hot-post:7323204960601132329').nextPollAt) - Date.parse(d.clock)) / 60000;
 await hp.poll({force: true});
 assert.equal(gap(), 60);
 await hp.poll({force: true});
 assert.equal(gap(), 120);
 await hp.poll({force: true});
 await hp.poll({force: true});
 assert.equal(gap(), 240, '降频封顶 ×8');
 comments = [{comment_id: 'c1', content: '求推荐日语一对一老师', user_info: {user_id: 'u1', nickname: 'n1'}}];
 await hp.poll({force: true});
 assert.equal(gap(), 30);
 assert.equal(d.get('hot-post:7323204960601132329').zeroStreak, 0);
});

test('热帖蹲守：抖音遇到验证码立即暂停本轮，不再继续跳页；手动立即巡检解除', async () => {
 const d = fixture();
 const visited = [];
 const logs = [];
 const hp = installHotPosts({
  ...d,
  log: (...a) => logs.push(a),
  douyinSource: {videoComments: async ({awemeId}) => {
   visited.push(awemeId);
   throw Object.assign(Error('抖音弹出图片/滑块验证码（验证码中间页）'), {verificationRequired: true});
  }}
 });
 hp.configure({enabled: true, intervalMinutes: 30, maxPostsPerRun: 5, minBuyers: 1});
 for (const id of ['1000000000000001', '1000000000000002', '1000000000000003']) hp.pin({url: 'https://www.douyin.com/video/' + id});
 await hp.poll();
 assert.equal(visited.length, 1, '首个视频遇到验证码后同轮不再访问其他抖音视频');
 assert.ok(logs.some(([lvl, , msg]) => lvl === 'warn' && /拉回桌面介入/.test(msg)));
 assert.ok(hp.state().hotPostsConfig.douyinPausedUntil);
 d.clock = '2026-11-26T03:40:00Z';
 await hp.poll();
 assert.equal(visited.length, 1, '暂停期内自动巡检跳过抖音');
 await hp.poll({force: true}).catch(() => {});
 assert.ok(visited.length > 1, '手动立即巡检视为人工已处理，解除暂停');
});

test('局域网 OTA 自动检查失败退避 25s→60s→180s，成功重置，相同报错 5 分钟只记 1 条', () => {
 let t = 0;
 const b = createUpdateBackoff({clock: () => t});
 assert.equal(b.shouldCheck(), true);
 assert.equal(b.failure('fetch failed'), true);
 t += 24000; assert.equal(b.shouldCheck(), false);
 t += 1000; assert.equal(b.shouldCheck(), true);
 assert.equal(b.failure('fetch failed'), false, '5 分钟内相同报错不重复记录');
 t += 59000; assert.equal(b.shouldCheck(), false);
 t += 1000; assert.equal(b.failure('timeout'), true, '不同报错照常记录');
 t += 179000; assert.equal(b.shouldCheck(), false);
 t += 1000; assert.equal(b.shouldCheck(), true);
 b.failure('timeout');
 t += 180000; assert.equal(b.shouldCheck(), true, '封顶 180s');
 b.success();
 assert.equal(b.shouldCheck(), true);
 assert.equal(b.failure('timeout'), true, '成功后重置去重');
});

test('识别抖音验证码中间页文本', () => {
 assert.equal(isDouyinVerifyPage('验证码中间页 请完成下列验证后继续'), true);
 assert.equal(isDouyinVerifyPage('抖音-记录美好生活 日语一对一'), false);
});
