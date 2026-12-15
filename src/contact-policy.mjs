import {createHash} from 'node:crypto';

export const evidenceVersion = lead => createHash('sha256').update(JSON.stringify([
 lead?.content, lead?.context, lead?.analysis, lead?.analyzedAt
])).digest('hex');

export function isCommentReplyTarget(lead) {
 return lead?.sourceType === 'comment' && !!lead.commentId && !!lead.userId &&
  !!lead.noteAuthorId && lead.userId !== lead.noteAuthorId;
}

const compact = value => String(value || '').normalize('NFKC').replace(/\s/g, '');

// 真实买方选课/找老师/询价/试听/换课信号（覆盖小红书高频口语）
export const courseIntentSignals = [
 /求(?:推|指路|老师|私教|外教|机构|课|班|带|拉|分享)|(?:找|挑|选|报|报名|推荐|对比|比较|蹲).{0,8}(?:日语|韩语|机构|老师|私教|外教|一对一|1v1|课程|网课|班)|还在找|找到了吗|报(?:班|课)?了吗|哪里.{0,5}(?:学|报)|(?:同问|同求|同蹲|踢我一下|私一下|私我一下|求私|怎么联系|怎么约|能带带我吗)/i,
 /哪(?:家|门课|个班|位老师|个老师|个机构|个平台)|跟(?:的|着)?(?:哪位|哪个|谁).{0,5}(?:学|老师)|老师.{0,6}(?:怎么找|哪找|求推|有推荐)|(?:老师|私教|外教|机构|课程|网课|班|一对一|1v1).{0,8}(?:推荐|怎么选|哪个好|怎么样|靠谱吗|如何|避雷|求带|值不值得)|有(?:没有)?.{0,8}(?:靠谱|带零基础|纠音|教日语|线上|晚上|周末)?.{0,6}(?:老师|私教|课程|网课|班|一对一|1v1)/i,
 /好多钱|多少米|怎么收费|多少钱|怎[么样]收费|如何收费|怎么收[费款]|学费|课时费|价格|费用|报价|什么价|贵不贵|可以分期|试听|试课|报课|报班|(?:怎么|想|想要|准备|打算|也想).{0,6}(?:报名|报班|报课|系统学|跟老师学|找个靠谱)|(?:想|准备|打算).{0,4}找.{0,4}(?:人|老师)(?:带|教|纠音)|(?:零基础|上班族|在职).{0,8}(?:能跟|适合报|怎么报|线上课|晚班|周末班)|一节课多久|多久能过N[1-5]/i,
 /(?:想换|重新找|再找个?|退课|踩坑了).{0,8}(?:老师|机构|班|课|一对一|1v1)/i,
 /(?:录播|直播|小班|大班|一对一|1v1|纠音|督学|课后答疑|排课).{0,10}(?:怎么样|好吗|为什么|区别|可以吗|吗|啊|呢)|(?:基础差|零基础|没基础|小白).{0,6}(?:可以吗|能跟上|跟得上|能学|适合吗)/i
];

// 踩坑想换课/重新找课意图：出现时不应被「之前报过」误杀
const switchCourseIntent = /(?:想换|打算换|准备换|重新找|再找|退课|退费|换个|踩坑|听不懂|没效果).{0,10}(?:老师|私教|机构|课|班|推荐|指路|带)/i;

// 1. 同行/老师自荐/机构引流/二手转课/明显水军安利/同行科普说教
// 注意：真实买方常说“求推老师私我一下/踢我一下”，因此“私我/加我/联系我”必须带有卖方招揽前缀（如“需要的话/想学的/有问题/想试听”）才判为同行，避免误杀买方！
export const sellerOrShill = /出(?:二手|闲置|剩余).{0,6}(?:网课|课程|课时|课)|转(?:让)?.{0,6}(?:课程|课时|网课)|(?:我|本人|我们|咱们)(?:这边|团队|工作室|平时)?(?:有课|做日语|教日语|是日语老师|做日语教学|做日语培训|做韩语|教韩语|是韩语老师|做韩语教学|做韩语培训|带学员|带学生|带过.{0,6}(?:学员|学生)|可以教你|能带你|教了.{0,4}年)|(?:需要(?:的话)?|想学(?:的|日语|韩语)?|有兴趣|有不懂|有问题|想试听|想了解|学日语|学韩语|找我学).{0,6}(?:可以|随时)?(?:私我|私信我|dd我|v我|vx我|加我|戳我|联系我|找我了解)|(?:看我主页|主页有|看我置顶|置顶有|看我简介|点我头像|拉你进群|进(?:学习|打卡|交流)群)|我们机构|免费(?:试听|领课|体验)找我|(?:直接|可以)推荐你去|(?:我跟的|我报的|我现在跟的|我家)(?:那位|这位|这个)?(?:老师|私教|机构).{0,10}(?:可以推|推给你|分享给你|发你|还在招|还能带)|(?:需要|想要)(?:老师|她|他|机构)(?:联系方式|微信|vx|名片)的?(?:可以|姐妹|宝)|作为(?:过来人和)?(?:日语老师|韩语老师|老师|同行|从业者|教培)|(?:市面上|一般)(?:日语|韩语|一对一|网课|机构)(?:行情|课时费|收费标准)(?:在|大概|一般)/i;

// 1b. 同行/老师/机构/留学顾问账号昵称特征（避免误杀“学日语/学韩语的小白”等普通学员昵称）
export const peerNickname = /(?:日语|韩语|外语|小语种|留学|赴日|赴韩|考级|考研|TOPIK|JLPT|语言|教培|网校).{0,8}(?:老师|先生|sensei|教学|私教|教研|外教|机构|学院|学校|学堂|私塾|工作室|课堂|中心|顾问|规划师?|小助手|助手|客服|官方|招生)|(?:老师|先生|sensei).{0,6}(?:日语|教日语|带日语|韩语|教韩语|带韩语|留学)|(?:日语|韩语|留学)(?:塾|学堂|私塾|网校|教研|工作室)/i;

// 1c. 明确非日韩语选课或代考作弊需求
export const nonTargetDemand = /(?:求|找|报|想学).{0,6}(?:英语|雅思|托福|法语|德语|西班牙语|俄语)(?:老师|私教|班|课|网课|机构|一对一)|(?:只要|只找|只考虑|仅限)(?:线下|实体班|面授)|(?:代考|替考|买答案|卖答案|枪手)/i;
const cheatingDemand = /代考|替考|买答案|卖答案|枪手/;

// 2. 已经报完/已学完/已考过且无换课需求（排除已转化或过来人炫耀）
export const alreadyEnrolled = /(?:我|本人)(?:已经|当时|之前|早就)(?:报了|报名了|上完|学完|考过)|(?:已经|早就)过(?:N[123]|TOPIK\s*[3-6])|报的.{1,10}(?:还不错|挺好|超级好|很稳|很推荐)/i;

// 3. 明确反报班/劝退/纯吐槽放弃（不具备付费意愿）
export const antiCourseSentiment = /(?:报班|网课).{0,6}(?:智商税|割韭菜|全是坑|没必要)|千万别报(?:班|课|网课)|(?:还是|建议)自学就行|学不起.{0,4}(?:算了|放弃)|太贵了.{0,4}(?:算了|放弃|不报了)/i;

// 4. 仅询问免费自学工具/APP/教材/B站UP主（非报课找机构需求）
export const selfStudyToolOnly = /(?:推荐|求|用什么|哪个好).{0,6}(?:app|软件|单词软件|背单词|教材|教科书|标日|大家的日语|延世韩国语|首尔大学韩国语|b站|up主|网盘|电子书|词典)/i;

// 零成本本地预筛：识别纯表情、打卡水词、纯求免费资料、二手转课、同行引流或纯劝退，避免占用每轮有限的 AI 分类额度。
const onlyEmojiOrPunct = /^(?:\[[^[\]]{1,12}\]|[\p{P}\p{S}\s])+$/u;
const waterWords = /^(?:d+|dd+|顶+|蹲|蹲一个|蹲蹲|码住|插眼|mark|马住|收藏了?|已收藏|哈哈+|笑死|支持|加油|沙发|前排|来啦|来了|打卡|已三连|沾沾喜气|好厉害|牛哇|赞+|666+|谢谢(?:分享|博主)?|感谢(?:分享|博主)?)$/iu;
const freebieBegging = /^(?:求|发我|蹲|有)?(?:一份|个)?(?:免费|电子版)?(?:资料|电子版|pdf|百度网盘|网盘|字帖|教材|词库|思维导图|安装包|链接|壁纸)+(?:谢谢|感谢|姐妹|宝|吗|呀)?$/iu;

const plainComment = text => compact(String(text || '').replace(/\[[^[\]]{1,12}\]/g, '')).replace(/[\p{P}\p{S}\p{Cf}]/gu, '');

export function disqualifyReason(text, meta) {
 const ownWords = compact(text);
 if (!ownWords) return '空白留言';
 const nickname = compact(typeof meta === 'string' ? meta : meta?.name || '');
 if (nickname && peerNickname.test(nickname)) return '账号昵称为同行老师、机构或课程顾问';
 if (sellerOrShill.test(ownWords)) return '同行引流、自荐招生或二手转课';
 if (cheatingDemand.test(ownWords.replace(/[、·・]/g, ''))) return '非日韩语选课或违规需求';
 if (nonTargetDemand.test(ownWords) && !/日语|五十音|N[1-5]|JLPT|EJU|韩语|韩文|四十音|收音|TOPIK|延世|首尔大|赴韩/i.test(ownWords)) return '非日韩语选课或违规需求';
 if (alreadyEnrolled.test(ownWords) && !switchCourseIntent.test(ownWords)) return '已报课或已考过，且未表达换课需求';
 if (antiCourseSentiment.test(ownWords) && !switchCourseIntent.test(ownWords)) return '明确排斥报班或已放弃报课';
 if (selfStudyToolOnly.test(ownWords) && !/(?:机构|老师|私教|一对一|1v1|报班|报课|试听|学费|课时费)/i.test(ownWords)) return '仅咨询自学软件/教材/免费视频，非报课需求';
 return '';
}

export function hasCourseSignal(text, meta) {
 const ownWords = compact(text);
 if (!ownWords || disqualifyReason(ownWords, meta)) return false;
 return courseIntentSignals.some(signal => signal.test(ownWords));
}

export function isLowValueComment(text, meta) {
 const raw = String(text || '').trim();
 if (!raw || onlyEmojiOrPunct.test(raw)) return true;
 const stripped = plainComment(raw);
 if (!stripped) return true;
 if (disqualifyReason(raw, meta)) return true;
 if (hasCourseSignal(raw, meta)) return false;
 const ctx = typeof meta === 'object' ? String(meta?.context || '') : '';
 if (/^(?:蹲|蹲一个|蹲蹲)$/u.test(stripped) && /避雷|排雷|踩坑|吐槽|哪家|机构|网课|日语|韩语/i.test(ctx)) return false;
 return waterWords.test(stripped) || freebieBegging.test(stripped);
}

const learningPainSignal = /(?:想学|零基础|不知道从何入手|不知道怎么学|怎么学|学日语|学韩语|备考|考N[1-5]|考TOPIK|高考日语|改日语|想考|自律不起来|坚持不下来|听不懂|卡在|纠结)/i;

export function hasCourseIntent(lead) {
 const analysis = lead?.analysis;
 const ownWords = compact(lead?.content);
 if (disqualifyReason(ownWords, lead)) return false;
 if (!['高', '中'].includes(analysis?.intent)) return false;
 if (['老师机构', '其他', '未知'].includes(analysis?.identity)) return false;
 const isCoreBuyer = analysis?.value === '可跟进' && ['寻找机构', '比较课程', '费用试听'].includes(analysis?.demandType);
 const isWarmLearner = ['可跟进', '潜在'].includes(analysis?.value)
  && ['潜在学员', '家长'].includes(analysis?.identity)
  && ['寻找机构', '比较课程', '费用试听', '学习方法'].includes(analysis?.demandType)
  && learningPainSignal.test(ownWords)
  && ownWords.length >= 6;
 if (!isCoreBuyer && !isWarmLearner) return false;
 // 若原文直接命中选课信号词直接通过；若为高/中意向且原文非水词、长度>=4且AI给出了原文锚定证据，也允许通过（避免口语选课追问被死正则漏杀）
 if (courseIntentSignals.some(signal => signal.test(ownWords))) return true;
 const evidence = compact(analysis.evidence || '');
 const stripped = plainComment(ownWords);
 const ctx = String(lead?.context || '');
 if (/^(?:蹲|蹲一个|蹲蹲)$/u.test(stripped) && /避雷|排雷|踩坑|吐槽|哪家|机构|网课|日语|韩语/i.test(ctx) && !!evidence && ownWords.includes(evidence)) return true;
 if (isWarmLearner && !waterWords.test(stripped)) return true;
 return ['高', '中'].includes(analysis.intent) && ownWords.length >= 4 && !!evidence && ownWords.includes(evidence) && !waterWords.test(stripped);
}

// 线索价值与新鲜度打分：用于分析队列插队和自动回复派单排序，优先触达刚发出、高意向、直接求推的真实学员。
export function leadPriorityScore(lead, nowIso) {
 if (!lead) return -Infinity;
 if (disqualifyReason(lead.content, lead) || lead.analysis?.identity === '老师机构') return -1000;
 let score = 0;
 const a = lead.analysis;
 if (a) {
  if (a.intent === '高') score += 400;
  else if (a.intent === '中') score += 200;
  if (a.demandType === '寻找机构') score += 150;
  else if (a.demandType === '比较课程') score += 120;
  else if (a.demandType === '费用试听') score += 80;
  if (a.identity === '潜在学员' || a.identity === '家长') score += 40;
 } else if (hasCourseSignal(lead.content)) {
  score += 300;
 }
 const ownWords = compact(lead.content);
 if (/求(?:推|指路|老师|私教|带)|哪(?:家|位老师|个老师)|跟(?:的|着)?(?:哪位|哪个|谁)|找到了吗|报(?:班|课)?了吗|想换|踩坑/.test(ownWords)) score += 60;
 const publishedMs = Date.parse(lead.sourcePublishedAt || '');
 const nowMs = nowIso ? Date.parse(nowIso) : Date.now();
 if (Number.isFinite(publishedMs) && Number.isFinite(nowMs) && publishedMs <= nowMs) {
  const ageHours = (nowMs - publishedMs) / 3600000;
  if (ageHours <= 24) score += 100;
  else if (ageHours <= 72) score += 70;
  else if (ageHours <= 168) score += 40;
  else if (ageHours > 720) score -= 80;
 }
 if (Number.isFinite(lead.commentRank) && lead.commentRank > 0) {
  if (lead.commentRank <= 30) score += 45;
  else if (lead.commentRank > 80) score -= 120;
 }
 return score;
}

export function assertContactable(lead, jobs = []) {
 if (!lead || lead.analysis?.value !== '可跟进' || !['高', '中'].includes(lead.analysis?.intent))
  throw Error('当前客户没有明确的可跟进意向，请先分析客户');
 if (lead.analysis?.identity === '老师机构')
  throw Error('该用户被识别为同行/老师/机构账号，已禁止评论触达');
 const blockedReason = disqualifyReason(lead.content, lead);
 if (blockedReason) throw Error('该留言已被精准过滤规则排除：' + blockedReason);
 if (jobs.some(j => j.leadId === lead.id && j.force && j.status !== '已完成'))
  throw Error('客户重新分析尚未成功，请完成分析后重新生成评论');
}
