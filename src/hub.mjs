import {applyDelta} from './sync-protocol.mjs';
import {buildCodeManifest,readAllowedUpdateFile} from './lan-updater.mjs';
import {startProxyRelayServer,parseProxyUrl,connectViaUpstreamProxy} from './account-sandbox.mjs';
import http from 'node:http';
import net from 'node:net';
import {DatabaseSync} from 'node:sqlite';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes,timingSafeEqual} from 'node:crypto';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),dir=process.env.HUB_DATA_DIR||path.join(root,'hub-data');mkdirSync(dir,{recursive:true});
const devicesFile=path.join(dir,'devices.json');
if(!existsSync(devicesFile))writeFileSync(devicesFile,JSON.stringify({_deployment:randomBytes(24).toString('hex')},null,2));
const db=new DatabaseSync(path.join(dir,'hub.db'));
try{db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');}catch{}
db.exec('CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,revision INTEGER,body TEXT,receivedAt TEXT)');
db.exec('CREATE TABLE IF NOT EXISTS customer_owners(userId TEXT PRIMARY KEY,deviceId TEXT NOT NULL,operationId TEXT NOT NULL,accountId TEXT,state TEXT NOT NULL,updatedAt TEXT NOT NULL)');
function rememberContacts(deviceId,data){
 const upsert=db.prepare("INSERT INTO customer_owners VALUES(?,?,?,?,?,?) ON CONFLICT(userId) DO UPDATE SET state='attempted' WHERE customer_owners.deviceId=excluded.deviceId AND customer_owners.operationId=excluded.operationId");
 const at=new Date().toISOString();
 for(const x of data?.executions||[]){
  const lead=(data.leads||[]).find(l=>l.id===x.leadId);
  const userId=x.target?.userId||lead?.userId;
  const commentId=x.target?.commentId||lead?.commentId||'';
  if(x.sendPhase==='preflight'||x.sendPhase==='coordinating')continue;
  if(!userId||!['发送中','结果未知','执行器报告成功','已核验成功'].includes(x.status))continue;
  upsert.run(userId,deviceId,x.taskId||x.id,x.accountId||'','attempted',at);
  if(commentId)upsert.run('comment:'+commentId,deviceId,x.taskId||x.id,x.accountId||'','attempted',at);
 }
}
db.exec('CREATE TABLE IF NOT EXISTS shared_config(id TEXT PRIMARY KEY,body TEXT NOT NULL)');
db.exec('CREATE TABLE IF NOT EXISTS remote_commands(id TEXT PRIMARY KEY,deviceId TEXT NOT NULL,action TEXT NOT NULL,payload TEXT,status TEXT NOT NULL,result TEXT,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL)');
db.exec('CREATE TABLE IF NOT EXISTS proxy_relays(id TEXT PRIMARY KEY,name TEXT NOT NULL,port INTEGER NOT NULL,upstreamUrl TEXT NOT NULL,enabled INTEGER NOT NULL,updatedAt TEXT NOT NULL)');
const activeRelays=new Map();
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
 const srv=await startProxyRelayServer({upstreamUrl:row.upstreamUrl,listenHost:'0.0.0.0',listenPort:Number(row.port)});
 const parsed=parseProxyUrl(row.upstreamUrl);
 srv.server.removeAllListeners('connect');
 srv.server.on('connect',(req,clientSocket,head)=>{
  const [host,portStr]=String(req.url||'').split(':');
  const targetPort=Number(portStr||443);
  const openConn=STATIC_MEDIA_CDN_RE.test(host)
   ?new Promise((resolve,reject)=>{const s=net.connect({host,port:targetPort});const t=setTimeout(()=>{try{s.destroy();}catch{}reject(Error('CDN timeout'));},10000);s.once('connect',()=>{clearTimeout(t);resolve(s);});s.once('error',e=>{clearTimeout(t);reject(e);});})
   :connectViaUpstreamProxy(parsed,host,targetPort);
  openConn.then(upstream=>{
   clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
   if(head&&head.length)upstream.write(head);
   upstream.pipe(clientSocket);clientSocket.pipe(upstream);
   upstream.on('error',()=>{try{clientSocket.destroy();}catch{}});
   clientSocket.on('error',()=>{try{upstream.destroy();}catch{}});
  }).catch(()=>{try{clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');clientSocket.destroy();}catch{}});
 });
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
   const execs=JSON.parse(r.body)?.data?.executions||[];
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
 const c=r?JSON.parse(r.body):{};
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
 for(const r of db.prepare('SELECT body FROM devices').all()){
  try{const parsed=JSON.parse(r.body);for(const a of parsed?.data?.accounts||[])putAcc(a.platformId,a.name,a.platform||(String(a.platformId||'').startsWith('dy:')?'douyin':'xhs'),parsed.deviceName);}catch{}
 }
 for(const h of db.prepare('SELECT deviceName,body FROM heartbeats').all()){
  try{const b=JSON.parse(h.body||'{}');if(b.xhs?.loggedIn)putAcc(b.xhs.platformId,b.xhs.username,'xhs',h.deviceName);if(b.douyin?.loggedIn)putAcc(b.douyin.platformId,b.douyin.username,'douyin',h.deviceName);}catch{}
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
for(const r of db.prepare('SELECT id,body FROM devices').all())rememberContacts(r.id,JSON.parse(r.body).data);
const credentials=JSON.parse(readFileSync(path.join(dir,'devices.json'),'utf8').replace(/^\uFEFF/,''));
const equal=(a,b)=>{const x=Buffer.from(a||''),y=Buffer.from(b||'');return x.length===y.length&&timingSafeEqual(x,y);};
// 日志与设备心跳：各运营电脑通过 log-shipper.mjs 上报，管理员在 /logs 页面集中排查
db.exec('CREATE TABLE IF NOT EXISTS logs(id INTEGER PRIMARY KEY AUTOINCREMENT,deviceId TEXT NOT NULL,deviceName TEXT,at TEXT NOT NULL,receivedAt TEXT NOT NULL,level TEXT,source TEXT,msg TEXT,extra TEXT)');
db.exec('CREATE INDEX IF NOT EXISTS logs_device_at ON logs(deviceId,at)');db.exec('CREATE INDEX IF NOT EXISTS logs_level_at ON logs(level,at)');
db.exec('CREATE TABLE IF NOT EXISTS heartbeats(deviceId TEXT PRIMARY KEY,deviceName TEXT,version TEXT,hostname TEXT,receivedAt TEXT NOT NULL,body TEXT)');
db.exec('CREATE TABLE IF NOT EXISTS diagnostics(id INTEGER PRIMARY KEY AUTOINCREMENT,deviceId TEXT NOT NULL,deviceName TEXT,receivedAt TEXT NOT NULL,body TEXT)');
const logRetentionDays=Number(process.env.HUB_LOG_DAYS||30);
function pruneLogs(){const cutoff=new Date(Date.now()-logRetentionDays*86400000).toISOString();db.prepare('DELETE FROM logs WHERE receivedAt<?').run(cutoff);db.prepare('DELETE FROM diagnostics WHERE receivedAt<?').run(cutoff);}
if(process.env.NODE_ENV!=='test'){pruneLogs();setInterval(pruneLogs,6*3600000).unref();}
const authorized=(req,deviceId)=>{const token=credentials[deviceId]||credentials._deployment;return !!token&&equal(req.headers.authorization,'Bearer '+token);};
// 看板/日志查询：本机（回环地址）直接允许；其他来源需 HUB_ADMIN_TOKEN（Authorization: Bearer 或 ?key=）
const loopback=req=>['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)&&!req.headers['x-forwarded-for'];
function adminAllowed(req,url){if(loopback(req))return true;const key=process.env.HUB_ADMIN_TOKEN;if(!key)return false;return equal(req.headers.authorization,'Bearer '+key)||equal(url.searchParams.get('key')||'',key);}
async function readBody(req,limit){let raw='';for await(const c of req){raw+=c;if(Buffer.byteLength(raw)>limit)throw Error('上报内容过大');}return JSON.parse(raw);}
function ingestLogs(body){
 const receivedAt=new Date().toISOString(),entries=Array.isArray(body.entries)?body.entries.slice(-2000):[];
 const insert=db.prepare('INSERT INTO logs(deviceId,deviceName,at,receivedAt,level,source,msg,extra) VALUES(?,?,?,?,?,?,?,?)');
 db.exec('BEGIN');
 try{
  for(const e of entries){const at=Number.isFinite(Date.parse(e?.at))?new Date(e.at).toISOString():receivedAt;insert.run(body.deviceId,String(body.deviceName||'').slice(0,100),at,receivedAt,String(e?.level||'info').slice(0,10),String(e?.source||'').slice(0,40),String(e?.msg||'').slice(0,4000),e?.extra===undefined?null:JSON.stringify(e.extra).slice(0,8000));}
  if(body.heartbeat){
   db.prepare('INSERT OR REPLACE INTO heartbeats VALUES(?,?,?,?,?,?)').run(body.deviceId,String(body.deviceName||'').slice(0,100),String(body.version||'').slice(0,40),String(body.hostname||'').slice(0,100),receivedAt,JSON.stringify(body.heartbeat).slice(0,50000));
   if(body.heartbeat.xhs?.loggedIn)rememberTeamAccount({platform:'xhs',platformId:body.heartbeat.xhs.platformId,name:body.heartbeat.xhs.username,deviceName:body.deviceName});
   if(body.heartbeat.douyin?.loggedIn)rememberTeamAccount({platform:'douyin',platformId:body.heartbeat.douyin.platformId,name:body.heartbeat.douyin.username,deviceName:body.deviceName});
  }
  if(body.diagnostics)db.prepare('INSERT INTO diagnostics(deviceId,deviceName,receivedAt,body) VALUES(?,?,?,?)').run(body.deviceId,String(body.deviceName||'').slice(0,100),receivedAt,JSON.stringify(body.diagnostics).slice(0,2000000));
  db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e;}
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
 const limit=Math.min(2000,Math.max(1,Number(p.get('limit'))||300));
 return db.prepare('SELECT id,deviceId,deviceName,at,receivedAt,level,source,msg,extra FROM logs'+(where.length?' WHERE '+where.join(' AND '):'')+' ORDER BY at DESC,id DESC LIMIT '+limit).all(...args).map(r=>({...r,extra:r.extra?JSON.parse(r.extra):undefined}));
}
const pairFailures=new Map();
function pairLockCheck(ip){
 const rec=pairFailures.get(ip);
 if(!rec)return false;
 if(Date.now()>(rec.lockedUntil||0)){if(rec.lockedUntil)pairFailures.delete(ip);return false;}
 return true;
}
function pairRecordFail(ip){
 const rec=pairFailures.get(ip)||{count:0,lockedUntil:0};
 rec.count++;
 if(rec.count>=5)rec.lockedUntil=Date.now()+5*60000;
 pairFailures.set(ip,rec);
}
export const hub=http.createServer(async(req,res)=>{
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Cache-Control','no-store');
 try{
  const url=new URL(req.url,'http://hub');
  if(req.method==='POST'&&url.pathname==='/api/pair'){
   const remoteIp=String(req.socket?.remoteAddress||'unknown');
   if(pairLockCheck(remoteIp)){res.writeHead(429,{'Content-Type':'application/json'});return res.end(JSON.stringify({error:'配对码错误次数过多，请 5 分钟后再试'}));}
   const body=await readBody(req,65536);
   const inputCode=String(body.code||'').replace(/[\s-]+/g,'').trim();
   const pairFile=path.join(dir,'pair-code.json');
   let pairCfg=null;
   try{if(existsSync(pairFile))pairCfg=JSON.parse(readFileSync(pairFile,'utf8').replace(/^\uFEFF/,''));}catch{}
   const expired=pairCfg?.expiresAt&&Date.parse(pairCfg.expiresAt)<=Date.now();
   if(!pairCfg?.enabled||expired||!pairCfg.code){
    res.writeHead(403,{'Content-Type':'application/json'});
    return res.end(JSON.stringify({error:'主控机当前未开放新设备配对或配对码已过期，请联系管理员刷新配对码'}));
   }
   if(!inputCode||!equal(inputCode,String(pairCfg.code))){
    pairRecordFail(remoteIp);
    res.writeHead(401,{'Content-Type':'application/json'});
    return res.end(JSON.stringify({error:'6 位配对码不正确，请核对后重试'}));
   }
   pairFailures.delete(remoteIp);
   let hubId='';
   try{const hf=path.join(dir,'hub-id.json');if(existsSync(hf))hubId=String(JSON.parse(readFileSync(hf,'utf8')).hubId||'');}catch{}
   const token=credentials._deployment||Object.values(credentials)[0]||'';
   if(!token){res.writeHead(500,{'Content-Type':'application/json'});return res.end(JSON.stringify({error:'主控机尚未初始化同步凭证'}));}
   res.writeHead(200,{'Content-Type':'application/json'});
   return res.end(JSON.stringify({ok:true,hubId,token,deviceName:String(body.deviceName||'运营分机')}));
  }
  if(req.method==='GET'&&url.pathname==='/api/update/manifest'){
   const devId=String(req.headers['x-device-id']||url.searchParams.get('deviceId')||'');
   if(!authorized(req,devId)&&!adminAllowed(req,url)){res.writeHead(401);return res.end();}
   const manifest=buildCodeManifest(process.env.HUB_CODE_ROOT||root);
   res.setHeader('Content-Type','application/json');
   return res.end(JSON.stringify({...manifest,release:readSharedConfig().updateRelease}));
  }
  if(req.method==='GET'&&url.pathname==='/api/update/file'){
   const devId=String(req.headers['x-device-id']||url.searchParams.get('deviceId')||'');
   if(!authorized(req,devId)&&!adminAllowed(req,url)){res.writeHead(401);return res.end();}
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
   if(!devId||(!authorized(req,devId)&&!adminAllowed(req,url))){res.writeHead(401);return res.end();}
   const rows=db.prepare("SELECT * FROM remote_commands WHERE deviceId=? AND status='pending' ORDER BY createdAt ASC LIMIT 5").all(devId);
   const at=new Date().toISOString();
   const mark=db.prepare("UPDATE remote_commands SET status='running',updatedAt=? WHERE id=?");
   for(const r of rows)mark.run(at,r.id);
   res.setHeader('Content-Type','application/json');
   return res.end(JSON.stringify({commands:rows.map(r=>({id:r.id,deviceId:r.deviceId,action:r.action,payload:JSON.parse(r.payload||'{}'),createdAt:r.createdAt}))}));
  }
  if(req.method==='POST'&&url.pathname==='/api/remote-commands/result'){
   const body=await readBody(req,5e6);
   const devId=String(body.deviceId||req.headers['x-device-id']||'').trim();
   if(!devId||(!authorized(req,devId)&&!adminAllowed(req,url))){res.writeHead(401);return res.end();}
   const st=body.status==='failed'?'failed':'done';
   db.prepare('UPDATE remote_commands SET status=?,result=?,updatedAt=? WHERE id=?').run(st,JSON.stringify(body.result||{}),new Date().toISOString(),String(body.id||''));
   res.setHeader('Content-Type','application/json');
   return res.end(JSON.stringify({ok:true}));
  }
  if(req.method==='POST'&&url.pathname==='/api/hot-posts/share'){
   const body=await readBody(req,512000);
   const devId=String(body.deviceId||'');
   if((!devId||!authorized(req,devId))&&!adminAllowed(req,url)){res.writeHead(401);return res.end();}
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
   if(typeof body.deviceId!=='string'||!body.deviceId||body.deviceId.length>200||!authorized(req,body.deviceId)){res.writeHead(401);return res.end();}
   res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({...ingestLogs(body),teamRoster:buildTeamRoster(body.deviceId)}));
  }
  if(url.pathname==='/api/shared-config'){
   if(!adminAllowed(req,url)){res.writeHead(403);return res.end('forbidden');}
   res.setHeader('Content-Type','application/json');
   if(req.method==='GET')return res.end(JSON.stringify(readSharedConfig()));
   if(req.method==='POST')return res.end(JSON.stringify(saveSharedConfig(await readBody(req,1e6))));
  }
  if(req.method==='GET'&&['/api/logs','/api/devices','/api/diagnostics','/logs'].includes(url.pathname)){
   if(!adminAllowed(req,url)){res.writeHead(403);return res.end('forbidden');}
   if(url.pathname==='/logs'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(readFileSync(path.join(root,'public','hub-logs.html')));}
   res.setHeader('Content-Type','application/json');
   if(url.pathname==='/api/logs')return res.end(JSON.stringify(queryLogs(url)));
   if(url.pathname==='/api/diagnostics')return res.end(JSON.stringify(db.prepare('SELECT id,deviceId,deviceName,receivedAt,body FROM diagnostics'+(url.searchParams.get('device')?' WHERE deviceId=?':'')+' ORDER BY id DESC LIMIT 20').all(...(url.searchParams.get('device')?[url.searchParams.get('device')]:[])).map(r=>({...r,body:JSON.parse(r.body)}))));
   const since=new Date(Date.now()-86400000).toISOString();
   const counts=Object.fromEntries(db.prepare("SELECT deviceId,SUM(level IN ('error','fatal')) errors,SUM(level='warn') warns,MAX(CASE WHEN level IN ('error','fatal') THEN at END) lastErrorAt FROM logs WHERE at>=? GROUP BY deviceId").all(since).map(r=>[r.deviceId,r]));
   return res.end(JSON.stringify(db.prepare('SELECT * FROM heartbeats ORDER BY receivedAt DESC').all().map(r=>({...r,body:JSON.parse(r.body||'{}'),errors24h:counts[r.deviceId]?.errors||0,warns24h:counts[r.deviceId]?.warns||0,lastErrorAt:counts[r.deviceId]?.lastErrorAt||null}))));
  }
  if(req.method==='POST'&&req.url==='/api/ingest'){
   let raw='';for await(const c of req){raw+=c;if(Buffer.byteLength(raw)>20e6)throw Error('上报超过20MB');}const body=JSON.parse(raw);
   if(!(credentials[body.deviceId]||credentials._deployment)||!equal(req.headers.authorization,'Bearer '+(credentials[body.deviceId]||credentials._deployment))){res.writeHead(401);return res.end();}
   if(body.action){
    if(!['reserve-customer','begin-contact','release-customer'].includes(body.action)||![body.userId,body.deviceId,body.operationId].every(x=>typeof x==='string'&&x.length>0&&x.length<=200))throw Error('客户归属请求无效');
    const commentKey=typeof body.commentId==='string'&&body.commentId.trim()&&body.commentId.length<=200?'comment:'+body.commentId.trim():'';
    const keys=commentKey?[body.userId,commentKey]:[body.userId];
    res.setHeader('Content-Type','application/json');
    if(body.action==='release-customer'){
     for(const k of keys){
      const old=db.prepare('SELECT * FROM customer_owners WHERE userId=?').get(k);
      if(old&&old.deviceId===body.deviceId&&(old.operationId===body.operationId||old.state!=='attempted'))db.prepare('DELETE FROM customer_owners WHERE userId=?').run(k);
     }
     return res.end(JSON.stringify({allowed:true}));
    }
    for(const k of keys){
     const old=db.prepare('SELECT * FROM customer_owners WHERE userId=?').get(k);
     const own=old&&old.deviceId===body.deviceId&&old.operationId===body.operationId;
     if(old&&(!own||old.state==='attempted')){res.writeHead(409);return res.end(JSON.stringify({allowed:false,error:old.state==='attempted'?'总部已有该客户或该条评论的触达记录，已阻止重复评论':'客户或该条评论已由团队其他任务领取，请勿重复触达'}));}
    }
    const at=new Date().toISOString(),st=body.action==='begin-contact'?(body.stage==='coordinating'?'coordinating':'attempted'):'reserved';
    for(const k of keys)db.prepare('INSERT OR REPLACE INTO customer_owners VALUES(?,?,?,?,?,?)').run(k,body.deviceId,body.operationId,String(body.accountId||''),st,at);
    return res.end(JSON.stringify({allowed:true}));
   }
   if(!body.id||!Number.isSafeInteger(body.revision)||body.revision<1||(body.mode!=='delta'&&(!body.data||!['events','accounts','executions','collections','calls','customers'].every(k=>Array.isArray(body.data[k])))))throw Error('上报格式无效');
   const old=db.prepare('SELECT revision,body FROM devices WHERE id=?').get(body.deviceId);
   if(body.protocol===2&&old&&body.revision<=old.revision&&JSON.parse(old.body).id!==body.id){res.writeHead(409);return res.end(JSON.stringify({code:body.revision<old.revision?'revision_regression':'revision_conflict',revision:old.revision,error:'restore reconciliation required'}));}
   if(body.mode==='delta'&&(!old||body.revision>old.revision)){if(!old||old.revision!==body.baseRevision){res.writeHead(409);return res.end(JSON.stringify({error:'base revision mismatch'}));}body.data=applyDelta(JSON.parse(old.body).data,body.patch);delete body.patch;}
   if(!old||body.revision>old.revision){
    db.prepare('INSERT OR REPLACE INTO devices VALUES(?,?,?,?)').run(body.deviceId,body.revision,JSON.stringify(body),new Date().toISOString());
    rememberContacts(body.deviceId,body.data);
    for(const a of body.data?.accounts||[])rememberTeamAccount({platform:a.platform||(String(a.platformId||'').startsWith('dy:')?'douyin':'xhs'),platformId:a.platformId,name:a.name,deviceName:body.deviceName});
   }
   res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({acceptedId:body.id,applied:!old||body.revision>old.revision||JSON.parse(old.body).id===body.id,revision:Math.max(old?.revision||0,body.revision),teamRoster:buildTeamRoster(body.deviceId)}));
  }
  if(req.method==='GET'&&req.url==='/api/dashboard'){
    if(!adminAllowed(req,url)){res.writeHead(403);return res.end('forbidden');}
   res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(db.prepare('SELECT body,receivedAt FROM devices').all().map(r=>({...JSON.parse(r.body),receivedAt:r.receivedAt}))));
  }
  if(url.pathname==='/api/proxy-relays'&&req.method==='GET'){
   if(!adminAllowed(req,url)){res.writeHead(403);return res.end('forbidden');}
   res.setHeader('Content-Type','application/json');
   return res.end(JSON.stringify({relays:listProxyRelays()}));
  }
  if(url.pathname==='/api/proxy-relays/save'&&req.method==='POST'){
   if(!adminAllowed(req,url)){res.writeHead(403);return res.end('forbidden');}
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
   if(!adminAllowed(req,url)){res.writeHead(403);return res.end('forbidden');}
   const b=await readBody(req,16e3);
   const id=String(b.id||'').trim();
   const prev=activeRelays.get(id);
   if(prev){try{await prev.close();}catch{}activeRelays.delete(id);}
   db.prepare('DELETE FROM proxy_relays WHERE id=?').run(id);
   res.setHeader('Content-Type','application/json');
   return res.end(JSON.stringify({ok:true}));
  }
  if(req.method==='GET'&&url.pathname==='/'){if(!adminAllowed(req,url)){res.writeHead(403);return res.end('forbidden');}res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(readFileSync(path.join(root,'public','hub.html')));}
  res.writeHead(404);res.end();
 }catch(e){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:e.message}));}
});
// 默认只监听本机；在管理员电脑上直接接收局域网/内网穿透上报时设置 HUB_HOST=0.0.0.0 并配置 HUB_ADMIN_TOKEN
if(process.env.NODE_ENV!=='test')hub.listen(Number(process.env.HUB_PORT||8780),process.env.HUB_HOST||'127.0.0.1',()=>{console.log('数据总控制台 http://127.0.0.1:'+(process.env.HUB_PORT||8780)+'  ·  日志中心 http://127.0.0.1:'+(process.env.HUB_PORT||8780)+'/logs');restoreProxyRelays().catch(()=>{});});
