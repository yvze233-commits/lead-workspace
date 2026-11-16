import {createHash} from 'node:crypto';

export const evidenceVersion = lead => createHash('sha256').update(JSON.stringify([
 lead?.content, lead?.context, lead?.analysis, lead?.analyzedAt
])).digest('hex');

export function isCommentReplyTarget(lead) {
 return lead?.sourceType === 'comment' && !!lead.commentId && !!lead.userId &&
  !!lead.noteAuthorId && lead.userId !== lead.noteAuthorId;
}

export function hasCourseIntent(lead) {
 const analysis = lead?.analysis;
 return analysis?.value === '可跟进' && ['高','中'].includes(analysis.intent) &&
  ['寻找机构','比较课程','费用试听'].includes(analysis.demandType);
}

export function assertContactable(lead, jobs = []) {
 if (!lead || lead.analysis?.value !== '可跟进' || !['高','中'].includes(lead.analysis?.intent))
  throw Error('当前客户没有明确的可跟进意向，请先分析客户');
 if (jobs.some(j => j.leadId === lead.id && j.force && j.status !== '已完成'))
  throw Error('客户重新分析尚未成功，请完成分析后重新生成评论');
}
