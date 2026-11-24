// 多账号物理级环境沙箱 + 日韩家宽代理（HTTP/SOCKS5 账密本地桥接）+ WebRTC 防泄露 + 时区对齐与出口 IP 属地自检
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import {Duplex} from 'node:stream';
import path from 'node:path';
import {mkdirSync} from 'node:fs';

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
 const port = Number(u.port || (proto === 'trojan' ? 443 : proto.startsWith('socks') ? 1080 : 8080));
 if (!u.hostname || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw Error('代理主机或端口无效');
 }
 if (proto === 'trojan') {
  return {
   protocol: 'trojan',
   host: u.hostname,
   port,
   username: '',
   password: decodeURIComponent(u.username || ''),
   sni: u.searchParams.get('sni') || u.searchParams.get('peer') || u.hostname,
   network: (u.searchParams.get('type') || u.searchParams.get('network') || 'tcp').toLowerCase(),
   wsPath: u.searchParams.get('path') || '/',
   wsHost: u.searchParams.get('host') || u.searchParams.get('sni') || u.hostname
  };
 }
 return {
  protocol: proto.startsWith('socks') ? 'socks5' : 'http',
  host: u.hostname,
  port,
  username: decodeURIComponent(u.username || ''),
  password: decodeURIComponent(u.password || '')
 };
}

function connectViaTrojanProxy(proxy, targetHost, targetPort, timeoutMs = 12000) {
 return new Promise((resolve, reject) => {
  let settled = false;
  const fail = err => {
   if (settled) return;
   settled = true;
   reject(err instanceof Error ? err : Error(String(err)));
  };
  const timer = setTimeout(() => fail(Error(`Trojan 代理连接超时（${proxy.host}:${proxy.port}）`)), timeoutMs);
  const sni = proxy.sni || proxy.host;
  const sock = tls.connect({host: proxy.host, port: proxy.port, servername: sni, rejectUnauthorized: false});
  sock.once('error', err => { clearTimeout(timer); fail(Error(`Trojan 代理连接失败：${err.message}`)); });

  const buildTrojanHeader = () => {
   const hash = crypto.createHash('sha224').update(proxy.password || '').digest('hex');
   const hostBuf = Buffer.from(targetHost, 'utf8');
   const portBuf = Buffer.alloc(2);
   portBuf.writeUInt16BE(Number(targetPort), 0);
   return Buffer.concat([
    Buffer.from(hash + '\r\n', 'utf8'),
    Buffer.from([0x01, 0x03, hostBuf.length]),
    hostBuf,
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
    if (idx === -1) return;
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
  sock.on('close', () => duplex.push(null));
 });
}

// 通过上游 HTTP、SOCKS5 或 Trojan 代理建立到 targetHost:targetPort 的 TCP 隧道
export function connectViaUpstreamProxy(proxy, targetHost, targetPort, timeoutMs = 10000) {
 if (proxy.protocol === 'trojan') return connectViaTrojanProxy(proxy, targetHost, targetPort, timeoutMs);
 return new Promise((resolve, reject) => {
  const sock = net.connect({host: proxy.host, port: proxy.port});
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

  if (proxy.protocol === 'http') {
   sock.once('connect', () => {
    const authHeader = proxy.username || proxy.password
     ? `Proxy-Authorization: Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}\r\n`
     : '';
    const req = `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\nHost: ${targetHost}:${targetPort}\r\n${authHeader}Proxy-Connection: Keep-Alive\r\n\r\n`;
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
    const hostBuf = Buffer.from(targetHost, 'utf8');
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(Number(targetPort), 0);
    const req = Buffer.concat([
     Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]),
     hostBuf,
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

export async function startProxyRelayServer({upstreamUrl, listenHost = '0.0.0.0', listenPort = 19443} = {}) {
 const proxy = parseProxyUrl(upstreamUrl);
 if (!proxy) throw Error('缺少有效的上游家宽代理地址');
 const port = Number(listenPort || 0);
 if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('中转端口无效');

 const server = http.createServer((req, res) => {
  let targetUrl;
  try {
   targetUrl = new URL(req.url);
  } catch {
   res.writeHead(400);
   return res.end('Bad proxy request');
  }
  const targetPort = Number(targetUrl.port || 80);
  connectViaUpstreamProxy(proxy, targetUrl.hostname, targetPort)
   .then(upstream => {
    const pathWithQuery = (targetUrl.pathname || '/') + (targetUrl.search || '');
    const headers = [`${req.method} ${pathWithQuery} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
     const k = req.rawHeaders[i], v = req.rawHeaders[i + 1];
     if (/^proxy-/i.test(k)) continue;
     headers.push(`${k}: ${v}`);
    }
    upstream.write(headers.join('\r\n') + '\r\n\r\n');
    req.pipe(upstream);
    upstream.pipe(res.socket || res);
    upstream.on('error', () => { try { res.destroy(); } catch {} });
   })
   .catch(err => {
    res.writeHead(502, {'Content-Type': 'text/plain; charset=utf-8'});
    res.end('Proxy relay error: ' + err.message);
   });
 });

 const STATIC_CDN_RE = /(?:^|\.)(bytescm\.com|douyinstatic\.com|douyinpic\.com|byteimg\.com|bytednsdoc\.com|pstatp\.com|bdstatic\.com|xhscdn\.com)$/i;
 const connectDirect = (h, p, timeoutMs = 10000) => new Promise((resolve, reject) => {
  const s = net.connect({host: h, port: Number(p)});
  const t = setTimeout(() => { try { s.destroy(); } catch {} reject(Error('CDN direct timeout')); }, timeoutMs);
  s.once('connect', () => { clearTimeout(t); resolve(s); });
  s.once('error', e => { clearTimeout(t); reject(e); });
 });

 server.on('connect', (req, clientSocket, head) => {
  const [host, portStr] = String(req.url || '').split(':');
  const targetPort = Number(portStr || 443);
  const connector = STATIC_CDN_RE.test(host) ? connectDirect(host, targetPort) : connectViaUpstreamProxy(proxy, host, targetPort);
  connector
   .then(upstream => {
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head && head.length) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
    upstream.on('error', () => { try { clientSocket.destroy(); } catch {} });
    clientSocket.on('error', () => { try { upstream.destroy(); } catch {} });
   })
   .catch(() => {
    try {
     clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
     clientSocket.destroy();
    } catch {}
   });
 });

 const actualPort = await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, listenHost, () => {
   const addr = server.address();
   resolve(addr.port);
  });
 });
 server.unref?.();
 return {
  server,
  listenHost,
  listenPort: actualPort,
  upstreamUrl,
  close: () => new Promise(r => server.close(() => r()))
 };
}

// 启动本地无密码 HTTP 代理桥接（使 Edge 原生支持带账号密码的 SOCKS5 / HTTP 家宽代理，绝不弹密码框）
export async function ensureLocalProxyBridge(rawProxyUrl) {
 const proxy = parseProxyUrl(rawProxyUrl);
 if (!proxy) return '';
 // 若上游本身就是无账密的 HTTP 代理（例如主控局域网中转 http://192.167.108.121:19443），直接返回免二次桥接，避免重启后随机端口失效
 if ((proxy.protocol === 'http' || proxy.protocol === 'https') && !proxy.username && !proxy.password) {
  return `http://${proxy.host}:${proxy.port}`;
 }
 const key = `${proxy.protocol}://${proxy.username}:${proxy.password}@${proxy.host}:${proxy.port}`;
 if (bridges.has(key)) return bridges.get(key);

 const server = http.createServer((req, res) => {
  let targetUrl;
  try {
   targetUrl = new URL(req.url);
  } catch {
   res.writeHead(400);
   return res.end('Bad proxy request');
  }
  const targetPort = Number(targetUrl.port || 80);
  connectViaUpstreamProxy(proxy, targetUrl.hostname, targetPort)
   .then(upstream => {
    const pathWithQuery = (targetUrl.pathname || '/') + (targetUrl.search || '');
    const headers = [`${req.method} ${pathWithQuery} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
     const k = req.rawHeaders[i], v = req.rawHeaders[i + 1];
     if (/^proxy-/i.test(k)) continue;
     headers.push(`${k}: ${v}`);
    }
    upstream.write(headers.join('\r\n') + '\r\n\r\n');
    req.pipe(upstream);
    upstream.pipe(res.socket || res);
    upstream.on('error', () => { try { res.destroy(); } catch {} });
   })
   .catch(err => {
    res.writeHead(502, {'Content-Type': 'text/plain; charset=utf-8'});
    res.end('Proxy bridge error: ' + err.message);
   });
 });

 const STATIC_CDN_RE = /(?:^|\.)(bytescm\.com|douyinstatic\.com|douyinpic\.com|byteimg\.com|bytednsdoc\.com|pstatp\.com|bdstatic\.com|xhscdn\.com)$/i;
 const connectDirect = (h, p, timeoutMs = 10000) => new Promise((resolve, reject) => {
  const s = net.connect({host: h, port: Number(p)});
  const t = setTimeout(() => { try { s.destroy(); } catch {} reject(Error('CDN direct timeout')); }, timeoutMs);
  s.once('connect', () => { clearTimeout(t); resolve(s); });
  s.once('error', e => { clearTimeout(t); reject(e); });
 });

 server.on('connect', (req, clientSocket, head) => {
  const [host, portStr] = String(req.url || '').split(':');
  const targetPort = Number(portStr || 443);
  const connector = STATIC_CDN_RE.test(host) ? connectDirect(host, targetPort) : connectViaUpstreamProxy(proxy, host, targetPort);
  connector
   .then(upstream => {
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head && head.length) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
    upstream.on('error', () => { try { clientSocket.destroy(); } catch {} });
    clientSocket.on('error', () => { try { upstream.destroy(); } catch {} });
   })
   .catch(() => {
    try {
     clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
     clientSocket.destroy();
    } catch {}
   });
 });

 const localUrl = await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
   const addr = server.address();
   resolve(`http://127.0.0.1:${addr.port}`);
  });
 });
 server.unref?.();
 bridges.set(key, localUrl);
 return localUrl;
}

export function buildSandboxEdgeFlags({localProxyUrl = '', windowSize = '1440,900'} = {}) {
 const flags = [`--window-size=${windowSize}`];
 if (localProxyUrl) {
  flags.push(
   `--proxy-server=${localProxyUrl}`,
   '--proxy-bypass-list=<-loopback>',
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

// 代理出口 IP 与国家属地自检（通过真实代理隧道请求 ip-api.com 校验出口 IP 是否为日本/韩国）
export async function probeAccountProxy(account = {}) {
 const p = normalizeAccountProfile(account);
 const at = new Date().toISOString();
 if (!p.proxyUrl) {
  return {ok: true, mode: 'direct', ip: '本机直连', country: '中国大陆直连', countryCode: 'CN', city: '', isp: '', latencyMs: 0, at};
 }
 const proxy = parseProxyUrl(p.proxyUrl);
 const start = Date.now();
 const sock = await connectViaUpstreamProxy(proxy, 'ip-api.com', 80, 10000);
 return new Promise(resolve => {
  let raw = '';
  const timer = setTimeout(() => {
   try { sock.destroy(); } catch {}
   resolve({ok: false, error: '代理出口 IP 查询超时', at});
  }, 10000);
  sock.on('data', chunk => { raw += chunk.toString('utf8'); });
  sock.on('error', err => {
   clearTimeout(timer);
   resolve({ok: false, error: err.message, at});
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
     resolve({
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
   resolve({ok: false, error: '代理可连通但出口 IP 识别响应异常', at});
  });
  sock.write('GET /json/?fields=status,message,country,countryCode,regionName,city,isp,query&lang=zh-CN HTTP/1.1\r\nHost: ip-api.com\r\nUser-Agent: curl/8.0\r\nConnection: close\r\n\r\n');
 });
}
