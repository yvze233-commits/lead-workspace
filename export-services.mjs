import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
const destination=process.argv[2];
if(!destination)throw Error('需要内部包输出目录');
const db=new DatabaseSync(path.join(process.env.DATA_DIR||'data','leads.db'),{readOnly:true});
try {
 const read=id=>JSON.parse(db.prepare('SELECT body FROM records WHERE id=?').get(id)?.body||'null');
 const ai=read('settings'),tk=read('tikhub-config');
 if(!ai?.apiKey||!ai?.model||!ai?.baseUrl||!tk?.apiKey)throw Error('打包电脑的 AI 或 TikHub 配置缺失，停止打包');
 mkdirSync(destination,{recursive:true});
 writeFileSync(path.join(destination,'services.json'),JSON.stringify({ai:{baseUrl:ai.baseUrl,model:ai.model,apiKey:ai.apiKey,business:ai.business},tikhub:{apiKey:tk.apiKey}}));
 console.log('内部接口配置已导出，未包含客户或账号数据');
} finally {db.close();}
