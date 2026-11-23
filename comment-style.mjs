import {createHash} from 'node:crypto';

// 版本号参与草稿指纹；规则或示例变化后，旧的自动草稿会要求重新生成。
export const commentVersion='senior-voice-13';
export const commentMaxLength=160;
export const experienceMaxLength=300;

// 运营在「自动分配与发布」里填写亲历时可参考的写法：事实、感受分句写，分号隔开。
export const experienceExample='我系统学过日语/韩语；之前挑花眼了，后来跟了一位专门带零基础的老师；入门发音纠音带得特别细，节奏带得挺稳；我刚开始也乱学，后来跟老师把发音顺了一遍，基础打牢后轻松多了；没踩什么坑，目前学得还挺顺';

const koRe=/韩语|韩文|四十音|收音|TOPIK|延世|首尔大|赴韩|韩国留学|韩企/i;
const jaRe=/日语|五十音|JLPT|EJU|赴日|日本留学|考研日语|\bN[1-5]\b/i;
const antiAdRe=/不要广|别广|拒绝广|拒绝广告|不要广告|别打广告|别来打广告|不要水军|水军绕道|水军别来|托别来|别来托|全是广|怕是广|广子别来|广告绕道/;
const avoidPostRe=/避雷|踩坑|退费|坑机构|骗人|不写进合同|口头承诺|跑路|维权|投诉|恶心|敷衍|拉黑/;
const shortBystanderRe=/^(?:求?避雷|避个雷|哪家|哪一家|哪个机构|什么机构|谁家|哪个班|蹲一个?避雷?|蹲个名|求告知|求曝光|同蹲)[呀啊呢吗吧？?！!。.~～]*$/u;
const shortBystanderLooseRe=/哪家|哪一家|哪个机构|什么机构|谁家|求避雷|蹲避雷|避雷一下|避个雷|哪个班/;
const foundationOrExamRe=/学完(?:四十音|五十音)|会(?:四十音|五十音)|过了\s*N[3-5]|TOPIK|JLPT|\bN[1-3]\b|考级|冲刺|真题|刷题|有(?:点)?基础|进阶|中级|高级/i;
const studyAbroadRe=/留学|赴日|赴韩|语学院|读研|硕士|EJU|申请季|出国|来得及|几个月过/;
const workingRe=/上班族|下班|晚班|晚上|周末|在职|工作忙|没时间|坚持不下来|犯懒|碎片时间|宝妈|打工人/;
const priceTrialRe=/多少钱|价格|费用|报价|预算|贵不贵|分期|性价比|试听|对比了|几千|学费/;
const pitfallSelfRe=/踩坑|被坑|退费|退钱|换老师|换班|听不懂|好敷衍|不回复|后悔报|交了钱|骗了/;
const howToStartAsk=/怎么开始|如何开始|从哪(?:里)?开始|零基础|入门|怎么学|如何学|小白|没基础|自学还是报班/;
const foundAsk=/找到了吗|最后找到|找到没|定了吗|报(?:班|课)?了吗|选好了吗|后来呢|求推|求指路|有.{0,6}(?:推荐|靠谱)|(?:想|准备|打算)(?:找|换|报).{0,6}(?:班|课|老师|私教|机构)|还在纠结|哪个好|同问|同求|同蹲|踢我|求私|跟(?:的|着)?(?:哪|谁)|有(?:没有)?.{0,8}(?:合适|晚班|周末).{0,6}(?:班|课|老师|私教)/;

export function detectCommentScenario(leadContent='',leadContext=''){
 const c=String(leadContent||'').trim();
 const ctx=String(leadContext||'').trim();
 const allText=c+'\n'+ctx;
 const isKo=koRe.test(allText),isJa=jaRe.test(allText);
 const language=isKo&&!isJa?'ko':isJa&&!isKo?'ja':koRe.test(c)?'ko':jaRe.test(c)?'ja':'auto';
 const compactC=c.replace(/[\s\p{P}\p{S}]/gu,'');
 const antiAd=antiAdRe.test(c)||(/不要广|别广|拒绝广告|水军/.test(ctx)&&/求推|推荐|避雷/.test(c));
 const isShortBystander=(compactC.length<=14&&shortBystanderLooseRe.test(compactC))||shortBystanderRe.test(c);
 const isAvoidContext=avoidPostRe.test(ctx);
 const hasBasicFoundation=foundationOrExamRe.test(allText)&&!/零基础|没基础|小白|从零/.test(c);

 if(isShortBystander&&isAvoidContext){
  return {
   scenario:'short_bystander_avoid',
   label:'避雷帖下超短吃瓜/问哪家',
   language,antiAd,isShortBystander:true,hasBasicFoundation,
   guidance:'评论者只是围观问“哪家/求避雷”的路人，不是发帖博主！严禁把博主的委屈或被坑情绪安在评论者头上（绝对禁止说“太懂这种憋屈/委屈/抱抱”）。用正常围观过来人的语气接一句避坑要点（比如报课前一定要把退费和课后答疑写进正式合同、多听真直播试听），简短自然，绝不自夸。'
  };
 }
 if(antiAd){
  return {
   scenario:'anti_ad_request',
   label:'明确反广/怕水军',
   language,antiAd:true,isShortBystander,hasBasicFoundation,
   guidance:'对方明确强调“不要广/怕水军”！立即切换为【纯干货降调模式】：绝对禁止出现“后来跟了个老师”“没套路”“学得挺踏实/挺顺”这类软广重灾区套话！只分享 1–2 条真正能帮对方筛掉坑机构的实操判断标准（例如：看试听课是不是录播冒充直播、当场让老师纠音看反应、别信分期和保过承诺），语气克制真诚，靠专业感吸引对方主动来问。'
  };
 }
 if(hasBasicFoundation){
  return {
   scenario:'exam_or_foundation',
   label:'已有基础/考级冲刺',
   language,antiAd,isShortBystander,hasBasicFoundation:true,
   guidance:'对方已有一定基础或在准备考级（TOPIK/JLPT/学完发音），严禁机械套用“专门带零基础”！重点聊进阶痛点（语法串联、听力提分、写作批改、真题错题复盘）和有针对性纠错的节奏体验。'
  };
 }
 if(studyAbroadRe.test(c)||(studyAbroadRe.test(ctx)&&!isShortBystander)){
  return {
   scenario:'study_abroad_timeline',
   label:'留学/赴日赴韩赶时间节点',
   language,antiAd,isShortBystander,hasBasicFoundation,
   guidance:'对方有留学/申请节点压力，重点聊按出分时间倒推学习进度、每周有打卡督学不拖沓的真实体验，语气务实不画大饼。'
  };
 }
 if(workingRe.test(c)){
  return {
   scenario:'working_schedule',
   label:'上班族/在职时间紧',
   language,antiAd,isShortBystander,hasBasicFoundation,
   guidance:'对方是在职/时间紧/怕坚持不下来，切中大班直播赶不上、纯录播容易犯懒的痛点，自然带出灵活排课或小班有人盯进度的体验。'
  };
 }
 if(pitfallSelfRe.test(c)){
  return {
   scenario:'pitfall_recovery',
   label:'评论者本人踩坑/想换课',
   language,antiAd,isShortBystander,hasBasicFoundation,
   guidance:'评论者本人正在诉苦踩坑或想换课，可以简短肯定及时止损（但不要用“太懂这种憋屈了”模板开头），分享换到课后真答疑、收费透明的老师后的具体对比感受。'
  };
 }
 if(priceTrialRe.test(c)){
  return {
   scenario:'price_and_trial',
   label:'问价格/预算/试听对比',
   language,antiAd,isShortBystander,hasBasicFoundation,
   guidance:'对方在比价、问费用或刚听完试听，严禁用“找到了/定啦”开头！从试听对比和大机构溢价角度聊，自然带出按阶段收费、无逼单套路的体验。'
  };
 }
 if(howToStartAsk.test(c)){
  return {
   scenario:'zero_start',
   label:'零基础起步/自学还是报班',
   language,antiAd,isShortBystander,hasBasicFoundation,
   guidance:'对方问怎么起步，严禁用“找到了/定啦”开头！先给 1 句对应语种的具体起步动作（日语五十音+浊音拗音纠音；韩语四十音+收音连音变音），再自然提自己当初自学容易读偏、有人带一遍顺了很多。'
  };
 }
 if(foundAsk.test(c)){
  return {
   scenario:'direct_recommend_ask',
   label:'明确求推荐/问找到了吗',
   language,antiAd,isShortBystander,hasBasicFoundation,
   guidance:'对方直接求推荐或问找到了没，可以简短自然回应已定下来/学了一阵子，但每次只挑 1 个具体细节聊（纠音细/互动多/节奏稳/不逼单），换掉千篇一律的开头，点到为止留白。'
  };
 }
 return {
  scenario:'general_peer',
  label:'通用同路人交流',
  language,antiAd,isShortBystander,hasBasicFoundation,
  guidance:'严格紧扣评论者本人那句话（lead.content）接话，不要对着原帖正文答非所问；语气像真实小红书/抖音老学员随手留一句，自然留白。'
 };
}

const examples=`场景1【避雷帖下超短问“哪家/求避雷”】——绝对不能把博主的委屈套在路人头上：
- 这种口头承诺不写进协议的确实得躲远点，我报课前都是先要正式合同看退费和答疑条款，宁愿多听两节真直播试听再定。
- 避雷这类光靠销售画饼的机构准没错，签字前把老师固定、答疑时效写进合同里，能少踩八成坑。

场景2【对方明确说“不要广/怕水军”】——纯干货降调，严禁说“后来跟的老师没套路/学得挺踏实”：
- 避开水军最管用的办法就是只约小班真直播试听，当场看老师给不给逐个纠音，凡是拼命催你办分期、拿录播充直播的直接pass。
- 选课别看刷屏好评帖，直接问清楚是不是固定老师带、课后作业谁改、退费按什么比例算，这三条问完基本就能筛掉大半坑机构。

场景3【已有基础/学完四十音或五十音/考TOPIK或JLPT】——严禁说“专门带零基础”：
- 学完四十音后面最容易卡在收音连音和语法串联上，自己啃真题经常只知其然，找个能逐句批改写作和纠口音的老师提分快很多。
- 备考阶段最怕只刷录播没人抠错题，我现在每周固定跟老师过一遍阅读听力和高频语法，比自己闷头刷题有方向多了。

场景4【留学/赴日赴韩赶申请季】：
- 赶申请节点最怕进度拖沓，我当时是按出分月份倒推的课表，每周有固定阶段测和老师盯打卡，节奏稳住后心里踏实不少。

场景5【上班族/晚班周末/怕坚持不下来】：
- 打工人下班本来就累，大班固定点赶不上、纯录播又容易吃灰，后来换了能灵活约课、课后还有人催作业的小班才真坚持下来。

场景6【问价格/预算/试听对比】——严禁用“找到了/定啦”开头：
- 试听能听出老师节奏舒不舒服其实已经筛掉一半了，大机构广告费摊在学费里报价偏虚，按阶段收费、不催分期的性价比会友好很多。

场景7【零基础问怎么开始】——严禁用“找到了/定啦”开头：
- （日语）刚起步别急着背大部头单词，先把五十音和浊音拗音读准，自己跟视频练容易听不出偏差，入门有人纠一遍后面顺很多。
- （韩语）刚入门先把四十音和收音、连音变音顺明白，韩语发音规则多，前期有人盯着纠音比自己闷头啃省力太多。

场景8【明确求推荐/问找到了吗（未带不要广）】：
- 刚定下来学了阵子，选的是小班直播课，每节课都能轮到开口纠音，比之前试听的几家大班互动多不少。
- 挑了一圈最后选了个按阶段上课的老师，没有销售天天打电话催单，目前进度跟得还挺稳。`;

export const commentInstruction=`只写一条评论区回复，只输出正文。
【第一铁律：认准回复对象】
你回复的是「lead.content（评论者本人说的话）」，而不是原帖博主！「lead.context（原帖正文）」只用来帮你理解背景和语种。
- 如果评论者只是路人围观问“哪家”“求避雷”“蹲”，绝对不要把博主的委屈、被坑经历安在评论者头上（严禁说“太懂这种憋屈/委屈/抱抱”）！
【核心身份】
你是一位正在系统学日语或韩语、踩过对比阶段、已经摸清选课门道的真实普通学员（过来人）。
- 严格对齐语种：韩语帖/评论聊韩语（四十音/收音连音/TOPIK），日语帖/评论聊日语（五十音/JLPT），绝不串语种！
- 严格对齐阶段：对方已学完四十音/五十音或明确考级，绝不机械套用“专门带零基础”！
【反水军与防八股铁律】
1. 绝对禁止复读“太懂这种XX了，我之前/当初也…后来跟了个老师…没套路，学得挺踏实”这种千篇一律的机构软广模板！
2. 当对方明确说“不要广 / 别打广告 / 怕水军”时，必须切换为【纯干货降调模式】：完全不提“我跟的老师很好/没套路/学得挺踏实”，只给真正有用的试听/合同/选课避坑判断标准，靠真诚和专业感留白。
3. 严禁路人甲废话：“我也在蹲”“我也在挑”“我也想问”“同问”“帖子里没写价格”。
4. 优先遵循上下文里传入的 scenarioGuide（系统已自动识别出的精准场景与避坑要求）。
【背景素材】
如果提供了 commentExperience，可在合适场景自然穿插其中 1 个细节，不要编造具体机构名、具体金额或保过承诺。
【语气与红线】
口语、克制、有信息量，22–75 字，像真实老学员随手打的一句话；不以问句结尾，不追问对方；严禁“推给你/推荐给你/需要的话/私信/私我/加我/主页/联系方式”。
【防重复】
认真检查 recentComments：开头前 6 个字、句式结构、切入角度都必须与近期评论完全不同！
【多场景高质量示范】
${examples}`;

export function buildPersonaGuide(persona='student',account={}){
 const p=['student','overseas_senior','teacher'].includes(persona)?persona:(account?.persona&&['student','overseas_senior','teacher'].includes(account.persona)?account.persona:'student');
 const bio=String(account?.personaBio||'').trim();
 if(p==='overseas_senior'){
  return {
   persona:'overseas_senior',
   label:'在日/在韩留学前辈（配合日本/韩国 IP 属地）',
   instruction:'你当前的账号人设是【已经肉身在日本（东京/大阪）或韩国（首尔）读书/读语学院/读研的留学学长学姐】（账号天然顶着日本/韩国 IP 属地）。请站在“人已经在日本/韩国当地上学生活”的过来人视角回看国内备考与选课：强调出国前或考级前在国内找对老师把发音纠音、口语和考级底子打牢有多省心省学费，自然提及当年国内带自己打基础的老师很负责（若对方强调不要广，则纯分享在日/在韩视角下的选课避坑硬标准），语气真诚自然，绝不推销。',
   examples:[
    '（韩语·韩国IP人设）在首尔读语学院回看，出国前真别在纯录播上耗时间，韩语收音连音和口语没人一对一纠，落地开口全露怯，我出国前跟国内老师把TOPIK和口语底子打牢才省了半年语学院学费。',
    '（日语·日本IP人设）人在东京读研回看，国内备考N2/EJU最怕大班只讲语法不练听说，落地日本听课全懵，还好出国前跟的老师把发音和听说抠得极细，过来后适应快很多。'
   ],
   bio
  };
 }
 if(p==='teacher'){
  return {
   persona:'teacher',
   label:'专业老师 / 教研顾问（专业诊断立人设）',
   instruction:'你当前的账号人设是【一线带过很多学生的日语/韩语专业老师或教研主理人】。严禁假装成学生说“我后来跟了个老师/我报课前”！请直接用温和、内行、一针见血的专业老师视角，两句话精准点破对方目前阶段的核心卡点（如韩语收音连音与紧音化、TOPIK大小作文批改结构、日语促音长音节拍、N2授受敬语逻辑、试听课怎么识别真水平），给出半套干货解法立住专业度，不留任何微信号/私信导流词，靠专业感吸引对方主动点头像进主页。',
   examples:[
    '（韩语老师人设）学完四十音最容易卡在收音连音化和紧音变音上，光背单词不练句子拼读后面听力必掉队，前期每节课做15分钟跟读纠音比盲目刷题管用得多。',
    '（日语老师人设）备考N2如果做阅读总靠猜汉字，基本是助词接续和长难句主干没拆顺，先把近五年真题错题按语法点归类复盘，提分比单纯刷题量快一倍。'
   ],
   bio
  };
 }
 return {
  persona:'student',
  label:'普通在读学员（过来人同路人）',
  instruction:'你当前的账号人设是【正在系统学日语或韩语、踩过选课对比阶段、目前跟对老师学得很顺的普通在读学员】。顺着对方关心的问题分享真实选课/上课细节，制造自然留白等对方主动追问；若对方强调不要广，则只给纯干货试听/合同避坑判断标准。',
  examples:[],
  bio
 };
}

export function commentProfile(config,accountId,account=null){
 const persona=account?.persona||'student';
 const accountBio=String(account?.personaBio||'').trim();
 const experience=accountBio||(config?.accountId===accountId?config?.commentExperience||'':'');
 return {persona,experience,version:commentVersion+':'+createHash('sha256').update(JSON.stringify([accountId,persona,experience])).digest('hex')};
}

// 同账号最近已准备或已发出的评论，用于提示模型换说法以及拦截近似重复。
export function recentComments(executions,accountId,{excludeId='',excludeTaskId='',limit=30}={}){
 return (executions||[])
  .filter(x=>x.accountId===accountId&&x.content&&x.status!=='已取消'&&x.id!==excludeId&&(!excludeTaskId||x.taskId!==excludeTaskId))
  .sort((a,b)=>String(a.createdAt||'').localeCompare(String(b.createdAt||'')))
  .slice(-limit).map(x=>x.content);
}

const compact=value=>String(value||'').normalize('NFKC').replace(/\s/g,'');
const plainChars=value=>compact(value).replace(/[\p{P}\p{S}\p{Cf}]/gu,'');
const bigrams=value=>{const s=plainChars(value);const set=new Set();for(let i=0;i<s.length-1;i++)set.add(s.slice(i,i+2));return set;};
export function similarity(a,b){
 const x=bigrams(a),y=bigrams(b);if(!x.size||!y.size)return 0;
 let shared=0;for(const g of x)if(y.has(g))shared++;
 return 2*shared/(x.size+y.size);
}

const promotion=/推给你|推荐给你|给你推荐|我推荐|推荐你|介绍给你|发给你|可以推|推荐一家|推荐一个|推荐个|我这边有|我们机构|内部名额|名额有限|团报价|报名优惠|加我|加(?:微信|微|vx|wx|v)|私聊|私信|私我|联系方式|二维码|主页找我|主页联系|帮你.{0,6}(约|安排|试听)|需要的话|要不要我帮/;
const serviceTone=/暂时没有可报|暂无报价|具体条目|方便的话说下|别光|你得|先确定|报名前问清|[？?]$/;
const bystanderMisplacedEmpathy=/太懂这种(?:憋屈|委屈|崩溃|无语|糟心|心情|遭遇)|抱抱你|心疼你|辛苦了/;
const softAdCliche=/后来(?:跟|换|找)(?:的|了)(?:一位|个)?老师|没(?:那些)?(?:推销)?套路|学得挺踏实|学起来踏实|学得还挺顺/;
const zeroBasicPhrase=/专门带零基础|纯零基础入门/;

const teacherFakeStudentRe=/我(?:之前|当初|后来)?(?:跟|换|找)(?:的|了)(?:一位|个)?老师|我现在跟的老师|我报课前/;

export function assertCommentStyle(content,{automatic=false,experience='',leadContent='',leadContext='',recent=[],persona='student'}={}){
 const text=compact(content);
 const keywords=plainChars(text).toLowerCase();
 if(promotion.test(keywords))throw Error('评论含主动推销或引导联系话术，请重新生成评论');
 if(!automatic)return;
 if(text.length>commentMaxLength)throw Error(`自动回复需控制在${commentMaxLength}字以内，像随手回复一样简短`);
 if(serviceTone.test(text))throw Error('自动回复有客服或指导口吻，请改为贴合留言的一句自然回应');

 const lead=compact(leadContent);
 const asksFound=foundAsk.test(lead);
 if(!asksFound&&/^(?:(?:宝|姐妹)[，,！!]?)?(?:找到了|找到啦|定啦)/.test(text))throw Error('对方没有问是否找到，不要用“找到了/定啦”开头');
 if(/^(?:(?:宝|姐妹)[，,！!]?)?(?:我也(?:在|还|想)(?:蹲|挑|问)|同问|蹲一个)|帖子里.{0,8}(?:没写|没提|没见着).{0,6}(?:价格|多少)/.test(text))throw Error('不要装作也在蹲课或只说帖子里没写价格，请以过来人真实经验自然回应');

 if(persona==='teacher'&&teacherFakeStudentRe.test(text)){
  throw Error('当前账号为「专业老师/教研」人设，不要假装成学生说“我跟了个老师”，请直接以专业内行视角给出学习诊断或选课干货');
 }

 const sc=detectCommentScenario(leadContent,leadContext);
 if(sc.isShortBystander&&bystanderMisplacedEmpathy.test(text)){
  throw Error('对方只是路人问“哪家/求避雷”，不要把博主的委屈情绪安在评论者头上，请改用围观避坑视角回复');
 }
 if(sc.antiAd&&softAdCliche.test(text)){
  throw Error('对方明确强调“不要广/怕水军”，请去掉“后来跟的老师/没套路/学得挺踏实”等软广套话，改为纯干货选课避坑建议');
 }
 if(persona!=='teacher'&&sc.hasBasicFoundation&&zeroBasicPhrase.test(text)){
  throw Error('对方已有一定基础或在准备考级，不要机械套用“专门带零基础”，请紧扣当前阶段和考级痛点回复');
 }

 const opener=plainChars(text).slice(0,4);
 const recentList=Array.isArray(recent)?recent:[];
 for(const previous of recentList){
  if(similarity(text,previous)>=0.68)throw Error('与当前账号近期评论过于相似，请换个切入角度和说法');
 }
 if(opener.length>=4){
  for(const previous of recentList.slice(-5)){
   if(plainChars(previous).slice(0,4)===opener){
    throw Error(`开头“${opener}”与当前账号近期评论重复，请换一个全新开头`);
   }
  }
 }
}
