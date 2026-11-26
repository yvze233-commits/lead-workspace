// Local diagnostics: no paid requests or secret output.
try{
 const r=await fetch('http://127.0.0.1:'+(process.env.PORT||8770)+'/api/state',{signal:AbortSignal.timeout(10000)});
 if(!r.ok)throw Error('工作台状态读取失败');const s=await r.json();
 const checks=[['Node.js 24+',Number(process.versions.node.split('.')[0])>=24],['AI 密钥与模型',!!s.settings?.hasKey&&!!s.settings.model],['TikHub 已配置',!!s.tikhub?.hasKey],['总部统一配置',!!s.reporting?.managed&&s.reporting?.enabled],['跟进账号',!!s.accounts?.length],['自动草稿准备',!!s.workflow?.enabled&&!!s.workflow.accountId],['最近登录检查成功',!!s.executor?.lastCheck?.connected&&!!s.executor?.lastCheck?.loggedIn]];
 console.log('工作台版本：'+s.version);for(const [label,ok]of checks)console.log((ok?'[通过] ':'[待处理] ')+label);
 console.log('总部状态：'+s.reporting.status+'；最近确认：'+(s.reporting.sentAt||'尚无'));
 console.log('登录检查时间：'+(s.executor?.lastCheck?.at||'尚无')+'（历史记录，不代表当前实时在线）');
 console.log('待分析：'+(s.analysisConfig.unanalysed??s.analysisConfig.backlog)+'；待重新分析：'+(s.analysisConfig.reanalysis||0));
 if(checks.some(([,ok])=>!ok))process.exitCode=1;
}catch{console.error('无法检查工作台，请先运行 start.cmd。');process.exitCode=1;}
