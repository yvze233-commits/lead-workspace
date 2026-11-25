import {existsSync,readdirSync,statSync,renameSync,unlinkSync,appendFileSync} from 'node:fs';
import path from 'node:path';
export function maintainWorkspace(root){
 const backups=path.join(root,'data','backups');
 if(existsSync(backups)){
  const daily=readdirSync(backups).filter(n=>/^leads-\d{4}-\d{2}-\d{2}\.db$/.test(n)).sort().reverse();
  for(const n of daily.slice(14))unlinkSync(path.join(backups,n));
 }
 for(const file of [path.join(root,'data','supervisor.log'),path.join(root,'data','executor','service.log'),path.join(root,'data','logs','app.log')])rotateLog(file);
}
export function rotateLog(file){
  try{
   if(!existsSync(file)||statSync(file).size<5*1024*1024)return;
   if(existsSync(file+'.3'))try{unlinkSync(file+'.3');}catch{}
   for(let i=2;i>=1;i--)if(existsSync(file+'.'+i))try{renameSync(file+'.'+i,file+'.'+(i+1));}catch{}
   renameSync(file,file+'.1');
  }catch{}
}
export function appendBoundedLog(file,chunk){rotateLog(file);appendFileSync(file,chunk);}
