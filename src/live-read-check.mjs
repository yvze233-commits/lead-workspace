// Explicitly invoked acceptance check: at most two paid TikHub reads, one AI plan.
// Uses in-memory collector records; does not create customer tasks or send comments.
import {DatabaseSync} from 'node:sqlite';
import {installCollector} from './collector.mjs';
const db=new DatabaseSync(new URL('../data/leads.db',import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1'),{readOnly:true});
const row=db.prepare('SELECT body FROM records WHERE id=?').get('tikhub-config');db.close();
if(!row)throw Error('本机未配置 TikHub');
const rows=new Map(),store={all:k=>[...rows.values()].filter(x=>x.k===k).map(x=>x.b),get:id=>rows.get(id)?.b,put:(k,b)=>{rows.set(b.id,{k,b});return b;},now:()=>new Date().toISOString()};
store.put('config',JSON.parse(row.body));
const collector=installCollector(store),base='http://127.0.0.1:8770/api/';
const post=async(route,b)=>{const r=await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b),signal:AbortSignal.timeout(100000)});const data=await r.json();return r.ok?data:{error:data.error};};
const results=await Promise.all([
 (async()=>{const {id}=await collector.route('/api/collect',{keyword:'日语培训机构怎么选',pages:1,maxNotes:1,commentPages:1,maxRequests:2,maxAI:1,autoAI:false,includeAuthors:false,sort:'general',timeFilter:'一周内',noteType:'不限',commentSort:'latest_v2'});while(store.get(id).status==='运行中')await new Promise(r=>setTimeout(r,200));const j=store.get(id);return {check:'TikHub 小样本读取',status:j.status,requests:j.requests,notes:j.notes,records:j.added,error:j.error||null};})(),
 (async()=>{const r=await post('collection-plan',{goal:'验收：查找最近寻找日语培训机构、询问费用试听的用户；只生成小样本方案，不启动采集或评论。'});return {check:'AI 项目规划接口',success:!!r.plan,error:r.error||null};})(),
 (async()=>{const r=await post('executor/status',{});return {check:'小红书执行器登录检查',connected:r.connected,loggedIn:r.loggedIn,error:r.error||null};})()
]);
console.log(JSON.stringify(results,null,2));
