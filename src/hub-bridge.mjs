import {DatabaseSync} from 'node:sqlite';
import {buildCodeManifest} from './lan-updater.mjs';
import {DEFAULT_COMMAND_TIMEOUT,prepareHubStorage} from './hub-storage.mjs';
import {hubKeyFingerprint, hubPublicKey, loadHubSigningKey} from './hub-signing.mjs';
import {configureSqlite, immediateTransaction, safeJsonParse} from './storage-utils.mjs';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {createHash, randomBytes} from 'node:crypto';
import {hostname as osHostname, networkInterfaces} from 'node:os';
import path from 'node:path';

function cleanJson(raw) {
 return JSON.parse(String(raw || '{}').replace(/^\uFEFF/, ''));
}

export function detectLanIps() {
 const nets = Object.values(networkInterfaces()).flat().filter(Boolean);
 const ips = nets
  .filter(x => x.family === 'IPv4' && !x.internal && !x.address.startsWith('198.18.') && !x.address.startsWith('169.254.'))
  .map(x => x.address);
 ips.sort((a, b) => {
  const score = ip => ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3;
  return score(a) - score(b);
 });
 return [...new Set(ips)];
}

function isRemoteUrl(rawUrl, localIps = []) {
 if (!rawUrl || typeof rawUrl !== 'string') return false;
 try {
  const h = new URL(rawUrl).hostname.toLowerCase();
  if (!h || /^127\./.test(h) || h === 'localhost' || h === '[::1]') return false;
  if (localIps.includes(h)) return false;
  return true;
 } catch {
  return false;
 }
}

function readDbReportingConfig(root) {
 const dbPath = path.join(process.env.DATA_DIR || path.join(root, 'data'), 'leads.db');
 if (!existsSync(dbPath)) return null;
 let db;
 try {
  db = new DatabaseSync(dbPath, {open: true, readOnly: true});
  const row = db.prepare("SELECT body FROM records WHERE id='reporting-config'").get();
  return row?.body ? JSON.parse(row.body) : null;
 } catch {
  return null;
 } finally {
  try {db?.close();} catch {}
 }
}

export function detectWorkspaceRole(root, reportingConfig = null) {
 if (process.env.LEAD_ROLE === 'client') return 'client';
 if (process.env.LEAD_ROLE === 'master') return 'master';
 const roleFile = path.join(root, 'deployment', 'role.json');
 if (existsSync(roleFile)) {
  try {
   const r = cleanJson(readFileSync(roleFile, 'utf8'));
   if (r.role === 'client') return 'client';
   if (r.role === 'master') return 'master';
  } catch {}
 }
 const localIps = detectLanIps();
 const clientFile = path.join(root, 'deployment', 'client.json');
 if (existsSync(clientFile)) {
  try {
   const cfg = cleanJson(readFileSync(clientFile, 'utf8'));
   if (cfg.role === 'client') return 'client';
   if (cfg.role === 'master') return 'master';
   if (isRemoteUrl(cfg.url, localIps)) return 'client';
  } catch {}
 }
 const effectiveCfg = reportingConfig || readDbReportingConfig(root);
 if (effectiveCfg?.role === 'client') return 'client';
 if (effectiveCfg?.enabled && isRemoteUrl(effectiveCfg?.url, localIps)) return 'client';
 if (isRemoteUrl(reportingConfig?.url, localIps)) return 'client';
 return 'master';
}

export function ensureLocalHubSetup(root, {hubPort = Number(process.env.HUB_PORT || 8780)} = {}) {
 const role = detectWorkspaceRole(root);
 if (role === 'client') return {role: 'client', isMaster: false, hubDir: '', token: '', hubPort};
 const hubDir = process.env.HUB_DATA_DIR || path.join(root, 'hub-data');
 mkdirSync(hubDir, {recursive: true});
 const devicesFile = path.join(hubDir, 'devices.json');
 let creds = {};
 if (existsSync(devicesFile)) {
  try {creds = cleanJson(readFileSync(devicesFile, 'utf8'));} catch {}
 }
 if (typeof creds._localMaster !== 'string' || !creds._localMaster) {
  creds._localMaster = randomBytes(32).toString('hex');
  writeFileSync(devicesFile, JSON.stringify(creds, null, 2), {mode:0o600});
 }
 const deployDir = path.join(root, 'deployment');
 const clientFile = path.join(deployDir, 'client.json');
 let client = {};
 if (existsSync(clientFile)) client=safeJsonParse(readFileSync(clientFile,'utf8').replace(/^\uFEFF/,''));
 if (!existsSync(clientFile) || (!isRemoteUrl(client.url, []) && (client.token!==creds._localMaster || client.deviceId!=='local-master'))) {
  mkdirSync(deployDir, {recursive: true});
  const hostName = osHostname() || '总控主机';
  writeFileSync(clientFile, JSON.stringify({
   ...client,
   role: 'master',
   deviceId: 'local-master',
   deviceName: client.deviceName||hostName + '-主控机',
   url: client.url||`http://127.0.0.1:${hubPort}/api/ingest`,
   logUrl: client.logUrl||`http://127.0.0.1:${hubPort}/api/logs`,
   token: creds._localMaster,
   enabled: true
  }, null, 2), {mode:0o600});
 }
 return {role: 'master', isMaster: true, hubDir, token: creds._localMaster, hubPort};
}

function readLocalAppLogs(dataDir, limit = 80) {
 const file = path.join(dataDir, 'logs', 'app.log');
 if (!existsSync(file)) return [];
 try {
  const lines = readFileSync(file, 'utf8').trim().split(/\r?\n/).filter(Boolean).slice(-limit);
  return lines.map((line, idx) => {
   try {
    const j = JSON.parse(line);
    return {
     id: 'local-' + idx,
     deviceId: 'local',
     deviceName: osHostname() || '本机',
     at: j.at || new Date().toISOString(),
     level: j.level || 'info',
     source: j.source || 'server',
     msg: j.msg || line,
     extra: j.extra
    };
   } catch {
    return {id: 'local-' + idx, deviceId: 'local', deviceName: osHostname() || '本机', at: new Date().toISOString(), level: 'info', source: 'server', msg: line};
   }
  }).reverse();
 } catch {
  return [];
 }
}

export function createHubBridge({root, dataDir, get, put, now}) {
 const isTest = process.env.NODE_ENV === 'test';
 const hubPort = Number(process.env.HUB_PORT || 8780);
 const isMaster = () => detectWorkspaceRole(root, get?.('reporting-config')) === 'master';

 const hubDir = process.env.HUB_DATA_DIR || (isTest ? path.join(dataDir, 'hub-data') : path.join(root, 'hub-data'));
 let db = null;
 let signingFingerprint;
 let manifestCache;

 function localManifest() {
  if(manifestCache&&Date.now()<manifestCache.until)return manifestCache.value;
  let value=null;
  try {
   const {version,bundleHash,fileCount}=buildCodeManifest(root);
   value={version,bundleHash,fileCount};
  } catch {}
  manifestCache={value,until:Date.now()+30000};
  return value;
 }

 function getDb() {
  if (db) return db;
  mkdirSync(hubDir, {recursive: true});
  if (!isTest && isMaster()) ensureLocalHubSetup(root, {hubPort});
  const dbPath = path.join(hubDir, 'hub.db');
  db = new DatabaseSync(dbPath);
  configureSqlite(db);
  db.exec('CREATE TABLE IF NOT EXISTS device_tokens(deviceId TEXT PRIMARY KEY,tokenHash TEXT NOT NULL UNIQUE)');
  db.exec('CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,revision INTEGER,body TEXT,receivedAt TEXT)');
  db.exec('CREATE TABLE IF NOT EXISTS customer_owners(userId TEXT PRIMARY KEY,deviceId TEXT NOT NULL,operationId TEXT NOT NULL,accountId TEXT,state TEXT NOT NULL,updatedAt TEXT NOT NULL)');
  db.exec('CREATE TABLE IF NOT EXISTS shared_config(id TEXT PRIMARY KEY,body TEXT NOT NULL)');
  db.exec('CREATE TABLE IF NOT EXISTS logs(id INTEGER PRIMARY KEY AUTOINCREMENT,deviceId TEXT NOT NULL,deviceName TEXT,at TEXT NOT NULL,receivedAt TEXT NOT NULL,level TEXT,source TEXT,msg TEXT,extra TEXT)');
  db.exec('CREATE INDEX IF NOT EXISTS logs_device_at ON logs(deviceId,at)');
  db.exec('CREATE INDEX IF NOT EXISTS logs_level_at ON logs(level,at)');
  db.exec('CREATE TABLE IF NOT EXISTS heartbeats(deviceId TEXT PRIMARY KEY,deviceName TEXT,version TEXT,hostname TEXT,receivedAt TEXT NOT NULL,body TEXT)');
  db.exec('CREATE TABLE IF NOT EXISTS diagnostics(id INTEGER PRIMARY KEY AUTOINCREMENT,deviceId TEXT NOT NULL,deviceName TEXT,receivedAt TEXT NOT NULL,body TEXT)');
  db.exec('CREATE TABLE IF NOT EXISTS remote_commands(id TEXT PRIMARY KEY,deviceId TEXT NOT NULL,action TEXT NOT NULL,payload TEXT,status TEXT NOT NULL,result TEXT,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL)');
  prepareHubStorage(db);
  return db;
 }

 function assertMaster() {
  if (!isMaster()) throw Error('当前为员工分机模式，无总控台管理权限');
 }

 function getSigningFingerprint() {
  const key=loadHubSigningKey(hubDir);
  return hubKeyFingerprint(hubPublicKey(key));
 }

 function readSharedConfig() {
  assertMaster();
  const r = getDb().prepare("SELECT body FROM shared_config WHERE id='global'").get();
  const c = safeJsonParse(r?.body);
  return {
   teamAccounts: Array.isArray(c.teamAccounts) ? c.teamAccounts : [],
   ignoredUsers: Array.isArray(c.ignoredUsers) ? c.ignoredUsers : [],
   peerKeywords: Array.isArray(c.peerKeywords) ? c.peerKeywords : [],
   webhookUrl: String(c.webhookUrl || ''),
   updateRelease: c.updateRelease || null,
   updatedAt: c.updatedAt || ''
  };
 }

 function saveSharedConfig(b = {}) {
  assertMaster();
  const split = v => (Array.isArray(v) ? v : String(v || '').split(/[\r\n,，;；、]+/)).map(x => String(x || '').trim().slice(0, 120)).filter(Boolean).slice(0, 1000);
  const webhookUrl = String(b.webhookUrl || '').trim().slice(0, 500);
  if (webhookUrl && !/^https?:\/\//i.test(webhookUrl)) throw Error('Webhook 地址无效，需以 http:// 或 https:// 开头');
  const d=getDb();
  const cfg=immediateTransaction(d,()=>{
   const old=readSharedConfig();
   const config={
    teamAccounts: b.teamAccounts===undefined?old.teamAccounts:[...new Set(split(b.teamAccounts))],
    ignoredUsers: b.ignoredUsers===undefined?old.ignoredUsers:[...new Set(split(b.ignoredUsers))],
    peerKeywords: b.peerKeywords===undefined?old.peerKeywords:[...new Set(split(b.peerKeywords))],
    webhookUrl: b.webhookUrl===undefined?old.webhookUrl:webhookUrl,
    updateRelease: b.updateRelease!==undefined?b.updateRelease:old.updateRelease,
    updatedAt: now()
   };
   d.prepare("INSERT OR REPLACE INTO shared_config VALUES('global',?)").run(JSON.stringify(config));
   return config;
  });
  if (typeof get === 'function' && typeof put === 'function') {
   const currentRoster = get('team-roster') || {id: 'team-roster', accounts: [], contactedUserIds: [], contactedCommentIds: []};
   put('config', {...currentRoster, id: 'team-roster', sharedConfig: cfg, updatedAt: cfg.updatedAt});
  }
  return cfg;
 }

 function publishUpdate({note = ''} = {}) {
  assertMaster();
  const m = buildCodeManifest(root);
  const release = {
   version: m.version,
   bundleHash: m.bundleHash,
   fileCount: m.fileCount,
   note: String(note || '主控机一键推送最新代码更新').trim().slice(0, 200),
   publishedAt: now()
  };
  saveSharedConfig({updateRelease: release});
  return release;
 }

 function queryLogs(params = {}) {
  assertMaster();
  const d = getDb();
  const where = [], args = [];
  if (params.device) {where.push('deviceId=?'); args.push(String(params.device));}
  if (params.level) {
   const lv = String(params.level);
   const levels = lv === 'error' ? ['error', 'fatal'] : lv === 'warn' ? ['warn', 'error', 'fatal'] : [lv];
   where.push('level IN (' + levels.map(() => '?').join(',') + ')');
   args.push(...levels);
  }
  if (params.source) {where.push('source=?'); args.push(String(params.source));}
  const rangeMs = Number(params.rangeMs) || 86400000;
  if (rangeMs > 0) {
   where.push('at>=?');
   args.push(new Date(Date.now() - rangeMs).toISOString());
  }
  if (params.q && String(params.q).trim()) {
   const q = '%' + String(params.q).trim() + '%';
   where.push('(msg LIKE ? OR extra LIKE ? OR deviceName LIKE ?)');
   args.push(q, q, q);
  }
  const limit = Math.min(500, Math.max(1, Math.trunc(Number(params.limit)) || 120));
  const rows = d.prepare('SELECT id,deviceId,deviceName,at,receivedAt,level,source,msg,extra FROM logs' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY at DESC,id DESC LIMIT ?').all(...args,limit).map(r => ({
   ...r,
   extra: r.extra ? safeJsonParse(r.extra) : undefined
  }));
  if (!rows.length && !params.device && !params.level && !params.source && !params.q) {
   return readLocalAppLogs(dataDir, Math.min(limit, 80));
  }
  return rows;
 }

 function state() {
  if (!isMaster()) {
   // 员工分机模式：严格隐藏团队设备、其他电脑日志、全局配置与接入密钥
   return {
    enabled: false,
    isMaster: false,
    role: 'client'
   };
  }
  const d = getDb();
  const since24h = new Date(Date.now() - 86400000).toISOString();
  const logCounts = Object.fromEntries(
   d.prepare("SELECT deviceId,COUNT(*) totalLogs,SUM(level IN ('error','fatal')) errors,SUM(level='warn') warns,MAX(CASE WHEN level IN ('error','fatal') THEN at END) lastErrorAt FROM logs WHERE at>=? GROUP BY deviceId")
    .all(since24h)
    .map(r => [r.deviceId, r])
  );
  const hbMap = new Map();
  for (const r of d.prepare('SELECT * FROM heartbeats ORDER BY receivedAt DESC').all()) {
   const body = safeJsonParse(r.body);
   hbMap.set(r.deviceId, {...r, body});
  }
  const devMap = new Map();
  for (const r of d.prepare('SELECT id,revision,body,receivedAt FROM devices ORDER BY receivedAt DESC').all()) {
   const parsed = safeJsonParse(r.body);
   devMap.set(r.id, {deviceId: r.id, revision: r.revision, receivedAt: r.receivedAt, payload: parsed});
  }
  const allIds = new Set([...hbMap.keys(), ...devMap.keys()]);
  const devices = [];
  let totalComments = 0, totalVerified = 0, totalDms = 0, totalReplies = 0, totalAdded = 0, totalValuable = 0, totalRequests = 0, totalErrors24h = 0, totalWarns24h = 0;

  for (const id of allIds) {
   const hb = hbMap.get(id);
   const dev = devMap.get(id);
   const data = dev?.payload?.data || {};
   const events = Array.isArray(data.events) ? data.events : [];
   const collections = Array.isArray(data.collections) ? data.collections : [];
   const accounts = Array.isArray(data.accounts) ? data.accounts : [];
   const comments = events.filter(e => e.action === '评论成功').length;
   const verified = events.filter(e => e.action === '评论成功' && e.source === '平台核验').length;
   const dms = events.filter(e => e.action === '私信成功').length;
   const replies = events.filter(e => e.action === '收到回复').length;
   const requests = collections.reduce((n, j) => n + (Number(j.requests) || 0), 0);
   const added = collections.reduce((n, j) => n + (Number(j.added) || 0), 0);
   const valuable = collections.reduce((n, j) => n + (Number(j.valuable) || 0), 0);
   const errors24h = Number(logCounts[id]?.errors || 0);
   const warns24h = Number(logCounts[id]?.warns || 0);
   const logs24h = Number(logCounts[id]?.totalLogs || 0);
   const receivedAt = [hb?.receivedAt, dev?.receivedAt].filter(Boolean).sort().at(-1) || '';
   const online = receivedAt ? (Date.now() - Date.parse(receivedAt) < 600000) : false;
   const logStats = hb?.body?.logStats || null;
   const logUploadRate = Number.isFinite(Number(logStats?.successRate)) ? Number(logStats.successRate) : (hb || logs24h > 0 ? 100 : 0);

   totalComments += comments;
   totalVerified += verified;
   totalDms += dms;
   totalReplies += replies;
   totalAdded += added;
   totalValuable += valuable;
   totalRequests += requests;
   totalErrors24h += errors24h;
   totalWarns24h += warns24h;

   devices.push({
    deviceId: id,
    deviceName: hb?.deviceName || dev?.payload?.deviceName || id.slice(0, 8),
    hostname: hb?.hostname || '',
    version: hb?.version || '',
    receivedAt,
    online,
    revision: dev?.revision || 0,
    errors24h,
    warns24h,
    logs24h,
    logUploadRate,
    logStats,
    lastErrorAt: logCounts[id]?.lastErrorAt || null,
    xhs: hb?.body?.xhs || null,
    douyin: hb?.body?.douyin || null,
    network: hb?.body?.network || null,
    workflow: hb?.body?.workflow || null,
    queues: hb?.body?.queues || null,
    accounts: accounts.map(a => ({name: a.name, operator: a.operator, platform: a.platform || 'xhs', status: a.status})),
    stats: {comments, verified, dms, replies, requests, added, valuable}
   });
  }

  devices.sort((a, b) => Number(b.online) - Number(a.online) || String(b.receivedAt).localeCompare(String(a.receivedAt)));

  const diagnostics = d.prepare('SELECT id,deviceId,deviceName,receivedAt,body FROM diagnostics ORDER BY id DESC LIMIT 10').all().map(r => {
   const body = safeJsonParse(r.body);
   return {id: r.id, deviceId: r.deviceId, deviceName: r.deviceName, receivedAt: r.receivedAt, note: body.note || '', network: body.network, recentFailures: body.recentFailures || [], truncated:body.truncated===true};
  });

  const lockedCount = d.prepare('SELECT COUNT(*) c FROM customer_owners').get()?.c || 0;
  const lanIps = detectLanIps();
  const primaryHost = lanIps[0] || '127.0.0.1';
  const clientConfigTemplate = JSON.stringify({
   role: 'client',
   deviceName: '运营分机-请改名',
   url: `http://${primaryHost}:${hubPort}/api/ingest`,
   hubFingerprint: signingFingerprint ||= getSigningFingerprint(),
   enabled: false
  }, null, 2);

  const avgLogRate = devices.length ? Math.round(devices.reduce((acc, x) => acc + (x.logUploadRate ?? 100), 0) / devices.length) : 100;
  return {
   enabled: true,
   isMaster: true,
   role: 'master',
   hubId: ensureHubId(),
   hubFingerprint: signingFingerprint,
   pairCode: getPairCode({autoCreate: true}),
   port: hubPort,
   lanIps,
   primaryHost,
   ingestUrl: `http://${primaryHost}:${hubPort}/api/ingest`,
   logUrl: `http://${primaryHost}:${hubPort}/api/logs`,
   clientConfigTemplate,
   lockedCount,
   devices,
   totals: {
    devicesTotal: devices.length,
    devicesOnline: devices.filter(x => x.online).length,
    logUploadRate: avgLogRate,
    comments: totalComments,
    verifiedComments: totalVerified,
    dms: totalDms,
    replies: totalReplies,
    added: totalAdded,
    valuable: totalValuable,
    requests: totalRequests,
    errors24h: totalErrors24h,
    warns24h: totalWarns24h
   },
   sharedConfig: readSharedConfig(),
   localManifest: localManifest(),
   autoTeamAccounts: (() => {
    const map = new Map();
    const putA = (platformId, name, platform = 'xhs', deviceName = '') => {
     const pid = String(platformId || '').trim(), nick = String(name || '').trim();
     if (!pid && !nick) return;
     map.set((pid || nick).toLowerCase(), {platformId: pid, name: nick || pid, platform: platform === 'douyin' ? 'douyin' : 'xhs', deviceName});
    };
    try {
     d.exec('CREATE TABLE IF NOT EXISTS team_accounts(key TEXT PRIMARY KEY,platform TEXT,platformId TEXT,name TEXT,deviceName TEXT,lastSeenAt TEXT NOT NULL)');
     for (const t of d.prepare('SELECT platform,platformId,name,deviceName FROM team_accounts ORDER BY lastSeenAt DESC LIMIT 200').all()) putA(t.platformId, t.name, t.platform, t.deviceName);
    } catch {}
    for (const dev of devices) {
     if (dev.xhs?.loggedIn) putA(dev.xhs.platformId, dev.xhs.username, 'xhs', dev.deviceName);
     if (dev.douyin?.loggedIn) putA(dev.douyin.platformId, dev.douyin.username, 'douyin', dev.deviceName);
     for (const a of dev.accounts || []) putA(a.platformId, a.name, a.platform || (String(a.platformId || '').startsWith('dy:') ? 'douyin' : 'xhs'), dev.deviceName);
    }
    return [...map.values()];
   })(),
   recentLogs: queryLogs({limit: 60}),
   diagnostics
  };
 }

 function ensureHubId() {
  if (!isMaster()) return '';
  const f = path.join(hubDir, 'hub-id.json');
  try {
   if (existsSync(f)) {
    const id = cleanJson(readFileSync(f, 'utf8'))?.hubId;
    if (id) return String(id);
   }
  } catch {}
  const hubId = 'hub-' + randomBytes(6).toString('hex');
  try { mkdirSync(hubDir, {recursive: true}); writeFileSync(f, JSON.stringify({hubId, createdAt: now()}, null, 2)); } catch {}
  return hubId;
 }

 function randomSixDigits() {
  return String(100000 + (randomBytes(4).readUInt32BE(0) % 900000));
 }

 function getPairCode({autoCreate = true} = {}) {
  if (!isMaster()) return null;
  const f = path.join(hubDir, 'pair-code.json');
  let saved = null;
  try { if (existsSync(f)) saved = cleanJson(readFileSync(f, 'utf8')); } catch {}
  if (!saved && autoCreate) return rotatePairCode({ttlHours: 24});
  if (!saved) return {active: false, enabled: false, code: '', createdAt: '', expiresAt: '', ttlHours: 24, neverExpires: false, expired: false};
  const neverExpires = Number(saved.ttlHours) === 0 || !saved.expiresAt;
  const expired = Boolean(!neverExpires && saved.expiresAt && Date.parse(saved.expiresAt) <= Date.now());
  const active = Boolean(saved.enabled && !expired && saved.code);
  return {
   active,
   enabled: active,
   code: active ? String(saved.code) : '',
   createdAt: saved.createdAt || saved.updatedAt || '',
   expiresAt: neverExpires ? '' : (saved.expiresAt || ''),
   ttlHours: Number(saved.ttlHours ?? 24),
   neverExpires: Boolean(saved.enabled && neverExpires),
   expired
  };
 }

 function rotatePairCode({ttlHours = 24} = {}) {
  if (!isMaster()) throw Error('仅主控机可生成配对码');
  const hrs = Number(ttlHours);
  const validHrs = Number.isFinite(hrs) && hrs >= 0 ? Math.min(8760, hrs) : 24;
  const code = randomSixDigits();
  const createdAt = now();
  const neverExpires = validHrs === 0;
  const expiresAt = neverExpires ? '' : new Date(Date.now() + validHrs * 3600000).toISOString();
  const payload = {enabled: true, code, ttlHours: validHrs, createdAt, expiresAt, updatedAt: createdAt};
  mkdirSync(hubDir, {recursive: true});
  writeFileSync(path.join(hubDir, 'pair-code.json'), JSON.stringify(payload, null, 2));
  return {...payload, active: true, neverExpires, expired: false};
 }

 function closePairCode() {
  if (!isMaster()) throw Error('仅主控机可关闭配对接入');
  const ts = now();
  const payload = {enabled: false, code: '', ttlHours: 24, createdAt: ts, expiresAt: '', updatedAt: ts};
  mkdirSync(hubDir, {recursive: true});
  writeFileSync(path.join(hubDir, 'pair-code.json'), JSON.stringify(payload, null, 2));
  return {...payload, active: false, neverExpires: false, expired: false};
 }

 function pruneOfflineDevices() {
  if (!isMaster()) return {ok: false, removed: 0};
  const d = getDb();
  const cutoff = Date.now() - 5 * 60000;
  const rows = d.prepare('SELECT id, receivedAt FROM devices').all();
  const hbRows = d.prepare('SELECT deviceId, receivedAt FROM heartbeats').all();
  const hbMap = new Map(hbRows.map(r => [r.deviceId, r.receivedAt]));
  const allIds = new Set([...rows.map(r => r.id), ...hbRows.map(r => r.deviceId)]);
  const devMap = new Map(rows.map(r => [r.id, r.receivedAt]));
  const offlineIds = [...allIds].filter(id => {
   const t = Math.max(Date.parse(devMap.get(id) || 0) || 0, Date.parse(hbMap.get(id) || 0) || 0);
   return !t || t < cutoff;
  });
  if (!offlineIds.length) return {ok: true, removed: 0};
  const delDev = d.prepare('DELETE FROM devices WHERE id = ?');
  const delHb = d.prepare('DELETE FROM heartbeats WHERE deviceId = ?');
  const delLog = d.prepare('DELETE FROM logs WHERE deviceId = ?');
  const delDiag = d.prepare('DELETE FROM diagnostics WHERE deviceId = ?');
  for (const id of offlineIds) {
   delDev.run(id);
   try { delHb.run(id); } catch {}
   try { delLog.run(id); } catch {}
   try { delDiag.run(id); } catch {}
  }
  return {ok: true, removed: offlineIds.length};
 }

 async function dispatchRemoteCommand({deviceId, action, payload = {}, timeoutMs = DEFAULT_COMMAND_TIMEOUT} = {}) {
  assertMaster();
  const devId = String(deviceId || '').trim();
  const act = String(action || '').trim();
  if (!devId || !act) throw Error('缺少目标分机 ID 或远程指令类型');
  const d = getDb();
  const id = 'cmd-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const at = now();
  const deadline = Date.now() + (Number.isSafeInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=2147483647?timeoutMs:DEFAULT_COMMAND_TIMEOUT);
  d.prepare('INSERT INTO remote_commands(id,deviceId,action,payload,status,result,createdAt,updatedAt,expiresAt) VALUES(?,?,?,?,?,?,?,?,?)').run(id, devId, act, JSON.stringify(payload || {}), 'pending', '{}', at, at,new Date(deadline).toISOString());
  while (Date.now() < deadline) {
   await new Promise(r => setTimeout(r, Math.min(450,Math.max(0,deadline-Date.now()))));
   const row = d.prepare('SELECT * FROM remote_commands WHERE id=?').get(id);
   if (row && (row.status === 'done' || row.status === 'failed')) {
    let parsed = {};
    try { parsed = JSON.parse(row.result || '{}'); } catch {}
    if (row.status === 'failed') throw Error(parsed?.error || '分机执行远程指令失败');
    return {ok: true, id, deviceId: devId, action: act, status: row.status, result: parsed};
   }
  }
  d.prepare("UPDATE remote_commands SET status='timeout',updatedAt=? WHERE id=? AND status='pending'").run(now(),id);
  throw Error('等待分机响应超时（请确认该运营分机当前在线且已同步至最新热更新版本）');
 }

 function issueClientConfig({deviceId = '', deviceName = '运营分机'} = {}) {
  assertMaster();
  const d = getDb();
  const devId = String(deviceId || '').trim() || ('client-' + randomBytes(6).toString('hex'));
  const token = randomBytes(32).toString('hex');
  const hash = createHash('sha256').update(token).digest('hex');
  d.prepare('INSERT OR REPLACE INTO device_tokens(deviceId,tokenHash) VALUES(?,?)').run(devId, hash);
  const lanIps = detectLanIps();
  const primaryHost = lanIps[0] || '127.0.0.1';
  const pubKey = hubPublicKey(loadHubSigningKey(hubDir));
  const fp = hubKeyFingerprint(pubKey);
  return {
   role: 'client',
   deviceId: devId,
   deviceName: String(deviceName || '运营分机').slice(0, 100),
   url: `http://${primaryHost}:${hubPort}/api/ingest`,
   logUrl: `http://${primaryHost}:${hubPort}/api/logs`,
   token,
   hubId: ensureHubId(),
   hubPublicKey: pubKey,
   hubFingerprint: fp,
   enabled: true
  };
 }

 return {state, queryLogs, saveSharedConfig, readSharedConfig, publishUpdate, pruneOfflineDevices, dispatchRemoteCommand, issueClientConfig, ensureHubId, getPairCode, rotatePairCode, closePairCode, isMaster, close:()=>{db?.close();db=null;}};
}
