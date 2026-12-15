import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
 parseYamlProxyNames,
 classifyRegion,
 buildMihomoConfig,
 classifyXhsProbeResult,
 classifyDouyinProbeResult,
 createProxyManager
} from '../src/proxy-manager.mjs';

test('订阅解析：自动过滤流量/到期假节点并准确按地区与家宽分类', () => {
 const sampleYaml = `
proxies:
  - { name: '剩余流量：102.49 GB', type: hysteria2, server: a.com }
  - { name: '套餐到期：2029-02-01', type: hysteria2, server: b.com }
  - { name: '🇹🇼台湾家宽1-GPT', type: trojan, server: tw1.com }
  - { name: '🇹🇼台湾家宽5', type: trojan, server: tw5.com }
  - { name: '🇯🇵日本超高速1', type: trojan, server: jp1.com }
  - { name: '🇭🇰香港HY1-1000M专线', type: hysteria2, server: hk1.com }
proxy-groups:
  - name: Proxy
`;
 const names = parseYamlProxyNames(sampleYaml);
 assert.deepEqual(names, ['🇹🇼台湾家宽1-GPT', '🇹🇼台湾家宽5', '🇯🇵日本超高速1', '🇭🇰香港HY1-1000M专线']);
 assert.equal(classifyRegion('🇹🇼台湾家宽1-GPT'), 'tw-home');
 assert.equal(classifyRegion('🇯🇵日本超高速1'), 'jp');
 assert.equal(classifyRegion('🇭🇰香港HY1-1000M专线'), 'hk');
});

test('Fail-Closed 防泄露配置：所有槽位兜底强制 REJECT，严禁回退 DIRECT 或 COMPATIBLE', () => {
 const cfgEmpty = buildMihomoConfig({subscriptions: ['https://example.com/sub'], xhsNodes: [], dyNodes: []});
 assert.match(cfgEmpty, /name: SLOT-XHS-1[\s\S]*?- "REJECT"/);
 assert.match(cfgEmpty, /name: SLOT-DY-1[\s\S]*?- "REJECT"/);
 assert.match(cfgEmpty, /MATCH,REJECT/);
 const nonComment = cfgEmpty.split(/\r?\n/).filter(l => !l.trim().startsWith('#')).join('\n');
 assert.doesNotMatch(nonComment, /\bDIRECT\b|\bCOMPATIBLE\b/);
 assert.match(cfgEmpty, /internal-probe-19449/);
});

test('双平台防拉黑判别：精准识别小红书证书劫持/461拉黑 与 抖音滑块拉黑', () => {
 assert.equal(classifyXhsProbeResult({curlError: 'curl: (60) schannel: SEC_E_UNTRUSTED_ROOT'}).reason, 'cert_hijack');
 assert.equal(classifyXhsProbeResult({httpStatus: 461}).reason, 'blocked');
 assert.equal(classifyXhsProbeResult({httpStatus: 302, location: 'https://www.xiaohongshu.com/website-login/captcha'}).reason, 'blocked');
 assert.equal(classifyXhsProbeResult({httpStatus: 302, location: 'https://www.rednote.com/explore'}).ok, true);

 assert.equal(classifyDouyinProbeResult({httpStatus: 200, body: '<title>验证码中间页</title>拖动滑块'}).reason, 'blocked');
 assert.equal(classifyDouyinProbeResult({httpStatus: 200, body: '<title>抖音-记录美好生活</title>'}).ok, true);
});

test('双平台独立池 + 运行期拉黑秒切 + 干净池归零触发硬熔断', async () => {
 const dir = mkdtempSync(path.join(tmpdir(), 'lead-pm-'));
 try {
  const store = new Map();
  const get = id => store.get(id);
  const put = (_kind, obj) => {store.set(obj.id, obj); return obj;};
  let nowMs = Date.parse('2026-11-29T04:00:00Z');

  // 预置 3 个台湾家宽节点：tw1 证书劫持小红书但抖音干净；tw5 双平台干净；tw6 双平台干净
  store.set('proxy-manager-config', {
   id: 'proxy-manager-config',
   subscriptions: ['https://example.com/sub'],
   allNodes: ['🇹🇼台湾家宽1-GPT', '🇹🇼台湾家宽5', '🇹🇼台湾家宽6'],
   slots: {xhs: {}, douyin: {}},
   probeResults: {},
   blacklist: {xhs: {}, douyin: {}}
  });

  const pm = createProxyManager({
   root: dir,
   get,
   put,
   now: () => new Date(nowMs).toISOString(),
   customReloadMihomo: async () => ({ok: true}),
   customProbeNode: async name => {
    if (name === '🇹🇼台湾家宽1-GPT') {
     return {
      node: name,
      at: new Date(nowMs).toISOString(),
      egress: {ip: '61.224.99.101', country: 'Taiwan', city: 'Changhua', isp: 'Chunghwa'},
      xhs: {ok: false, reason: 'cert_hijack', label: '证书劫持/TLS异常'},
      douyin: {ok: true, reason: 'ok', label: '干净可用'}
     };
    }
    return {
     node: name,
     at: new Date(nowMs).toISOString(),
     egress: {ip: name.includes('5') ? '61.224.101.126' : '61.224.114.108', country: 'Taiwan', city: 'Changhua', isp: 'Chunghwa'},
     xhs: {ok: true, reason: 'ok', label: '干净可用'},
     douyin: {ok: true, reason: 'ok', label: '干净可用'}
    };
   }
  });

  // 1. 选区台湾家宽并自动双平台体检：小红书应避开 tw1 选 tw5，抖音错开选 tw1 或 tw6
  const assigned = await pm.assignRegion({platform: 'all', regionId: 'tw-home', autoProbe: true});
  assert.equal(assigned.state.slots.xhs.activeNode, '🇹🇼台湾家宽5');
  assert.notEqual(assigned.state.slots.douyin.activeNode, '🇹🇼台湾家宽5');
  assert.equal(assigned.state.slots.xhs.cleanCount, 2);
  assert.equal(assigned.state.slots.douyin.cleanCount, 3);

  // 2. 小红书运行期遇到 461 自动拉黑 tw5 并秒切到 tw6
  const r1 = await pm.reportRuntimeFailure('xhs', 'HTTP 461');
  assert.equal(r1.ok, true);
  assert.equal(r1.activeNode, '🇹🇼台湾家宽6');
  assert.equal(r1.meltdown, false);

  // 3. tw6 也遇到 461 后，小红书干净池归零 -> 触发硬熔断防泄露真实 IP
  const r2 = await pm.reportRuntimeFailure('xhs', 'HTTP 461');
  assert.equal(r2.ok, false);
  assert.equal(r2.meltdown, true);
  assert.equal(r2.activeNode, '');
  assert.match(r2.meltdownReason, /REJECT/);

  // 4. 绑定独享家宽后，生成配置中永久保留独享节点与 REJECT 兜底，且不会因切抖音地区而丢失
  const dRes = await pm.setDedicatedProxy({platform: 'xhs', proxySpec: '160.21.115.121:443:user1:pass1', label: '日本东京家宽'});
  assert.equal(dRes.ok, true);
  const cfgWithDedicated = buildMihomoConfig({
   subscriptions: ['https://example.com/sub'],
   dedicated: {xhs: {name: 'JP-RESIDENTIAL-XHS', type: 'socks5', server: '160.21.115.121', port: 443, username: 'user1', password: 'pass1'}, douyin: null},
   dyNodes: ['🇹🇼台湾家宽5']
  });
  assert.match(cfgWithDedicated, /JP-RESIDENTIAL-XHS/);
  assert.match(cfgWithDedicated, /server:\s*160\.21\.115\.121/);
  assert.match(cfgWithDedicated, /name: SLOT-XHS-1[\s\S]*?- "JP-RESIDENTIAL-XHS"[\s\S]*?- "REJECT"/);
 } finally {
  rmSync(dir, {recursive: true, force: true});
 }
});
