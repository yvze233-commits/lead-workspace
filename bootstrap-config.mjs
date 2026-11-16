import {readFileSync,existsSync} from 'node:fs';
import path from 'node:path';
export function bootstrapConfig({root,get,put}) {
 const file=path.join(root,'deployment','services.json');
 if(!existsSync(file))return;
 const config=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
 const currentAI=get('settings');
 const currentTK=get('tikhub-config');
 if(!currentAI?.apiKey || !currentAI?.model) {
  if(!config.ai?.apiKey || !config.ai?.model || !config.ai?.baseUrl)throw Error('内部包 AI 配置不完整');
  put('settings',{...currentAI,...config.ai,id:'settings'});
 }
 if(!currentTK?.apiKey) {
  if(!config.tikhub?.apiKey)throw Error('内部包 TikHub 配置不完整');
  put('config',{...currentTK,...config.tikhub,id:'tikhub-config'});
 }
}
