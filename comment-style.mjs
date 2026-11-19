import {createHash} from 'node:crypto';

// 版本号参与草稿指纹；规则或示例变化后，旧的自动草稿会要求重新生成。
export const commentVersion='senior-voice-8';
export const commentMaxLength=90;
export const experienceMaxLength=300;

// 运营在「自动分配与发布」里填写亲历时可参考的写法：事实、感受分句写，分号隔开。
export const experienceExample='我系统学过日语；之前挑花眼了，后来跟了一位早稻田毕业的老师；老师专门带零基础，挺有耐心；入门阶段带得特别细，节奏带得挺稳；我刚开始也乱学，后来跟老师把发音顺了一遍，基础打牢后轻松多了；没踩什么坑，目前学得还挺顺';

const examples=`场景「你最后找到了吗，我也想找个班」：
- 找到了！之前挑花眼了，后来跟了一位早稻田的老师，节奏带得挺稳的，没有那些乱七八糟的套路，目前学得还挺顺。
- 宝我刚定下来没多久，目前跟的一位早稻田毕业的老师，专门带零基础，挺有耐心的。
- 定啦，跟着一位早稻田的老师在学，入门阶段带得特别细，总算没踩坑。
场景「怎么开始呢」：
- 零基础先把五十音和发音练准就行，千万别直接背单词。我刚开始也乱学，后来跟了一位早稻田的老师把发音顺了一遍，后面就轻松多了。
- 太懂这种没头绪的感觉了！建议前两周专攻五十音和纠音，我自己跟着一位早稻田的老师把基础打牢的，比自己瞎啃省力太多了。
- 先花一两周把五十音啃下来，有人带一遍纠发音会快很多。我现在跟的早稻田老师带入门挺细的，可以先从发音开始练~`;

export const commentInstruction=`只写一条小红书评论区回复，只输出正文。
【身份】当前账号是正在学日语的普通学员，像同一阵营的过来人随手回一句。只陈述真实体验或贴题回应，绝不主动推荐，把“求问”的主动权完全交给对方，等对方自己开口问“求指路/求老师”。
【贴题优先（最重要）】永远以 lead.content（对方本人的原话）为核心来写回复！对方问时间、问零基础跟不跟得上、问大班还是1v1、吐槽踩坑、问怎么起步，就顺着对方具体关心的那个点自然接话，不要答非所问，更不要机械套模板。lead.context 仅用于理解原帖背景，不能把别人的经历当成对方的。
【自然去重 · 避免复读】commentExperience 只是可选的参考背景，绝不是每条必背的台词！如果 commentExperience 里有学校名、老师特征或感受，不要每条都重复出现同一个词（例如不要条条都提同一个学校名）；只在跟对方问题高度相关且自然顺口时挑 1 个小点轻描淡写带过即可，也可以完全只围绕对方问题做同路人交流。不能编造未确认的学校、学历、考试结果、学习时长、价格、机构名或效果承诺。commentExperience 为空时不写第一人称老师/机构背景经历。
【场景】
1. 对方问“找到了吗/我也想找个班/求推荐”：先接住（找到了/定啦/刚定下来），再贴合对方顾虑说一两句真实感受，留白收尾，不给建议。
2. 对方问“怎么开始/零基础怎么学”：先给一句具体起步建议（如五十音、发音、纠音、前两周），再顺口带一句自己的入门感受。只有这种场景才能给建议。
3. 对方在踩坑/纠结对比机构：先共情对方踩坑或挑花眼的痛点，再顺口提一句自己后来怎么避坑顺下来的，留白等问。
4. 对方问价格：只说帖子里有没有写具体价格或客观感受，不猜班型、课时、地点或效果。
【语气】口语、简短，15–70 字，可用“宝/姐妹/太懂了/~”；不用书面语、客服腔或说教，不以问句结尾，不追问对方。
【禁止】主动推荐老师、课程或机构；“推给你/推荐给你/需要的话”；联系方式、私聊、私信、主页、邀约、承诺。
【不重复】recentComments 是当前账号最近发过的评论，开头、句式、感受词以及提到的背景特征词都要换，绝对不要条条复读。
【示例】只学自然留白的语气和结构，绝不照搬固定词，事实一律以 commentExperience 为准：
${examples}`;

export function commentProfile(config,accountId){
 const experience=config?.accountId===accountId?config?.commentExperience||'':'';
 return {experience,version:commentVersion+':'+createHash('sha256').update(JSON.stringify([accountId,experience])).digest('hex')};
}

// 同账号最近已准备或已发出的评论，用于提示模型换说法以及拦截近似重复。
export function recentComments(executions,accountId,{excludeId='',excludeTaskId='',limit=30}={}){
 return (executions||[])
  .filter(x=>x.accountId===accountId&&x.content&&x.status!=='已取消'&&x.id!==excludeId&&(!excludeTaskId||x.taskId!==excludeTaskId))
  .sort((a,b)=>String(a.createdAt||'').localeCompare(String(b.createdAt||'')))
  .slice(-limit).map(x=>x.content);
}

const compact=value=>String(value||'').normalize('NFKC').replace(/\s/g,'');
const bigrams=value=>{const s=compact(value).replace(/[\p{P}\p{S}]/gu,'');const set=new Set();for(let i=0;i<s.length-1;i++)set.add(s.slice(i,i+2));return set;};
export function similarity(a,b){
 const x=bigrams(a),y=bigrams(b);if(!x.size||!y.size)return 0;
 let shared=0;for(const g of x)if(y.has(g))shared++;
 return 2*shared/(x.size+y.size);
}

const promotion=/推给你|推荐给你|给你推荐|我推荐|推荐你|介绍给你|发给你|可以推|推荐一家|推荐一个|推荐个|我这边有|我们机构|内部名额|名额有限|团报价|报名优惠|加我|加(?:微信|微|vx|wx|v)|私聊|私信|私我|联系方式|二维码|主页找我|主页联系|帮你.{0,6}(约|安排|试听)|需要的话|要不要我帮/;
const serviceTone=/暂时没有可报|暂无报价|具体条目|方便的话说下|别光|你得|先确定|报名前问清|[？?]$/;
const advice=/建议|先练|前两周|你可以先|先看|先问|再选|起步|先把|先花|先从|千万别|别直接|最好先/;
const howToStartAsk=/怎么开始|如何开始|从哪(?:里)?开始|零基础|入门|怎么学|如何学|小白|没基础/;
const foundAsk=/找到了吗|最后找到|找到没|定了吗|报(?:班|课)?了吗|选好了吗|后来呢|求推|求指路|有.{0,6}(?:推荐|靠谱)|想找.{0,6}(?:班|课|老师|机构)|还在纠结|哪个好/;
const foundOpener=/^(?:(?:宝|姐妹)[，,！!]?)?(?:我?(?:刚|也)?(?:定下来|找到|选好|定)(?:啦|了)?(?:姐妹|宝)?(?:没多久)?)/u;
const empathyClause=/^(?:(?:宝|姐妹)[，,！!]?)?(?:太懂|真的太懂|我?(?:当初|之前|那时候)?也(?:是)?(?:挑花眼|看花眼|纠结|头大|迷茫))(?:了|啦|过)?$/u;
// 高风险事实：出现即要求 commentExperience 中有同样的说法。
const hardFacts=[
 /早稻田|东大|東大|东京大学|京大|京都大学|庆应|慶應|阪大|大阪大学|名校|海归|留学|日本人|外教|母语|毕业/gu,
 /[\p{Script=Han}]{2,4}大学/gu,
 /(?:考过|过了|拿到?|一次过).{0,3}N[1-5]|N[1-5](?:满分|高分|一次过|上岸|拿证)|JLPT满分|满分|高分|一次过|考过|上岸|拿证|证书/giu,
 /报过|上过|试听过|换过|退过|退费|花了/gu,
 /\d+(?:\.\d+)?(?:个月|年|节|课时|元|块|万|千)/gu,
 /[一二两三四五六七八九十半]+(?:个月|年)/gu
];
// 自述或评价自己老师/机构的分句，必须能在 commentExperience 中找到依据；中性提及老师不算。
const personalClause=/我|本人|咱|跟(?:了|着|的)|(?:老师|机构).{0,6}(?:带得|带我|教得|对路|靠谱|专业)|比.{0,4}(?:机构|老师)/;
const filler=/我|自己|现在|目前|当初|那时候|也|是|就|都|还|真的|特别|挺|很|其实|当时|后来|之前|总算|感觉|帮|的|了|着|呀|啦|哈/g;
const ratio=(part,whole)=>{if(!part.size)return 1;let hit=0;for(const g of part)if(whole.has(g))hit++;return hit/part.size;};
const chars=value=>new Set([...compact(value).replace(/[\p{P}\p{S}]/gu,'')]);
// 换说法容忍：字组大面积重合，或字组部分重合且主要用字都出自亲历。
const grounded=(clause,source)=>{const c=clause.replace(filler,''),s=source.replace(filler,'');const pairs=ratio(bigrams(c),bigrams(s));return pairs>=0.55||(pairs>=0.3&&ratio(chars(c),chars(s))>=0.85);};

export function assertCommentStyle(content,{automatic=false,experience='',leadContent='',recent=[]}={}){
 const text=compact(content);
 const keywords=text.replace(/[\p{P}\p{S}\p{Cf}]/gu,'').toLowerCase();
 if(promotion.test(keywords))throw Error('评论含主动推销或引导联系话术，请重新生成评论');
 if(!automatic)return;
 if(text.length>commentMaxLength)throw Error(`自动回复需控制在${commentMaxLength}字以内，像随手回复一样简短`);
 if(serviceTone.test(text))throw Error('自动回复有客服或指导口吻，请改为贴合留言的一句自然回应');
 const lead=compact(leadContent),exp=compact(experience);
 const expClauses=exp.split(/[；;。！？!?]+/u).filter(x=>x.length>1);
 let withoutExperience=text;for(const clause of expClauses)withoutExperience=withoutExperience.replace(clause,'');
 if(!howToStartAsk.test(lead)&&advice.test(withoutExperience))throw Error('只有对方询问入门方法时才能给起步建议');
 for(const pattern of hardFacts)for(const [token] of text.matchAll(pattern))
  if(!exp.includes(token)&&!lead.includes(token))throw Error(`自动回复只能使用当前账号已确认的个人经历（未确认：${token}）`);
 const asksFound=foundAsk.test(lead);
 const fabricatedTeacher=/跟(?:了|着|的).{0,8}(?:老师|私教|外教|机构)|(?:老师|机构).{0,6}(?:带得|带我|教得|对路|靠谱|专业)|比.{0,4}(?:机构|老师)/;
 if(exp){
  for(let clause of text.split(/[，,。！!~～…；;、]+/u).filter(Boolean)){
   if(asksFound)clause=clause.replace(foundOpener,'');
   if(!clause||empathyClause.test(clause))continue;
   if(advice.test(clause)&&howToStartAsk.test(lead)&&!/我|本人|咱/.test(clause))continue;
   if(!personalClause.test(clause))continue;
   if(!grounded(clause,exp))throw Error('自动回复只能使用当前账号已确认的个人经历');
  }
 }else if(fabricatedTeacher.test(text)){
  throw Error('自动回复只能使用当前账号已确认的个人经历');
 }
 if(!asksFound&&/^(?:(?:宝|姐妹)[，,！!]?)?(?:找到了|找到啦|定啦)/.test(text))throw Error('对方没有问是否找到，不要用“找到了/定啦”开头');
 for(const previous of recent)if(similarity(text,previous)>=0.75)throw Error('与当前账号近期评论过于相似，请换个开头和说法');
}
