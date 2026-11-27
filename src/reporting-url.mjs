import {isIPv4} from 'node:net';

export function isLocalOrLan(host) {
 const h = host.toLowerCase().replace(/\.$/, '');
 if (h === 'localhost' || h === '[::1]' || h === '::1' || h.endsWith('.local')) return true;
 if (!isIPv4(h)) return false;
 const [a, b] = h.split('.').map(Number);
 return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) ||
  (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

export function validatedReportingUrl(value, {allowInsecureHttp} = {}) {
 const allow = allowInsecureHttp === true || process.env.LEAD_ALLOW_INSECURE_HTTP === '1';
 const url = new URL(value);
 if (url.username || url.password || url.hash || url.search ||
  !(url.protocol === 'https:' || (url.protocol === 'http:' && (allow || isLocalOrLan(url.hostname))))) {
  throw Error('公网接收地址必须使用 HTTPS；本机或局域网/内网组网 IP 允许 HTTP（如需公网 HTTP 可设置 LEAD_ALLOW_INSECURE_HTTP=1）');
 }
 return url;
}
