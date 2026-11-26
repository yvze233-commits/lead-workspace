import {disqualifyReason} from './contact-policy.mjs';

const compact=value=>String(value||'').normalize('NFKC').replace(/\s+/g,'');

export function groundIntent(lead,analysis){
 if(analysis.identity==='老师机构'){
  return {...analysis,intent:'无',value:'无效',demandType:'非目标',reason:analysis.reason||'规则复核排除：同行/老师/机构身份'};
 }
 if(!['高','中'].includes(analysis.intent)&&analysis.value!=='可跟进')return analysis;
 const blocked=disqualifyReason(lead.content,lead);
 if(blocked){
  return {...analysis,intent:'无',value:'无效',demandType:'非目标',reason:'规则复核排除：'+blocked};
 }
 const evidence=compact(analysis.evidence).replace(/^[“”"「『]+|[“”"」』]+$/g,'');
 const own=compact(lead.content);
 if(evidence&&own.includes(evidence)&&!/^(?:d+|顶+|来了|哈哈+|[^\p{L}\p{N}]+)$/iu.test(evidence))return analysis;
 return {...analysis,identity:'未知',intent:'未知',value:'待复核',need:'客户本人原话不足以判断选课需求',evidence:lead.content||'',reason:'未找到能支持该意向的本人原话；笔记和父评论只作背景。'};
}
