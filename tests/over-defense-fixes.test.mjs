import test from 'node:test';
import assert from 'node:assert/strict';
import {disqualifyReason, isLowValueComment} from '../src/contact-policy.mjs';
import {assertCommentStyle} from '../src/comment-style.mjs';
import {accountRouting} from '../src/account-routing.mjs';
import {assertSeedingContentSafe, installMatrixSeeding} from '../src/matrix-seeding.mjs';
import {sanitizeReport} from '../src/report-redaction.mjs';
import {validatedReportingUrl} from '../src/reporting-url.mjs';
import {validateLocalRequest} from '../src/http-guard.mjs';
import {proxyFingerprint, buildSandboxEdgeFlags} from '../src/account-sandbox.mjs';
import {installExecutor} from '../src/executor.mjs';
import {installWorkflow} from '../src/workflow.mjs';
import {installAutomation} from '../src/automation.mjs';
import {createHubBridge} from '../src/hub-bridge.mjs';
import {installNotifier} from '../src/notifier.mjs';
import {hasCourseIntent} from '../src/contact-policy.mjs';
import {mkdtempSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('OD-11: 保过/包过与跨句课包不误杀高意向考级客户，避雷帖蹲一个放行，明确代考仍拦截', () => {
 assert.equal(disqualifyReason('想报个日语N2保过班，有靠谱机构推荐吗？'), '');
 assert.equal(disqualifyReason('避雷那些吹牛保过的机构，求推踏实教日语N1的老师'), '');
 assert.equal(disqualifyReason('之前买了个大课包，过了半年全是录播想换老师'), '');
 assert.match(disqualifyReason('有没有日语N2代考枪手买答案'), /违规需求/);
 assert.equal(isLowValueComment('蹲一个', {context: '避雷韩语网课机构'}), false);
 assert.equal(isLowValueComment('蹲一个', {context: '今天吃什么'}), true);
});

test('OD-12 & OD-13: 人工编辑放行风格微调，跨句标点不误拼看主页，pastCost 与避坑报价豁免生效', () => {
 // OD-13 四个真实误杀用例全部放行
 for (const text of [
  '选课别光看，主页置顶的刷屏帖全是广告',
  '我报的班学费是3000元，分期公司贴息0利息',
  '之前问过好几家大机构，正式课报价8000块还没一对一纠音',
  '只要199块体验课的后面大多要逼单，别信'
 ]) {
  assert.doesNotThrow(() => assertCommentStyle(text, {automatic: true}), `不应误杀：${text}`);
 }
 // 真实引流和直接报价依然拦截
 assert.throws(() => assertCommentStyle('想了解的话看我主页找我', {automatic: true}), /主动推销或引导联系/);
 assert.throws(() => assertCommentStyle('正式课学费3000元，现在报名立减', {automatic: true}), /固定报价/);

 // OD-12: /api/executor/edit 仅检查合规红线，不套用 automatic: true 问句/字数/亲历拦截
 const rows = new Map();
 const get = id => structuredClone(rows.get(id)?.b);
 const all = k => [...rows.values()].filter(x => x.k === k).map(x => structuredClone(x.b));
 const put = (k, b) => { rows.set(b.id, {k, b: structuredClone(b)}); return b; };
 put('account', {id: 'a1', platform: 'xhs', platformId: 'p1', enabled: true});
 put('lead', {id: 'l1', userId: 'u1', feedId: 'f1', commentId: 'c1', sourceType: 'comment', noteAuthorId: 'auth', content: '求推日语老师', analysis: {value: '可跟进', intent: '高', identity: '潜在学员', demandType: '寻找机构'}});
 put('execution', {id: 'e1', taskId: 't1', leadId: 'l1', accountId: 'a1', feedId: 'f1', commentId: 'c1', kind: 'reply', autoPublish: true, commentVersion: 'old-version', content: '原草稿', status: '待发送'});
 const exec = installExecutor({all, get, put, now: () => '2026-11-27T08:00:00Z'});
 return exec.route('/api/executor/edit', {id: 'e1', content: '请问你现在学到哪一课啦？报名前问清退费条款最稳妥。'}).then(saved => {
  assert.equal(saved.manuallyEdited, true);
  assert.match(saved.content, /请问/);
 });
});

test('OD-14: 专号冷却自动降级健康通用号，全冷却时跳过不误报等待配置', async () => {
 const accounts = [
  {id: 'ja-1', platform: 'xiaohongshu', platformId: 'xhs-ja-1', language: 'ja', enabled: true},
  {id: 'all-1', platform: 'xiaohongshu', platformId: 'xhs-all-1', language: 'all', enabled: true}
 ];
 const executions = [
  {id: 'e1', accountId: 'ja-1', status: '发送前失败', error: '触发安全验证', finishedAt: '2026-11-27T08:00:00Z'}
 ];
 const r = accountRouting({accounts, executions, get: () => null, config: {maxCommentsPerFeed: 1}, at: '2026-11-27T08:05:00Z'});
 assert.equal(r.resolve({platform: 'xiaohongshu', userId: 'u1', feedId: 'f1', content: '想报日语N2网课'}), 'all-1');

 // 全部冷却时 workflow 不写「等待配置」
 const store = new Map();
 const get = id => structuredClone(store.get(id)?.b);
 const all = k => [...store.values()].filter(x => x.k === k).map(x => structuredClone(x.b));
 const put = (k, b) => { store.set(b.id, {k, b: structuredClone(b)}); return b; };
 put('config', {id: 'workflow-config', enabled: true, maxCommentsPerFeed: 1});
 put('account', {id: 'ja-1', platform: 'xiaohongshu', platformId: 'xhs-ja-1', language: 'ja', enabled: true});
 put('execution', {id: 'e1', accountId: 'ja-1', status: '发送前失败', error: '触发安全验证', finishedAt: '2026-11-27T08:00:00Z'});
 put('lead', {id: 'l1', platform: 'xiaohongshu', userId: 'u-cool', sourceType: 'comment', commentId: 'c1', feedId: 'f1', xsecToken: 'tk', noteAuthorId: 'auth', content: '想报日语N2网课求推荐', analysis: {value: '可跟进', intent: '高', identity: '潜在学员', demandType: '寻找机构', evidence: '想报日语N2网课'}});
 const wf = installWorkflow({all, get, put, now: () => '2026-11-27T08:05:00Z', isBlocked: () => false, draft: async () => ({content: 'ok'}), prepare: async () => ({}), publish: async () => ({})});
 await wf.tick();
 assert.equal(get('workflow:u-cool'), undefined);
});

test('OD-15: 矩阵种草第1步偶发失败不取消后续步骤且可重跑；加Vlog不误杀', async () => {
 assert.equal(assertSeedingContentSafe('每天加 Vlog 精听进步超快'), '每天加 Vlog 精听进步超快');
 assert.throws(() => assertSeedingContentSafe('想学可以加v聊'), /合规红线/);

 const store = new Map();
 const get = id => store.get(id)?.row || null;
 const all = k => [...store.values()].filter(x => x.k === k).map(x => x.row);
 const put = (k, row) => { store.set(row.id, {k, row}); return row; };
 put('account', {id: 'a1', platform: 'xiaohongshu', name: '号1', slot: 'slot-1', persona: 'student', enabled: true});
 put('account', {id: 'a2', platform: 'xiaohongshu', name: '号2', slot: 'slot-2', persona: 'overseas_senior', enabled: true});
 let attempt = 0;
 const engine = installMatrixSeeding({
  all, get, put, now: () => '2026-11-27T08:00:00Z',
  xhsExec: {
   async replyComment() {
    attempt++;
    if (attempt === 1) throw Object.assign(Error('网络抖动'), {definitelyUnsent: true});
    return {ok: true, cid: 'cid-' + attempt};
   }
  },
  douyinExec: null
 });
 const plan = engine.create({url: 'https://www.xiaohongshu.com/explore/67a1b2c3d4e5f60123456789?xsec_token=T1'});
 await assert.rejects(engine.executeStep(plan.id, 1), /网络抖动/);
 assert.equal(get(plan.id).steps[0].status, '失败');
 assert.equal(get(plan.id).steps[1].status, '待执行', '后续步骤不应被永久取消');
 await engine.executeStep(plan.id, 1);
 assert.equal(get(plan.id).steps[0].status, '已完成');
 await engine.executeStep(plan.id, 2);
 assert.equal(get(plan.id).steps[1].status, '已完成');
});

test('OD-04, OD-08, OD-09, OD-16: 代理指纹稳定、移除<-loopback>、逃生口、Basic任意用户名、脱敏不毁中文', () => {
 assert.equal(proxyFingerprint('http://u:p@1.2.3.4:8080'), proxyFingerprint('http://u:p@1.2.3.4:8080'));
 assert.equal(proxyFingerprint(''), 'direct');
 const flags = buildSandboxEdgeFlags({localProxyUrl: 'http://127.0.0.1:19330'});
 assert.equal(flags.includes('--proxy-bypass-list=<-loopback>'), false);

 // OD-09: allowInsecureHttp 逃生口 & Basic Auth 忽略用户名
 assert.equal(validatedReportingUrl('http://1.2.3.4:8780/api/ingest', {allowInsecureHttp: true}).protocol, 'http:');
 const req = {method: 'POST', headers: {host: '192.168.1.5:8770', 'content-type': 'application/json', authorization: 'Basic ' + Buffer.from('operator:secret123').toString('base64')}, socket: {remoteAddress: '192.168.1.9'}};
 assert.doesNotThrow(() => validateLocalRequest(req, {lan: true, token: 'secret123'}));

 // OD-16: 中文日志不被截断破坏，代理 URL 保留 host:port 仅脱敏账密，普通 ?key= 不误删但企微 Webhook key 仍脱敏
 const out = sanitizeReport({
  msg: '请求 http://127.0.0.1:8770，连接超时',
  proxyUrl: 'http://user:pass@1.2.3.4:8080',
  searchUrl: 'https://example.com/search?key=日语',
  wecom: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=secret-wecom-key'
 });
 assert.equal(out.msg, '请求 http://127.0.0.1:8770，连接超时');
 assert.equal(out.proxyUrl, 'http://1.2.3.4:8080/');
 assert.equal(out.searchUrl, 'https://example.com/search?key=日语');
 assert.equal(out.wecom, 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send');
});

test('收尾回归：环境变量逃生口、延迟复核配置保留、Hub独立建表签发、避雷蹲一个进自动流、支线失败不冻结与通知立即重推', async () => {
 // 1. LEAD_ALLOW_INSECURE_HTTP=1 不被显式 false 覆盖
 const prevEnv = process.env.LEAD_ALLOW_INSECURE_HTTP;
 process.env.LEAD_ALLOW_INSECURE_HTTP = '1';
 try {
  assert.equal(validatedReportingUrl('http://1.2.3.4:8780/api/ingest', {allowInsecureHttp: false}).protocol, 'http:');
 } finally {
  if (prevEnv === undefined) delete process.env.LEAD_ALLOW_INSECURE_HTTP;
  else process.env.LEAD_ALLOW_INSECURE_HTTP = prevEnv;
 }

 // 2. automation.configure() 支持关闭并在后续保存时保留 visibilityAuditEnabled
 const autoStore = new Map();
 const auto = installAutomation({
  all: k => [...autoStore.values()].filter(x => x.k === k).map(x => x.b),
  get: id => autoStore.get(id)?.b,
  put: (k, b) => { autoStore.set(b.id, {k, b}); return b; },
  now: () => '2026-11-27T08:00:00Z',
  executor: {}
 });
 auto.configure({enabled: true, intervalMinutes: 10, maxPerRun: 3, lookbackDays: 7, visibilityAuditEnabled: false});
 assert.equal(auto.state().automation.visibilityAuditEnabled, false);
 auto.configure({enabled: true, intervalMinutes: 15, maxPerRun: 3, lookbackDays: 7});
 assert.equal(auto.state().automation.visibilityAuditEnabled, false);

 // 3. hub-bridge 独立初始化 hub.db 时自动建 device_tokens 表并正常签发独立 client.json
 const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'lead-hb-issue-'));
 try {
  const hb = createHubBridge({root: tmpRoot, dataDir: path.join(tmpRoot, 'data'), get: () => null, put: () => {}, now: () => '2026-11-27T08:00:00Z'});
  const cfg = hb.issueClientConfig({deviceName: '测试分机'});
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.token.length, 64);
  assert.ok(cfg.hubPublicKey);
  hb.close();
 } finally {
  rmSync(tmpRoot, {recursive: true, force: true});
 }

 // 4. hasCourseIntent 对避雷帖下的「蹲一个」放行
 assert.equal(hasCourseIntent({
  content: '蹲一个',
  context: '避雷某日语网课机构',
  analysis: {value: '可跟进', intent: '高', identity: '潜在学员', demandType: '寻找机构', evidence: '蹲一个'}
 }), true);

 // 5. matrix-seeding 某支线失败进入「部分完成」后，tick() 仍继续调度其他不依赖该步骤的待执行步骤
 const msStore = new Map();
 const ms = installMatrixSeeding({
  all: k => [...msStore.values()].filter(x => x.k === k).map(x => x.b),
  get: id => msStore.get(id)?.b || null,
  put: (k, b) => { msStore.set(b.id, {k, b}); return b; },
  now: () => '2026-11-27T09:00:00Z',
  xhsExec: {async replyComment() { return {ok: true, cid: 'cid-ok'}; }},
  douyinExec: null
 });
 msStore.set('a1', {k: 'account', b: {id: 'a1', platform: 'xiaohongshu', name: '号1', enabled: true}});
 msStore.set('plan-1', {k: 'seeding-plan', b: {
  id: 'plan-1', platform: 'xiaohongshu', feedId: 'f1', xsecToken: 'tk', status: '部分完成', paused: false,
  createdAt: '2026-11-27T08:00:00Z',
  steps: [
   {index: 1, accountId: 'a1', role: 'r1', replyToStep: 0, content: '一楼', status: '失败', scheduledAt: '2026-11-27T08:00:00Z'},
   {index: 2, accountId: 'a1', role: 'r2', replyToStep: 0, content: '独立一楼', status: '待执行', scheduledAt: '2026-11-27T08:05:00Z'}
  ]
 }});
 const ticked = await ms.tick();
 assert.equal(ticked.ran, 1);
 assert.equal(msStore.get('plan-1').b.steps[1].status, '已完成');

 // 6. notifier 更换 Webhook 时同时重置「待重试」且立即允许推送（无需白等 30 秒）
 const nStore = new Map();
 let pushed = 0;
 const n = installNotifier({
  all: k => [...nStore.values()].filter(x => x.k === k).map(x => x.b),
  get: id => nStore.get(id)?.b || null,
  put: (k, b) => { nStore.set(b.id, {k, b}); return b; },
  now: () => '2026-11-27T08:00:05Z',
  fetcher: async () => { pushed++; return {ok: true, status: 200, json: async () => ({errcode: 0})}; },
  desktopAlert: () => {}
 });
 nStore.set('e1', {k: 'event', b: {id: 'e1', action: '收到回复', note: '多少钱', at: '2026-11-27T08:00:00Z'}});
 nStore.set('notification-retry:e1', {k: 'notification-retry', b: {id: 'notification-retry:e1', eventId: 'e1', status: '待重试', attempts: 3, at: '2026-11-27T08:00:00Z', nextAttemptAt: '2026-11-27T08:10:00Z'}});
 n.configure({enabled: true, webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=new-key', desktopNotify: false});
 const res = await n.tick();
 assert.equal(res.sent, 1);
 assert.equal(pushed, 1);
});
