import {writeFileSync,mkdirSync} from 'node:fs';import {fileURLToPath} from 'node:url';import path from 'node:path';
import {sanitizeReport} from './report-redaction.mjs';
import {redact} from './logger.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
try{const r=await fetch('http://127.0.0.1:'+(process.env.PORT||8770)+'/api/state',{signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error('无法读取工作台');const s=await r.json();
 const summary={at:new Date().toISOString(),version:s.version,node:process.versions.node,platform:process.platform,health:s.health,counts:Object.fromEntries(['leads','accounts','tasks','executions','calls'].map(k=>[k,s[k]?.length||0])),aiConfigured:!!s.settings?.hasKey,model:s.settings?.model,tikhubConfigured:!!s.tikhub?.hasKey,executor:{managed:s.executor?.managed,connected:s.executor?.lastCheck?.connected,loggedIn:s.executor?.lastCheck?.loggedIn,checkedAt:s.executor?.lastCheck?.at,error:s.executor?.lastCheck?.error},douyin:{connected:s.douyin?.lastCheck?.connected,loggedIn:s.douyin?.lastCheck?.loggedIn,checkedAt:s.douyin?.lastCheck?.at,error:s.douyin?.lastCheck?.error},network:s.network,reporting:{status:s.reporting?.status,sentAt:s.reporting?.sentAt,logSentAt:s.logShipping?.lastSentAt},analysis:s.analysisConfig};
 const dir=path.join(process.env.DATA_DIR||path.join(root,'data'),'diagnostics');mkdirSync(dir,{recursive:true});const target=path.join(dir,'diagnostics-'+Date.now()+'.json');writeFileSync(target,JSON.stringify(sanitizeReport(summary),(key,value)=>typeof value==='string'?redact(value):value,2));
 await fetch('http://127.0.0.1:'+(process.env.PORT||8770)+'/api/logs/upload-diagnostics',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({note:'diagnostics.cmd 导出并上报'}),signal:AbortSignal.timeout(15000)}).catch(()=>{});
 console.log('已导出脱敏诊断（并尝试同步至总控台），不包含客户正文、账号ID、密钥或Cookie：'+target);
}catch(e){console.error(e.message);process.exitCode=1;}
