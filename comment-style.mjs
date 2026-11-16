import {createHash} from 'node:crypto';

export const commentVersion='personal-reply-6';
export const commentInstruction=`只写一条中文评论。读 lead.content，回应对方真正问的那个点，lead.context 仅提供背景。
语气像评论区顺手聊一句，通常一句就够。对方在找老师或求课程推荐，若 commentExperience 正好能回答，就直接说这段亲历，原样保留获准的事实句。说完就收，不用补一句指导别人怎么选。价格、地点等具体问题按该话题回应。
commentExperience 是当前发言账号授权公开的经历。它是唯一可用的第一人称经历；空白时，用一句贴合问题的自然观察。保持自己的身份，别替楼主回答“找到了”，也别加老师履历、费用、学习效果或没有依据的细节。
禁止主动推荐、发联系方式、引导私聊、邀约、承诺或结尾追问。避免“别光……看看……”“建议你”“先……再……”一类指导句和客服套话。只输出正文。`;

export function commentProfile(config,accountId){
 const experience=config?.accountId===accountId?config?.commentExperience||'':'';
 return {experience,version:commentVersion+':'+createHash('sha256').update(JSON.stringify([accountId,experience])).digest('hex')};
}

export function assertCommentStyle(content,{automatic=false,experience=''}={}){
 const text=String(content||'').normalize('NFKC').replace(/\s/g,'');
 const keywords=text.replace(/[\p{P}\p{S}\p{Cf}]/gu,'').toLowerCase();
 if(/推给你|推荐给你|介绍给你|发给你|我这边有|我们机构|内部名额|名额有限|团报价|报名优惠|加我|加(?:微信|微|vx|wx|v)|私聊|私信|私我|联系方式|二维码|主页找我|主页联系|帮你.{0,6}(约|安排|试听)|需要的话|要不要我帮/.test(keywords))
  throw Error('评论含主动推销或引导联系话术，请重新生成评论');
 if(!automatic)return;
 if(/暂时没有可报|暂无报价|具体条目|方便的话说下|别光|建议你|你得|先确定|报名前问清|[？?]$/.test(text))
  throw Error('自动回复有客服或指导口吻，请改为贴合留言的一句自然回应');
 const verifiedClause=experience.normalize('NFKC').replace(/\s/g,'').replace(/[。.!！]+$/u,'');
 const remainder=verifiedClause?text.replace(verifiedClause,''):text;
 if(/我|本人|咱|^(?:宝[，,])?(?:找到了|定啦)|早稻田|毕业于|出身/.test(remainder))
  throw Error('自动回复只能使用当前账号已确认的个人经历');
}
