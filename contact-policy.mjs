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
 /(?:想换|重新找|再找个?|退课|踩坑了).{0,8}(?:老师|机构|班|课|一对一|1v1)/i
];

// 踩坑想换课/重新找课意图：出现时不应被「之前报过」误杀
const switchCourseIntent = /(?:想换|打算换|准备换|重新找|再找|退课|退费|换个|踩坑|听不懂|没效果).{0,10}(?:老师|私教|机构|课|班|推荐|指路|带)/i;

// 1. 同行/老师自荐/机构引流/二手转课/明显水军安利
export const sellerOrShill = /出(?:二手|闲置|剩余).{0,6}(?:网课|课程|课时|课)|转(?:让)?.{0,6}(?:课程|课时|网课)|(?:我|本人)(?:这边)?(?:有课|做日语|教日语|是日语老师|带学员|可以教你|能带你)|(?:需要的话|想学的|有兴趣)?(?:私我|私信我|dd我|v我|加我|看我主页|主页有)|我们机构|免费(?:试听|领课|体验)找我|(?:直接|可以)推荐你去/i;

// 2. 已经报完/已学完/已考过且无换课需求（排除已转化或过来人炫耀）
export const alreadyEnrolled = /(?:我|本人)(?:已经|当时|之前|早就)(?:报了|报名了|上完|学完|考过)|(?:已经|早就)过N[123]|报的.{1,10}(?:还不错|挺好|超级好|很稳|很推荐)/i;

// 3. 明确反报班/劝退/纯吐槽放弃（不具备付费意愿）
export const antiCourseSentiment = /(?:报班|网课).{0,6}(?:智商税|割韭菜|全是坑|没必要)|千万别报(?:班|课|网课)|(?:还是|建议)自学就行|学不起.{0,4}(?:算了|放弃)|太贵了.{0,4}(?:算了|放弃|不报了)/i;

// 4. 仅询问免费自学工具/APP/教材/B站UP主（非报课找机构需求）
export const selfStudyToolOnly = /(?:推荐|求|用什么|哪个好).{0,6}(?:app|软件|单词软件|背单词|教材|教科书|标日|大家的日语|b站|up主|网盘|电子书|词典)/i;

// 零成本本地预筛：识别纯表情、打卡水词、纯求免费资料、二手转课、同行引流或纯劝退，避免占用每轮有限的 AI 分类额度。
const onlyEmojiOrPunct = /^(?:\[[^[\]]{1,12}\]|[\p{P}\p{S}\s])+$/u;
const waterWords = /^(?:d+|dd+|顶+|蹲|蹲一个|蹲蹲|码住|插眼|mark|马住|收藏了?|已收藏|哈哈+|笑死|支持|加油|沙发|前排|来啦|来了|打卡|已三连|沾沾喜气|好厉害|牛哇|赞+|666+|谢谢(?:分享|博主)?|感谢(?:分享|博主)?)$/iu;
const freebieBegging = /^(?:求|发我|蹲|有)?(?:一份|个)?(?:免费|电子版)?(?:资料|电子版|pdf|百度网盘|网盘|字帖|教材|词库|思维导图|安装包|链接|壁纸)+(?:谢谢|感谢|姐妹|宝|吗|呀)?$/iu;

export function disqualifyReason(text) {
 const ownWords = compact(text);
 if (!ownWords) return '空白留言';
 if (sellerOrShill.test(ownWords)) return '同行引流、自荐招生或二手转课';
 if (alreadyEnrolled.test(ownWords) && !switchCourseIntent.test(ownWords)) return '已报课或已考过，且未表达换课需求';
 if (antiCourseSentiment.test(ownWords) && !switchCourseIntent.test(ownWords)) return '明确排斥报班或已放弃报课';
 if (selfStudyToolOnly.test(ownWords) && !/(?:机构|老师|私教|一对一|1v1|报班|报课|试听|学费|课时费)/i.test(ownWords)) return '仅咨询自学软件/教材/免费视频，非报课需求';
 return '';
}

export function hasCourseSignal(text) {
 const ownWords = compact(text);
 if (!ownWords || disqualifyReason(ownWords)) return false;
 return courseIntentSignals.some(signal => signal.test(ownWords));
}

export function isLowValueComment(text) {
 const raw = String(text || '').trim();
 if (!raw || onlyEmojiOrPunct.test(raw)) return true;
 const stripped = compact(raw.replace(/\[[^[\]]{1,12}\]/g, '')).replace(/[\p{P}\p{S}]/gu, '');
 if (!stripped) return true;
 if (disqualifyReason(raw)) return true;
 if (hasCourseSignal(raw)) return false;
 return waterWords.test(stripped) || freebieBegging.test(stripped);
}

export function hasCourseIntent(lead) {
 const analysis = lead?.analysis;
 const ownWords = compact(lead?.content);
 if (disqualifyReason(ownWords)) return false;
 if (analysis?.value !== '可跟进' || !['高', '中'].includes(analysis.intent)) return false;
 if (['老师机构', '其他'].includes(analysis.identity)) return false;
 if (!['寻找机构', '比较课程', '费用试听'].includes(analysis.demandType)) return false;
 // 若原文直接命中选课信号词直接通过；若为高意向且原文非水词、长度>=4且AI给出了原文锚定证据，也允许通过（避免口语表达被死正则漏杀）
 if (courseIntentSignals.some(signal => signal.test(ownWords))) return true;
 const evidence = compact(analysis.evidence || '');
 return analysis.intent === '高' && ownWords.length >= 4 && !!evidence && ownWords.includes(evidence) && !waterWords.test(ownWords);
}

// 线索价值与新鲜度打分：用于分析队列插队和自动回复派单排序，优先触达刚发出、高意向、直接求推的真实学员。
export function leadPriorityScore(lead, nowIso) {
 if (!lead) return -Infinity;
 if (disqualifyReason(lead.content)) return -1000;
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
 const blockedReason = disqualifyReason(lead.content);
 if (blockedReason) throw Error('该留言已被精准过滤规则排除：' + blockedReason);
 if (jobs.some(j => j.leadId === lead.id && j.force && j.status !== '已完成'))
  throw Error('客户重新分析尚未成功，请完成分析后重新生成评论');
}
