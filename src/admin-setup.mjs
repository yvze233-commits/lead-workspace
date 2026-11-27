import {readFileSync} from 'node:fs';
import {redact} from './logger.mjs';
import {sanitizeReport} from './report-redaction.mjs';
// Administrator-only CLI. Never log configuration values or copy this file into a chat.
const base='http://127.0.0.1:'+(process.env.PORT||8770);
async function api(route,body){
 const r=await fetch(base+'/api/'+route,{...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(10000)});
 const data=await r.json().catch(()=>null);
 if(!r.ok)throw Error(`${route} 初始化失败（HTTP ${r.status}）${typeof data?.error==='string'?'：'+redact(sanitizeReport(data.error)):''}`);
 if(!data||typeof data!=='object')throw Error(`${route} 返回非 JSON 响应（HTTP ${r.status}）`);
 return data;
}
try{
 if(!process.argv[2])throw Error('用法：node admin-setup.mjs 管理员配置文件.json');
 const c=JSON.parse(readFileSync(process.argv[2],'utf8').replace(/^\uFEFF/,''));
 const maintenance=process.argv.includes('--maintain');
 if(!maintenance&&(!c.ai?.baseUrl||!c.ai?.model||!c.ai?.apiKey||!c.tikhub?.apiKey))throw Error('缺少 AI 或 TikHub 配置，请参考 deployment/admin.example.json');
 if(c.account&&(!c.account.operator||!c.account.platformId||/填写|实际小红书账号ID/.test(c.account.platformId)))throw Error('账号信息不完整；可删除 account 配置，在界面扫码后绑定当前账号');
 const state=await api('state');
 if(!maintenance&&(state.leads.length||state.tasks.length))throw Error('已有业务数据，请使用 admin-maintain.cmd 更新接口配置');
 await api('admin/config',{ai:c.ai,tikhub:c.tikhub});
 if(c.account&&!maintenance){const account=state.accounts.find(a=>a.platformId===c.account.platformId)||await api('accounts',c.account);await api('workflow/config',{enabled:true,accountId:account.id,dailyDraftLimit:30});}
 console.log(maintenance?'接口配置已更新，本机只保留最近一次脱敏变更记录；客户数据和任务保持不变。':'接口初始化完成。请扫码登录，再点击「绑定当前登录账号」，自动登记账号并开启草稿准备。');
}catch(e){console.error(e instanceof SyntaxError?'配置 JSON 格式错误，请检查文件。':e.message==='fetch failed'?'请先启动 start.cmd，再执行初始化。':e.message);process.exitCode=1;}
