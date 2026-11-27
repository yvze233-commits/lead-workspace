import {timingSafeEqual} from 'node:crypto';
import {isLocalOrLan} from './reporting-url.mjs';

function hostName(value){try{return new URL('http://'+(value==='::1'?'[::1]':String(value||''))).hostname.toLowerCase();}catch{return '';}}
const isLoopbackHost = host => host === 'localhost' || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host);
export const isLoopbackAddress = address => address === '::1' || /^((::ffff:)?127\.\d+\.\d+\.\d+)$/.test(address || '');
const forwarded = headers => Boolean(headers.forwarded || headers['x-forwarded-for'] || headers['x-forwarded-host'] || headers['x-real-ip']);
export function equalSecret(a, b) {
 const x = Buffer.from(typeof a === 'string' ? a : ''), y = Buffer.from(typeof b === 'string' ? b : '');
 return x.length === y.length && timingSafeEqual(x, y);
}

export function validateSameOrigin(req) {
 const rawHost = req.headers.host || '';
 const origin = req.headers.origin;
 const protocol = req.socket?.encrypted ? 'https://' : 'http://';
 if (origin && origin !== protocol + rawHost) throw Error('不允许跨域访问');
 const site = req.headers['sec-fetch-site'];
 if (site && !['same-origin', 'none'].includes(site) && !(req.method==='GET'&&site==='same-site')) throw Error('不允许跨站访问');
 if (req.method === 'POST' && !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw Error('请求必须使用 application/json');
}

export function validateLocalRequest(req, {lan = process.env.LEAD_LAN === '1', token = process.env.LEAD_ADMIN_TOKEN} = {}) {
 const rawHost = req.headers.host || '';
 const host = hostName(rawHost);
 const localHost = isLoopbackHost(host);
 const configured = String(process.env.LEAD_ALLOWED_HOSTS || '').split(',').map(x => x.trim().toLowerCase());
 if (!(rawHost==='::1'||/^(?:[\w.-]+|\[[a-f0-9:]+\])(?::\d+)?$/i.test(rawHost)) || !(localHost || (lan && (configured.includes(host) || isLocalOrLan(host))))) {
  throw Error('仅允许本机或已配置的局域网地址访问');
 }
 validateSameOrigin(req);
 if (localHost && isLoopbackAddress(req.socket?.remoteAddress) && !forwarded(req.headers)) return;
 if (!lan) throw Object.assign(Error('仅允许本机访问'), {statusCode: 403});
 const auth = req.headers.authorization || '';
 if (token) {
  if (equalSecret(auth, 'Bearer ' + token)) return;
  if (auth.startsWith('Basic ')) {
   const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8');
   const sep = decoded.indexOf(':');
   if (sep !== -1 && equalSecret(decoded.slice(sep + 1), token)) return;
  }
 }
 throw Object.assign(Error('访问局域网工作台需要管理员凭证'), {statusCode: 401});
}

export function localHubAdmin(req) {
 const rawHost = req.headers.host || '';
 return (rawHost==='::1'||/^(?:[\w.-]+|\[::1\])(?::\d+)?$/i.test(rawHost)) && isLoopbackHost(hostName(rawHost)) &&
  isLoopbackAddress(req.socket?.remoteAddress) && !forwarded(req.headers);
}
