import {DatabaseSync} from 'node:sqlite';import {existsSync,mkdirSync,copyFileSync,readFileSync} from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),dir=process.env.DATA_DIR||path.join(root,'data'),database=path.join(dir,'leads.db');
try{
 const mode=process.argv[2];if(!['backup','restore'].includes(mode))throw Error('用法：admin-db.mjs backup 或 restore 备份路径');
 const stamp=new Date().toISOString().replace(/[:.]/g,'-'),folder=path.join(dir,'backups');mkdirSync(folder,{recursive:true});
 if(mode==='restore'){
  const file=path.resolve(process.argv[3]||'');if(file===path.resolve(database)||!existsSync(file))throw Error('请选择独立备份文件');
  let running=false;try{running=(await fetch('http://127.0.0.1:'+(process.env.PORT||8770)+'/api/health',{signal:AbortSignal.timeout(1500)})).ok;}catch{}if(running)throw Error('请先运行 stop.cmd 停止工作台');
  const pidFile=path.join(dir,'supervisor.json');if(existsSync(pidFile)){let alive=false;try{process.kill(JSON.parse(readFileSync(pidFile)).pid,0);alive=true;}catch{}if(alive)throw Error('启动器仍在运行，请先停止');}
  const source=new DatabaseSync(file,{readOnly:true});try{if(source.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('备份数据库校验失败');source.prepare('SELECT body FROM records LIMIT 1').all();}finally{source.close();}
  if(existsSync(database)){const current=new DatabaseSync(database);try{current.exec("VACUUM INTO '"+path.join(folder,'before-restore-'+stamp+'.db').replaceAll("'","''")+"'");}finally{current.close();}}
  if(existsSync(database+'-wal')||existsSync(database+'-shm'))throw Error('检测到数据库日志文件，请管理员先完成数据库检查，未覆盖原库');
  copyFileSync(file,database);const restored=new DatabaseSync(database);try{const outbox={id:'reporting-outbox',status:'恢复校验暂停',recoveryBlocked:true,error:'数据库已恢复，已暂停总部同步以保护总部较新数据。请管理员联调版本后再恢复同步。'};restored.prepare('INSERT INTO records VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(outbox.id,'report-outbox',JSON.stringify(outbox));}finally{restored.close();}
  console.log('备份已恢复；原库已保留为 before-restore 备份。总部同步保持暂停，未覆盖总部数据。');
 }else{if(!existsSync(database))throw Error('本机尚无数据库');const db=new DatabaseSync(database);const file=path.join(folder,'manual-'+stamp+'.db');try{db.exec("VACUUM INTO '"+file.replaceAll("'","''")+"'");}finally{db.close();}console.log('在线备份已保存：'+file);}
}catch(e){console.error(e.message);process.exitCode=1;}
