import {createHash} from 'node:crypto';

// 版本号参与草稿指纹；规则或示例变化后，旧的自动草稿会要求重新生成。
export const commentVersion='senior-voice-16';
export const commentMaxLength=160;
export const experienceMaxLength=300;

// 冲鸭教育品牌核心知识库摘要（供 AI 判客、规划与生成回复时对齐业务底座；严格遵守零号铁律：绝不提公证处，不报死价格）
export const CHONGYA_BUSINESS_BRIEF=`核心业务：冲鸭教育在线日语与韩语培训及日韩留学规划（国家高新技术企业、湖南省专精特新企业）。
1. 教学与师资核心亮点（评论区可自然化用的真实体验钩子，每次只挑1个具体细节，不直接硬打品牌广告名）：
- 【师资合同保真】：80%+硕博、95%日韩名校海归（北大/筑波/东外大/早稻田/延世/庆熙/淑明女大硕博）+ 中外教4:1配比；正式课程合同中直接写明师资标准，未提供达标老师直接实行三倍赔偿（严禁提及“公证处公证”字样）。
- 【专属小群强伴学】：拒绝百人大群放养，日语3V1 / 韩语2V1专属小群（主讲+辅导+班主任+督导围着1个学生转），每日人工催学盯作业、辅导老师逐句语音纠音（韩语收音连音、日语声调拍子逐词纠正）+ 每周1次10分钟全日语/韩语1V1电话口语对练。
- 【心流课堂与精萃课时】：15–30分钟高能精萃课 + 全直播互动 + 任务墙闯关 + 高校式“必修+选修”双轨学分制，融入动漫日剧/韩剧KPOP，通勤午休无痛刷完，专治长视频犯困与囤课吃灰。
- 【权威教材与超长兜底】：韩语全线采用《延世韩国语1-6册》正版包邮到家（收音音变+TOPIK大小作文逐句精批）；日语采用《日语综合教程1-4册》与《新标日》正版包邮（覆盖0-N2/N1、考研日语203、高考日语、EJU留学）；主干班享4年超长回放有效期+终身答疑，签约享符合条件考不过免费重学保障，正规分期由公司全额贴息（真0息）。
2. 目标买方线索：正在咨询日语或韩语网课报班、选课对比、避雷吐槽想换课、询问价格预算/试听、零基础入门、JLPT(N1-N5)/TOPIK(1-6级)/考研203/高考日语冲刺、赴日赴韩留学语言准备的潜在学员与家长。`;

// 运营在「自动分配与发布」里填写亲历时可参考的写法：事实、感受分句写，分号隔开。
export const experienceExample='之前对比了好几家怕大群放养；后来选了正式合同里写明海归硕博师资标准（不达标三倍赔）的课；单独建了3v1/2v1伴学小群，每天有人催学、逐句语音纠发音，每周还有10分钟1v1电话口语对练；15到30分钟精萃课配直播不犯困，还给4年回放和重学保障';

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
- 这种口头承诺不写进协议的确实得躲远点，我报课前专门挑了把海归硕博师资标准和退费写进正式合同（不达标敢签三倍赔）的，才没踩这种盲盒坑。
- 避雷光靠销售画饼的机构准没错，签字前一定看清合同里写不写明师资保真、是不是单独建小群盯作业，写进白纸黑字才稳妥。

场景2【对方明确说“不要广/怕水军”】——纯干货降调，严禁说“后来跟的老师没套路/学得挺踏实”：
- 筛掉水军最硬的三条标准：看正式合同敢不敢写明师资学历标准（不达标赔付）、课后是百人大群放养还是3v1单独建小群逐句语音纠音、回放给几个月还是4年。
- 选课别看刷屏帖，直接试听看是不是15到30分钟高密度互动、问清课后有没有每周1v1电话口语对练和考不过重学协议，这几条一问坑机构全现原形。

场景3【已有基础/学完四十音或五十音/考TOPIK或JLPT】——严禁说“专门带零基础”：
- 学完四十音往后啃《延世》最容易卡在收音连音和TOPIK大小作文上，我选的是2v1小群有留韩硕博老师逐句精批作文+每周1v1电话练口语的，比自己闷头刷题提分快太多。
- 备考N2/N1最怕只刷录播没人抠长难句，我现在跟的是留日硕博双师带精讲、每周固定串讲重难点还能4年无限回看的，错题有人盯着复盘才不掉队。

场景4【留学/赴日赴韩赶申请季】：
- 赶申请节点最怕百人大群放养拖进度，我当时选了按出分月份倒推课表、每天有学管在小群人工催学盯打卡+每周母语外教练口语的，顺下来踏实很多。

场景5【上班族/晚班周末/怕坚持不下来】：
- 打工人下班看1小时长录播必犯困吃灰，后来换了15到30分钟精萃课配直播、单独建3v1小群每天人工催作业还能保4年回放的，通勤午休就能刷完一节。

场景6【问价格/预算/试听对比】——严禁用“找到了/定啦”开头：
- 试听重点看老师当场纠音细不细，另外别被高息贷款套路，选那种正规公司全额贴息0息、合同里写明师资标准和考不过免费重学的，性价比透明得多。

场景7【零基础问怎么开始】——严禁用“找到了/定啦”开头：
- （日语）刚起步别急着背单词，先把五十音声调和浊音拗音读准，最好选有3v1专属小群、辅导老师每天逐句发语音帮你纠音的，入门地基打牢后面看《日综》顺很多。
- （韩语）刚入门先把四十音和收音、连音变音顺明白，韩语发音规则碎，我是用《延世》配2v1小群老师一对一语音逐字纠收音+每周10分钟电话对练，比自己瞎啃省力太多。

场景8【明确求推荐/问找到了吗（未带不要广）】：
- 挑了一圈最后选了家把硕博海归师资写进合同（不达标三倍赔）、课后单独拉3v1小群每天催学纠音的，每周还有1v1电话口语对练，目前进度跟得挺稳。`;

export const commentInstruction=`只写一条评论区回复，只输出正文。
【零号铁律（绝对红线）】
1. 永久严禁出现“公证处公证”、“麓山公证处”、“3045号公证书”等任何公证相关字样！涉及师资保障时，统一用“正式合同写明师资标准（80%+硕博海归），未达标三倍赔偿”。
2. 严禁主动报固定死价格（如“只要3980元”），严禁留微信号/私信/加我/看主页，严禁直接写出“冲鸭教育”品牌全称硬广（要用“我报的那家/我现在学的课/我选的班”自然植入差异化细节，引诱对方主动追问“哪家”！）。
【第一铁律：认准回复对象】
你回复的是「lead.content（评论者本人说的话）」，而不是原帖博主！「lead.context（原帖正文）」只用来帮你理解背景和语种。
- 如果评论者只是路人围观问“哪家”“求避雷”“蹲”，绝对不要把博主的委屈、被坑经历安在评论者头上（严禁说“太懂这种憋屈/委屈/抱抱”）！
【核心差异化细节弹药库（每次根据对方痛点任选 1–2 个自然化用，绝不堆砌）】
- 怕假名师/怕避雷 → 提“正式合同写明80%+硕博海归师资标准，不达标三倍赔”
- 怕不自律/大群放养 → 提“单独建3v1（日语）/2v1（韩语）专属小群，班主任每天人工催学盯作业”
- 怕哑巴外语/发音不准 → 提“辅导老师1v1逐句语音纠音（韩语收音连音/日语声调）+ 每周10分钟全语种1v1电话口语对练 + 中外教4:1”
- 上班族没时间/看课犯困 → 提“15–30分钟精萃课配直播和任务墙闯关，通勤午休就能刷完 + 4年超长回放有效期和终身答疑”
- 考级/教材/结果保障 → 韩语提《延世韩国语1-6册》包邮+TOPIK作文逐句精批；日语提《日语综合教程》/《新标日》包邮+考研203/高考/N2N1；以及“考不过签约免费重学、分期公司全额贴息0利息”。
【反水军与防八股铁律】
1. 绝对禁止复读“太懂这种XX了，我之前/当初也…后来跟了个老师…没套路，学得挺踏实”这种空洞无物的软广模板！必须用上面的具体教学/服务细节说话！
2. 绝对禁止使用“人在东京回看”“人在东京读研回看”“在首尔读语学院回看”等自报坐标式尬开头！不要每条都硬提自己在东京/首尔，像普通真人刷手机随口搭话一样自然。
3. 当对方明确说“不要广 / 别打广告 / 怕水军”时，必须切换为【纯干货降调模式】：完全不自夸“我报的很好”，而是把上述细节转化为客观的“选课试听避坑3条硬标准”教给对方！
4. 严禁路人甲废话：“我也在蹲”“我也在挑”“我也想问”“同问”“帖子里没写价格”。
5. 优先遵循上下文里传入的 scenarioGuide 与 personaGuide。
【语气与红线】
自然、亲和、有活人感，像朋友在评论区随口聊天，让对方看完觉得你真诚好相处、忍不住想回复跟你继续聊！
【自然引出老师的钩子（关键）】只要对方没有明确说“不要广/别打广告”，评论里务必用极其自然、轻描淡写的过来人口吻顺带提一嘴“带过自己的好老师”（带一个具体细节，比如肯发语音逐句抠发音、天天盯作业拆错题、很有耐心不画饼），不报机构名、不留联系方式、不硬推销，只留一点点让人忍不住追问“你当时跟的哪个老师呀”的自然聊天气氛！
24–85 字；不以硬邦邦的盘问句结尾，不端架子不说教；认真检查 recentComments，开头前 4 个字与切入角度绝不重复！
【多场景高质量示范】
${examples}`;

export function buildPersonaGuide(persona='student',account={}){
 const p=['student','overseas_senior','teacher'].includes(persona)?persona:(account?.persona&&['student','overseas_senior','teacher'].includes(account.persona)?account.persona:'student');
 const bio=String(account?.personaBio||'').trim();
 if(p==='overseas_senior'){
  return {
   persona:'overseas_senior',
   label:'在日/在韩留学前辈（自然亲和+轻引老师风）',
   instruction:'你当前的账号背景是【在东京/首尔读书或刚考级上岸的过来人学姐/学长】，但严禁自报家门写“人在东京回看”“在首尔读语学院回看”这类僵硬尴尬的套话！请像真人刷评论区偶遇同路人一样自然、亲和、接地气地聊两句：先顺着对方的话题轻巧共情接茬，再自然顺带提一句“之前带我的那个老师特别负责/耐心”（配一个真实小细节，比如课后逐句语音帮抠发音、盯着拆真题错题、每周陪练口语），不报机构名也不硬推销，只让对方看了觉得你好聊、忍不住想追问“你当时跟的哪个老师呀”（若对方明确强调不要广，则切换纯干货避坑标准）。',
   examples:[
    '刚入门那阵我也差点啃教材啃到劝退，还好后来碰到一个特别耐心的留日老师，每天发语音一句句帮我抠声调和长音，跟着顺了两周突然就开窍啦~',
    '备考N2/N1光自己刷题真的容易卡在长难句和听力上，我当时也是卡了好久，后来跟的那个老师每次都带着拆错题逻辑、课后还盯语音复盘，节奏一下子就稳住了。',
    '选课千万别光听销售画饼呀，我当初对比了好几家才定下来，现在这个老师试听时就现场带我读句子纠音，课后3V1小群天天盯着作业，省心太多啦。',
    '下班学真的最怕没精力坚持，我之前也是囤课吃灰，后来换了个每次二十来分钟精萃直播、老师还会每周拉着练口语的班，居然不知不觉坚持下来了~'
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

const promotion=/推给你|推荐给你|给你推荐|我推荐|推荐你|介绍给你|发给你|可以推|推荐一家|推荐一个|推荐个|我这边有|我们机构|内部名额|名额有限|团报价|报名优惠|加我|加(?:微信|微|vx|wx|v(?![a-z]))|私聊|私信|私我|联系方式|二维码|主页找我|主页联系|帮你.{0,6}(约|安排|试听)|需要的话|要不要我帮/i;
const serviceTone=/暂时没有可报|暂无报价|具体条目|方便的话说下/;
const contactDiversion=/看(?:我)?主页|点(?:我)?头像|v信/i;
const warningPrefix=/(?:别|不要|警惕|小心|防着|动不动|催着|诱导|让你)/;
const fixedCourseQuote=/(?:正式课(?:程)?(?:学费|价格|报价)?|(?:本|该)课程(?:学费|价格|报价)|(?:学费|课程报价)(?:是|为)|(?:我们|这边)(?:的)?(?:报价|学费))\s*[：:是为要]?\s*(?:[¥￥]\d+(?:\.\d+)?(?:元|块|人民币)?|\d+(?:\.\d+)?(?:元|块|人民币))(?![\d.起左右])/u;
const pastCost=/(?:我(?:当时|那时|之前|原来|以前|报的|买的|学的|问的|(?:报|学|买).{0,8}时)|之前|原来|外面|别的机构|好几家|大机构|问过|听过|对比过|踩过|避雷|别信|别被|坑|逼单)/;
const directQuote=/(?:^|[。！!；;])只要[¥￥]?\d+(?:\.\d+)?(?:元|块|人民币)(?![起左右])/u;
const quoteWarningContext=/(?:别信|别被|逼单|套路|坑|避雷|警惕|小心|割韭菜|后面大多)/;
const bystanderMisplacedEmpathy=/太懂这种(?:憋屈|委屈|崩溃|无语|糟心|心情|遭遇)|抱抱你|心疼你|辛苦了/;
const softAdCliche=/后来(?:跟|换|找)(?:的|了)(?:一位|个)?老师|没(?:那些)?(?:推销)?套路|学得挺踏实|学起来踏实|学得还挺顺/;
const zeroBasicPhrase=/专门带零基础|纯零基础入门/;

const forbiddenNotaryRe=/公证处|麓山公证|3045号公证/;
const teacherFakeStudentRe=/我(?:之前|当初|后来)?(?:跟|换|找)(?:的|了)(?:一位|个)?老师|我现在跟的老师|我报课前/;

export function assertCommentStyle(content,{automatic=false,leadContent='',leadContext='',recent=[],persona='student'}={}){
 const text=compact(content);
 const keywords=plainChars(text).toLowerCase();
 if(forbiddenNotaryRe.test(keywords))throw Error('触发品牌零号红线：严禁出现“公证处公证”相关字样，请改用“正式合同写明师资标准，未达标三倍赔偿”');
 if(keywords.includes('冲鸭教育'))throw Error('评论不得直接出现品牌全称');
 if(text.split(/[。！!；;？?]/).some(sentence=>{
  const quote=fixedCourseQuote.exec(sentence);
  const direct=directQuote.test(sentence)&&!quoteWarningContext.test(sentence);
  return direct||(quote&&!pastCost.test(sentence.slice(0,quote.index))&&!quoteWarningContext.test(sentence));
 }))throw Error('评论不得给出正式课程固定报价');
 if(text.toLowerCase().split(/[。！!；;？?，,]/).some(rawClause=>{
  const clause=rawClause.replace(/[、·・]/g,'');
  const hit=promotion.exec(clause)||contactDiversion.exec(clause);
  if(!hit)return false;
  return !warningPrefix.test(clause.slice(Math.max(0,hit.index-8),hit.index));
 }))throw Error('评论含主动推销或引导联系话术，请重新生成评论');
 if(!automatic)return;
 if(text.length>commentMaxLength)throw Error(`自动回复需控制在${commentMaxLength}字以内，像随手回复一样简短`);
 if(serviceTone.test(text)||/[？?][\p{P}\p{S}\p{M}\p{Cf}\s]*$/u.test(text.replace(/(?:\[[^[\]]{1,12}\][\p{P}\p{S}\p{M}\p{Cf}\s]*)+$/u,'')))throw Error('自动回复有客服或指导口吻，请改为贴合留言的一句自然回应');

 const lead=compact(leadContent);
 const asksFound=foundAsk.test(lead);
 if(!asksFound&&/^(?:(?:宝|姐妹)[，,！!]?)?(?:找到了|找到啦|定啦)/.test(text))throw Error('对方没有问是否找到，不要用“找到了/定啦”开头');
 if(/^(?:(?:宝|姐妹)[，,！!]?)?(?:我也(?:在|还|想)(?:蹲|挑|问)|同问|蹲一个)|帖子里.{0,8}(?:没写|没提|没见着).{0,6}(?:价格|多少)/.test(text))throw Error('不要装作也在蹲课或只说帖子里没写价格，请以过来人真实经验自然回应');
 if(/(?:人在|身在|在)(?:东京|大阪|日本|首尔|韩国).{0,8}回看/.test(text))throw Error('不要使用“人在东京回看/在首尔回看”等生硬套话开头，请像真人朋友聊天一样自然亲和地回应');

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
