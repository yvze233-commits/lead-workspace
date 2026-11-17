import {createHash} from 'node:crypto';

export const evidenceVersion = lead => createHash('sha256').update(JSON.stringify([
 lead?.content, lead?.context, lead?.analysis, lead?.analyzedAt
])).digest('hex');

export function isCommentReplyTarget(lead) {
 return lead?.sourceType === 'comment' && !!lead.commentId && !!lead.userId &&
  !!lead.noteAuthorId && lead.userId !== lead.noteAuthorId;
}

const courseIntentSignals = [
 /求(?:推|指路|老师|机构|课|班)|(?:找|挑|选|报|报名|推荐|对比|比较).{0,8}(?:日语|韩语|机构|老师|课程|网课|班)|还在找|找到了吗|哪里.{0,5}(?:学|报)/,
 /哪(?:家|门课|个班|位老师|个老师|个机构|个平台)|(?:老师|机构|课程|网课|班).{0,8}(?:推荐|怎么选|哪个好|怎么样|靠谱吗|如何)|有.{0,5}(?:老师|课程|班).{0,4}(?:吗|么)/,
 /好多钱|多少米|怎么收费|多少钱|怎[么样]收费|如何收费|怎么收[费款]|学费|课时费|价格|费用|报价|什么价|试听|试课|报课|报班|(?:怎么|想|想要|准备|打算).{0,4}报名/
];

export function hasCourseIntent(lead) {
 const analysis = lead?.analysis;
 const ownWords = String(lead?.content||'').normalize('NFKC').replace(/\s/g,'');
 return analysis?.value === '可跟进' && ['高','中'].includes(analysis.intent) &&
  ['寻找机构','比较课程','费用试听'].includes(analysis.demandType) &&
  courseIntentSignals.some(signal=>signal.test(ownWords));
}

export function assertContactable(lead, jobs = []) {
 if (!lead || lead.analysis?.value !== '可跟进' || !['高','中'].includes(lead.analysis?.intent))
  throw Error('当前客户没有明确的可跟进意向，请先分析客户');
 if (jobs.some(j => j.leadId === lead.id && j.force && j.status !== '已完成'))
  throw Error('客户重新分析尚未成功，请完成分析后重新生成评论');
}
