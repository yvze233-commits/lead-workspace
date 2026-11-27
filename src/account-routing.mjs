import {detectCommentScenario} from './comment-style.mjs';

const occupied=new Set(['待发送','发送中','结果未知','执行器报告成功','已核验成功']);
const verifyError=/二次身份验证|账号保护|触发安全验证|滑块|验证码/;
const verificationCooldownMs=15*60000;
export const isReadyPid=value=>Boolean(value)&&!/^(?:xhs|dy):pending-/i.test(String(value));
const isDouyin=account=>account?.platform==='douyin'||String(account?.platformId||'').startsWith('dy:');
const isReady=account=>isReadyPid(account?.platformId)&&account.enabled!==false;

export function accountRouting({accounts,executions,get,config,at}){
 const activity=new Map(),failures=new Map(),successes=new Map(),counts=new Map();
 const remember=(map,id,time)=>{if(time>(map.get(id)||''))map.set(id,time);};
 for(const row of executions){
  if(!row.accountId)continue;
  const time=String(row.finishedAt||row.createdAt||'');
  if(row.status!=='已取消')remember(activity,row.accountId,time);
  if(row.status==='发送前失败'&&!row.retriedAt&&verifyError.test(String(row.error||'')))remember(failures,row.accountId,time);
  if(['已核验成功','执行器报告成功'].includes(row.status))remember(successes,row.accountId,time);
  if(row.feedId&&occupied.has(row.status)){
   if(!counts.has(row.accountId))counts.set(row.accountId,new Map());
   const feeds=counts.get(row.accountId);
   feeds.set(row.feedId,(feeds.get(row.feedId)||0)+1);
  }
 }
 const pools=new Map([[true,[]],[false,[]]]);
 for(const account of accounts)if(isReady(account))pools.get(isDouyin(account)).push(account);
 const feedCount=(id,feed)=>counts.get(id)?.get(feed)||0;
 const blocked=id=>{
  const failed=failures.get(id);
  return Boolean(failed&&!(successes.get(id)>failed)&&Date.parse(at)<Date.parse(failed)+verificationCooldownMs);
 };
 function resolve(lead){
  const dy=lead.platform==='douyin';
  const owner=get(get('customer:'+lead.userId)?.ownerAccountId||'');
  if(isReady(owner)&&dy===isDouyin(owner))return blocked(owner.id)?'':owner.id;
  const pool=pools.get(dy);
  if(!pool.length)return '';
  const healthy=pool.filter(account=>!blocked(account.id));
  if(!healthy.length)return '';
  const limit=config.maxCommentsPerFeed||0;
  const underLimit=limit>0&&lead.feedId?healthy.filter(account=>feedCount(account.id,lead.feedId)<limit):healthy;
  const activePool=underLimit.length?underLimit:healthy;
  if(activePool.length===1)return activePool[0].id;
  const {language}=detectCommentScenario(lead.content,lead.context);
  const languageMatched=['ja','ko'].includes(language)?activePool.filter(account=>account.language===language):[];
  const general=activePool.filter(account=>!account.language||account.language==='all');
  const candidates=languageMatched.length?languageMatched:general.length?general:activePool;
  const count=account=>limit>0?feedCount(account.id,lead.feedId):0;
  candidates.sort((left,right)=>count(left)-count(right)||(activity.get(left.id)||'').localeCompare(activity.get(right.id)||''));
  return candidates[0]?.id||'';
 }
 const hasReadyPool=platform=>pools.get(platform==='douyin').length>0;
 return {resolve,feedCount,blocked,hasReadyPool};
}
