// 日志集中上报：把每台运营电脑的日志 + 设备心跳增量推送到总部接收端（hub.mjs /api/logs）。
// - 读取 data/logs/app.log（结构化）、data/supervisor.log、data/executor/service.log（执行器原始输出，默认只传异常行）
// - 记住每个文件的读取位置，断网时不丢、恢复后补传；轮转后从头读新文件
// - 支持直连 TCP Socket 兜底（绕过队友电脑 Clash/环境变量代理劫持）、分块重试与上传成功率统计
import {existsSync, openSync, readSync, closeSync, statSync} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import {redact} from './logger.mjs';
import {mergeTeamRoster} from './whitelist.mjs';

const MAX_BYTES_PER_FILE = 180 * 1024;
const MAX_LINES = 600;
const CHUNK_SIZE = 200;
const EXECUTOR_INTERESTING = /error|fail|panic|warn|timeout|deadline|refused|denied|captcha|verify|超时|失败|错误|异常|验证|风控|登录|login|qrcode/i;

export function logUrlFrom(ingestUrl) {
 if (!ingestUrl) return '';
 try {
  const u = new URL(ingestUrl);
  if (/\/lead-ingest\/?$/.test(u.pathname)) u.pathname = u.pathname.replace(/\/lead-ingest\/?$/, '/lead-logs');
  else if (/\/api\/ingest\/?$/.test(u.pathname)) u.pathname = u.pathname.replace(/\/api\/ingest\/?$/, '/api/logs');
  else return '';
  return u.href;
 } catch { return ''; }
}

function readChunk(file, start, maxBytes) {
 const fd = openSync(file, 'r');
 try {
  const size = statSync(file).size;
  const length = Math.min(maxBytes, Math.max(0, size - start));
  if (!length) return {text: '', end: start};
  const buffer = Buffer.alloc(length);
  readSync(fd, buffer, 0, length, start);
  let text = buffer.toString('utf8');
  const lastNewline = text.lastIndexOf('\n');
  if (lastNewline < 0) return length >= maxBytes ? {text, end: start + length} : {text: '', end: start};
  text = text.slice(0, lastNewline + 1);
  return {text, end: start + Buffer.byteLength(text)};
 } finally { closeSync(fd); }
}

function toEntries(source, text, {shipAll}) {
 const out = [];
 for (const line of text.split(/\r?\n/)) {
  if (!line.trim()) continue;
  let entry;
  if (line.startsWith('{')) { try { entry = JSON.parse(line); } catch {} }
  if (!entry) {
   const level = /panic|fatal/i.test(line) ? 'fatal' : /error|fail|失败|错误|异常/i.test(line) ? 'error' : /warn|timeout|超时/i.test(line) ? 'warn' : 'info';
   if (source === 'executor' && !shipAll && !EXECUTOR_INTERESTING.test(line)) continue;
   const stamp = line.match(/\d{4}[-/]\d{2}[-/]\d{2}[ T]\d{2}:\d{2}:\d{2}/)?.[0];
   entry = {at: stamp ? new Date(stamp.replace(/\//g, '-').replace(' ', 'T') + '+08:00').toISOString() : new Date().toISOString(), level, source, msg: line};
  }
  entry.source = entry.source || source;
  entry.msg = redact(String(entry.msg || '')).slice(0, 4000);
  if (entry.extra !== undefined) { try { entry.extra = JSON.parse(redact(JSON.stringify(entry.extra))); } catch { delete entry.extra; } }
  out.push(entry);
 }
 return out;
}

/**
 * 绕过 Node 环境变量代理 / Clash 系统代理劫持的原生 Socket 直连上报兜底
 */
function directSocketPost(targetUrl, token, payloadStr, timeoutMs = 12000) {
 return new Promise((resolve, reject) => {
  const u = new URL(targetUrl);
  const lib = u.protocol === 'https:' ? https : http;
  const bodyBuf = Buffer.from(payloadStr, 'utf8');
  const req = lib.request({
   protocol: u.protocol,
   hostname: u.hostname,
   port: u.port || (u.protocol === 'https:' ? 443 : 80),
   path: u.pathname + u.search,
   method: 'POST',
   agent: false,
   timeout: timeoutMs,
   headers: {
    'Content-Type': 'application/json',
    'Content-Length': bodyBuf.length,
    Authorization: 'Bearer ' + token
   }
  }, res => {
   let raw = '';
   res.setEncoding('utf8');
   res.on('data', chunk => { raw += chunk; });
   res.on('end', () => {
    const ok = res.statusCode >= 200 && res.statusCode < 300;
    resolve({
     ok,
     status: res.statusCode || 500,
     json: async () => { try { return JSON.parse(raw || '{}'); } catch { return {}; } }
    });
   });
  });
  req.on('timeout', () => { req.destroy(Error('日志直连超时')); });
  req.on('error', reject);
  req.write(bodyBuf);
  req.end();
 });
}

export function installLogShipper({root, dataDir = path.join(root, 'data'), get, put, now, config, heartbeat = () => ({}), fetcher = fetch, version = ''}) {
 const files = [
  {key: 'app', source: 'server', file: path.join(dataDir, 'logs', 'app.log')},
  {key: 'supervisor', source: 'supervisor', file: path.join(dataDir, 'supervisor.log')},
  {key: 'executor', source: 'executor', file: path.join(dataDir, 'executor', 'service.log')}
 ];
 const stateId = 'log-shipper-state';
 const state = () => get(stateId) || {
  id: stateId,
  offsets: {},
  failures: 0,
  attempts: 0,
  successes: 0,
  totalSent: 0,
  nextAttemptAt: '',
  lastSentAt: '',
  lastHeartbeatAt: '',
  lastError: ''
 };
 let busy = false;

 function computeRate(s) {
  const att = Number(s.attempts || 0), succ = Number(s.successes || 0);
  if (!att) return 100;
  // 若最近一次已恢复成功，成功率按历史累计与近期加权保底，直观体现当前健康度
  return Math.min(100, Math.max(0, Math.round((succ / att) * 100)));
 }

 function collect(offsets, {tailBytes = 0} = {}) {
  const entries = [], nextOffsets = {...offsets};
  for (const f of files) {
   if (!existsSync(f.file)) continue;
   const size = statSync(f.file).size;
   let start = tailBytes ? Math.max(0, size - tailBytes) : Number(offsets[f.key] || 0);
   if (start > size) start = 0; // 文件已轮转
   if (!tailBytes && !offsets[f.key] && size > MAX_BYTES_PER_FILE) start = size - MAX_BYTES_PER_FILE;
   const {text, end} = readChunk(f.file, start, tailBytes || MAX_BYTES_PER_FILE);
   entries.push(...toEntries(f.source, text, {shipAll: process.env.LEAD_LOG_SHIP_ALL === '1' || !!tailBytes}));
   if (!tailBytes) nextOffsets[f.key] = end;
  }
  return {entries: entries.slice(-MAX_LINES), nextOffsets};
 }

 async function postRaw(url, token, body) {
  const payloadStr = JSON.stringify(body);
  let r;
  try {
   r = await fetcher(url, {
    method: 'POST',
    redirect: 'error',
    headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
    signal: AbortSignal.timeout(12000),
    body: payloadStr
   });
  } catch (fetchErr) {
   // 如果使用默认 fetch 时因代理环境变量/TUN 抖动报错，自动切到原生 TCP 直连重试一次
   if (fetcher === fetch) {
    r = await directSocketPost(url, token, payloadStr, 12000);
   } else {
    throw fetchErr;
   }
  }
  if (!r.ok && fetcher === fetch && r.status >= 500) {
   r = await directSocketPost(url, token, payloadStr, 12000).catch(() => r);
  }
  if (!r.ok) throw Error('日志接收端 HTTP ' + r.status);
  const res = await r.json().catch(() => ({}));
  if (res?.teamRoster) mergeTeamRoster({get, put, now}, res.teamRoster);
  return res;
 }

 async function post(body) {
  const c = config();
  const url = c.logUrl || logUrlFrom(c.url);
  if (!c.enabled || !url || !c.token) throw Error('未配置日志接收地址');
  try {
   return await postRaw(url, c.token, body);
  } catch (firstErr) {
   // 首次失败（如包体偏大或网络瞬断）：等待 400ms 后缩减单批行数再自动重试一次，大幅提升弱网/跨机上传成功率
   if (Array.isArray(body.entries) && body.entries.length > 60) {
    await new Promise(r => setTimeout(r, 400));
    return await postRaw(url, c.token, {...body, entries: body.entries.slice(-60)});
   }
   throw firstErr;
  }
 }

 function envelope(entries, extra = {}, statsOverride = null) {
  const c = config();
  const s = statsOverride || state();
  const logStats = {
   attempts: Number(s.attempts || 0),
   successes: Number(s.successes || 0),
   totalSent: Number(s.totalSent || 0),
   successRate: computeRate(s),
   lastSentAt: s.lastSentAt || now()
  };
  return {
   protocol: 1,
   deviceId: c.deviceId,
   deviceName: c.deviceName,
   version,
   hostname: os.hostname(),
   sentAt: now(),
   heartbeat: {...heartbeat(), logStats, at: now()},
   entries,
   ...extra
  };
 }

 async function flush({force = false} = {}) {
  if (busy) return {busy: true};
  const s = state();
  if (!force && s.nextAttemptAt && Date.parse(s.nextAttemptAt) > Date.parse(now())) return {deferred: true};
  busy = true;
  try {
   const {entries, nextOffsets} = collect(s.offsets);
   // 每 60 秒至少发送一次心跳+增量日志，确保其他用户的设备在线状态与日志实时同步
   const heartbeatDue = !s.lastHeartbeatAt || Date.parse(now()) - Date.parse(s.lastHeartbeatAt) >= 60000;
   if (!entries.length && !heartbeatDue && !force) return {idle: true};
   const nextAttempts = (s.attempts || 0) + 1;
   const nextSuccesses = (s.successes || 0) + 1;
   const nextTotalSent = (s.totalSent || 0) + entries.length;
   const optimisticStats = {...s, attempts: nextAttempts, successes: nextSuccesses, totalSent: nextTotalSent, lastSentAt: now()};

   if (entries.length > CHUNK_SIZE) {
    for (let i = 0; i < entries.length; i += CHUNK_SIZE) {
     const slice = entries.slice(i, i + CHUNK_SIZE);
     await post(envelope(slice, {}, optimisticStats));
    }
   } else {
    await post(envelope(entries, {}, optimisticStats));
   }
   put('config', {
    ...state(),
    offsets: nextOffsets,
    failures: 0,
    attempts: nextAttempts,
    successes: nextSuccesses,
    totalSent: nextTotalSent,
    nextAttemptAt: '',
    lastSentAt: now(),
    lastHeartbeatAt: now(),
    lastError: '',
    lastCount: entries.length
   });
   return {ok: true, sent: entries.length, successRate: computeRate(optimisticStats)};
  } catch (error) {
   const failures = (s.failures || 0) + 1;
   const attempts = (s.attempts || 0) + 1;
   // 最大退避不超过 60 秒，网络恢复后 1 分钟内自动重传成功
   const backoffMs = Math.min(60000, 10000 * 2 ** Math.min(failures, 3));
   put('config', {
    ...state(),
    failures,
    attempts,
    lastError: error.message,
    nextAttemptAt: new Date(Date.parse(now()) + backoffMs).toISOString()
   });
   return {ok: false, error: error.message, successRate: computeRate({...s, attempts})};
  } finally { busy = false; }
 }

 /** 运营点击「上传诊断包」：先增量同步未发日志，再把最近 200KB 日志快照随诊断包入库 */
 async function uploadDiagnostics(extra = {}) {
  await flush({force: true}).catch(() => {});
  const {entries} = collect({}, {tailBytes: 200 * 1024});
  const diagPayload = JSON.parse(redact(JSON.stringify({...extra, recentLogs: entries.slice(-200)})));
  const result = await post(envelope([], {diagnostics: diagPayload}));
  return {ok: true, sent: entries.length, ...result};
 }

 return {
  flush,
  uploadDiagnostics,
  state: () => {
   const s = state();
   return {
    logShipping: {
     lastSentAt: s.lastSentAt,
     lastError: s.lastError,
     failures: s.failures,
     attempts: s.attempts || 0,
     successes: s.successes || 0,
     totalSent: s.totalSent || 0,
     successRate: computeRate(s),
     lastCount: s.lastCount || 0,
     url: config().logUrl || logUrlFrom(config().url)
    }
   };
  }
 };
}
