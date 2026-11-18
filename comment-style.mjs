import {createHash} from 'node:crypto';

export const commentVersion='personal-reply-7';
export const commentInstruction=`只写一条中文评论。读 lead.content，回应对方真正问的那个点，lead.context 只提供背景。
语气像评论区顺手聊一句，通常一句就够。评论只陈述当前账号已经确认并授权公开的真实经历，原样保留 commentExperience 中的事实句。不要主动推荐老师、课程或机构，不要说“推给你”“推荐给你”，不要提供联系方式、引导私聊、邀约、承诺或结尾追问。
对方问“你最后找到了吗、我也想找个班”时，只聊自己已经找到并正在学习的真实状态，留下空白等对方继续问。对方问“怎么开始、零基础怎么学”时，可以给一句具体起步建议，再接已确认的亲历。只在 lead.content 明确询问入门方法时使用“先练五十音”“前两周纠音”这类起步建议。
价格问题只说明帖子是否提供具体价格，不猜班型、课时、地点或效果。没有授权亲历时，用贴合问题的客观观察。不要把楼主或留言者的经历写成自己的经历，也不要增加“毕业于”“专门带零基础”“学得很顺”等未授权细节。只输出正文。`;

export function commentProfile(config,accountId){
 const experience=config?.accountId===accountId?config?.commentExperience||'':'';
 return {experience,version:commentVersion+':'+createHash('sha256').update(JSON.stringify([accountId,experience])).digest('hex')};
}

export function assertCommentStyle(content,{automatic=false,experience='',leadContent=''}={}){
 const text=String(content||'').normalize('NFKC').replace(/\s/g,'');
 const keywords=text.replace(/[\p{P}\p{S}\p{Cf}]/gu,'').toLowerCase();
 if(/推给你|推荐给你|给你推荐|我推荐|推荐你|介绍给你|发给你|可以推|推荐一家|推荐一个|推荐个|我这边有|我们机构|内部名额|名额有限|团报价|报名优惠|加我|加(?:微信|微|vx|wx|v)|私聊|私信|私我|联系方式|二维码|主页找我|主页联系|帮你.{0,6}(约|安排|试听)|需要的话|要不要我帮/.test(keywords))
  throw Error('评论含主动推销或引导联系话术，请重新生成评论');
 if(!automatic)return;
 const howToStart=/怎么开始|如何开始|零基础|入门/.test(String(leadContent||''));
 const asksFound=/找到了吗|最后找到了/.test(String(leadContent||''));
 if(/暂时没有可报|暂无报价|具体条目|方便的话说下|别光|你得|先确定|报名前问清|[？?]$/.test(text))
  throw Error('自动回复有客服或指导口吻，请改为贴合留言的一句自然回应');
 if(!howToStart&&/建议|先练|前两周|你可以先|先看|先问|再选|起步/.test(text))
  throw Error('只有对方询问入门方法时才能给起步建议');
 const verifiedClause=experience.normalize('NFKC').replace(/\s/g,'').replace(/[。.!！]+$/u,'');
 const remainder=verifiedClause?text.replace(verifiedClause,''):text;
 if(/我|本人|咱|早稻田|毕业于|出身/.test(remainder)||(!asksFound&&/^(?:宝[，,])?(?:找到了|定啦)/.test(remainder)))
  throw Error('自动回复只能使用当前账号已确认的个人经历');
}
