import test from 'node:test';
import assert from 'node:assert/strict';
import {installCollector} from '../src/collector.mjs';

test('双平台并发采集 + 同平台自动排队与自动衔接执行', async () => {
 const rows = new Map();
 const get = id => structuredClone(rows.get(id)?.body);
 const all = kind => [...rows.values()].filter(x => x.kind === kind).map(x => structuredClone(x.body));
 const put = (kind, body) => { rows.set(body.id, {kind, body: structuredClone(body)}); return body; };

 let releaseXhs1;
 const xhs1Gate = new Promise(r => { releaseXhs1 = r; });
 const started = [];

 const collector = installCollector({
  all, get, put,
  now: () => new Date().toISOString(),
  sleep: async () => {},
  executorSource: {
   searchFeeds: async ({keyword}) => {
    started.push('xhs:' + keyword);
    if (keyword === '日语网课') await xhs1Gate;
    return {notes: [], has_more: false};
   },
   feedDetail: async () => ({comments: [], has_more: false})
  },
  douyinSource: {
   searchVideos: async ({keyword}) => {
    started.push('dy:' + keyword);
    return {notes: [], has_more: false};
   },
   videoComments: async () => ({comments: [], has_more: false})
  }
 });

 // 1. 启动小红书任务 1
 const r1 = await collector.route('/api/collect', {provider: 'executor', keyword: '日语网课', pages: 1, maxNotes: 5, commentPages: 1, maxRequests: 20, maxAI: 10, autoAI: false});
 assert.equal(r1.queued, false);
 assert.equal(get(r1.id).status, '运行中');

 // 2. 小红书任务 1 运行期间，提交抖音任务 -> 应立即并发启动，不排队不报错！
 const rDy = await collector.route('/api/collect', {provider: 'douyin', keyword: '韩语网课', pages: 1, maxNotes: 5, commentPages: 1, maxRequests: 20, maxAI: 10, autoAI: false});
 assert.equal(rDy.queued, false, '抖音任务不应被小红书任务阻塞');

 // 3. 小红书任务 1 运行期间，提交小红书任务 2 -> 应自动入队（排队中），不报错！
 const r2 = await collector.route('/api/collect', {provider: 'executor', keyword: '韩语一对一', pages: 1, maxNotes: 5, commentPages: 1, maxRequests: 20, maxAI: 10, autoAI: false});
 assert.equal(r2.queued, true, '同平台第 2 个任务应自动进入排队');
 assert.equal(get(r2.id).status, '排队中');

 // 等待抖音任务并发完成
 await new Promise(r => setTimeout(r, 40));
 assert.equal(get(rDy.id).status, '已完成', '抖音任务应在小红书阻塞期间并发完成');
 assert.ok(started.includes('dy:韩语网课'));
 assert.equal(get(r2.id).status, '排队中', '小红书任务 1 未完前，任务 2 保持排队中');

 // 4. 放行小红书任务 1 -> 完成后应自动拉起并完成小红书任务 2
 releaseXhs1();
 await new Promise(r => setTimeout(r, 60));
 assert.equal(get(r1.id).status, '已完成');
 assert.equal(get(r2.id).status, '已完成', '小红书任务 1 完成后应自动衔接完成任务 2');
 assert.deepEqual(started, ['xhs:日语网课', 'dy:韩语网课', 'xhs:韩语一对一']);
});
