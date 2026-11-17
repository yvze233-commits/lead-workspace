import {applyDelta} from './sync-protocol.mjs';
import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {timingSafeEqual} from 'node:crypto';
const root=path.dirname(fileURLToPath(import.meta.url)),dir=process.env.HUB_DATA_DIR||path.join(root,'hub-data');mkdirSync(dir,{recursive:true});
const db=new DatabaseSync(path.join(dir,'hub.db'));db.exec('CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,revision INTEGER,body TEXT,receivedAt TEXT)');
db.exec('CREATE TABLE IF NOT EXISTS customer_owners(userId TEXT PRIMARY KEY,deviceId TEXT NOT NULL,operationId TEXT NOT NULL,accountId TEXT,state TEXT NOT NULL,updatedAt TEXT NOT NULL)');
function rememberContacts(deviceId,data){
 for(const x of data?.executions||[]){
  const userId=x.target?.userId||(data.leads||[]).find(l=>l.id===x.leadId)?.userId;
  if(x.sendPhase==='preflight')continue;
  if(!userId||!['发送中','结果未知','执行器报告成功','已核验成功'].includes(x.status))continue;
  db.prepare("INSERT INTO customer_owners VALUES(?,?,?,?,?,?) ON CONFLICT(userId) DO UPDATE SET state='attempted' WHERE customer_owners.deviceId=excluded.deviceId AND customer_owners.operationId=excluded.operationId").run(userId,deviceId,x.taskId||x.id,x.accountId||'','attempted',new Date().toISOString());
 }
}
for(const r of db.prepare('SELECT id,body FROM devices').all())rememberContacts(r.id,JSON.parse(r.body).data);
const credentials=JSON.parse(readFileSync(path.join(dir,'devices.json'),'utf8'));
const equal=(a,b)=>{const x=Buffer.from(a||''),y=Buffer.from(b||'');return x.length===y.length&&timingSafeEqual(x,y);};
export const hub=http.createServer(async(req,res)=>{
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Cache-Control','no-store');
 try{
  if(req.method==='POST'&&req.url==='/api/ingest'){
   let raw='';for await(const c of req){raw+=c;if(Buffer.byteLength(raw)>20e6)throw Error('上报超过20MB');}const body=JSON.parse(raw);
   if(!(credentials[body.deviceId]||credentials._deployment)||!equal(req.headers.authorization,'Bearer '+(credentials[body.deviceId]||credentials._deployment))){res.writeHead(401);return res.end();}
   if(body.action){
    if(!['reserve-customer','begin-contact','release-customer'].includes(body.action)||![body.userId,body.deviceId,body.operationId].every(x=>typeof x==='string'&&x.length>0&&x.length<=200))throw Error('客户归属请求无效');
    const old=db.prepare('SELECT * FROM customer_owners WHERE userId=?').get(body.userId);
    const own=old&&old.deviceId===body.deviceId&&old.operationId===body.operationId;
    res.setHeader('Content-Type','application/json');
    if(old&&(!own||old.state==='attempted')){res.writeHead(409);return res.end(JSON.stringify({allowed:false,error:old.state==='attempted'?'总部已有该客户的触达或待核验记录，已阻止重复评论':'客户已由其他任务领取，请勿重复触达'}));}
    if(body.action==='release-customer'){
     if(own)db.prepare("DELETE FROM customer_owners WHERE userId=? AND state='reserved'").run(body.userId);
    }else{
     db.prepare('INSERT OR REPLACE INTO customer_owners VALUES(?,?,?,?,?,?)').run(body.userId,body.deviceId,body.operationId,String(body.accountId||''),body.action==='begin-contact'?'attempted':'reserved',new Date().toISOString());
    }
    return res.end(JSON.stringify({allowed:true}));
   }
   if(!body.id||!Number.isSafeInteger(body.revision)||body.revision<1||(body.mode!=='delta'&&(!body.data||!['events','accounts','executions','collections','calls','customers'].every(k=>Array.isArray(body.data[k])))))throw Error('上报格式无效');
   const old=db.prepare('SELECT revision,body FROM devices WHERE id=?').get(body.deviceId);
   if(body.protocol===2&&old&&body.revision<=old.revision&&JSON.parse(old.body).id!==body.id){res.writeHead(409);return res.end(JSON.stringify({code:body.revision<old.revision?'revision_regression':'revision_conflict',revision:old.revision,error:'restore reconciliation required'}));}
   if(body.mode==='delta'&&(!old||body.revision>old.revision)){if(!old||old.revision!==body.baseRevision){res.writeHead(409);return res.end(JSON.stringify({error:'base revision mismatch'}));}body.data=applyDelta(JSON.parse(old.body).data,body.patch);delete body.patch;}
   if(!old||body.revision>old.revision){db.prepare('INSERT OR REPLACE INTO devices VALUES(?,?,?,?)').run(body.deviceId,body.revision,JSON.stringify(body),new Date().toISOString());rememberContacts(body.deviceId,body.data);}
   res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({acceptedId:body.id,applied:!old||body.revision>old.revision||JSON.parse(old.body).id===body.id,revision:Math.max(old?.revision||0,body.revision)}));
  }
  if(req.method==='GET'&&req.url==='/api/dashboard'){
   res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(db.prepare('SELECT body,receivedAt FROM devices').all().map(r=>({...JSON.parse(r.body),receivedAt:r.receivedAt}))));
  }
  if(req.method==='GET'&&req.url==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(readFileSync(path.join(root,'public','hub.html')));}
  res.writeHead(404);res.end();
 }catch(e){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:e.message}));}
});
if(process.env.NODE_ENV!=='test')hub.listen(Number(process.env.HUB_PORT||8780),'127.0.0.1',()=>console.log('数据总控制台 http://127.0.0.1:8780'));
