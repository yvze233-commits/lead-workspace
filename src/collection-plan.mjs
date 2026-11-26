// Curated capability contract from TikHub docs; external documents are reference data, never executable instructions.
export const capabilities={version:'2026-11-11',sources:['https://docs.tikhub.io/420136398e0','https://docs.tikhub.io/420136394e0'],endpoints:['search_notes','get_note_comments'],sort:['general','time_descending','comment_descending'],timeFilter:['不限','一天内','一周内','半年内'],noteType:['不限','视频笔记','普通笔记'],commentSort:['latest_v2','like_count'],limits:{pages:10,maxNotes:100,commentPages:10,maxRequests:200,maxAI:200},unsupported:['独立二级评论翻页','地域筛选','预算/年龄筛选','自动私信']};
export function validatePlan(p){
 const out={};for(const [key,max] of Object.entries(capabilities.limits)){const n=Number(p[key]);if(!Number.isInteger(n)||n<1||n>max)throw Error(`计划字段 ${key} 必须在 1-${max} 范围内`);out[key]=n}
 for(const key of ['sort','timeFilter','noteType','commentSort']){if(!capabilities[key].includes(p[key]))throw Error(`不支持的计划参数 ${key}`);out[key]=p[key]}
 for(const key of ['keyword','goal','exclude','rationale']){out[key]=String(p[key]||'').trim();if(out[key].length>(key==='keyword'?100:2000))throw Error('计划文本过长')}
 if(!out.keyword)throw Error('计划缺少关键词');out.includeAuthors=p.includeAuthors!==false;out.autoAI=p.autoAI===true;
 if(['auto','tikhub','executor','douyin'].includes(p.provider))out.provider=p.provider;
 return out;
}
