import {test} from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {mkdtempDisposableSync, readFileSync, writeFileSync} from 'node:fs';
import net from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
import {runInNewContext} from 'node:vm';
import {resolveSandboxSpec} from '../src/account-sandbox.mjs';
import {installDouyinExecutor} from '../src/douyin-executor.mjs';
import {installXhsExecutor} from '../src/xhs-executor.mjs';

const dyPost = 'https://www.douyin.com/aweme/v1/web/comment/publish/';
const xhsPost = 'https://edith.xiaohongshu.com/api/sns/web/v1/comment/post';
const xhsSearch = 'https://edith.xiaohongshu.com/api/sns/web/v1/search/notes';
const content = '测试评论';

function edgeFixture(t, platform, handle, {account = {slot: 'slot-1'}, savedProxy = 'direct', launch} = {}) {
 const root = mkdtempDisposableSync(join(tmpdir(), 'lead-edge-test-'));
 t.after(() => root.remove());
 const spec = resolveSandboxSpec(root.path, platform, account);
 const active = new Set([spec.basePort]);
 writeFileSync(spec.portFile, JSON.stringify({port: spec.basePort, proxyKey: savedProxy}));
 const calls = [], requests = [];
 t.mock.method(childProcess, 'spawn', (_exe, args) => {
  assert.ok(launch, '测试意外尝试启动浏览器');
  launch(args);
  active.add(Number(args.find(flag => flag.startsWith('--remote-debugging-port=')).split('=')[1]));
  return {unref() {}};
 });
 syncBuiltinESMExports();
 t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
 const originalSocket = globalThis.WebSocket;
 t.after(() => { globalThis.WebSocket = originalSocket; });
 globalThis.WebSocket = class MockWebSocket extends EventTarget {
  readyState = 1;
  constructor(url) {
   super();
   this.port = Number(new URL(url).port);
   queueMicrotask(() => this.dispatchEvent(new Event('open')));
  }
  send(raw) {
   const {id, method, params} = JSON.parse(raw);
   const send = event => this.dispatchEvent(new MessageEvent('message', {data: JSON.stringify(event)}));
   const emit = (method, params) => send({method, params});
   calls.push({method, params, port: this.port});
   queueMicrotask(() => {
    if (method === 'Browser.close') active.delete(this.port);
    const result = handle?.(method, params, emit) ?? {};
    send({id, result});
   });
  }
  close() { this.dispatchEvent(new Event('close')); }
 };
 const fetcher = async value => {
  const url = new URL(value);
  const port = Number(url.port);
  requests.push({port, path: url.pathname});
  if (!active.has(port)) return {ok: false};
  return {
   ok: true,
   json: async () => url.pathname === '/json/list'
    ? [{type: 'page', url: 'about:blank', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/page`}]
    : {webSocketDebuggerUrl: `ws://127.0.0.1:${port}/browser`}
  };
 };
 const install = platform === 'douyin' ? installDouyinExecutor : installXhsExecutor;
 const executor = install({root: root.path, get: () => null, all: () => [account], now: () => new Date().toISOString(), fetcher});
 return {executor, account, spec, active, calls, requests};
}

async function advance(t, work, calls = []) {
 const initial = Date.now();
 let result;
 work.then(value => { result = {value}; }, error => { result = {error}; });
 while (!result && Date.now() - initial <= 35000) {
  await new Promise(resolve => setImmediate(resolve));
  if (!result) t.mock.timers.tick(100);
 }
 assert.ok(result, 'CDP 操作未在测试时限内结束：' + calls.slice(-6).map(call => call.method).join(', '));
 return {...result, elapsed: Date.now() - initial};
}

const request = (emit, id, url, method = 'POST', postData) =>
 emit('Network.requestWillBeSent', {requestId: id, request: {url, method, postData}});
const receipt = (emit, id, url, status = 200, headers = {}) => {
 emit('Network.responseReceived', {requestId: id, response: {url, status, headers}});
 emit('Network.loadingFinished', {requestId: id});
};

function douyinPage({withTarget, withButton, submit}) {
 const replies = [], xhr = {prototype: {open() {}, send() {}}};
 const nativeOpen = xhr.prototype.open, nativeSend = xhr.prototype.send;
 const selection = {removeAllRanges() {}, addRange() {}};
 const window = {getSelection: () => selection};
 const rect = () => ({width: 40, height: 25});
 const control = action => ({
  innerText: '回复', getBoundingClientRect: rect, getAttribute: () => null,
  scrollIntoView() {}, click: action, closest: () => item
 });
 const sendBtn = {...control(submit), innerText: '发送'};
 const form = {querySelectorAll: () => withButton ? [sendBtn] : []};
 const editor = {
  isContentEditable: true, innerText: '', getBoundingClientRect: rect, getAttribute: () => null,
  closest: selector => {
   if (selector.startsWith('[data-comment-id]')) return item;
   if (selector === '.comment-input-inner-container') return form;
   return null;
  },
  scrollIntoView() {}, focus() { document.activeElement = this; }, click() {}
 };
 let replyClicked = false;
 const targetControl = control(() => { replyClicked = true; replies.push('target'); editor.focus(); });
 const item = {
  getAttribute: name => name === 'data-comment-id' ? 'target' : null,
  querySelectorAll: () => [targetControl],
  contains: el => el === editor
 };
 const other = {getAttribute: () => 'target-other', querySelectorAll: () => [control(() => replies.push('wrong'))]};
 const document = {
  activeElement: null, scrollingElement: {scrollTop: 0},
  querySelector() { return null; },
  getElementById() { return null; },
  createRange: () => ({selectNodeContents() {}}),
  querySelectorAll: selector => {
   if (selector === '[data-comment-id], [data-cid]') return withTarget ? [other, item] : [other];
   if (selector.includes('DraftEditor-content') && replyClicked) return [editor];
   return [];
  }
 };
 return {
  editor, replies,
  evaluate: expression => ({result: {value: runInNewContext(expression, {document, window, location: {pathname: '/video/123'}, XMLHttpRequest: xhr})}}),
  assertUnmodified() {
   assert.equal(xhr.prototype.open, nativeOpen);
   assert.equal(xhr.prototype.send, nativeSend);
   assert.equal(Object.hasOwn(window, '__dyTargetReplyId'), false);
   assert.equal(Object.hasOwn(window, '__dyTargetAwemeId'), false);
  }
 };
}

for (const scenario of ['slow response', 'missing request', 'missing response', 'missing target', 'enter only', 'verification required']) {
 test(`P0-01 / P0-06 抖音 DOM 与单次提交 ${scenario}`, async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date']});
  let sends = 0, emit;
  const submit = () => {
   sends++;
   if (scenario === 'missing request') return;
   request(emit, 'dy-comment', dyPost);
   if (scenario === 'missing response') return;
   setTimeout(() => receipt(emit, 'dy-comment', dyPost, 200, scenario === 'verification required'
    ? {'X-Tt-Verify-Passport-Decision': 'verify'} : {}), 3100);
  };
  const page = douyinPage({withTarget: scenario !== 'missing target', withButton: scenario !== 'enter only', submit});
  const f = edgeFixture(t, 'douyin', (method, params, notify) => {
   emit = notify;
   if (method === 'Page.navigate') return {loaderId: 'new-document'};
   if (method === 'Runtime.evaluate') return page.evaluate(params.expression);
   if (method === 'Input.insertText') page.editor.innerText = params.text;
   if (method === 'Input.dispatchKeyEvent' && params.key === 'Enter' && params.type === 'keyDown') submit();
   if (method === 'Network.getResponseBody') return {body: JSON.stringify({status_code: 0, comment: {cid: 'dy-cid'}})};
  });
  const {value, error} = await advance(t, f.executor.replyComment({awemeId: '123', replyId: 'target', content, account: f.account}), f.calls);
  const enterDown = f.calls.filter(c => c.params.key === 'Enter' && c.params.type === 'keyDown');
  assert.equal(enterDown.length, ['enter only', 'missing request'].includes(scenario) ? 1 : 0);
  assert.equal(sends, scenario === 'missing target' ? 0 : scenario === 'missing request' ? 2 : 1);
  assert.deepEqual(page.replies, scenario === 'missing target' ? [] : ['target']);
  page.assertUnmodified();
  if (scenario === 'missing response') assert.equal(error?.uncertain, true);
  else if (['missing target', 'missing request'].includes(scenario)) assert.equal(error?.definitelyUnsent, true);
  else if (scenario === 'verification required') {
   assert.equal(error?.verificationRequired, true);
   assert.ok(f.calls.some(c => c.method === 'Page.bringToFront'));
  } else assert.equal(value?.cid, 'dy-cid');
 });
}

for (const scenario of ['post succeeds', 'loadingFailed', 'options only', 'post headers only', 'empty post body']) {
 test(`P0-03 小红书仅凭真实 POST 的完整回执确认 ${scenario}`, async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date']});
  let submitAt, submissions = 0;
  const f = edgeFixture(t, 'xhs', (method, params, emit) => {
   if (method === 'Runtime.evaluate') {
    if (params.expression.includes('hasNote')) return {result: {value: {hasNote: true}}};
    if (params.expression.includes('Math.round(r.left')) return {result: {value: {x: 50, y: 30}}};
    return {result: {value: true}};
   }
   if (method === 'Network.getResponseBody') return {body: scenario === 'empty post body' ? '{}' : '{"success":true,"data":{"comment":{"id":"xhs-cid"}}}'};
   if (method !== 'Input.dispatchMouseEvent' || params.type !== 'mouseReleased') return;
   submissions++;
   submitAt = Date.now();
   request(emit, 'preflight', xhsPost, 'OPTIONS');
   receipt(emit, 'preflight', xhsPost, 204);
   if (scenario === 'options only') return;
   setTimeout(() => {
    request(emit, 'real-post', xhsPost);
    if (scenario === 'loadingFailed') {
     emit('Network.loadingFailed', {requestId: 'real-post', errorText: 'net::ERR_INTERNET_DISCONNECTED'});
    } else if (scenario === 'post headers only') {
     emit('Network.responseReceived', {requestId: 'real-post', response: {url: xhsPost, status: 200}});
    } else {
     receipt(emit, 'real-post', xhsPost);
    }
   }, 300);
  });
  const {value, error} = await advance(t, f.executor.replyComment({feedId: 'note', content}));
  assert.equal(submissions, 1);
  assert.equal(f.calls.some(c => c.params.requestId === 'preflight'), false);
  if (scenario === 'post succeeds') assert.equal(value?.cid, 'xhs-cid');
  else if (scenario === 'options only') assert.equal(error?.definitelyUnsent, true);
  else assert.equal(error?.uncertain, true);
  if (scenario === 'loadingFailed') {
   assert.match(error.message, /ERR_INTERNET_DISCONNECTED/);
   assert.ok(Date.now() - submitAt < 1000);
  }
 });
}

test('P0-05 小红书 Edge 按官方搜索请求页码过滤首页，并遵守笔记上限', async t => {
 t.mock.timers.enable({apis: ['setTimeout', 'Date']});
 let page = 0;
 const f = edgeFixture(t, 'xhs', (method, params, emit) => {
  if (method === 'Page.navigate' || (method === 'Runtime.evaluate' && params.expression.startsWith('window.scrollTo'))) {
   page++;
   request(emit, String(page), xhsSearch, 'POST', JSON.stringify({page}));
   receipt(emit, String(page), xhsSearch);
  }
  if (method === 'Network.getResponseBody') {
   const id = params.requestId;
   return {body: JSON.stringify({data: {items: [{id: `note-${id}-a`}, {id: `note-${id}-b`}], has_more: id !== '2'}})};
  }
 });
 const {value, error} = await advance(t, f.executor.searchFeeds({keyword: '日语', page: 2, maxNotes: 1}));
 assert.ifError(error);
 assert.equal(page, 2);
 assert.deepEqual(value.items.map(note => note.id), ['note-2-a']);
 assert.equal(value.has_more, true);
});

test('P0-07 抖音发前读评正常处理空列表与异常空响应不阻断自动化', async t => {
 let commentPayload = '{}';
 const f = edgeFixture(t, 'douyin', (method, params) => {
  if (method === 'Runtime.evaluate') {
   return {result: {value: params.expression === 'location.hostname' ? 'www.douyin.com' : {status: 200, text: commentPayload, verify: false}}};
  }
 });
 const read = () => f.executor.readThread({awemeId: 'video', commentId: 'target', preflight: true, account: f.account});
 assert.deepEqual(await read(), []);
 commentPayload = '{"status_code":0,"comments":null,"has_more":0}';
 assert.deepEqual(await read(), []);
});

test('P0-07 小红书发前读评按根评论翻页，子评论拉取异常时降级返回已读主评论', async t => {
 t.mock.timers.enable({apis: ['setTimeout', 'Date']});
 const noteComments = 'https://edith.xiaohongshu.com/api/sns/web/v2/comment/page?note_id=note';
 const cursors = [];
 let fail = false;
 const f = edgeFixture(t, 'xhs', (method, params, emit) => {
  if (method === 'Page.navigate') receipt(emit, 'note-comments', noteComments);
  if (method === 'Network.getResponseBody') return {body: JSON.stringify({data: {comments: [
   {id: 'root', content, sub_comments: [{id: 'target', content}]}
  ]}})};
  if (method !== 'Runtime.evaluate' || !params.expression.includes('/comment/sub/page')) return;
  const url = new URL(JSON.parse(params.expression.match(/fetch\((".*?")/)[1]));
  assert.equal(url.searchParams.get('root_comment_id'), 'root');
  const cursor = url.searchParams.get('cursor');
  cursors.push(cursor);
  const result = fail ? {} : {data: {
   has_more: !cursor, cursor: 'next',
   comments: cursor ? [{id: 'team', content, target_comment: {id: 'target'}}] : []
  }};
  return {result: {value: JSON.stringify(result)}};
 });
 const read = () => f.executor.readThread({feedId: 'note', commentId: 'target', preflight: true, account: f.account});
 const success = await advance(t, read());
 assert.ifError(success.error);
 assert.deepEqual(cursors, ['', 'next']);
 assert.deepEqual(success.value.map(row => row.id), ['root', 'target', 'team']);
 fail = true;
 const degraded = await advance(t, read());
 assert.ifError(degraded.error);
 assert.deepEqual(degraded.value.map(row => row.id), ['root', 'target']);
});

for (const platform of ['xhs', 'douyin']) {
 test(`OD-03 ${platform} 复用活跃代理沙箱时不阻塞公网 ip-api 探活，新启动遇到死代理仍触发防泄露保护`, async t => {
  const proxyUrl = 'http://127.0.0.1:1';
  const f = edgeFixture(t, platform, null, {account: {slot: 'slot-1', proxyUrl}, savedProxy: proxyUrl});
  // 已存活浏览器直接复用，不因外部探测阻塞
  await f.executor.setWindowVisibility({account: f.account});
  assert.ok(f.calls.length > 0);
  // 浏览器不可达需新启动时，轻量 TCP 探活检测到不可达代理端口并触发防泄露保护
  f.active.clear();
  await assert.rejects(f.executor.setWindowVisibility({account: f.account}), /专属家宽代理不可达/);
 });

 test(`P0-08 ${platform} 取消代理后关闭旧沙箱并以 direct 保存新进程`, async t => {
  const launches = [];
  const f = edgeFixture(t, platform, null, {
   account: {slot: 'default'},
   savedProxy: 'http://127.0.0.1:18000',
   launch(args) {
    assert.equal(f.calls.at(-1)?.method, 'Browser.close');
    assert.equal(f.active.size, 0);
    launches.push(args);
   }
  });
  const env = platform === 'douyin' ? 'LEAD_DOUYIN_BROWSER_PATH' : 'LEAD_XHS_BROWSER_PATH';
  const debugPortEnv = platform === 'douyin' ? 'LEAD_DOUYIN_DEBUG_PORT' : 'LEAD_XHS_DEBUG_PORT';
  const prior = process.env[env];
  const priorPort = process.env[debugPortEnv];
  const proxyFlag = process.env.LEAD_DOUYIN_USE_SYSTEM_PROXY;
  process.env[env] = process.execPath;
  process.env[debugPortEnv] = String(f.spec.basePort);
  process.env.LEAD_DOUYIN_USE_SYSTEM_PROXY = '1';
  t.after(() => {
   if (prior === undefined) delete process.env[env]; else process.env[env] = prior;
   if (priorPort === undefined) delete process.env[debugPortEnv]; else process.env[debugPortEnv] = priorPort;
   if (proxyFlag === undefined) delete process.env.LEAD_DOUYIN_USE_SYSTEM_PROXY; else process.env.LEAD_DOUYIN_USE_SYSTEM_PROXY = proxyFlag;
  });
  await f.executor.setWindowVisibility({account: f.account});
  await f.executor.setWindowVisibility({account: f.account});
  assert.equal(launches.length, 1);
  assert.equal(launches[0].some(arg => arg.startsWith('--proxy-server=')), false);
  assert.equal(JSON.parse(readFileSync(f.spec.portFile, 'utf8')).proxyKey, 'direct');
 });
}
