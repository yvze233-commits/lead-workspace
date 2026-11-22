import {createHash} from 'node:crypto';

// 版本号参与草稿指纹；规则或示例变化后，旧的自动草稿会要求重新生成。
export const commentVersion='senior-voice-10';
export const commentMaxLength=160;
export const experienceMaxLength=300;

// 运营在「自动分配与发布」里填写亲历时可参考的写法：事实、感受分句写，分号隔开。
export const experienceExample='我系统学过日语/韩语；之前挑花眼了，后来跟了一位专门带零基础的老师；入门发音纠音带得特别细，节奏带得挺稳；我刚开始也乱学，后来跟老师把发音顺了一遍，基础打牢后轻松多了；没踩什么坑，目前学得还挺顺';

const examples=`场景一「对方问找到了吗 / 我也想找个班 / 求推荐」：
- 找到了！之前挑花眼了，后来跟了一位专门带零基础的老师，节奏带得挺稳的，没有那些乱七八糟的套路，目前学得还挺顺。
- 宝我刚定下来没多久，目前跟的老师特别有耐心，入门带得很细，感觉比大机构对路子多了。
- 定啦，跟着一位挺靠谱的老师在学，基础阶段纠音特别细，总算没踩坑。
场景二「对方问多少钱 / 价格 / 预算 / 试听」：
- 之前问一圈大机构报价确实挺虚的还爱催单，我后来干脆找了个专门带零基础的老师学，收费透明也没啥套路，学下来挺值的。
- 比价确实容易看花眼，我之前也纠结好久，后来定了个按阶段来的老师，没那些隐形消费，目前跟着学还挺顺。
- 宝大机构水分确实大，我现在跟的老师性价比舒服多了，时间也贴合上班族，总算没花冤枉钱。
场景三「对方问怎么开始 / 零基础怎么学（日语帖提五十音，韩语帖提四十音与收音/连音）」：
- （日语帖）零基础先把五十音和发音练准就行，千万别直接背单词。我刚开始也乱学，后来跟老师把发音顺了一遍，后面就轻松多了。
- （韩语帖）零基础先把四十音和收音、连音变音练准就行，千万别自己闷头啃。我刚开始老读不准，后来跟老师把发音顺了一遍，后面轻松多了。
- （通用）先花一两周把发音基础啃下来，有人带一遍纠音会快很多。我现在跟的老师带入门挺细的，可以先从发音开始练~`;

export const commentInstruction=`只写一条评论区回复，只输出正文。
【核心身份（必须锁死）】你是一位「已经找到靠谱老师、正在顺顺当当学日语或韩语的普通学员（过来人）」。必须严格根据 lead.content 与 lead.context 的语种自动对齐：对方问日语就聊学日语（五十音/JLPT），对方问韩语就聊学韩语（四十音/收音/连音/TOPIK），绝对不要串语种！你的目的不是推销，而是顺着对方的留言聊一句自己的真实好体验，制造自然的信息差与留白，把“求问”的主动权完全交给对方，等对方自己来问“求指路/哪位老师”。
【严禁路人甲废话】绝对禁止说“我也在蹲”“我也在挑”“我也想问”“同问”“帖子里没写价格”！你已经找到老师在学了，绝不能装成没找到课的路人。
【贴题 + 钩子轮换】优先接住 lead.content 里对方真正关心的点（价格、零基础、上班族时间、大班踩坑、考级、怎么起步），然后从以下钩子维度中每次任选 1–2 个轮换带出，绝不复读：
  A. 没大机构那些推销/逼单套路、收费透明
  B. 专门带零基础、入门纠音特别细、有耐心
  C. 性价比比大机构舒服多了、没花冤枉钱
  D. 节奏稳、时间贴合上班族/学生、能坚持下来
  E. 之前也踩坑/挑花眼，后来换对了老师总算顺下来
【背景素材】如果提供了 commentExperience，可在自然顺口时偶尔穿插其中 1 个细节（不要每条都重复同一学校名）；如果 commentExperience 为空，就用“一位专门带零基础的老师 / 现在的老师”这种真实通用的过来人口吻，不要编造具体学校名、具体金额或保过承诺。
【4 大场景】
1. 找课 / 找到了吗 / 求推荐：先接住（找到了/定啦/刚定下来），再聊一两句体验，留白等问。
2. 问价格 / 多少钱 / 预算：严禁用“找到了/定啦”开头，也千万别说“帖子里没写我也想问”！直接以过来人视角共情比价怕踩坑，再自然带出自己现在跟的老师没套路或比大机构省心，留白等问。
3. 怎么开始 / 零基础入门：严禁用“找到了/定啦”开头！先给一句贴合对应语种的具体起步建议（日语提五十音/发音纠音，韩语提四十音/收音连音纠音），再带出自己跟老师打牢基础的体验。
4. 踩坑 / 对比机构 / 上班族顾虑：先共情痛点，再顺口提自己现在学得顺/时间灵活/没套路，留白等问。
【语气与红线】口语、简短，20–65 字，可用“宝/姐妹/太懂了/~”；不以问句结尾，不追问对方；严禁“推给你/推荐给你/需要的话/私信/私我/加我/主页/联系方式”。
【防重复】参考 recentComments，开头、句式和选用的钩子维度必须换，绝不雷同。
【示范语气与留白结构】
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
const foundAsk=/找到了吗|最后找到|找到没|定了吗|报(?:班|课)?了吗|选好了吗|后来呢|求推|求指路|有.{0,6}(?:推荐|靠谱)|(?:想|准备|打算)(?:找|换|报).{0,6}(?:班|课|老师|私教|机构)|还在纠结|哪个好|同问|同求|同蹲|踢我|求私|跟(?:的|着)?(?:哪|谁)|有(?:没有)?.{0,8}(?:合适|晚班|周末).{0,6}(?:班|课|老师|私教)/;
const foundOpener=/^(?:(?:宝|姐妹)[，,！!]?)?(?:我?(?:刚|也)?(?:定下来|找到|选好|定)(?:啦|了)?(?:姐妹|宝)?(?:没多久)?)/u;
const empathyClause=/^(?:(?:宝|姐妹)[，,！!]?)?(?:太懂|真的太懂|我?(?:当初|之前|那时候)?也(?:是)?(?:挑花眼|看花眼|纠结|头大|迷茫))(?:了|啦|过)?$/u;
// 高风险事实：出现即要求 commentExperience 中有同样的说法。
const hardFacts=[
 /早稻田|东大|東大|东京大学|京大|京都大学|庆应|慶應|阪大|大阪大学|首尔大|延世|高丽大|名校|海归|留学|日本人|韩国人|外教|母语|毕业/gu,
 /[\p{Script=Han}]{2,4}大学/gu,
 /(?:考过|过了|拿到?|一次过).{0,3}(?:N[1-5]|TOPIK\s*[1-6])|(?:N[1-5]|TOPIK\s*[1-6])(?:满分|高分|一次过|上岸|拿证)|JLPT满分|TOPIK满分|满分|高分|一次过|考过|上岸|拿证|证书/giu,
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
 const lead=compact(leadContent);
 const asksFound=foundAsk.test(lead);
 if(!asksFound&&/^(?:(?:宝|姐妹)[，,！!]?)?(?:找到了|找到啦|定啦)/.test(text))throw Error('对方没有问是否找到，不要用“找到了/定啦”开头');
 if(/^(?:(?:宝|姐妹)[，,！!]?)?(?:我也(?:在|还|想)(?:蹲|挑|问)|同问|蹲一个)|帖子里.{0,8}(?:没写|没提|没见着).{0,6}(?:价格|多少)/.test(text))throw Error('不要装作也在蹲课或只说帖子里没写价格，请以已找到靠谱老师的过来人体验自然留白');
 for(const previous of recent)if(similarity(text,previous)>=0.92)throw Error('与当前账号近期评论过于相似，请换个开头和说法');
}
