export function saveAdminConfig({body,settings,tikhub,put,now,transaction,busy}){
 if(busy)throw Error('正在调用接口，请等待当前任务完成后维护配置');
 const {ai, tikhub:tk}=body;if(!ai&&!tk)throw Error('请提供 AI 或 TikHub 配置');
 let nextAI,nextTK;
 if(ai){nextAI={...settings,...ai,id:'settings'};const u=new URL(nextAI.baseUrl);if(u.username||u.password||u.search||u.hash||!(u.protocol==='https:'||(u.protocol==='http:'&&['127.0.0.1','localhost'].includes(u.hostname))))throw Error('AI 接口必须使用 HTTPS，本机测试允许 HTTP');if(!String(nextAI.model||'').trim()||!String(nextAI.apiKey||'').trim())throw Error('AI 模型与密钥不能为空');if(/填写/.test(nextAI.model)||/填写/.test(nextAI.apiKey))throw Error('请替换示例占位内容');nextAI.connectionChangedAt=now();}
 if(tk){nextTK={...tikhub,...tk,id:'tikhub-config'};if(!String(nextTK.apiKey||'').trim()||/填写/.test(nextTK.apiKey))throw Error('TikHub 密钥不能为空或占位内容');nextTK.updatedAt=now();}
 transaction(()=>{put('admin-config-backup',{id:'admin-config-backup:'+now(),at:now(),settings,tikhub});if(nextAI)put('settings',nextAI);if(nextTK)put('config',nextTK);});
 return {ok:true,aiUpdated:!!nextAI,tikhubUpdated:!!nextTK};
}
