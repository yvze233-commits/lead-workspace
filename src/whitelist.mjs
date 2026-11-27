// 团队白名单与多账号防撞车模块
// 解决痛点：同一个客户或同一条求推评论，团队账号 1 已经评论过，账号 2 又扫到并重复评论（撞车），或者误评团队自己人的号。
// 四重防护：
//  1. 团队自有账号白名单（本机已绑账号 + 总控台自动同步的全团队账号 + 手动填写的团队昵称/ID）
//  2. 免打扰客户白名单（手动填写的客户昵称/ID + 总控台同步的全团队已触达客户 userId/commentId）
//  3. 采集期楼中楼现场检测（collector 扫到某条评论下已有团队任一账号的子回复时，0 费用直接跳过）
//  4. 发送前最后一秒实时回读检测（executor 发送前读取该评论最新子回复，发现团队任一账号已评立即拦截）

const GENERIC_NAMES = new Set(['抖音已登录账号', '抖音账号', '小红书账号', '本机运营', '同步账号', '测试账号', '未登录']);
const norm = v => String(v || '').normalize('NFKC').trim().toLowerCase();

export function parseWhitelistInput(input) {
 const raw = Array.isArray(input) ? input : String(input || '').split(/[\r\n,，;；、]+/);
 const out = [], seen = new Set();
 for (const item of raw) {
  const s = String(item || '').trim().slice(0, 120);
  const k = norm(s);
  if (!k || GENERIC_NAMES.has(s) || seen.has(k)) continue;
  seen.add(k);
  out.push(s);
  if (out.length >= 2000) break;
 }
 return out;
}

export function getWhitelistConfig(get) {
 const c = get('whitelist-config') || {};
 return {
  id: 'whitelist-config',
  teamAccounts: Array.isArray(c.teamAccounts) ? c.teamAccounts : [],
  ignoredUsers: Array.isArray(c.ignoredUsers) ? c.ignoredUsers : [],
  updatedAt: c.updatedAt || ''
 };
}

export function getTeamRoster(get) {
 const r = get('team-sync-roster') || {};
 return {
  id: 'team-sync-roster',
  accounts: Array.isArray(r.accounts) ? r.accounts : [],
  contactedUserIds: Array.isArray(r.contactedUserIds) ? r.contactedUserIds : [],
  contactedCommentIds: Array.isArray(r.contactedCommentIds) ? r.contactedCommentIds : [],
  sharedConfig: r.sharedConfig && typeof r.sharedConfig === 'object' ? r.sharedConfig : {},
  sharedHotPosts: Array.isArray(r.sharedHotPosts) ? r.sharedHotPosts : [],
  rosterGeneratedAt: r.rosterGeneratedAt || '',
  updatedAt: r.updatedAt || ''
 };
}

/** 汇总所有已知的「团队自己人账号」（本机登记账号 + 登录检查账号 + 总控台同步团队账号 + 总控台全局白名单 + 手工团队白名单） */
export function buildTeamAccountKeys({all, get}) {
 const keys = new Set();
 const add = v => { const s = String(v || '').trim(); if (s && !GENERIC_NAMES.has(s)) keys.add(norm(s)); };
 for (const a of all('account')) { add(a.platformId); add(a.name); }
 for (const chk of [get('executor-check'), get('douyin-check')]) {
  if (chk?.loggedIn) { add(chk.platformId); add(chk.username); }
 }
 for (const item of getWhitelistConfig(get).teamAccounts) add(item);
 const roster = getTeamRoster(get);
 for (const a of roster.accounts) { add(a.platformId); add(a.name); }
 for (const item of roster.sharedConfig?.teamAccounts || []) add(item);
 return keys;
}

/** 判断某个评论者/发帖人是否是团队自己的账号 */
export function isTeamAccount({all, get, teamKeys}, {userId = '', name = ''} = {}) {
 const keys = teamKeys||buildTeamAccountKeys({all, get});
 const uid = norm(userId), nick = norm(name);
 return (!!uid && keys.has(uid)) || (!!nick && !GENERIC_NAMES.has(String(name).trim()) && keys.has(nick));
}

/** 判断某个用户是否在「免打扰客户白名单」或「团队自己人白名单」中 */
export function isWhitelistedUser({all, get}, {userId = '', name = ''} = {}) {
 if (isTeamAccount({all, get}, {userId, name})) return true;
 const ignored = new Set([...getWhitelistConfig(get).ignoredUsers, ...(getTeamRoster(get).sharedConfig?.ignoredUsers || [])].map(norm));
 const uid = norm(userId), nick = norm(name);
 return (!!uid && ignored.has(uid)) || (!!nick && ignored.has(nick));
}

/** 检查某条评论的子回复列表（sub_comments）中是否已经有团队任一账号回复过 */
export function findTeamReplyInSubComments({all, get, teamKeys}, subComments = []) {
 if (!Array.isArray(subComments) || !subComments.length) return '';
 const keys = teamKeys||buildTeamAccountKeys({all, get});
 if (!keys.size) return '';
 for (const sub of subComments) {
  const u = sub.user_info || sub.userInfo || sub.user || {};
  const uid = String(u.user_id || u.userId || u.id || u.uid || '').trim();
  const nick = String(u.nickname || u.nickName || u.nick_name || '').trim();
  if (uid && keys.has(norm(uid))) return nick || uid;
  if (nick && !GENERIC_NAMES.has(nick) && keys.has(norm(nick))) return nick;
 }
 return '';
}

/**
 * 检查某个目标客户（userId）或目标评论（commentId）是否已被本机其他账号或团队其他电脑触达/锁定。
 * 返回空字符串表示未撞车；返回非空字符串表示撞车原因。
 */
const activeStatuses = new Set(['待发送', '发送中', '结果未知', '执行器报告成功', '已核验成功']);
export function collisionSnapshot({all,get}){
 const teamKeys=buildTeamAccountKeys({all,get}),roster=getTeamRoster(get),byComment=new Map(),byUser=new Map();
 for(const [index,row] of all('execution').entries()){
  if(!activeStatuses.has(row.status))continue;
  const entry={row,index};
  const userId=get(row.leadId)?.userId;
  for(const [map,id] of [[byComment,row.commentId],[byUser,userId]]){
   if(!id)continue;
   const key=String(id);
   if(!map.has(key))map.set(key,[]);
   map.get(key).push(entry);
  }
 }
 const ignored=new Set([...getWhitelistConfig(get).ignoredUsers,...(roster.sharedConfig?.ignoredUsers||[])].map(norm));
 const peerBlack=(roster.sharedConfig?.peerKeywords||[]).map(norm).filter(Boolean);
 return {all,get,teamKeys,byComment,byUser,ignored,peerBlack,contactedComments:new Set(roster.contactedCommentIds),contactedUsers:new Set(roster.contactedUserIds)};
}

export function collisionReason(context, {userId = '', name = '', commentId = '', excludeTaskId = '', excludeExecutionId = ''} = {}) {
 const {all,get,byComment,byUser}=context;
 if (isTeamAccount(context, {userId, name})) return '目标用户属于团队自有账号白名单';
 const roster = byUser?null:getTeamRoster(get);
 const ignored = context.ignored||new Set([...getWhitelistConfig(get).ignoredUsers, ...(roster.sharedConfig?.ignoredUsers || [])].map(norm));
 if ((userId && ignored.has(norm(userId))) || (name && ignored.has(norm(name)))) return '目标用户在免打扰白名单中';
 const peerBlack = context.peerBlack||(roster.sharedConfig?.peerKeywords || []).map(norm).filter(Boolean);
 const nickname=norm(name);
 if (nickname && peerBlack.some(kw => nickname.includes(kw))) return '目标用户在总控台全局同行黑名单中';

 const allowed=row=>(!excludeExecutionId||row.id!==excludeExecutionId)&&(!excludeTaskId||row.taskId!==excludeTaskId);
 if(byUser){
  const comment=commentId&&byComment.get(String(commentId))?.find(entry=>allowed(entry.row));
  const user=userId&&byUser.get(String(userId))?.find(entry=>allowed(entry.row));
  if(comment&&(!user||comment.index<=user.index))return '本机已有针对该条评论的回复记录（状态：'+comment.row.status+'）';
  if(user)return '本机账号已触达或正在跟进该用户（状态：'+user.row.status+'）';
 }else for (const x of all('execution')) {
  if (!activeStatuses.has(x.status)) continue;
  if (excludeExecutionId && x.id === excludeExecutionId) continue;
  if (excludeTaskId && x.taskId === excludeTaskId) continue;
  if (commentId && x.commentId && String(x.commentId) === String(commentId)) {
   return '本机已有针对该条评论的回复记录（状态：' + x.status + '）';
  }
  if (userId) {
   const targetLead = get(x.leadId);
   if (targetLead?.userId && String(targetLead.userId) === String(userId)) {
    return '本机账号已触达或正在跟进该用户（状态：' + x.status + '）';
   }
  }
 }

 if (commentId && (byUser?context.contactedComments.has(String(commentId)):roster.contactedCommentIds.includes(String(commentId)))) {
  return '团队其他电脑/账号已回复过该条评论';
 }
 if (userId && (byUser?context.contactedUsers.has(String(userId)):roster.contactedUserIds.includes(String(userId)))) {
  return '团队其他电脑/账号已触达过该用户';
 }
 return '';
}

/** 保存总控台回传的全团队账号与已触达客户名单（完整名册覆盖替换，支持释放已解除的占用并忽略乱序旧名册） */
export function mergeTeamRoster({get, put, now}, remoteRoster) {
 if (!remoteRoster || typeof remoteRoster !== 'object') return;
 const old = getTeamRoster(get);
 const incomingAt = Date.parse(remoteRoster.generatedAt || remoteRoster.updatedAt || '');
 const savedAt = Date.parse(old.rosterGeneratedAt || '');
 if (Number.isFinite(incomingAt) && Number.isFinite(savedAt) && incomingAt < savedAt) return;
 const isFull = remoteRoster.full === true || (Array.isArray(remoteRoster.contactedUserIds) && Array.isArray(remoteRoster.contactedCommentIds));
 const accMap = new Map();
 const accSource = isFull && Array.isArray(remoteRoster.accounts) ? remoteRoster.accounts : [...old.accounts, ...(remoteRoster.accounts || [])];
 for (const a of accSource) {
  if (!a || (!a.platformId && !a.name)) continue;
  accMap.set((a.platformId || '') + '|' + (a.name || ''), {platformId: String(a.platformId || ''), name: String(a.name || '')});
 }
 const contactedUserIds = isFull
  ? [...new Set((remoteRoster.contactedUserIds || []).map(String).filter(Boolean))].slice(-5000)
  : [...new Set([...old.contactedUserIds, ...(remoteRoster.contactedUserIds || [])].map(String).filter(Boolean))].slice(-5000);
 const contactedCommentIds = isFull
  ? [...new Set((remoteRoster.contactedCommentIds || []).map(String).filter(Boolean))].slice(-5000)
  : [...new Set([...old.contactedCommentIds, ...(remoteRoster.contactedCommentIds || [])].map(String).filter(Boolean))].slice(-5000);
 const sharedConfig = remoteRoster.sharedConfig && typeof remoteRoster.sharedConfig === 'object' ? remoteRoster.sharedConfig : old.sharedConfig || {};
 const sharedHotPosts = Array.isArray(remoteRoster.sharedHotPosts) ? remoteRoster.sharedHotPosts.slice(0, 200) : (old.sharedHotPosts || []);
 put('config', {
  id: 'team-sync-roster',
  accounts: [...accMap.values()].slice(-500),
  contactedUserIds,
  contactedCommentIds,
  sharedConfig,
  sharedHotPosts,
  rosterGeneratedAt: Number.isFinite(incomingAt) ? new Date(incomingAt).toISOString() : (old.rosterGeneratedAt || now()),
  updatedAt: now()
 });
}
