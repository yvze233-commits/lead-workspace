// 统一结构化日志：data/logs/app.log（JSON Lines，5MB 轮转保留 3 份）
// - 接管 console.log/warn/error，未捕获异常、未处理 Promise 拒绝
// - 写入前统一脱敏（API Key、Bearer、xsec_token、Cookie 等）
// - 由 log-shipper.mjs 增量上传到总部，便于管理员集中排查
import {appendFileSync, mkdirSync} from 'node:fs';
import path from 'node:path';
import {format} from 'node:util';
import {rotateLog} from './maintenance.mjs';

const SECRET_PATTERNS = [
 [/(Bearer\s+)[A-Za-z0-9._~+\/=-]{8,}/gi, '$1[已隐藏]'],
 [/(xsec_token["'=:\s]+)[^\s&"',}]+/gi, '$1[已隐藏]'],
 [/((?:api[_-]?key|token|secret|password|cookie|web_session|a1|sessionid(?:_ss)?|sid_tt|ttwid|msToken|a_bogus)["'=:\s]+)[^\s&"',}]{6,}/gi, '$1[已隐藏]'],
 [/\bsk-[A-Za-z0-9_-]{12,}/g, 'sk-[已隐藏]'],
 [/data:image\/[a-z]+;base64,[A-Za-z0-9+\/=]{64,}/gi, 'data:image/[二维码图片已省略]']
];
export function redact(value) {
 let s = typeof value === 'string' ? value : (() => { try { return JSON.stringify(value); } catch { return String(value); } })();
 for (const [re, rep] of SECRET_PATTERNS) s = s.replace(re, rep);
 return s;
}

export function createLogger({root, file = path.join(root, 'data', 'logs', 'app.log'), echo = true} = {}) {
 mkdirSync(path.dirname(file), {recursive: true});
 const original = {log: console.log.bind(console), warn: console.warn.bind(console), error: console.error.bind(console)};
 let writing = false;
 function write(level, source, msg, extra) {
  if (writing) return; // 防止写日志过程中再次触发 console 递归
  writing = true;
  try {
   const entry = {at: new Date().toISOString(), level, source, msg: redact(String(msg)).slice(0, 4000)};
   if (extra !== undefined) {
    const text = redact(JSON.stringify(extra) ?? 'null');
    try { entry.extra = text.length <= 8000 ? JSON.parse(text) : {truncated: text.slice(0, 4000)}; } catch { entry.extra = {truncated: text.slice(0, 4000)}; }
   }
   try { rotateLog(file); } catch {}
   appendFileSync(file, JSON.stringify(entry) + '\n');
  } catch {} finally { writing = false; }
 }
 const log = (level, source, msg, extra) => {
  write(level, source, msg, extra);
  if (echo) (level === 'error' ? original.error : level === 'warn' ? original.warn : original.log)(`[${source}] ${msg}`);
 };
 function captureConsole(source = 'server') {
  console.log = (...args) => { original.log(...args); write('info', source, format(...args)); };
  console.warn = (...args) => { original.warn(...args); write('warn', source, format(...args)); };
  console.error = (...args) => { original.error(...args); write('error', source, format(...args)); };
 }
 function captureProcess(source = 'server') {
  process.on('uncaughtException', error => {
   write('fatal', source, '未捕获异常：' + (error?.stack || error));
   original.error(error);
   process.exit(1); // 由 supervisor 自动重启
  });
  process.on('unhandledRejection', reason => {
   // 仅记录不退出：后台定时任务里的偶发拒绝不应让整个工作台重启
   write('error', source, '未处理的异步错误：' + (reason?.stack || reason));
  });
 }
 return {
  file, log, captureConsole, captureProcess,
  info: (source, msg, extra) => log('info', source, msg, extra),
  warn: (source, msg, extra) => log('warn', source, msg, extra),
  error: (source, msg, extra) => log('error', source, msg, extra)
 };
}
