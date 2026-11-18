import {createHash} from 'node:crypto';

export const evidenceVersion = lead => createHash('sha256').update(JSON.stringify([
 lead?.content, lead?.context, lead?.analysis, lead?.analyzedAt
])).digest('hex');

export function isCommentReplyTarget(lead) {
 return lead?.sourceType === 'comment' && !!lead.commentId && !!lead.userId &&
  !!lead.noteAuthorId && lead.userId !== lead.noteAuthorId;
}

const compact = value => String(value || '').normalize('NFKC').replace(/\s/g, '');

export const courseIntentSignals = [
 /求(?:推|指路|老师|私教|外教|机构|课|班|带)|(?:找|挑|选|报|报名|推荐|对比|比较|蹲).{0,8}(?:日语|韩语|机构|老师|私教|外教|一对一|1v1|课程|网课|班)|还在找|找到了吗|报(?:班|课)?了吗|哪里.{0,5}(?:学|报)/i,
 /哪(?:家|门课|个班|位老师|个老师|个机构|个平台)|跟(?:的|着)?(?:哪位|哪个|谁).{0,5}(?:学|老师)|老师.{0,6}(?:怎么找|哪找|求推|有推荐)|(?:老师|私教|外教|机构|课程|网课|班|一对一|1v1).{0,8}(?:推荐|怎么选|哪个好|怎么样|靠谱吗|如何|避雷|求带)|有(?:没有)?.{0,6}(?:带零基础|纠音|教日语)?.{0,4}(?:老师|私教|课程|网课|班|一对一|1v1).{0,4}(?:吗|么|呀|呢)?/i,
 /好多钱|多少米|怎么收费|多少钱|怎[么样]收费|如何收费|怎么收[费款]|学费|课时费|价格|费用|报价|什么价|试听|试课|报课|报班|(?:怎么|想|想要|准备|打算).{0,4}报名|(?:想|准备|打算).{0,4}找.{0,4}(?:人|老师)(?:带|教|纠音)/i
];

// 排除同行引流、转让二手课或明确表示已经报完课的留言。
const peerOrEnrolled = /出(?:二手|闲置|剩余).{0,6}(?:网课|课程|课时|课)|转(?:让)?.{0,6}(?:课程|课时|网课)|我这边(?:有课|做日语)|需要的话私我|(?:我|本人)(?:已经|当时|之前)(?:报了|上完|考过)/;

// 零成本本地预筛：识别纯表情、打卡水词、纯求免费资料或二手转课，避免占用每轮有限的 AI 分类额度。
const onlyEmojiOrPunct = /^(?:\[[^[\]]{1,12}\]|[\p{P}\p{S}\s])+$/u;
const waterWords = /^(?:d+|dd+|顶+|蹲|蹲一个|蹲蹲|码住|插眼|mark|马住|收藏了?|已收藏|哈哈+|笑死|支持|加油|沙发|前排|来啦|来了|打卡|已三连|沾沾喜气|好厉害|牛哇|赞+|666+|谢谢(?:分享|博主)?|感谢(?:分享|博主)?)$/iu;
const freebieBegging = /^(?:求|发我|蹲|有)?(?:一份|个)?(?:免费|电子版)?(?:资料|电子版|pdf|百度网盘|网盘|字帖|教材|词库|思维导图|安装包|链接|壁纸)+(?:谢谢|感谢|姐妹|宝|吗|呀)?$/iu;

export function hasCourseSignal(text) {
 const ownWords = compact(text);
 return !peerOrEnrolled.test(ownWords) && courseIntentSignals.some(signal => signal.test(ownWords));
}

export function isLowValueComment(text) {
 const raw = String(text || '').trim();
 if (!raw || onlyEmojiOrPunct.test(raw)) return true;
 const stripped = compact(raw.replace(/\[[^[\]]{1,12}\]/g, '')).replace(/[\p{P}\p{S}]/gu, '');
 if (!stripped) return true;
 if (hasCourseSignal(raw)) return false;
 return waterWords.test(stripped) || freebieBegging.test(stripped) || peerOrEnrolled.test(compact(raw));
}

export function hasCourseIntent(lead) {
 const analysis = lead?.analysis;
 const ownWords = compact(lead?.content);
 return analysis?.value === '可跟进' && ['高', '中'].includes(analysis.intent) &&
  !['老师机构', '其他'].includes(analysis.identity) &&
  ['寻找机构', '比较课程', '费用试听'].includes(analysis.demandType) &&
  !peerOrEnrolled.test(ownWords) &&
  courseIntentSignals.some(signal => signal.test(ownWords));
}

// 线索价值与新鲜度打分：用于分析队列插队和自动回复派单排序，优先触达刚发出、高意向、直接求推的真实学员。
export function leadPriorityScore(lead, nowIso) {
 if (!lead) return -Infinity;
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
 if (/求(?:推|指路|老师|私教|带)|哪(?:家|位老师|个老师)|跟(?:的|着)?(?:哪位|哪个|谁)|找到了吗|报(?:班|课)?了吗/.test(ownWords)) score += 60;
 const publishedMs = Date.parse(lead.sourcePublishedAt || '');
 const nowMs = nowIso ? Date.parse(nowIso) : Date.now();
 if (Number.isFinite(publishedMs) && Number.isFinite(nowMs) && publishedMs <= nowMs) {
  const ageHours = (nowMs - publishedMs) / 3600000;
  if (ageHours <= 24) score += 100;
  else if (ageHours <= 72) score += 70;
  else if (ageHours <= 168) score += 40;
  else if (ageHours > 720) score -= 80;
 }
 return score;
}

export function assertContactable(lead, jobs = []) {
 if (!lead || lead.analysis?.value !== '可跟进' || !['高', '中'].includes(lead.analysis?.intent))
  throw Error('当前客户没有明确的可跟进意向，请先分析客户');
 if (jobs.some(j => j.leadId === lead.id && j.force && j.status !== '已完成'))
  throw Error('客户重新分析尚未成功，请完成分析后重新生成评论');
}
