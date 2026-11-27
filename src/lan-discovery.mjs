// 零配置局域网 UDP 自动发现模块（纯 Node 24 原生 dgram，零依赖）
// 主控机广播地址提示，分机须经人工核对后配对。
import dgram from 'node:dgram';
import {hostname as osHostname, networkInterfaces} from 'node:os';
import {isLocalOrLan} from './reporting-url.mjs';

const DEFAULT_UDP_PORT = Number(process.env.LEAD_LAN_DISCOVERY_PORT || 48780);
const APP_TAG = 'lead-workspace-lan-v1';

function broadcastTargets() {
 const targets = new Set(['255.255.255.255']);
 try {
  for (const list of Object.values(networkInterfaces())) {
   for (const item of list || []) {
    if (!item || item.family !== 'IPv4' || item.internal) continue;
    if (item.address.startsWith('198.18.') || item.address.startsWith('169.254.')) continue;
    const ipParts = item.address.split('.').map(Number);
    const maskParts = (item.netmask || '255.255.255.0').split('.').map(Number);
    if (ipParts.length === 4 && maskParts.length === 4) {
     const bcast = ipParts.map((p, i) => (p | (~maskParts[i] & 255)) & 255).join('.');
     targets.add(bcast);
    }
   }
  }
 } catch {}
 return [...targets];
}

export function createLanDiscovery({
 role = 'client',
 hubId = '',
 hubPort = 8780,
 hubName = osHostname(),
 deviceId = '',
 deviceName = osHostname(),
 getLanIps = () => [],
 getPairOpen = () => false,
 getClientMeta = () => ({}),
 onHubFound = null,
 log = () => {},
 udpPort = DEFAULT_UDP_PORT,
 disabled = process.env.NODE_ENV === 'test' || process.env.LEAD_NO_LAN_DISCOVERY === '1'
} = {}) {
 let socket = null;
 let beaconTimer = null;
 const discoveredHubs = new Map(); // hubId -> { hubId, hubName, ip, port, pairOpen, seenAt }
 const discoveredPeers = new Map(); // deviceId -> { deviceId, deviceName, ip, paired, hubId, xhsLoggedIn, dyLoggedIn, seenAt }

 function sendBroadcast(payload) {
  if (!socket) return;
  const buf = Buffer.from(JSON.stringify({...payload, app: APP_TAG, ts: Date.now()}));
  for (const addr of broadcastTargets()) {
   try { socket.send(buf, 0, buf.length, udpPort, addr); } catch {}
  }
 }

 function sendUnicast(payload, ip, port) {
  if (!socket || !ip) return;
  const buf = Buffer.from(JSON.stringify({...payload, app: APP_TAG, ts: Date.now()}));
  try { socket.send(buf, 0, buf.length, port || udpPort, ip); } catch {}
 }

 function broadcastHubBeacon() {
  if (role !== 'master' || !hubId) return;
  sendBroadcast({
   type: 'hub-beacon',
   hubId,
   hubPort,
   hubName,
   lanIps: getLanIps(),
   pairOpen: !!getPairOpen()
  });
 }

 function pruneStale() {
  const now = Date.now();
  for (const [k, v] of discoveredHubs) if (now - v.seenAt > 20000) discoveredHubs.delete(k);
  for (const [k, v] of discoveredPeers) if (now - v.seenAt > 30000) discoveredPeers.delete(k);
 }

 function start() {
  if (disabled || socket) return;
  try {
   const listeningSocket = socket = dgram.createSocket({type: 'udp4', reuseAddr: true});
   socket.on('error', err => {
    log('warn', 'lan', '局域网自动发现端口监听失败（不影响正常业务）：' + err.message);
    if(socket===listeningSocket)stop();
   });
   socket.on('message', (msg, rinfo) => {
    let data;
    try { data = JSON.parse(msg.toString('utf8')); } catch { return; }
    if (data?.app !== APP_TAG) return;
    const remoteIp = rinfo.address;
    if (!remoteIp || !isLocalOrLan(remoteIp)) return;

    if (role === 'client' && data.type === 'hub-beacon' && data.hubId) {
     const port = Number(data.hubPort || 8780);
     if (!Number.isInteger(port) || port < 1 || port > 65535) return;
     const hub = {
      hubId: String(data.hubId).slice(0, 200),
      hubName: String(data.hubName || remoteIp).slice(0, 100),
      ip: remoteIp,
      port,
      pairOpen: !!data.pairOpen,
      seenAt: Date.now()
     };
     if (!discoveredHubs.has(hub.hubId) && discoveredHubs.size >= 100) discoveredHubs.delete(discoveredHubs.keys().next().value);
     discoveredHubs.set(hub.hubId, hub);
     if (typeof onHubFound === 'function') {
      try { onHubFound(hub); } catch {}
     }
    } else if (role === 'client' && data.type === 'hub-scan') {
     const meta = getClientMeta() || {};
     sendUnicast({
      type: 'peer-reply',
      deviceId: meta.deviceId || deviceId || osHostname(),
      deviceName: meta.deviceName || deviceName || osHostname(),
      hostname: osHostname(),
      paired: !!meta.paired,
      hubId: meta.hubId || '',
      xhsLoggedIn: !!meta.xhsLoggedIn,
      dyLoggedIn: !!meta.dyLoggedIn
     }, remoteIp, rinfo.port);
    } else if (role === 'master' && data.type === 'peer-reply' && data.deviceId) {
     if (discoveredPeers.size >= 200 && !discoveredPeers.has(String(data.deviceId))) return;
     discoveredPeers.set(String(data.deviceId), {
      deviceId: String(data.deviceId),
      deviceName: String(data.deviceName || remoteIp),
      hostname: String(data.hostname || ''),
      ip: remoteIp,
      paired: !!data.paired,
      hubId: String(data.hubId || ''),
      xhsLoggedIn: !!data.xhsLoggedIn,
      dyLoggedIn: !!data.dyLoggedIn,
      seenAt: Date.now()
     });
    } else if (role === 'master' && data.type === 'client-probe') {
     sendUnicast({
      type: 'hub-beacon',
      hubId,
      hubPort,
      hubName,
      lanIps: getLanIps(),
      pairOpen: !!getPairOpen()
     }, remoteIp, rinfo.port);
    }
   });
   socket.bind(udpPort, () => {
    if(socket!==listeningSocket)return;
    try { socket.setBroadcast(true); } catch {}
    if (role === 'master') {
     broadcastHubBeacon();
     beaconTimer = setInterval(() => { pruneStale(); broadcastHubBeacon(); }, 3500);
     beaconTimer.unref();
    } else {
     // 分机启动时主动广播一次探测包，1 秒内立刻发现主控机
     sendBroadcast({type: 'client-probe'});
     beaconTimer = setInterval(pruneStale, 10000);
     beaconTimer.unref();
    }
   });
  } catch (err) {
   stop();
   log('warn', 'lan', '局域网自动发现初始化跳过：' + err.message);
  }
 }

 async function scanPeers(waitMs = 1800) {
  if (role !== 'master') throw Error('仅主控机可扫描局域网设备');
  discoveredPeers.clear();
  if (socket) sendBroadcast({type: 'hub-scan', hubId});
  await new Promise(r => setTimeout(r, waitMs));
  pruneStale();
  return [...discoveredPeers.values()].sort((a, b) => Number(a.paired) - Number(b.paired));
 }

 function probeHubs() {
  if (role === 'client' && socket) sendBroadcast({type: 'client-probe'});
 }

 function stop() {
  if (beaconTimer) clearInterval(beaconTimer);
  beaconTimer = null;
  try { socket?.close(); } catch {}
  socket = null;
 }

 function state() {
  pruneStale();
  return {
   enabled: !disabled,
   role,
   discoveredHubs: role === 'client' ? [...discoveredHubs.values()] : [],
   peers: role === 'master' ? [...discoveredPeers.values()] : []
  };
 }

 return {start, stop, scanPeers, probeHubs, state};
}
