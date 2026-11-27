const selectFields=(value,keys)=>Object.fromEntries(keys.filter(key=>Object.hasOwn(value,key)).map(key=>[key,value[key]]));

export function saveAdminConfig({body,settings,tikhub,put,now,transaction,busy}){
 if(busy)throw Error('正在调用接口，请等待当前任务完成后维护配置');
 const {ai, tikhub:tk}=body;if(!ai&&!tk)throw Error('请提供 AI 或 TikHub 配置');
 let nextAI,nextTK;
 const safeAI=ai?selectFields(ai,['baseUrl','model','apiKey','business']):null;
 const safeTK=tk?selectFields(tk,['apiKey']):null;
 if(ai){nextAI={...settings,...safeAI,id:'settings'};const u=new URL(nextAI.baseUrl);if(u.username||u.password||u.search||u.hash||!(u.protocol==='https:'||(u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname))))throw Error('AI 接口必须使用 HTTPS，本机测试允许 HTTP');if(!String(nextAI.model||'').trim()||!String(nextAI.apiKey||'').trim())throw Error('AI 模型与密钥不能为空');if(/填写/.test(nextAI.model)||/填写/.test(nextAI.apiKey))throw Error('请替换示例占位内容');nextAI.connectionChangedAt=now();}
 if(tk){nextTK={...tikhub,...safeTK,id:'tikhub-config'};if(!String(nextTK.apiKey||'').trim()||/填写/.test(nextTK.apiKey))throw Error('TikHub 密钥不能为空或占位内容');nextTK.updatedAt=now();}
 transaction(()=>{put('admin-config-backup',{id:'admin-config-backup:previous',at:now(),settings:{baseUrl:settings.baseUrl||'',model:settings.model||'',business:settings.business||'',hasKey:!!settings.apiKey},tikhub:{hasKey:!!tikhub.apiKey}});if(nextAI)put('settings',nextAI);if(nextTK)put('config',nextTK);});
 return {ok:true,aiUpdated:!!nextAI,tikhubUpdated:!!nextTK};
}
