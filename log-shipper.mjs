// 日志集中上报：把每台运营电脑的日志 + 设备心跳增量推送到总部接收端（hub.mjs /api/logs）。
// - 读取 data/logs/app.log（结构化）、data/supervisor.log、data/executor/service.log（执行器原始输出，默认只传异常行）
// - 记住每个文件的读取位置，断网时不丢、恢复后补传；轮转后从头读新文件
// - 所有内容在上传前再次脱敏
import {existsSync, openSync, readSync, closeSync, statSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {redact} from './logger.mjs';
import {mergeTeamRoster} from './whitelist.mjs';

const MAX_BYTES_PER_FILE = 256 * 1024;
const MAX_LINES = 1500;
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
  // 只消费完整的行，残行留到下一轮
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

export function installLogShipper({root, dataDir = path.join(root, 'data'), get, put, now, config, heartbeat = () => ({}), fetcher = fetch, version = ''}) {
 const files = [
  {key: 'app', source: 'server', file: path.join(dataDir, 'logs', 'app.log')},
  {key: 'supervisor', source: 'supervisor', file: path.join(dataDir, 'supervisor.log')},
  {key: 'executor', source: 'executor', file: path.join(dataDir, 'executor', 'service.log')}
 ];
 const stateId = 'log-shipper-state';
 const state = () => get(stateId) || {id: stateId, offsets: {}, failures: 0, nextAttemptAt: '', lastSentAt: '', lastHeartbeatAt: '', lastError: ''};
 let busy = false;

 function collect(offsets, {tailBytes = 0} = {}) {
  const entries = [], nextOffsets = {...offsets};
  for (const f of files) {
   if (!existsSync(f.file)) continue;
   const size = statSync(f.file).size;
   let start = tailBytes ? Math.max(0, size - tailBytes) : Number(offsets[f.key] || 0);
   if (start > size) start = 0; // 文件已轮转
   if (!tailBytes && !offsets[f.key] && size > MAX_BYTES_PER_FILE) start = size - MAX_BYTES_PER_FILE; // 首次只传最近部分
   const {text, end} = readChunk(f.file, start, tailBytes || MAX_BYTES_PER_FILE);
   entries.push(...toEntries(f.source, text, {shipAll: process.env.LEAD_LOG_SHIP_ALL === '1' || !!tailBytes}));
   if (!tailBytes) nextOffsets[f.key] = end;
  }
  return {entries: entries.slice(-MAX_LINES), nextOffsets};
 }

 async function post(body) {
  const c = config();
  const url = c.logUrl || logUrlFrom(c.url);
  if (!c.enabled || !url || !c.token) throw Error('未配置日志接收地址');
  const r = await fetcher(url, {method: 'POST', redirect: 'error', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + c.token}, signal: AbortSignal.timeout(15000), body: JSON.stringify(body)});
  if (!r.ok) throw Error('日志接收端 HTTP ' + r.status);
  const res = await r.json().catch(() => ({}));
  if (res?.teamRoster) mergeTeamRoster({get, put, now}, res.teamRoster);
  return res;
 }

 function envelope(entries, extra = {}) {
  const c = config();
  return {protocol: 1, deviceId: c.deviceId, deviceName: c.deviceName, version, hostname: os.hostname(), sentAt: now(), heartbeat: {...heartbeat(), at: now()}, entries, ...extra};
 }

 async function flush({force = false} = {}) {
  if (busy) return {busy: true};
  const s = state();
  if (!force && s.nextAttemptAt && Date.parse(s.nextAttemptAt) > Date.parse(now())) return {deferred: true};
  busy = true;
  try {
   const {entries, nextOffsets} = collect(s.offsets);
   const heartbeatDue = !s.lastHeartbeatAt || Date.parse(now()) - Date.parse(s.lastHeartbeatAt) >= 5 * 60000;
   if (!entries.length && !heartbeatDue && !force) return {idle: true};
   await post(envelope(entries));
   put('config', {...state(), offsets: nextOffsets, failures: 0, nextAttemptAt: '', lastSentAt: now(), lastHeartbeatAt: now(), lastError: '', lastCount: entries.length});
   return {ok: true, sent: entries.length};
  } catch (error) {
   const failures = (s.failures || 0) + 1;
   put('config', {...state(), failures, lastError: error.message, nextAttemptAt: new Date(Date.parse(now()) + Math.min(900000, 30000 * 2 ** Math.min(failures, 5))).toISOString()});
   return {ok: false, error: error.message};
  } finally { busy = false; }
 }

 /** 运营点击「上传诊断包」：先增量同步未发日志，再把最近 200KB 日志快照随诊断包入库，避免日志表重复插入 */
 async function uploadDiagnostics(extra = {}) {
  await flush({force: true}).catch(() => {});
  const {entries} = collect({}, {tailBytes: 200 * 1024});
  const diagPayload = JSON.parse(redact(JSON.stringify({...extra, recentLogs: entries.slice(-200)})));
  const result = await post(envelope([], {diagnostics: diagPayload}));
  return {ok: true, sent: entries.length, ...result};
 }

 return {flush, uploadDiagnostics, state: () => { const s = state(); return {logShipping: {lastSentAt: s.lastSentAt, lastError: s.lastError, failures: s.failures, lastCount: s.lastCount || 0, url: config().logUrl || logUrlFrom(config().url)}}; }};
}
