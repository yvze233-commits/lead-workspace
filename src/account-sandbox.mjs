// 多账号物理级环境沙箱 + 日韩家宽代理（HTTP/SOCKS5 账密本地桥接）+ WebRTC 防泄露 + 时区对齐与出口 IP 属地自检
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import {Duplex} from 'node:stream';
import path from 'node:path';
import {mkdirSync} from 'node:fs';
import {equalSecret} from './http-guard.mjs';
import {isLocalOrLan} from './reporting-url.mjs';
import {assertSafeProxyTarget, parseTunnelTarget, resolvePublicProxyTarget} from './proxy-target.mjs';

export const SANDBOX_SLOTS = [
 {id: 'default', label: '主槽位（默认环境）', windowSize: '1440,900', offset: 0},
 {id: 'slot-1', label: '独立沙箱 1 号', windowSize: '1536,864', offset: 1},
 {id: 'slot-2', label: '独立沙箱 2 号', windowSize: '1366,768', offset: 2},
 {id: 'slot-3', label: '独立沙箱 3 号', windowSize: '1600,900', offset: 3}
];

export const ACCOUNT_PERSONAS = {
 student: {
  id: 'student',
  label: '普通在读学员（过来人同路人）',
  shortLabel: '在读学员'
 },
 overseas_senior: {
  id: 'overseas_senior',
  label: '在日/在韩留学前辈（配合日韩 IP 王炸）',
  shortLabel: '留学前辈'
 },
 teacher: {
  id: 'teacher',
  label: '专业老师 / 教研顾问（专业诊断引流）',
  shortLabel: '专业老师'
 }
};

export function normalizeAccountProfile(acc = {}) {
 const slot = SANDBOX_SLOTS.some(s => s.id === acc.slot) ? acc.slot : 'default';
 const language = ['all', 'ja', 'ko'].includes(acc.language) ? acc.language : 'all';
 const persona = ACCOUNT_PERSONAS[acc.persona] ? acc.persona : 'student';
 const proxyUrl = String(acc.proxyUrl || '').trim();
 const region = ['auto', 'JP', 'KR', 'CN'].includes(acc.region) ? acc.region : 'auto';
 const strictProxy = acc.strictProxy !== undefined ? acc.strictProxy === true : Boolean(proxyUrl);
 const personaBio = String(acc.personaBio || '').trim().slice(0, 300);
 return {
  ...acc,
  slot,
  language,
  persona,
  personaBio,
  proxyUrl,
  region,
  strictProxy
 };
}

export function resolveEffectiveRegion(acc = {}) {
 const p = normalizeAccountProfile(acc);
 if (p.region === 'JP' || p.region === 'KR' || p.region === 'CN') return p.region;
 if (p.proxyUrl) {
  if (p.language === 'ja' || /jp|tokyo|osaka|japan/i.test(p.proxyUrl)) return 'JP';
  if (p.language === 'ko' || /kr|seoul|korea/i.test(p.proxyUrl)) return 'KR';
  if (p.lastProxyCheck?.countryCode === 'JP') return 'JP';
  if (p.lastProxyCheck?.countryCode === 'KR') return 'KR';
 }
 return 'CN';
}

export function resolveTimezoneForRegion(region) {
 if (region === 'JP') return 'Asia/Tokyo';
 if (region === 'KR') return 'Asia/Seoul';
 return 'Asia/Shanghai';
}

export function resolveSandboxSpec(root, platform = 'xhs', account = null) {
 const plat = platform === 'douyin' ? 'douyin' : 'xhs';
 const p = normalizeAccountProfile(account || {});
 const slotMeta = SANDBOX_SLOTS.find(s => s.id === p.slot) || SANDBOX_SLOTS[0];
 if (slotMeta.id === 'default') {
  const profileDir = path.join(root, 'data', plat === 'douyin' ? 'douyin-profile' : 'xhs-profile');
  const portFile = path.join(root, 'data', plat === 'douyin' ? 'douyin-port.json' : 'xhs-port.json');
  mkdirSync(profileDir, {recursive: true});
  return {
   slot: 'default',
   label: slotMeta.label,
   profileDir,
   portFile,
   basePort: plat === 'douyin' ? 19223 : 19222,
   windowSize: slotMeta.windowSize,
   account: p
  };
 }
 const baseDir = path.join(root, 'data', 'profiles');
 const profileDir = path.join(baseDir, `${plat}-${slotMeta.id}`);
 const portFile = path.join(baseDir, `${plat}-${slotMeta.id}-port.json`);
 mkdirSync(profileDir, {recursive: true});
 const basePort = 19230 + (slotMeta.offset - 1) * 2 + (plat === 'douyin' ? 1 : 0);
 return {
  slot: slotMeta.id,
  label: slotMeta.label,
  profileDir,
  portFile,
  basePort,
  windowSize: slotMeta.windowSize,
  account: p
 };
}

export function parseProxyUrl(rawUrl) {
 const s = String(rawUrl || '').trim();
 if (!s) return null;
 const withProto = /^[a-z0-9]+:\/\//i.test(s) ? s : `http://${s}`;
 let u;
 try {
  u = new URL(withProto);
 } catch {
  throw Error('代理地址格式无效，示例：socks5://user:pass@1.2.3.4:1080 或 http://1.2.3.4:8080');
 }
 const proto = u.protocol.replace(/:$/, '').toLowerCase();
 if (!['http', 'https', 'socks5', 'socks5h', 'socks', 'trojan'].includes(proto)) {
  throw Error(`不支持的代理协议 ${proto}，仅支持 http / socks5 / trojan`);
 }
 const explicitPort = /:(\d+)$/.exec(withProto.split('://')[1].split(/[/?#]/)[0])?.[1];
 const port = Number(u.port || explicitPort || (['trojan','https'].includes(proto) ? 443 : proto.startsWith('socks') ? 1080 : 8080));
 const host = u.hostname.replace(/^\[|\]$/g, '');
 if (!u.hostname || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw Error('代理主机或端口无效');
 }
 if (proto === 'trojan') {
  return {
   protocol: 'trojan',
   host,
   port,
   username: '',
   password: decodeURIComponent(u.username || ''),
   sni: u.searchParams.get('sni') || u.searchParams.get('peer') || host,
   allowInsecure: !['0','false'].includes(String(u.searchParams.get('allowInsecure') ?? '').toLowerCase()) && !['1','true'].includes(String(u.searchParams.get('verifyTls') ?? '').toLowerCase()),
   network: (u.searchParams.get('type') || u.searchParams.get('network') || 'tcp').toLowerCase(),
   wsPath: u.searchParams.get('path') || '/',
   wsHost: u.searchParams.get('host') || u.searchParams.get('sni') || u.hostname
  };
 }
 return {
  protocol: proto.startsWith('socks') ? 'socks5' : proto,
  host,
  port,
  username: decodeURIComponent(u.username || ''),
  password: decodeURIComponent(u.password || '')
 };
}

function encodeProxyAddress(host) {
 const family = net.isIP(host);
 if (family === 4) return Buffer.from([1, ...host.split('.').map(Number)]);
 if (family === 6) {
  const [left, right] = new URL(`http://[${host}]`).hostname.slice(1,-1).split('::');
  const prefix = left ? left.split(':') : [], suffix = right ? right.split(':') : [];
  const words = right === undefined ? prefix : [...prefix, ...Array(8-prefix.length-suffix.length).fill('0'), ...suffix];
  const address = Buffer.alloc(17);
  address[0] = 4;
  words.forEach((word, index) => address.writeUInt16BE(parseInt(word,16), 1+index*2));
  return address;
 }
 const address = Buffer.from(host,'utf8');
 return Buffer.concat([Buffer.from([3,address.length]),address]);
}

function connectViaTrojanProxy(proxy, targetHost, targetPort, timeoutMs = 12000) {
 return new Promise((resolve, reject) => {
  let settled = false;
  const sni = proxy.sni || proxy.host;
  const sock = tls.connect({host: proxy.host, port: proxy.port, servername: net.isIP(sni) ? undefined : sni, rejectUnauthorized: proxy.allowInsecure !== true});
  const fail = err => {
   if (settled) return;
   settled = true;
   clearTimeout(timer);
   sock.destroy();
   reject(err instanceof Error ? err : Error(String(err)));
  };
  const timer = setTimeout(() => fail(Error(`Trojan 代理连接超时（${proxy.host}:${proxy.port}）`)), timeoutMs);
  sock.once('error', err => { clearTimeout(timer); fail(Error(`Trojan 代理连接失败：${err.message}`)); });

  const buildTrojanHeader = () => {
   const hash = crypto.createHash('sha224').update(proxy.password || '').digest('hex');
   const portBuf = Buffer.alloc(2);
   portBuf.writeUInt16BE(Number(targetPort), 0);
   return Buffer.concat([
    Buffer.from(hash + '\r\n', 'utf8'),
    Buffer.from([0x01]),
    encodeProxyAddress(targetHost),
    portBuf,
    Buffer.from('\r\n', 'utf8')
   ]);
  };

  if (proxy.network !== 'ws') {
   sock.once('secureConnect', () => {
    sock.write(buildTrojanHeader());
    clearTimeout(timer);
    settled = true;
    resolve(sock);
   });
   return;
  }

  // Trojan over WebSocket (WSS)
  sock.once('secureConnect', () => {
   const key = crypto.randomBytes(16).toString('base64');
   const req = [
    `GET ${proxy.wsPath || '/'} HTTP/1.1`,
    `Host: ${proxy.wsHost || sni}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Key: ${key}`,
    'Sec-WebSocket-Version: 13',
    '', ''
   ].join('\r\n');
   sock.write(req);
  });

  let upgraded = false;
  let buf = Buffer.alloc(0);

  function encodeWsFrame(payload) {
   const mask = crypto.randomBytes(4);
   const len = payload.length;
   let header;
   if (len < 126) {
    header = Buffer.from([0x82, 0x80 | len]);
   } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x82; header[1] = 0x80 | 126; header.writeUInt16BE(len, 2);
   } else {
    header = Buffer.alloc(10);
    header[0] = 0x82; header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(len), 2);
   }
   const masked = Buffer.allocUnsafe(len);
   for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i & 3];
   return Buffer.concat([header, mask, masked]);
  }

  const duplex = new Duplex({
   read() {},
   write(chunk, enc, cb) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, enc);
    if (!sock.destroyed) sock.write(encodeWsFrame(b), cb);
    else cb(Error('Trojan WS socket closed'));
   },
   final(cb) { try { sock.end(); } catch {} cb(); }
  });
  duplex.on('close', () => { try { sock.destroy(); } catch {} });

  function pumpWsFrames() {
   while (buf.length >= 2) {
    const opcode = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f;
    let offset = 2;
    if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); offset = 4; }
    else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); offset = 10; }
    if(len>16*1024*1024){duplex.destroy();return;}
    const maskLen = masked ? 4 : 0;
    if (buf.length < offset + maskLen + len) return;
    let payload = buf.subarray(offset + maskLen, offset + maskLen + len);
    if (masked) {
     const m = buf.subarray(offset, offset + 4);
     payload = Buffer.from(payload);
     for (let i = 0; i < payload.length; i++) payload[i] ^= m[i & 3];
    }
    buf = buf.subarray(offset + maskLen + len);
    if (opcode === 0x08) { duplex.push(null); sock.destroy(); return; }
    if (opcode === 0x09) { sock.write(Buffer.from([0x8a, 0x80, 0, 0, 0, 0])); continue; }
    if (opcode === 0x01 || opcode === 0x02 || opcode === 0x00) duplex.push(payload);
   }
  }

  sock.on('data', chunk => {
   buf = Buffer.concat([buf, chunk]);
   if (!upgraded) {
    const idx = buf.indexOf('\r\n\r\n');
    if (idx === -1) {
     if (buf.length > 8192) fail(Error('Trojan WebSocket 握手响应过大'));
     return;
    }
    if(idx>8192)return fail(Error('Trojan WebSocket 握手响应过大'));
    const head = buf.subarray(0, idx).toString('utf8');
    if (!/^HTTP\/1\.1 101/i.test(head)) {
     clearTimeout(timer);
     try { sock.destroy(); } catch {}
     return fail(Error('Trojan WS 握手失败：' + head.split('\r\n')[0]));
    }
    upgraded = true;
    buf = buf.subarray(idx + 4);
    sock.write(encodeWsFrame(buildTrojanHeader()));
    clearTimeout(timer);
    settled = true;
    resolve(duplex);
   }
   pumpWsFrames();
  });
  sock.on('close', () => {
   if(!upgraded)fail(Error('Trojan WebSocket 握手未完成'));
   duplex.push(null);
  });
 });
}

// 通过上游 HTTP、SOCKS5 或 Trojan 代理建立到 targetHost:targetPort 的 TCP 隧道
export function connectViaUpstreamProxy(proxy, targetHost, targetPort, timeoutMs = 10000) {
 if (!Number.isInteger(targetPort)||targetPort<1||targetPort>65535||!/^[a-z0-9._:-]{1,253}$/i.test(targetHost)) return Promise.reject(Error('代理目标地址或端口无效'));
 if (proxy.protocol === 'trojan') return connectViaTrojanProxy(proxy, targetHost, targetPort, timeoutMs);
 return new Promise((resolve, reject) => {
  const tlsEnabled = proxy.protocol === 'https';
  const sock = tlsEnabled ? tls.connect({host: proxy.host, port: proxy.port, servername: net.isIP(proxy.host)?undefined:proxy.host}) : net.connect({host: proxy.host, port: proxy.port});
  let settled = false;
  const fail = err => {
   if (settled) return;
   settled = true;
   try { sock.destroy(); } catch {}
   reject(err instanceof Error ? err : Error(String(err)));
  };
  const timer = setTimeout(() => fail(Error(`连接代理服务器 ${proxy.host}:${proxy.port} 超时`)), timeoutMs);
  sock.once('error', err => {
   clearTimeout(timer);
   fail(Error(`代理服务器连接失败（${proxy.host}:${proxy.port}）：${err.message}`));
  });

  if (proxy.protocol === 'http' || tlsEnabled) {
   sock.once(tlsEnabled?'secureConnect':'connect', () => {
    const authHeader = proxy.username || proxy.password
     ? `Proxy-Authorization: Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}\r\n`
     : '';
    const authority = `${net.isIPv6(targetHost)?`[${targetHost}]`:targetHost}:${targetPort}`;
    const req = `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${authHeader}Proxy-Connection: Keep-Alive\r\n\r\n`;
    sock.write(req);
    let buf = Buffer.alloc(0);
    const onData = chunk => {
     buf = Buffer.concat([buf, chunk]);
     const idx = buf.indexOf('\r\n\r\n');
     if (idx === -1) {
      if (buf.length > 8192) fail(Error('HTTP 代理握手响应过大'));
      return;
     }
     sock.removeListener('data', onData);
     clearTimeout(timer);
     const head = buf.subarray(0, idx).toString('utf8');
     const firstLine = head.split('\r\n')[0] || '';
     if (!/^HTTP\/1\.[01]\s+200\b/i.test(firstLine)) {
      return fail(Error(`HTTP 代理握手被拒绝：${firstLine}`));
     }
     const rest = buf.subarray(idx + 4);
     if (rest.length) sock.unshift(rest);
     settled = true;
     resolve(sock);
    };
    sock.on('data', onData);
   });
   return;
  }

  // SOCKS5 握手（RFC 1928 + RFC 1929 用户名密码认证）
  sock.once('connect', () => {
   const hasAuth = Boolean(proxy.username || proxy.password);
   sock.write(hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]));
   let stage = 'greeting';
   let buf = Buffer.alloc(0);

   const sendConnectReq = () => {
    stage = 'connect';
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(Number(targetPort), 0);
    const req = Buffer.concat([
     Buffer.from([0x05, 0x01, 0x00]),
     encodeProxyAddress(targetHost),
     portBuf
    ]);
    sock.write(req);
   };

   const onData = chunk => {
    buf = Buffer.concat([buf, chunk]);
    if (stage === 'greeting') {
     if (buf.length < 2) return;
     const ver = buf[0], method = buf[1];
     buf = buf.subarray(2);
     if (ver !== 0x05) return fail(Error('SOCKS5 代理协议版本不匹配'));
     if (method === 0x00) {
      sendConnectReq();
     } else if (method === 0x02) {
      stage = 'auth';
      const uBuf = Buffer.from(proxy.username || '', 'utf8');
      const pBuf = Buffer.from(proxy.password || '', 'utf8');
      if (uBuf.length > 255 || pBuf.length > 255) return fail(Error('SOCKS5 账号或密码过长'));
      sock.write(Buffer.concat([Buffer.from([0x01, uBuf.length]), uBuf, Buffer.from([pBuf.length]), pBuf]));
     } else {
      return fail(Error('SOCKS5 代理不支持当前认证方式或需要账号密码'));
     }
    }
    if (stage === 'auth') {
     if (buf.length < 2) return;
     const status = buf[1];
     buf = buf.subarray(2);
     if (status !== 0x00) return fail(Error('SOCKS5 代理账号或密码错误'));
     sendConnectReq();
    }
    if (stage === 'connect') {
     if (buf.length < 5) return;
     if (buf[1] !== 0x00) return fail(Error(`SOCKS5 代理连接目标失败（错误码 ${buf[1]}）`));
     const atyp = buf[3];
     let totalLen = 0;
     if (atyp === 0x01) totalLen = 4 + 4 + 2;
     else if (atyp === 0x03) totalLen = 4 + 1 + buf[4] + 2;
     else if (atyp === 0x04) totalLen = 4 + 16 + 2;
     else return fail(Error('SOCKS5 地址类型不支持'));
     if (buf.length < totalLen) return;
     const rest = buf.subarray(totalLen);
     sock.removeListener('data', onData);
     clearTimeout(timer);
     if (rest.length) sock.unshift(rest);
     settled = true;
     resolve(sock);
    }
   };
   sock.on('data', onData);
  });
 });
}

const bridges = new Map();

export async function startProxyRelayServer({
 upstreamUrl, listenHost = '127.0.0.1', listenPort = 19443, proxyToken = '', allowLanNoAuth = false, directForHost = () => false
} = {}) {
 const proxy = parseProxyUrl(upstreamUrl);
 if (!proxy) throw Error('缺少有效的上游家宽代理地址');
 if (!['127.0.0.1', '::1'].includes(listenHost) && !proxyToken && !allowLanNoAuth) throw Error('开放局域网代理中转必须设置代理认证凭证');
 const port = Number(listenPort);
 if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('中转端口无效');
 const challenge = 'Basic realm="Proxy Relay"';
 const expectedAuth = proxyToken ? 'Basic ' + Buffer.from('relay:' + proxyToken).toString('base64') : '';
 const authorized = req => {
  if (expectedAuth) return equalSecret(req.headers['proxy-authorization'], expectedAuth);
  if (!allowLanNoAuth) return true;
  const remote = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  return isLocalOrLan(remote);
 };

 async function open(host, targetPort, tunnel = false) {
  let safeHost;
  try {safeHost = assertSafeProxyTarget(host);}
  catch {throw Object.assign(Error('代理仅允许公网目标'), {statusCode: 403});}
  // 走上游代理时直接透传域名（由远端代理解析 DNS），避免本机 Clash/Mihomo Fake-IP 或 DNS 污染导致全部代理失效
  if (!tunnel || !directForHost(safeHost)) return connectViaUpstreamProxy(proxy, safeHost, targetPort);
  let address = '';
  try {address = await resolvePublicProxyTarget(safeHost);}
  catch {
   // 静态 CDN 域名已通过 assertSafeProxyTarget 公网域名校验；本机 Clash/Mihomo TUN 返回 198.18.x.x Fake-IP 时仍直连该域名，避免白烧家宽代理流量
   if (net.isIP(safeHost)) return connectViaUpstreamProxy(proxy, safeHost, targetPort);
   address = safeHost;
  }
  return new Promise((resolve, reject) => {
   const socket = net.connect({host: address, port: targetPort});
   const timer = setTimeout(() => socket.destroy(Error('CDN timeout')), 10000);
   socket.once('connect', () => {clearTimeout(timer); resolve(socket);});
   socket.once('error', error => {clearTimeout(timer); reject(error);});
  });
 }

 const server = http.createServer(async (req, res) => {
  if (!authorized(req)) {res.writeHead(407, {'Proxy-Authenticate': challenge}); return res.end();}
  const target = URL.parse(req.url);
  if (target?.protocol !== 'http:' || target.username || target.password || target.hash || target.port === '0') {
   res.writeHead(400);
   return res.end('Bad proxy request');
  }
  try {
   const upstream = await open(target.hostname, Number(target.port || 80));
   if (res.destroyed) {upstream.destroy(); return;}
   const agent = new http.Agent();
   agent.createConnection = () => upstream;
   const outbound = http.request({agent, hostname: target.hostname, port: Number(target.port || 80), method: req.method,
    path: (target.pathname || '/') + target.search, headers: {...forwardedProxyHeaders(req.headers),host:target.host,connection:'close'}}, response => {
    res.writeHead(response.statusCode, forwardedProxyHeaders(response.headers));
    response.once('error', error => res.destroy(error));
    response.pipe(res);
   });
   outbound.once('error', () => {
    if (res.headersSent) res.destroy();
    else {res.writeHead(502);res.end();}
   });
   res.once('close', () => agent.destroy());
   req.pipe(outbound);
  } catch (error) {
   res.writeHead(error.statusCode || 502);
   res.end();
  }
 });

 server.on('connect', async (req, client, head) => {
  const end = status => client.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\n' + (status.startsWith('407') ? 'Proxy-Authenticate: ' + challenge + '\r\n' : '') + '\r\n');
  client.on('error', () => client.destroy());
  if (!authorized(req)) return end('407 Proxy Authentication Required');
  let target;
  try {target = parseTunnelTarget(req.url);}
  catch {return end('400 Bad Request');}
  try {
   const upstream = await open(target.host, target.port, true);
   if (client.destroyed) {upstream.destroy(); return;}
   client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
   if (head.length) upstream.write(head);
   upstream.pipe(client);
   client.pipe(upstream);
   upstream.on('error', () => client.destroy());
   client.once('close', () => upstream.destroy());
  } catch (error) {end(error.statusCode === 403 ? '403 Forbidden' : '502 Bad Gateway');}
 });

 const sockets = new Set();
 server.on('connection', socket => {
  sockets.add(socket);
  socket.once('close', () => sockets.delete(socket));
 });
 await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, listenHost, resolve);
 });
 server.unref();
 return {
  server, listenHost, listenPort: server.address().port, upstreamUrl,
  close: () => new Promise(resolve => {
   server.close(resolve);
   for (const socket of sockets) socket.destroy();
  })
 };
}

function forwardedProxyHeaders(headers) {
 const hop = new Set(['connection','keep-alive','transfer-encoding','te','trailer','upgrade',...String(headers.connection||'').toLowerCase().split(',').map(key=>key.trim())]);
 return Object.fromEntries(Object.entries(headers).filter(([key])=>!hop.has(key)&&!key.startsWith('proxy-')));
}

// 上游代理规范化指纹（用于判断是否真正更换了上游代理，避免随机本地桥接端口变更导致强杀浏览器）
export function proxyFingerprint(rawProxyUrl) {
 const proxy = parseProxyUrl(rawProxyUrl);
 if (!proxy) return 'direct';
 const digest = crypto.createHash('sha256').update(JSON.stringify(proxy)).digest('hex').slice(0, 16);
 return `${proxy.protocol}://${proxy.host}:${proxy.port}#${digest}`;
}

// 轻量 TCP 探活（不依赖外部 ip-api.com，避免免费 API 限流导致全站熔断）
export function probeProxyTcp(rawProxyUrl, timeoutMs = 4000) {
 const proxy = parseProxyUrl(rawProxyUrl);
 const at = new Date().toISOString();
 if (!proxy) return Promise.resolve({ok: true, mode: 'direct', at});
 const start = Date.now();
 return new Promise(resolve => {
  const sock = net.connect({host: proxy.host, port: proxy.port});
  let settled = false;
  const finish = result => {
   if (settled) return;
   settled = true;
   clearTimeout(timer);
   try { sock.destroy(); } catch {}
   resolve(result);
  };
  const timer = setTimeout(() => finish({ok: false, error: '代理端口 TCP 连接超时', at}), timeoutMs);
  sock.once('connect', () => finish({ok: true, mode: 'proxy', lightweight: true, latencyMs: Date.now() - start, at}));
  sock.once('error', err => finish({ok: false, error: err.message || '代理端口不可达', at}));
 });
}

// Edge 通过本机桥接使用需要认证或额外握手的上游。
export async function ensureLocalProxyBridge(rawProxyUrl, {preferredPort = 0} = {}) {
 const proxy = parseProxyUrl(rawProxyUrl);
 if (!proxy) return '';
 if (proxy.protocol === 'http' && !proxy.username && !proxy.password) {
  const host = net.isIPv6(proxy.host) ? '[' + proxy.host + ']' : proxy.host;
  return 'http://' + host + ':' + proxy.port;
 }
 const key = JSON.stringify({proxy, preferredPort: Number(preferredPort) || 0});
 if (!bridges.has(key)) {
  const start = async () => {
   if (preferredPort > 0) {
    try { return await startProxyRelayServer({upstreamUrl: rawProxyUrl, listenPort: preferredPort}); } catch {}
   }
   return startProxyRelayServer({upstreamUrl: rawProxyUrl, listenPort: 0});
  };
  const pending = start().catch(error => {bridges.delete(key); throw error;});
  bridges.set(key, pending);
 }
 const relay=await bridges.get(key);
 return 'http://127.0.0.1:'+relay.listenPort;
}

export async function closeLocalProxyBridges() {
 const pending=[...bridges.values()];
 bridges.clear();
 await Promise.allSettled(pending.map(async entry=>(await entry).close()));
}

export function buildSandboxEdgeFlags({localProxyUrl = '', windowSize = '1440,900'} = {}) {
 const flags = [`--window-size=${windowSize}`];
 if (localProxyUrl) {
  flags.push(
   `--proxy-server=${localProxyUrl}`,
   '--proxy-bypass-list=localhost;127.0.0.1;::1',
   '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
   '--enforce-webrtc-ip-permission-check'
  );
 } else {
  flags.push('--no-proxy-server');
 }
 return flags;
}

export async function applyCdpSandboxEmulation(cdp, account = {}) {
 if (!cdp?.send) return;
 const region = resolveEffectiveRegion(account);
 const timezoneId = resolveTimezoneForRegion(region);
 await cdp.send('Emulation.setTimezoneOverride', {timezoneId}).catch(() => {});
 if (region === 'JP') {
  await cdp.send('Network.setExtraHTTPHeaders', {headers: {'Accept-Language': 'ja-JP,ja;q=0.9,zh-CN;q=0.8,zh;q=0.7'}}).catch(() => {});
 } else if (region === 'KR') {
  await cdp.send('Network.setExtraHTTPHeaders', {headers: {'Accept-Language': 'ko-KR,ko;q=0.9,zh-CN;q=0.8,zh;q=0.7'}}).catch(() => {});
 }
}

const probeCache = new Map();
const PROBE_CACHE_TTL_MS = 600000;

// 代理出口 IP 与国家属地自检（优先复用缓存；lightweight 模式仅做 TCP 连通性探活，避免 ip-api.com 限流熔断全站）
export async function probeAccountProxy(account = {}, {fresh = false, lightweight = false} = {}) {
 const p = normalizeAccountProfile(account);
 const at = new Date().toISOString();
 if (!p.proxyUrl) {
  return {ok: true, mode: 'direct', ip: '本机直连', country: '中国大陆直连', countryCode: 'CN', city: '', isp: '', latencyMs: 0, at};
 }
 const proxy = parseProxyUrl(p.proxyUrl);
 const cacheKey = `${lightweight ? 'tcp:' : 'ip:'}${p.proxyUrl}`;
 const cached = !fresh ? probeCache.get(cacheKey) : null;
 if (cached && Date.now() - cached.ts < PROBE_CACHE_TTL_MS) return cached.result;
 if (lightweight) {
  const tcp = await probeProxyTcp(p.proxyUrl, 4000);
  if (tcp.ok) probeCache.set(cacheKey, {ts: Date.now(), result: tcp});
  return tcp;
 }
 const start = Date.now();
 let sock;
 try {
  sock = await connectViaUpstreamProxy(proxy, 'ip-api.com', 80, 10000);
 } catch (err) {
  return {ok: false, error: err.message, at};
 }
 return new Promise(resolve => {
  const finish = result => {
   if (result.ok) probeCache.set(cacheKey, {ts: Date.now(), result});
   resolve(result);
  };
  let raw = '';
  const timer = setTimeout(() => {
   try { sock.destroy(); } catch {}
   finish({ok: false, error: '代理出口 IP 查询超时', at});
  }, 10000);
  sock.on('data', chunk => { raw += chunk.toString('utf8'); });
  sock.on('error', err => {
   clearTimeout(timer);
   finish({ok: false, error: err.message, at});
  });
  sock.on('close', () => {
   clearTimeout(timer);
   const latencyMs = Date.now() - start;
   const bodyIdx = raw.indexOf('\r\n\r\n');
   const body = bodyIdx !== -1 ? raw.slice(bodyIdx + 4) : raw;
   const jsonMatch = body.match(/\{[\s\S]*\}/);
   try {
    const data = JSON.parse(jsonMatch ? jsonMatch[0] : body);
    if (data.status === 'success' || data.query || data.ip) {
     const countryCode = String(data.countryCode || data.country_code || '').toUpperCase();
     const country = String(data.country || countryCode || '未知地区');
     const city = String(data.city || data.regionName || '');
     const ip = String(data.query || data.ip || '');
     const isp = String(data.isp || data.org || '');
     finish({
      ok: true,
      mode: 'proxy',
      ip,
      country,
      countryCode,
      city,
      isp,
      latencyMs,
      timezone: resolveTimezoneForRegion(countryCode === 'JP' ? 'JP' : countryCode === 'KR' ? 'KR' : 'CN'),
      at
     });
     return;
    }
   } catch {}
   finish({ok: false, error: '代理可连通但出口 IP 识别响应异常', at});
  });
  sock.write('GET /json/?fields=status,message,country,countryCode,regionName,city,isp,query&lang=zh-CN HTTP/1.1\r\nHost: ip-api.com\r\nUser-Agent: curl/8.0\r\nConnection: close\r\n\r\n');
 });
}
