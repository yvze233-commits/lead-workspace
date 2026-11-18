import {createHash} from 'node:crypto';

export const commentVersion='personal-reply-7';
export const commentInstruction=`只写一条中文评论。读 lead.content，回应对方真正问的那个点，lead.context 只提供背景。
当前账号的人设是系统学习过日语的学长或前辈。评论要像同一阵营的过来人交流，先代入 commentExperience 中已确认的亲历，再根据对方问题选择一句自然表达。commentExperience 中的事实句可以原样组合，不能扩写成新的学历、考试结果、教学资历或学习效果。
对方问“你最后找到了吗、我也想找个班”时，聊自己找到课程或老师后的真实体验，例如挑选过程、入门阶段感受、学习节奏和踩坑情况，留下空白等对方继续问。对方问“怎么开始、零基础怎么学”时，给一句具体起步建议，再接自己刚开始的真实经历。只在 lead.content 明确询问入门方法时使用五十音、发音、纠音或前两周等起步建议。
禁止主动推荐老师、课程或机构，不要说“推给你”“推荐给你”，不要提供联系方式、引导私聊、邀约、承诺或结尾追问。价格问题只说明帖子是否提供具体价格，不猜班型、课时、地点或效果。只输出正文。`;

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
 const clauses=experience.normalize('NFKC').split(/[；;。！？!?]+/u).map(x=>x.replace(/\s/g,'')).filter(x=>x.length>1);
 let remainder=text;
 for(const clause of clauses)remainder=remainder.replace('我'+clause,'').replace(clause,'');
 const factPatterns=[
  [/早稻田(?:毕业)?(?:的)?老师?/gu,/早稻田/gu],
  [/专门带零基础/gu,/专门带零基础/gu],
  [/零基础/gu,/零基础/gu],
  [/五十音/gu,/五十音/gu],
  [/(?:发音|纠音)/gu,/(?:发音|纠音)/gu],
  [/(?:我)?(?:现在|目前)跟(?:着|的)?一?位?/gu,/早稻田/gu],
  [/我自己跟(?:着)?一?位?/gu,/早稻田/gu],
  [/上岸/gu,/上岸/gu],
  [/(?:备考|考N[1-5])/giu,/备考/gu],
  [/学得[^，。；]*顺/gu,/学得(?:还挺)?顺/gu],
  [/带得[^，。；]*细/gu,/带得(?:特别)?细/gu],
  [/节奏[^，。；]*稳/gu,/节奏带得挺稳/gu],
  [/踩坑/gu,/踩坑/gu],
  [/挑花眼/gu,/挑花眼/gu],
  [/省力/gu,/省力/gu],
  [/我刚开始(?:也)?乱学/gu,/刚开始/gu]
 ];
 for(const [pattern,authorized] of factPatterns)if(authorized.test(experience))remainder=remainder.replace(pattern,'');
 if(asksFound&&/宝?我刚(?:定下来|找到|选好)/u.test(remainder))remainder=remainder.replace(/宝?我刚(?:定下来|找到|选好)(?:没多久)?/u,'');
 if(/我|本人|咱|早稻田|毕业于|出身/.test(remainder)||(!asksFound&&/^(?:宝[，,])?(?:找到了|定啦)/.test(remainder)))
  throw Error('自动回复只能使用当前账号已确认的个人经历');
}
