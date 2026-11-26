import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
 resolveSandboxSpec,
 resolveEffectiveRegion,
 resolveTimezoneForRegion,
 buildSandboxEdgeFlags,
 parseProxyUrl
} from '../src/account-sandbox.mjs';
import {buildPersonaGuide, assertCommentStyle, commentProfile} from '../src/comment-style.mjs';
import {installWorkflow} from '../src/workflow.mjs';

test('多账号物理沙箱：按槽位隔离目录、端口、分辨率，并自动匹配东京/首尔时区与 WebRTC 防泄露参数', () => {
 const root = mkdtempSync(path.join(tmpdir(), 'lead-sandbox-'));
 try {
  const defXhs = resolveSandboxSpec(root, 'xhs', {slot: 'default'});
  assert.ok(defXhs.profileDir.endsWith(path.join('data', 'xhs-profile')));
  assert.equal(defXhs.basePort, 19222);

  const slot1Xhs = resolveSandboxSpec(root, 'xhs', {
   slot: 'slot-1',
   language: 'ko',
   proxyUrl: 'socks5://user:pass@141.164.55.12:1080',
   region: 'auto'
  });
  const slot1Dy = resolveSandboxSpec(root, 'douyin', {
   slot: 'slot-1',
   language: 'ja',
   proxyUrl: 'http://user:pass@45.76.210.88:8080',
   region: 'auto'
  });
  const slot2Xhs = resolveSandboxSpec(root, 'xhs', {slot: 'slot-2'});

  assert.notEqual(slot1Xhs.profileDir, defXhs.profileDir);
  assert.notEqual(slot1Xhs.profileDir, slot2Xhs.profileDir);
  assert.equal(slot1Xhs.basePort, 19230);
  assert.equal(slot1Dy.basePort, 19231);
  assert.equal(slot2Xhs.basePort, 19232);
  assert.notEqual(slot1Xhs.windowSize, slot2Xhs.windowSize);

  // 自动识别日本/韩国区域与东京/首尔时区
  assert.equal(resolveEffectiveRegion(slot1Xhs.account), 'KR');
  assert.equal(resolveTimezoneForRegion(resolveEffectiveRegion(slot1Xhs.account)), 'Asia/Seoul');
  assert.equal(resolveEffectiveRegion(slot1Dy.account), 'JP');
  assert.equal(resolveTimezoneForRegion(resolveEffectiveRegion(slot1Dy.account)), 'Asia/Tokyo');

  // 代理启动参数必须包含 WebRTC 防真实 IP 泄露参数
  const flags = buildSandboxEdgeFlags({localProxyUrl: 'http://127.0.0.1:54321', windowSize: slot1Xhs.windowSize});
  assert.ok(flags.includes('--proxy-server=http://127.0.0.1:54321'));
  assert.ok(flags.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp'));

  const parsed = parseProxyUrl('socks5://kr_user:kr_pass@141.164.55.12:1080');
  assert.equal(parsed.protocol, 'socks5');
  assert.equal(parsed.username, 'kr_user');
  assert.equal(parsed.password, 'kr_pass');
  assert.equal(parsed.port, 1080);
 } finally {
  try { rmSync(root, {recursive: true, force: true}); } catch {}
 }
});

test('三档账号人设（在读学员 / 在日韩留学前辈 / 专业老师）提示词与风格防线', () => {
 const seniorGuide = buildPersonaGuide('overseas_senior', {personaBio: '在首尔读语学院'});
 assert.equal(seniorGuide.persona, 'overseas_senior');
 assert.match(seniorGuide.instruction, /东京|首尔/);

 const teacherGuide = buildPersonaGuide('teacher', {personaBio: '8年韩语TOPIK教研'});
 assert.equal(teacherGuide.persona, 'teacher');
 assert.match(teacherGuide.instruction, /严禁假装成学生/);

 // 老师人设如果假装学生说“我后来跟了个老师”，必须被拦截
 assert.throws(
  () => assertCommentStyle(
   '我后来跟了个老师把发音顺了一遍，效果还不错。',
   {automatic: true, persona: 'teacher', leadContent: '学完四十音不知道怎么学语法'}
  ),
  /专业老师/
 );

 // 老师人设给出硬核专业诊断，正常放行
 assert.doesNotThrow(() => assertCommentStyle(
  '学完四十音最容易卡在收音连音化和紧音变音上，光背单词不练句子拼读后面听力必掉队，前期每节课做15分钟跟读纠音比盲目刷题管用得多。',
  {automatic: true, persona: 'teacher', leadContent: '学完四十音不知道怎么学语法'}
 ));

 // 账号切换人设或专属亲历后，commentProfile 指纹自动变化
 const p1 = commentProfile({}, 'acc-1', {persona: 'student', personaBio: '在读学员'});
 const p2 = commentProfile({}, 'acc-1', {persona: 'overseas_senior', personaBio: '在首尔语学院'});
 assert.notEqual(p1.version, p2.version);
});

test('多账号智能语种路由与同语种多号轮询（Round-Robin）', async () => {
 const records = new Map();
 const all = k => [...records.values()].filter(x => x.k === k).map(x => structuredClone(x.b));
 const get = id => structuredClone(records.get(id)?.b);
 const put = (k, b) => { records.set(b.id, {k, b: structuredClone(b)}); return b; };
 let clock = Date.parse('2026-11-23T08:00:00.000Z');
 const now = () => new Date(clock += 1000).toISOString();

 // 注册 1 个日本 IP 日语账号 + 2 个韩国 IP 韩语账号
 put('account', {id: 'acc-ja-1', platform: 'xiaohongshu', platformId: 'xhs-ja-1', name: '东京学姐日语号', slot: 'slot-1', language: 'ja', persona: 'overseas_senior'});
 put('account', {id: 'acc-ko-1', platform: 'xiaohongshu', platformId: 'xhs-ko-1', name: '首尔学姐韩语1号', slot: 'slot-2', language: 'ko', persona: 'overseas_senior'});
 put('account', {id: 'acc-ko-2', platform: 'xiaohongshu', platformId: 'xhs-ko-2', name: '首尔学姐韩语2号', slot: 'slot-3', language: 'ko', persona: 'student'});
 put('config', {id: 'workflow-config', enabled: true, accountId: 'acc-ja-1', maxCommentsPerFeed: 1});

 // 1 条日语线索 + 2 条不同帖子的韩语线索
 put('lead', {id: 'l-ja', userId: 'u-ja', sourceType: 'comment', commentId: 'c1', feedId: 'f-ja', xsecToken: 't', noteAuthorId: 'a', content: '零基础想报日语网课考N2求推荐', context: '日语报班', analysis: {value: '可跟进', intent: '高', identity: '潜在学员', demandType: '寻找机构', evidence: '想报日语网课'}});
 put('lead', {id: 'l-ko-1', userId: 'u-ko-1', sourceType: 'comment', commentId: 'c2', feedId: 'f-ko-1', xsecToken: 't', noteAuthorId: 'a', content: '零基础想报韩语网课考TOPIK求推荐', context: '韩语报班', analysis: {value: '可跟进', intent: '高', identity: '潜在学员', demandType: '寻找机构', evidence: '想报韩语网课'}});
 put('lead', {id: 'l-ko-2', userId: 'u-ko-2', sourceType: 'comment', commentId: 'c3', feedId: 'f-ko-2', xsecToken: 't', noteAuthorId: 'a', content: '赴韩留学想找个韩语老师一对一求推荐', context: '韩国留学韩语', analysis: {value: '可跟进', intent: '高', identity: '潜在学员', demandType: '寻找机构', evidence: '找个韩语老师'}});

 const wf = installWorkflow({
  all, get, put, now,
  isBlocked: () => false,
  draft: async () => ({content: '挑了一圈最后选了个小班直播老师，每节课都有开口纠音，进度挺稳。'}),
  prepare: async b => {
   const task = get(b.taskId);
   return put('execution', {id: 'ex-' + b.taskId, taskId: task.id, leadId: task.leadId, accountId: task.accountId, feedId: get(task.leadId).feedId, autoPublish: true, status: '待发送', createdAt: now()});
  },
  publish: async id => put('execution', {...get(id), status: '已核验成功', finishedAt: now()})
 });

 await wf.tick();

 const tasks = all('task');
 const tJa = tasks.find(t => t.leadId === 'l-ja');
 const tKo1 = tasks.find(t => t.leadId === 'l-ko-1');
 const tKo2 = tasks.find(t => t.leadId === 'l-ko-2');

 assert.equal(tJa?.accountId, 'acc-ja-1', '日语线索应自动路由至日语专属账号');
 assert.deepEqual([tKo1?.accountId, tKo2?.accountId].sort(), ['acc-ko-1', 'acc-ko-2'], '两条韩语线索应在两个韩语账号间自动轮询分摊');
});
