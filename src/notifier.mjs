// 客户追问实时提醒模块（抓黄金 5 分钟转化窗口）
// 支持：企业微信群机器人、飞书群机器人、钉钉群机器人、通用 JSON Webhook，以及 Windows 原生桌面气泡/声音提醒。
// 触发时机：automation.mjs / executor.mjs 每次回收新的「收到回复」事件（action === '收到回复'）时幂等触发一次。
import {execFile} from 'node:child_process';

export function formatWebhookPayload(webhookUrl, msg) {
 const u = String(webhookUrl || '').toLowerCase();
 const platformLabel = msg.platform === 'douyin' ? '抖音' : '小红书';
 const markdown = [
  `### 🔔 收到客户新追问（${platformLabel}）`,
  `> **负责账号**：${msg.accountName || '默认账号'}${msg.operator ? '（' + msg.operator + '）' : ''}`,
  `> **客户昵称**：${msg.customerName || msg.userId}`,
  `> **客户追问**：**${msg.replyContent}**`,
  msg.ourComment ? `> **我方原评**：${msg.ourComment}` : '',
  msg.leadContent ? `> **客户原话**：${msg.leadContent}` : '',
  msg.url ? `> **原帖链接**：[点击直达原帖回复](${msg.url})` : '',
  `> **发现时间**：${new Date(msg.at || Date.now()).toLocaleString('zh-CN', {timeZone: 'Asia/Shanghai', hour12: false})}`
 ].filter(Boolean).join('\n');

 if (u.includes('qyapi.weixin.qq.com')) {
  return {msgtype: 'markdown', markdown: {content: markdown}};
 }
 if (u.includes('feishu.cn') || u.includes('larksuite.com')) {
  return {
   msg_type: 'interactive',
   card: {
    header: {title: {tag: 'plain_text', content: `🔔 收到客户新追问（${platformLabel} · ${msg.accountName || ''}）`}, template: 'wathet'},
    elements: [{tag: 'markdown', content: markdown.replace(/^### .*\n/, '')}]
   }
  };
 }
 if (u.includes('dingtalk.com')) {
  return {msgtype: 'markdown', markdown: {title: `收到客户新追问：${msg.customerName || msg.userId}`, text: markdown}};
 }
 return {type: 'customer_reply', title: `收到客户新追问（${platformLabel}）`, markdown, ...msg};
}

function triggerWindowsDesktopAlert(msg) {
 if (process.platform !== 'win32' || process.env.NODE_ENV === 'test') return;
 const title = (`收到客户新追问（${msg.platform === 'douyin' ? '抖音' : '小红书'}）`).replace(/['"`$]/g, '');
 const body = (`${msg.customerName || msg.userId}：${msg.replyContent || ''}`).slice(0, 120).replace(/['"`$\r\n]/g, ' ');
 const script = `[Console]::Beep(880,180);Add-Type -AssemblyName System.Windows.Forms;$n=New-Object System.Windows.Forms.NotifyIcon;$n.Icon=[System.Drawing.SystemIcons]::Information;$n.Visible=$true;$n.ShowBalloonTip(8000,'${title}','${body}',[System.Windows.Forms.ToolTipIcon]::Info);Start-Sleep -Milliseconds 1500;$n.Dispose()`;
 execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], {windowsHide: true, timeout: 5000}, () => {});
}

const MAX_ATTEMPTS = 5;
const RETRY_DELAYS_MS = [30000, 60000, 180000, 600000];
const retryDelay = attempts => RETRY_DELAYS_MS[Math.min(Math.max(0, attempts - 1), RETRY_DELAYS_MS.length - 1)] || 600000;

export function installNotifier({all, get, put, now, fetcher = fetch, desktopAlert = triggerWindowsDesktopAlert, log = () => {}}) {
 const config = () => {
  const c = get('notification-config') || {};
  const sharedWebhook = get('team-sync-roster')?.sharedConfig?.webhookUrl || '';
  // A fresh workspace must not surprise the user with desktop popups. The
  // setting becomes enabled when it is explicitly saved, or when an older
  // configuration already contains a webhook.
  return {
   id: 'notification-config',
   enabled: c.enabled ?? true,
   webhookUrl: c.webhookUrl || '',
   effectiveWebhookUrl: c.webhookUrl || sharedWebhook || '',
   usingSharedWebhook: !c.webhookUrl && !!sharedWebhook,
   desktopNotify: c.desktopNotify ?? Boolean(c.webhookUrl || sharedWebhook)
  };
 };

 async function sendWebhook(webhookUrl, msg) {
  const u = new URL(webhookUrl);
  if (!['https:', 'http:'].includes(u.protocol)) throw Error('Webhook 地址协议无效');
  const payload = formatWebhookPayload(webhookUrl, msg);
  const r = await fetcher(webhookUrl, {
   method: 'POST',
   headers: {'Content-Type': 'application/json'},
   body: JSON.stringify(payload),
   signal: AbortSignal.timeout(10000)
  });
  if (!r.ok) throw Error('Webhook HTTP ' + r.status);
  const res = await r.json().catch(() => ({}));
  if (res.errcode && res.errcode !== 0) throw Error('Webhook 返回错误：' + (res.errmsg || res.errcode));
  if (res.code && res.code !== 0) throw Error('Webhook 返回错误：' + (res.msg || res.code));
  return {ok: true};
 }

 function buildMessage(event) {
  const lead = get(event.leadId) || {};
  const exec = get(event.executionId) || all('execution').find(x => x.verifiedCommentId && 'verified-comment:' + x.verifiedCommentId === event.relatedEventId) || {};
  const origLead = get(exec.leadId) || lead;
  const account = get(event.accountId || exec.accountId) || {};
  const isDy = exec.platform === 'douyin' || lead.platform === 'douyin' || origLead.platform === 'douyin';
  const feedId = exec.feedId || lead.feedId || origLead.feedId || '';
  const url = feedId ? (isDy ? 'https://www.douyin.com/video/' : 'https://www.xiaohongshu.com/explore/') + encodeURIComponent(feedId) : (lead.url || origLead.url || '');
  return {
   eventId: event.id,
   platform: isDy ? 'douyin' : 'xhs',
   accountId: account.id || '',
   accountName: account.name || '',
   operator: account.operator || '',
   userId: event.responderUserId || lead.userId || '',
   customerName: lead.name || origLead.name || event.responderUserId || '客户',
   replyContent: event.note || lead.content || '',
   ourComment: exec.content || '',
   leadContent: origLead.content !== event.note ? (origLead.content || '') : '',
   url,
   at: event.observedAt || event.at || now()
  };
 }

 let syncing = false;
 async function tick() {
  const c = config();
  if (syncing || !c.enabled) return {sent: 0};
  syncing = true;
  let sent = 0;
  try {
   const replies = all('event').filter(e => e.action === '收到回复');
   for (const e of replies) {
    const receiptId = 'notification-sent:' + e.id;
    if (get(receiptId)) continue;
    const retryId = 'notification-retry:' + e.id;
    const previous = get(retryId);
    const attempts = Number(previous?.attempts) || 0;
    if (attempts >= MAX_ATTEMPTS || previous?.status === '失败') continue;
    const nextAttempt = previous?.nextAttemptAt ? Date.parse(previous.nextAttemptAt) : Date.parse(previous?.at) + retryDelay(attempts);
    if (nextAttempt > Date.parse(now())) continue;
    if (!c.effectiveWebhookUrl && !c.desktopNotify) continue;
    const msg = buildMessage(e);
    let webhookOk = false, webhookError = '';
    if (c.effectiveWebhookUrl) {
     try {
      await sendWebhook(c.effectiveWebhookUrl, msg);
      webhookOk = true;
     } catch (err) {
      webhookError = err.message;
      log('warn', 'notify', '客户追问 Webhook 推送失败：' + err.message, {eventId: e.id});
     }
    }
    // Existing retry records have already gone through the desktop notification path.
    const alreadyAlerted = previous?.desktopAlerted ?? attempts > 0;
    if (c.desktopNotify && !alreadyAlerted) desktopAlert(msg);
    // 配置了 Webhook 时，只有真正送达成功才写成功回执并计入 sent；未配 Webhook 且开了桌面提醒则直接记已提醒
    const delivered = c.effectiveWebhookUrl ? webhookOk : !!c.desktopNotify;
    if (delivered) {
     put('notification-receipt', {id: receiptId, eventId: e.id, at: now(), webhookOk, error: '', customerName: msg.customerName, replyContent: msg.replyContent});
     sent++;
     if (webhookOk) log('info', 'notify', `已推送客户「${msg.customerName}」的新追问提醒`, {eventId: e.id});
    } else if (c.effectiveWebhookUrl) {
     const at = now(), total = attempts + 1;
     put('notification-retry', {id: retryId, eventId: e.id, status: total >= MAX_ATTEMPTS ? '失败' : '待重试', attempts: total,
      error: webhookError, at, desktopAlerted: alreadyAlerted || c.desktopNotify,
      nextAttemptAt: total >= MAX_ATTEMPTS ? null : new Date(Date.parse(at) + retryDelay(total)).toISOString()});
    }
   }
   return {sent};
  } finally {
   syncing = false;
  }
 }

 function configure(b) {
  const prev = config();
  const webhookUrl = String(b.webhookUrl || '').trim();
  if (webhookUrl) {
   const u = new URL(webhookUrl);
   if (!['https:', 'http:'].includes(u.protocol)) throw Error('Webhook 地址必须以 https:// 或 http:// 开头');
  }
  const saved = put('config', {
   id: 'notification-config',
   enabled: b.enabled !== false,
   webhookUrl,
   desktopNotify: b.desktopNotify !== false,
   updatedAt: now()
  });
  // 更换 Webhook 地址后重置近 24 小时内的失败项，便于修改错地址后自动补推
  if (webhookUrl && webhookUrl !== prev.webhookUrl) {
   const cutoff = Date.parse(now()) - 24 * 3600000;
   for (const rec of all('notification-retry')) {
    if (['失败', '待重试'].includes(rec.status) && Date.parse(rec.at || 0) >= cutoff) {
     put('notification-retry', {...rec, status: '待重试', attempts: 0, error: '', nextAttemptAt: now()});
    }
   }
  }
  return saved;
 }

 async function sendTest(b = {}) {
  const url = String(b.webhookUrl || config().effectiveWebhookUrl || '').trim();
  const sample = {
   eventId: 'test-' + Date.now(),
   platform: 'xhs',
   accountName: all('account')[0]?.name || '测试小红书号',
   operator: all('account')[0]?.operator || '本机运营',
   userId: 'test-buyer',
   customerName: '想学日语的打工人（测试）',
   replyContent: '姐妹你跟的是哪位老师呀？求指路！',
   ourComment: '找到了！之前挑花眼了，后来跟了一位专门带零基础的老师，节奏挺稳的。',
   leadContent: '上班族零基础想找个一对一老师，求推荐靠谱的',
   url: 'https://www.xiaohongshu.com/explore',
   at: now()
  };
  if (config().desktopNotify) desktopAlert(sample);
  if (!url) throw Error('请先填写企业微信 / 飞书 / 钉钉机器人 Webhook 地址');
  await sendWebhook(url, sample);
  log('info', 'notify', '已发送客户追问 Webhook 测试通知');
  return {ok: true};
 }

 return {
  tick,
  configure,
  sendTest,
  state: () => ({
   notifications: {
    ...config(),
    recentSent: all('notification-receipt').slice(-10).reverse()
   }
  })
 };
}
