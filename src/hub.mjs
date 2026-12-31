import {applyDelta} from './sync-protocol.mjs';
import {prepareHubStorage,takePendingCommands} from './hub-storage.mjs';
import {onServiceShutdown,listenForShutdown} from './service-lifecycle.mjs';
import {buildCodeManifest,readAllowedUpdateFile} from './lan-updater.mjs';
import {startProxyRelayServer,parseProxyUrl} from './account-sandbox.mjs';
import {equalSecret, localHubAdmin, validateSameOrigin} from './http-guard.mjs';
import {createPairingCipher, hubPublicKey, loadHubSigningKey, signHubPayload, validHubNonce} from './hub-signing.mjs';
import {boundedJson, configureSqlite, immediateTransaction, safeJsonParse} from './storage-utils.mjs';
import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {existsSync,mkdirSync,readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomBytes} from 'node:crypto';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),dir=process.env.HUB_DATA_DIR||path.join(root,'hub-data');mkdirSync(dir,{recursive:true});
const devicesFile=path.join(dir,'devices.json');
const signingKey=loadHubSigningKey(dir),pairingKey=loadHubSigningKey(dir,{pairing:true});
const publicKey=hubPublicKey(signingKey),pairingPublicKey=hubPublicKey(pairingKey);
const db=new DatabaseSync(path.join(dir,'hub.db'));
configureSqlite(db);
db.exec('CREATE TABLE IF NOT EXISTS device_tokens(deviceId TEXT PRIMARY KEY,tokenHash TEXT NOT NULL UNIQUE)');
db.exec('CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,revision INTEGER,body TEXT,receivedAt TEXT)');
db.exec('CREATE TABLE IF NOT EXISTS customer_owners(userId TEXT PRIMARY KEY,deviceId TEXT NOT NULL,operationId TEXT NOT NULL,accountId TEXT,state TEXT NOT NULL,updatedAt TEXT NOT NULL)');
function rememberContacts(deviceId,data){
 const leads=new Map((Array.isArray(data?.leads)?data.leads:[]).filter(Boolean).map(lead=>[lead.id,lead]));
 const upsert=db.prepare("INSERT INTO customer_owners VALUES(?,?,?,?,?,?) ON CONFLICT(userId) DO UPDATE SET state='attempted' WHERE customer_owners.deviceId=excluded.deviceId AND customer_owners.operationId=excluded.operationId");
 const at=new Date().toISOString();
 for(const x of Array.isArray(data?.executions)?data.executions:[]){
  if(!x)continue;
  const lead=leads.get(x.leadId);
  const userId=x.target?.userId||lead?.userId;
  const commentId=x.target?.commentId||lead?.commentId||'';
  if(x.sendPhase==='preflight'||x.sendPhase==='coordinating')continue;
  const operationId=x.taskId||x.id;
  if(typeof userId!=='string'||typeof operationId!=='string'||!userId||!operationId||!['发送中','结果未知','执行器报告成功','已核验成功'].includes(x.status))continue;
  upsert.run(userId,deviceId,operationId,String(x.accountId||''),'attempted',at);
  if(typeof commentId==='string'&&commentId)upsert.run('comment:'+commentId,deviceId,operationId,String(x.accountId||''),'attempted',at);
 }
}
db.exec('CREATE TABLE IF NOT EXISTS shared_config(id TEXT PRIMARY KEY,body TEXT NOT NULL)');
db.exec('CREATE TABLE IF NOT EXISTS remote_commands(id TEXT PRIMARY KEY,deviceId TEXT NOT NULL,action TEXT NOT NULL,payload TEXT,status TEXT NOT NULL,result TEXT,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL)');
db.exec('CREATE TABLE IF NOT EXISTS proxy_relays(id TEXT PRIMARY KEY,name TEXT NOT NULL,port INTEGER NOT NULL,upstreamUrl TEXT NOT NULL,enabled INTEGER NOT NULL,updatedAt TEXT NOT NULL)');
const activeRelays=new Map();
let hubStopping=false;
function listProxyRelays(){
 return db.prepare('SELECT id,name,port,upstreamUrl,enabled,updatedAt FROM proxy_relays ORDER BY port ASC').all().map(r=>({
  ...r,
  enabled:Boolean(r.enabled),
  running:activeRelays.has(r.id),
  listenPort:activeRelays.get(r.id)?.listenPort||r.port
 }));
}
const STATIC_MEDIA_CDN_RE=/(?:^|\.)(bytescm\.com|douyinstatic\.com|douyinpic\.com|byteimg\.com|bytednsdoc\.com|pstatp\.com|bdstatic\.com|xhscdn\.com|douyinvod\.com|douyincdn\.com|bytevcloudcdn\.com|bytegoofy\.com)$/i;
async function applyProxyRelay(row){
 const prev=activeRelays.get(row.id);
 if(prev){try{await prev.close();}catch{}activeRelays.delete(row.id);}
 if(!row.enabled)return {ok:true,running:false};
 const relayHost=process.env.HUB_PROXY_RELAY_HOST||(process.env.HUB_HOST==='127.0.0.1'?'127.0.0.1':'0.0.0.0');
 const relayToken=process.env.HUB_PROXY_RELAY_TOKEN||'';
 const srv=await startProxyRelayServer({upstreamUrl:row.upstreamUrl,listenPort:Number(row.port),
  listenHost:relayHost,proxyToken:relayToken,allowLanNoAuth:!relayToken,
  directForHost:host=>STATIC_MEDIA_CDN_RE.test(host)});
 if(hubStopping){await srv.close();return {ok:true,running:false};}
 activeRelays.set(row.id,srv);
 return {ok:true,running:true,listenPort:srv.listenPort};
}
async function restoreProxyRelays(){
 for(const r of db.prepare('SELECT * FROM proxy_relays WHERE enabled=1').all()){
  try{await applyProxyRelay(r);}catch(e){console.error(`局域网代理中转 ${r.name}(:${r.port}) 启动失败：`+e.message);}
 }
}
db.exec('CREATE TABLE IF NOT EXISTS team_accounts(key TEXT PRIMARY KEY,platform TEXT,platformId TEXT,name TEXT,deviceName TEXT,lastSeenAt TEXT NOT NULL)');
const GENERIC_ACC_NAMES=new Set(['抖音已登录账号','抖音账号','小红书账号','本机运营','同步账号','测试账号','未登录']);
function rememberTeamAccount({platform='xhs',platformId='',name='',deviceName=''}={}){
 const pid=String(platformId||'').trim().slice(0,120);
 const nick=String(name||'').trim().slice(0,120);
 const cleanNick=GENERIC_ACC_NAMES.has(nick)?'':nick;
 if(!pid&&!cleanNick)return;
 const key=(pid||cleanNick).toLowerCase();
 db.prepare('INSERT INTO team_accounts(key,platform,platformId,name,deviceName,lastSeenAt) VALUES(?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET platform=COALESCE(NULLIF(excluded.platform,\'\'),team_accounts.platform),platformId=COALESCE(NULLIF(excluded.platformId,\'\'),team_accounts.platformId),name=COALESCE(NULLIF(excluded.name,\'\'),team_accounts.name),deviceName=COALESCE(NULLIF(excluded.deviceName,\'\'),team_accounts.deviceName),lastSeenAt=excluded.lastSeenAt').run(key,platform==='douyin'?'douyin':'xhs',pid,cleanNick,String(deviceName||'').slice(0,80),new Date().toISOString());
}
db.exec('CREATE TABLE IF NOT EXISTS shared_hot_posts(feedId TEXT PRIMARY KEY,platform TEXT NOT NULL,xsecToken TEXT,title TEXT,language TEXT,submittedBy TEXT,maxTeamComments INTEGER,updatedAt TEXT NOT NULL)');
function detectLang(text){
 const s=String(text||'');
 const ko=/韩语|韩文|四十音|收音|TOPIK|延世|首尔大|赴韩/i.test(s);
 const ja=/日语|五十音|JLPT|EJU|赴日|考研日语|\bN[1-5]\b/i.test(s);
 if(ko&&!ja)return 'ko';
 if(ja&&!ko)return 'ja';
 return 'all';
}
function upsertSharedHotPost(p={}){
 const feedId=String(p.feedId||'').trim().slice(0,120);
 if(!feedId)return null;
 const old=db.prepare('SELECT * FROM shared_hot_posts WHERE feedId=?').get(feedId);
 const platform=p.platform==='douyin'?'douyin':(old?.platform||'xhs');
 const xsecToken=String(p.xsecToken||'').trim()||old?.xsecToken||'';
 const title=String(p.title||'').trim().slice(0,120)||old?.title||feedId;
 const reqLang=['ja','ko','all'].includes(p.language)?p.language:'';
 const language=reqLang||(old?.language&&old.language!=='all'?old.language:detectLang(title));
 const submittedBy=old?.submittedBy||String(p.submittedBy||p.deviceName||'团队成员').trim().slice(0,60);
 const maxRaw=p.maxTeamComments!==undefined&&p.maxTeamComments!==''?Number(p.maxTeamComments):(old?.maxTeamComments??6);
 const maxTeamComments=Number.isInteger(maxRaw)&&maxRaw>=0&&maxRaw<=50?maxRaw:6;
 const updatedAt=new Date().toISOString();
 db.prepare('INSERT OR REPLACE INTO shared_hot_posts VALUES(?,?,?,?,?,?,?,?)').run(feedId,platform,xsecToken,title,language,submittedBy,maxTeamComments,updatedAt);
 return {feedId,platform,xsecToken,title,language,submittedBy,maxTeamComments,updatedAt};
}
function listSharedHotPosts(){
 const counts=new Map();
 for(const r of db.prepare('SELECT body FROM devices').all()){
  try{
   const execs=safeJsonParse(r.body).data?.executions||[];
   for(const x of execs){
    const fid=String(x?.target?.feedId||x?.feedId||'');
    if(!fid||x.sendPhase==='preflight'||x.sendPhase==='coordinating')continue;
    if(!['发送中','结果未知','执行器报告成功','已核验成功'].includes(x.status))continue;
    counts.set(fid,(counts.get(fid)||0)+1);
   }
  }catch{}
 }
 return db.prepare('SELECT * FROM shared_hot_posts ORDER BY updatedAt DESC LIMIT 200').all().map(r=>({
  ...r,
  teamCommentCount:counts.get(r.feedId)||0
 }));
}
function readSharedConfig(){
 const r=db.prepare("SELECT body FROM shared_config WHERE id='global'").get();
 const c=safeJsonParse(r?.body);
 return {teamAccounts:Array.isArray(c.teamAccounts)?c.teamAccounts:[],ignoredUsers:Array.isArray(c.ignoredUsers)?c.ignoredUsers:[],peerKeywords:Array.isArray(c.peerKeywords)?c.peerKeywords:[],webhookUrl:String(c.webhookUrl||''),updateRelease:c.updateRelease||null,updatedAt:c.updatedAt||''};
}
function saveSharedConfig(b){
 const old=readSharedConfig();
 const split=v=>(Array.isArray(v)?v:String(v||'').split(/[\r\n,，;；、]+/)).map(x=>String(x||'').trim().slice(0,120)).filter(Boolean).slice(0,1000);
 const webhookUrl=String(b.webhookUrl||'').trim().slice(0,500);
 if(webhookUrl&&!/^https?:\/\//i.test(webhookUrl))throw Error('Webhook 地址无效');
 const cfg={teamAccounts:[...new Set(split(b.teamAccounts))],ignoredUsers:[...new Set(split(b.ignoredUsers))],peerKeywords:[...new Set(split(b.peerKeywords))],webhookUrl,updateRelease:b.updateRelease!==undefined?b.updateRelease:old.updateRelease,updatedAt:new Date().toISOString()};
 db.prepare("INSERT OR REPLACE INTO shared_config VALUES('global',?)").run(JSON.stringify(cfg));
 return cfg;
}
function buildTeamRoster(excludeDeviceId=''){
 const accMap=new Map();
 const putAcc=(platformId,name,platform='xhs',deviceName='')=>{
  const pid=String(platformId||'').trim(),nick=GENERIC_ACC_NAMES.has(String(name||'').trim())?'':String(name||'').trim();
  if(!pid&&!nick)return;
  accMap.set((pid||nick).toLowerCase(),{platformId:pid,name:nick,platform:platform==='douyin'?'douyin':'xhs',deviceName:String(deviceName||'')});
 };
 for(const t of db.prepare('SELECT platform,platformId,name,deviceName FROM team_accounts ORDER BY lastSeenAt DESC LIMIT 500').all()){
  putAcc(t.platformId,t.name,t.platform,t.deviceName);
 }
 const deviceAccounts=db.prepare("SELECT json_extract(body,'$.data.accounts') accounts,json_extract(body,'$.deviceName') deviceName FROM devices WHERE id=? AND json_valid(body)");
 const currentDevices=new Set();
 for(const row of db.prepare('SELECT id,revision,receivedAt FROM devices').all()){
  currentDevices.add(row.id);
  let cached=rosterDeviceAccounts.get(row.id);
  if(!cached||cached.revision!==row.revision||cached.receivedAt!==row.receivedAt){
   const snapshot=deviceAccounts.get(row.id);
   cached={...row,accounts:safeJsonParse(snapshot?.accounts,[]),deviceName:snapshot?.deviceName};
   rosterDeviceAccounts.set(row.id,cached);
  }
  if(Array.isArray(cached.accounts))for(const a of cached.accounts)if(a)putAcc(a.platformId,a.name,a.platform||(String(a.platformId||'').startsWith('dy:')?'douyin':'xhs'),cached.deviceName);
 }
 for(const id of rosterDeviceAccounts.keys())if(!currentDevices.has(id))rosterDeviceAccounts.delete(id);
 for(const h of db.prepare('SELECT deviceName,body FROM heartbeats').all()){
  const b=safeJsonParse(h.body);if(b.xhs?.loggedIn)putAcc(b.xhs.platformId,b.xhs.username,'xhs',h.deviceName);if(b.douyin?.loggedIn)putAcc(b.douyin.platformId,b.douyin.username,'douyin',h.deviceName);
 }
 // 只向当前设备下发「其他设备」已领取/已触达的客户与评论，避免本机待发送草稿误把自己的总部锁当成其他电脑撞车
 const owners=db.prepare('SELECT userId FROM customer_owners WHERE deviceId!=? ORDER BY updatedAt DESC LIMIT 5000').all(String(excludeDeviceId||'')).map(r=>r.userId);
 return {
  full:true,
  generatedAt:new Date().toISOString(),
  accounts:[...accMap.values()],
  contactedUserIds:owners.filter(k=>!k.startsWith('comment:')),
  contactedCommentIds:owners.filter(k=>k.startsWith('comment:')).map(k=>k.slice(8)),
  sharedConfig:readSharedConfig(),
  sharedHotPosts:listSharedHotPosts()
 };
}
immediateTransaction(db,()=>{
 for(const r of db.prepare('SELECT id,body FROM devices').all())rememberContacts(r.id,safeJsonParse(r.body).data);
});
// 日志与设备心跳：各运营电脑通过 log-shipper.mjs 上报，管理员在 /logs 页面集中排查
db.exec('CREATE TABLE IF NOT EXISTS logs(id INTEGER PRIMARY KEY AUTOINCREMENT,deviceId TEXT NOT NULL,deviceName TEXT,at TEXT NOT NULL,receivedAt TEXT NOT NULL,level TEXT,source TEXT,msg TEXT,extra TEXT)');
db.exec('CREATE INDEX IF NOT EXISTS logs_device_at ON logs(deviceId,at)');db.exec('CREATE INDEX IF NOT EXISTS logs_level_at ON logs(level,at)');
db.exec('CREATE TABLE IF NOT EXISTS heartbeats(deviceId TEXT PRIMARY KEY,deviceName TEXT,version TEXT,hostname TEXT,receivedAt TEXT NOT NULL,body TEXT)');
db.exec('CREATE TABLE IF NOT EXISTS diagnostics(id INTEGER PRIMARY KEY AUTOINCREMENT,deviceId TEXT NOT NULL,deviceName TEXT,receivedAt TEXT NOT NULL,body TEXT)');
prepareHubStorage(db);
const rosterDeviceAccounts=new Map();
const logRetentionDays=Number(process.env.HUB_LOG_DAYS||30);
function pruneLogs(){const cutoff=new Date(Date.now()-logRetentionDays*86400000).toISOString();db.prepare('DELETE FROM logs WHERE receivedAt<?').run(cutoff);db.prepare('DELETE FROM diagnostics WHERE receivedAt<?').run(cutoff);}
let logPruneTimer;
if(process.env.NODE_ENV!=='test'){pruneLogs();logPruneTimer=setInterval(pruneLogs,6*3600000).unref();}
const validDeviceId=id=>typeof id==='string'&&/^[\p{L}\p{N}][\p{L}\p{N}_.:-]{0,199}$/u.test(id)&&!Object.hasOwn(Object.prototype,id);
const tokenHash=token=>createHash('sha256').update(token).digest('hex');
function legacyCredentials(){return existsSync(devicesFile)?safeJsonParse(readFileSync(devicesFile,'utf8').replace(/^\uFEFF/,'')):{};}
function deviceTokenMatches(deviceId, token, credentials = legacyCredentials(), {allowLegacyDeployment = false} = {}) {
 if(!validDeviceId(deviceId)||typeof token!=='string'||!token)return false;
 const row=db.prepare('SELECT tokenHash FROM device_tokens WHERE deviceId=?').get(deviceId);
 if(row)return equalSecret(row.tokenHash,tokenHash(token));
 if(Object.hasOwn(credentials,deviceId)&&!!credentials[deviceId]&&token!==credentials._deployment&&token!==credentials._localMaster&&
  Object.values(credentials).filter(value=>value===token).length===1&&equalSecret(token,credentials[deviceId]))return true;
 // 兼容老分机平滑过渡期：仅允许旧 devices.json 中的 _deployment 凭证访问上报与 OTA 自救（可通过 HUB_REJECT_LEGACY_DEPLOYMENT_TOKEN=1 严格关闭）
 if(allowLegacyDeployment&&process.env.HUB_REJECT_LEGACY_DEPLOYMENT_TOKEN!=='1'&&credentials._deployment&&equalSecret(token,credentials._deployment))return true;
 return false;
}
function authorized(req,deviceId,opts){
 const auth=req.headers.authorization||'';
 if(!auth.startsWith('Bearer '))return false;
 const token=auth.slice(7);
 if(deviceId==='local-master'){
  const localToken=legacyCredentials()._localMaster;
  return localHubAdmin(req)&&!!localToken&&equalSecret(token,localToken);
 }
 return deviceTokenMatches(deviceId,token,legacyCredentials(),opts);
}
function adminAllowed(req){const key=process.env.HUB_ADMIN_TOKEN;return localHubAdmin(req)||(!!key&&equalSecret(req.headers.authorization,'Bearer '+key));}
async function readBody(req,limit){const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>limit)throw Error('上报内容过大');chunks.push(c);}return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
function ingestLogs(body){
 const receivedAt=new Date().toISOString(),entries=Array.isArray(body.entries)?body.entries.slice(-2000):[];
 const insert=db.prepare('INSERT INTO logs(deviceId,deviceName,at,receivedAt,level,source,msg,extra) VALUES(?,?,?,?,?,?,?,?)');
 immediateTransaction(db,()=>{
  for(const e of entries){const at=Number.isFinite(Date.parse(e?.at))?new Date(e.at).toISOString():receivedAt;insert.run(body.deviceId,String(body.deviceName||'').slice(0,100),at,receivedAt,String(e?.level||'info').slice(0,10),String(e?.source||'').slice(0,40),String(e?.msg||'').slice(0,4000),e?.extra===undefined?null:boundedJson(e.extra,8000));}
  if(body.heartbeat){
   db.prepare('INSERT OR REPLACE INTO heartbeats VALUES(?,?,?,?,?,?)').run(body.deviceId,String(body.deviceName||'').slice(0,100),String(body.version||'').slice(0,40),String(body.hostname||'').slice(0,100),receivedAt,boundedJson(body.heartbeat,50000));
   if(body.heartbeat.xhs?.loggedIn)rememberTeamAccount({platform:'xhs',platformId:body.heartbeat.xhs.platformId,name:body.heartbeat.xhs.username,deviceName:body.deviceName});
   if(body.heartbeat.douyin?.loggedIn)rememberTeamAccount({platform:'douyin',platformId:body.heartbeat.douyin.platformId,name:body.heartbeat.douyin.username,deviceName:body.deviceName});
  }
  if(body.diagnostics)db.prepare('INSERT INTO diagnostics(deviceId,deviceName,receivedAt,body) VALUES(?,?,?,?)').run(body.deviceId,String(body.deviceName||'').slice(0,100),receivedAt,boundedJson(body.diagnostics,2000000));
 });
 return {accepted:entries.length,receivedAt};
}
function queryLogs(url){
 const where=[],args=[];const p=url.searchParams;
 if(p.get('device')){where.push('deviceId=?');args.push(p.get('device'));}
 if(p.get('level')){const levels=p.get('level')==='error'?['error','fatal']:p.get('level')==='warn'?['warn','error','fatal']:[p.get('level')];where.push('level IN ('+levels.map(()=>'?').join(',')+')');args.push(...levels);}
 if(p.get('source')){where.push('source=?');args.push(p.get('source'));}
 if(p.get('since')){where.push('at>=?');args.push(p.get('since'));}
 if(p.get('until')){where.push('at<=?');args.push(p.get('until'));}
 if(p.get('q')){where.push('(msg LIKE ? OR extra LIKE ?)');args.push('%'+p.get('q')+'%','%'+p.get('q')+'%');}
 const limit=Math.min(2000,Math.max(1,Math.trunc(Number(p.get('limit')))||300));
 return db.prepare('SELECT id,deviceId,deviceName,at,receivedAt,level,source,msg,extra FROM logs'+(where.length?' WHERE '+where.join(' AND '):'')+' ORDER BY at DESC,id DESC LIMIT ?').all(...args,limit).map(r=>({...r,extra:r.extra?safeJsonParse(r.extra):undefined}));
}
const pairFailures=new Map();
function pairLockCheck(ip){
 const rec=pairFailures.get(ip);
 if(!rec)return false;
 if(Date.now()>=rec.expiresAt){pairFailures.delete(ip);return false;}
 return rec.count>=5;
}
function pairRecordFail(ip){
 const at=Date.now(), previous=pairFailures.get(ip);
 pairFailures.delete(ip);
 if(pairFailures.size>=2048){
  for(const [key,record] of pairFailures)if(record.expiresAt<=at)pairFailures.delete(key);
  if(pairFailures.size>=2048)pairFailures.delete(pairFailures.keys().next().value);
 }
 pairFailures.set(ip,{count:(previous?.expiresAt>at?previous.count:0)+1,expiresAt:at+5*60000});
}
export const hub=http.createServer(async(req,res)=>{
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Cache-Control','no-store');
 res.setHeader('Referrer-Policy','no-referrer');
 try{
  const url=new URL(req.url,'http://hub');
  if(req.method==='POST'&&['/api/shared-config','/api/proxy-relays/save','/api/proxy-relays/delete','/api/pair'].includes(url.pathname))validateSameOrigin(req);
  if(req.method==='GET'&&url.pathname==='/api/pair/key'){
   const deviceId=req.headers['x-device-id'],nonce=req.headers['x-hub-nonce'];
   if(!validDeviceId(deviceId)||!validHubNonce(nonce)){res.writeHead(400);return res.end();}
   res.setHeader('Content-Type','application/json');
   return res.end(JSON.stringify(signHubPayload(signingKey,'pair-key',deviceId,nonce,{publicKey,pairingKey:pairingPublicKey})));
  }
  if(req.method==='POST'&&url.pathname==='/api/pair'){
   const deviceId=req.headers['x-device-id'],nonce=req.headers['x-hub-nonce'];
   if(!validDeviceId(deviceId)||deviceId==='local-master'||!validHubNonce(nonce)){res.writeHead(400);return res.end();}
   const remoteIp=String(req.socket?.remoteAddress||'unknown');
   if(pairLockCheck(remoteIp)){res.writeHead(429,{'Content-Type':'application/json'});return res.end(JSON.stringify({error:'配对码错误次数过多，请 5 分钟后再试'}));}
   const packet=await readBody(req,65536);
   let cipher,body;
   try{
    cipher=createPairingCipher(packet.publicKey,deviceId,nonce,pairingKey);
    body=cipher.open(packet.sealed,'request');
   }catch{
    pairRecordFail(remoteIp);
    res.writeHead(400,{'Content-Type':'application/json'});
    return res.end(JSON.stringify({error:'无法验证加密配对请求'}));
   }
   const inputCode=String(body.code||'').replace(/[\s-]+/g,'').trim();
   const pairFile=path.join(dir,'pair-code.json');
   let pairCfg=null;
   try{if(existsSync(pairFile))pairCfg=JSON.parse(readFileSync(pairFile,'utf8').replace(/^\uFEFF/,''));}catch{}
   const expired=pairCfg?.expiresAt&&Date.parse(pairCfg.expiresAt)<=Date.now();
   if(!pairCfg?.enabled||expired||!pairCfg.code){
    res.writeHead(403,{'Content-Type':'application/json'});
    return res.end(JSON.stringify({error:'主控机当前未开放新设备配对或配对码已过期，请联系管理员刷新配对码'}));
   }
   if(!inputCode||!equalSecret(inputCode,String(pairCfg.code))){
    pairRecordFail(remoteIp);
    res.writeHead(401,{'Content-Type':'application/json'});
    return res.end(JSON.stringify({error:'6 位配对码不正确，请核对后重试'}));
   }
   pairFailures.delete(remoteIp);
   let hubId='';
   try{const hf=path.join(dir,'hub-id.json');if(existsSync(hf))hubId=String(JSON.parse(readFileSync(hf,'utf8')).hubId||'');}catch{}
   const token=immediateTransaction(db,()=>{
    const credentials=legacyCredentials();
    if(db.prepare('SELECT 1 FROM device_tokens WHERE deviceId=?').get(deviceId)){
     return deviceTokenMatches(deviceId,body.previousToken,credentials)?body.previousToken:null;
    }
    if(Object.hasOwn(credentials,deviceId)&&credentials[deviceId]!==credentials._deployment&&
       !deviceTokenMatches(deviceId,body.previousToken,credentials))return null;
    const issued=randomBytes(32).toString('hex');
    db.prepare('INSERT INTO device_tokens VALUES(?,?)').run(deviceId,tokenHash(issued));
    return issued;
   });
   if(!token){res.writeHead(409,{'Content-Type':'application/json'});return res.end(JSON.stringify({error:'此设备已绑定，请使用原凭证重新配对或以新设备接入'}));}
   res.writeHead(200,{'Content-Type':'application/json'});
   return res.end(JSON.stringify({sealed:cipher.seal({hubId,token},'response')}));
  }
  if(req.method==='GET'&&url.pathname==='/api/update/manifest'){
   const devId=String(req.headers['x-device-id']||url.searchParams.get('deviceId')||'');
   if(!authorized(req,devId,{allowLegacyDeployment:true})){res.writeHead(401);return res.end();}
   const nonce=req.headers['x-hub-nonce'];
   const manifest=buildCodeManifest(process.env.HUB_CODE_ROOT||root);
   const payload={...manifest,release:readSharedConfig().updateRelease};
   res.setHeader('Content-Type','application/json');
   if(nonce===undefined||nonce===''){
    // 兼容旧版未发送 X-Hub-Nonce 的分机拉取 OTA 清单完成升级自救
    return res.end(JSON.stringify(payload));
   }
   if(!validHubNonce(nonce)){res.writeHead(400);return res.end();}
   return res.end(JSON.stringify(signHubPayload(signingKey,'update-manifest',devId,nonce,payload)));
  }
  if(req.method==='GET'&&url.pathname==='/api/update/file'){
   const devId=String(req.headers['x-device-id']||url.searchParams.get('deviceId')||'');
   if(!authorized(req,devId,{allowLegacyDeployment:true})){res.writeHead(401);return res.end();}
   const rel=url.searchParams.get('path')||'';
   try{
    const buf=readAllowedUpdateFile(process.env.HUB_CODE_ROOT||root,rel);
    res.setHeader('Content-Type','application/octet-stream');
    return res.end(buf);
   }catch(err){
    res.writeHead(err.statusCode||400,{'Content-Type':'application/json'});
    return res.end(JSON.stringify({error:err.message}));
   }
  }
  if(req.method==='GET'&&url.pathname==='/api/remote-commands'){
   const devId=String(url.searchParams.get('deviceId')||req.headers['x-device-id']||'').trim();
   if(!authorized(req,devId)){res.writeHead(401);return res.end();}
   const nonce=req.headers['x-hub-nonce'];
   if(!validHubNonce(nonce)){res.writeHead(400);return res.end();}
   const rows=takePendingCommands(db,devId);
   res.setHeader('Content-Type','application/json');
   const commands=rows.map(r=>({id:r.id,deviceId:r.deviceId,action:r.action,payload:safeJsonParse(r.payload),createdAt:r.createdAt}));
   return res.end(JSON.stringify(signHubPayload(signingKey,'remote-commands',devId,nonce,{commands})));
  }
  if(req.method==='POST'&&url.pathname==='/api/remote-commands/result'){
   const body=await readBody(req,5e6);
   const devId=String(body.deviceId||req.headers['x-device-id']||'').trim();
   if(!authorized(req,devId)){res.writeHead(401);return res.end();}
   const st=body.status==='failed'?'failed':'done';
   const updated=db.prepare("UPDATE remote_commands SET status=?,result=?,updatedAt=? WHERE id=? AND deviceId=? AND status='running'").run(st,JSON.stringify(body.result||{}),new Date().toISOString(),String(body.id||''),devId);
   if(!updated.changes){res.writeHead(404);return res.end();}
   res.setHeader('Content-Type','application/json');
   return res.end(JSON.stringify({ok:true}));
  }
  if(req.method==='POST'&&url.pathname==='/api/hot-posts/share'){
   const body=await readBody(req,512000);
   const devId=String(body.deviceId||'');
   if(!authorized(req,devId)){
    if(!adminAllowed(req)){res.writeHead(401);return res.end();}
    validateSameOrigin(req);
   }
   const list=Array.isArray(body.posts)?body.posts:(body.post?[body.post]:[body]);
   let saved=0;
   for(const item of list.slice(0,50)){
    if(upsertSharedHotPost({...item,submittedBy:item.submittedBy||body.deviceName||'团队成员'}))saved++;
   }
   res.setHeader('Content-Type','application/json');
   return res.end(JSON.stringify({ok:true,saved,teamRoster:buildTeamRoster(devId)}));
  }
  if(req.method==='POST'&&url.pathname==='/api/logs'){
   const body=await readBody(req,8e6);
   if(typeof body.deviceId!=='string'||!body.deviceId||body.deviceId.length>200||!authorized(req,body.deviceId,{allowLegacyDeployment:true})){res.writeHead(401);return res.end();}
   res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({...ingestLogs(body),teamRoster:buildTeamRoster(body.deviceId)}));
  }
  if(url.pathname==='/api/shared-config'){
   if(!adminAllowed(req)){res.writeHead(403);return res.end('forbidden');}
   res.setHeader('Content-Type','application/json');
   if(req.method==='GET')return res.end(JSON.stringify(readSharedConfig()));
   if(req.method==='POST'){
    const body=await readBody(req,1e6);
    return res.end(JSON.stringify(immediateTransaction(db,()=>saveSharedConfig(body))));
   }
  }
  if(req.method==='GET'&&url.pathname==='/logs'){
   res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(readFileSync(path.join(root,'public','hub-logs.html')));
  }
  if(req.method==='GET'&&url.pathname==='/hub-auth.js'){
   res.setHeader('Content-Type','text/javascript; charset=utf-8');return res.end(readFileSync(path.join(root,'public','hub-auth.js')));
  }
  if(req.method==='GET'&&['/api/logs','/api/devices','/api/diagnostics'].includes(url.pathname)){
   if(!adminAllowed(req)){res.writeHead(403);return res.end('forbidden');}
   res.setHeader('Content-Type','application/json');
   if(url.pathname==='/api/logs')return res.end(JSON.stringify(queryLogs(url)));
   if(url.pathname==='/api/diagnostics')return res.end(JSON.stringify(db.prepare('SELECT id,deviceId,deviceName,receivedAt,body FROM diagnostics'+(url.searchParams.get('device')?' WHERE deviceId=?':'')+' ORDER BY id DESC LIMIT 20').all(...(url.searchParams.get('device')?[url.searchParams.get('device')]:[])).map(r=>({...r,body:safeJsonParse(r.body)}))));
   const since=new Date(Date.now()-86400000).toISOString();
   const counts=Object.fromEntries(db.prepare("SELECT deviceId,SUM(level IN ('error','fatal')) errors,SUM(level='warn') warns,MAX(CASE WHEN level IN ('error','fatal') THEN at END) lastErrorAt FROM logs WHERE at>=? GROUP BY deviceId").all(since).map(r=>[r.deviceId,r]));
   return res.end(JSON.stringify(db.prepare('SELECT * FROM heartbeats ORDER BY receivedAt DESC').all().map(r=>({...r,body:safeJsonParse(r.body),errors24h:counts[r.deviceId]?.errors||0,warns24h:counts[r.deviceId]?.warns||0,lastErrorAt:counts[r.deviceId]?.lastErrorAt||null}))));
  }
  if(req.method==='POST'&&url.pathname==='/api/ingest'){
   const body=await readBody(req,20e6);
   if(!authorized(req,body?.deviceId,{allowLegacyDeployment:true})){res.writeHead(401);return res.end();}
   if(body.action){
    if(!['reserve-customer','begin-contact','release-customer'].includes(body.action)||![body.userId,body.deviceId,body.operationId].every(x=>typeof x==='string'&&x.length>0&&x.length<=200))throw Error('客户归属请求无效');
    const commentKey=typeof body.commentId==='string'&&body.commentId.trim()&&body.commentId.length<=200?'comment:'+body.commentId.trim():'';
    const keys=commentKey?[body.userId,commentKey]:[body.userId];
    const decision=immediateTransaction(db,()=>{
     if(body.action==='release-customer'){
      const release=db.prepare('DELETE FROM customer_owners WHERE userId=? AND deviceId=? AND operationId=?');
      for(const k of keys)release.run(k,body.deviceId,body.operationId);
      return {allowed:true};
     }
     const select=db.prepare('SELECT * FROM customer_owners WHERE userId=?');
     for(const k of keys){
      const old=select.get(k);
      const own=old&&old.deviceId===body.deviceId&&old.operationId===body.operationId;
      if(old&&(!own||old.state==='attempted'))return {allowed:false,error:old.state==='attempted'?'总部已有该客户或该条评论的触达记录，已阻止重复评论':'客户或该条评论已由团队其他任务领取，请勿重复触达'};
     }
     const at=new Date().toISOString(),st=body.action==='begin-contact'?(body.stage==='coordinating'?'coordinating':'attempted'):'reserved';
     const assign=db.prepare('INSERT OR REPLACE INTO customer_owners VALUES(?,?,?,?,?,?)');
     for(const k of keys)assign.run(k,body.deviceId,body.operationId,String(body.accountId||''),st,at);
     return {allowed:true};
    });
    res.writeHead(decision.allowed?200:409,{'Content-Type':'application/json'});
    return res.end(JSON.stringify(decision));
   }
   const mode=body.mode===undefined?'snapshot':body.mode;
   if(typeof body.id!=='string'||body.id.length<1||body.id.length>200||!Number.isSafeInteger(body.revision)||body.revision<1||!['snapshot','delta'].includes(mode)||(body.protocol===2&&(!/^[a-f0-9]{64}$/i.test(String(body.hash||''))))||(mode==='snapshot'&&(!body.data||!['events','accounts','executions','collections','calls','customers'].every(k=>Array.isArray(body.data[k])))))throw Error('上报格式无效');
   body.mode=mode;
   const receipt=immediateTransaction(db,()=>{
    const old=db.prepare('SELECT revision,body FROM devices WHERE id=?').get(body.deviceId);
    const prior=safeJsonParse(old?.body,null);
    if(body.protocol===2&&old&&(body.revision<old.revision||(prior&&body.revision===old.revision&&prior.id!==body.id)||(prior&&body.revision===old.revision&&prior.id===body.id&&prior.hash&&body.hash&&prior.hash!==body.hash))){
     return {code:body.revision<old.revision?'revision_regression':'revision_conflict',revision:old.revision,error:'restore reconciliation required'};
    }
    const apply=!old||body.revision>old.revision||(!prior&&body.revision===old.revision);
    if(body.mode==='delta'&&apply){
     if(!old||!prior?.data||!Number.isSafeInteger(body.baseRevision)||old.revision!==body.baseRevision)return {error:'base revision mismatch'};
     try{body.data=applyDelta(prior.data,body.patch);delete body.patch;}
     catch{return {error:'增量格式无效'};}
    }
    if(apply){
    db.prepare('INSERT OR REPLACE INTO devices VALUES(?,?,?,?)').run(body.deviceId,body.revision,JSON.stringify(body),new Date().toISOString());
    rosterDeviceAccounts.delete(body.deviceId);
     rememberContacts(body.deviceId,body.data);
     for(const a of body.data?.accounts||[])rememberTeamAccount({platform:a.platform||(String(a.platformId||'').startsWith('dy:')?'douyin':'xhs'),platformId:a.platformId,name:a.name,deviceName:body.deviceName});
    }
    return {acceptedId:body.id,applied:apply||prior?.id===body.id,revision:Math.max(old?.revision||0,body.revision)};
   });
   res.writeHead(receipt.error?409:200,{'Content-Type':'application/json'});
   return res.end(JSON.stringify(receipt.error?receipt:{...receipt,teamRoster:buildTeamRoster(body.deviceId)}));
  }
  if(req.method==='GET'&&url.pathname==='/api/dashboard'){
    if(!adminAllowed(req)){res.writeHead(403);return res.end('forbidden');}
   res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(db.prepare('SELECT body,receivedAt FROM devices').all().flatMap(r=>{
    const data=safeJsonParse(r.body,null);
    return data?.data?[{...data,receivedAt:r.receivedAt}]:[];
   })));
  }
  if(url.pathname==='/api/proxy-relays'&&req.method==='GET'){
   if(!adminAllowed(req)){res.writeHead(403);return res.end('forbidden');}
   res.setHeader('Content-Type','application/json');
   return res.end(JSON.stringify({relays:listProxyRelays()}));
  }
  if(url.pathname==='/api/proxy-relays/save'&&req.method==='POST'){
   if(!adminAllowed(req)){res.writeHead(403);return res.end('forbidden');}
   const b=await readBody(req,64e3);
   const id=String(b.id||'').trim()||('relay-'+Number(b.port||19443));
   const name=String(b.name||id).trim().slice(0,60);
   const port=Number(b.port||19443);
   const upstreamUrl=String(b.upstreamUrl||'').trim();
   parseProxyUrl(upstreamUrl);
   if(!Number.isInteger(port)||port<1024||port>65535)throw Error('中转端口需在 1024~65535 之间');
   const enabled=b.enabled===false?0:1;
   const updatedAt=new Date().toISOString();
   db.prepare('INSERT OR REPLACE INTO proxy_relays VALUES(?,?,?,?,?,?)').run(id,name,port,upstreamUrl,enabled,updatedAt);
   const status=await applyProxyRelay({id,name,port,upstreamUrl,enabled:Boolean(enabled)});
   res.setHeader('Content-Type','application/json');
   return res.end(JSON.stringify({ok:true,id,name,port,enabled:Boolean(enabled),...status}));
  }
  if(url.pathname==='/api/proxy-relays/delete'&&req.method==='POST'){
   if(!adminAllowed(req)){res.writeHead(403);return res.end('forbidden');}
   const b=await readBody(req,16e3);
   const id=String(b.id||'').trim();
   const prev=activeRelays.get(id);
   if(prev){try{await prev.close();}catch{}activeRelays.delete(id);}
   db.prepare('DELETE FROM proxy_relays WHERE id=?').run(id);
   res.setHeader('Content-Type','application/json');
   return res.end(JSON.stringify({ok:true}));
  }
  if(req.method==='GET'&&url.pathname==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(readFileSync(path.join(root,'public','hub.html')));}
  res.writeHead(404);res.end();
 }catch(e){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:e.message}));}
});
hub.on('error',error=>{
 console.error(error.code==='EADDRINUSE'?'总控台端口已被占用，请先停止旧主控服务。':'总控台启动失败：'+error.message);
 process.exit(error.code==='EADDRINUSE'?98:1);
});
// 默认只监听本机；在管理员电脑上直接接收局域网/内网穿透上报时设置 HUB_HOST=0.0.0.0 并配置 HUB_ADMIN_TOKEN
if(process.env.NODE_ENV!=='test'){
 listenForShutdown(onServiceShutdown(async()=>{
  hubStopping=true;
  clearInterval(logPruneTimer);
  await Promise.all([new Promise(resolve=>hub.close(resolve)),...Array.from(activeRelays.values(),relay=>relay.close())]);
  db.close();
 }));
 hub.listen(Number(process.env.HUB_PORT||8780),process.env.HUB_HOST||'127.0.0.1',()=>{console.log('数据总控制台 http://127.0.0.1:'+(process.env.HUB_PORT||8780)+'  ·  日志中心 http://127.0.0.1:'+(process.env.HUB_PORT||8780)+'/logs');restoreProxyRelays().catch(error=>console.warn('代理中转恢复失败：'+error.message));});
}
