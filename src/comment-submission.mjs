export function observeCommentPost(cdp, endpoint) {
 const normalizedEndpoint = String(endpoint || '').replace(/\/+$/, '');
 let requestId, response, finish;
 const result = new Promise(resolve => { finish = resolve; });
 const offRequest = cdp.on('Network.requestWillBeSent', event => {
  const {url = '', method} = event.request || {};
  if (requestId && event.requestId === requestId && event.redirectResponse) {
   finish({response: event.redirectResponse, error: '提交请求发生重定向', requestSent: true});
   return;
  }
  if (requestId || method !== 'POST' || !url.includes(normalizedEndpoint)) return;
  try {
   const pathname = new URL(url).pathname.replace(/\/+$/, '');
   if (pathname === normalizedEndpoint || pathname.endsWith(normalizedEndpoint)) requestId = event.requestId;
  } catch {}
 });
 const offResponse = cdp.on('Network.responseReceived', event => {
  if (requestId && event.requestId === requestId) response = event.response;
 });
 const offFailed = cdp.on('Network.loadingFailed', event => {
  if (requestId && event.requestId === requestId) finish({response, error: event.errorText || '请求中断', requestSent: true});
 });
 const offFinished = cdp.on('Network.loadingFinished', event => {
  if (!response || event.requestId !== requestId) return;
  cdp.send('Network.getResponseBody', {requestId}, 6000).then(body => {
   const raw = body?.base64Encoded ? Buffer.from(body.body, 'base64').toString('utf8') : body?.body;
   finish({response, raw, requestSent: true});
  }).catch(() => {
   if (response?.status === 200) finish({response, raw: '', bodyReadError: '无法读取响应正文', requestSent: true});
   else finish({response, error: '无法读取响应正文', requestSent: true});
  });
 });
 return {
  get requestSent() { return Boolean(requestId); },
  async wait(timeoutMs) {
   let timer;
   try {
    return await Promise.race([result, new Promise(resolve => {
     timer = setTimeout(() => resolve({response, error: requestId ? '等待响应超时' : '未观察到提交请求', requestSent: Boolean(requestId)}), timeoutMs);
    })]);
   } finally {
    clearTimeout(timer);
   }
  },
  close() { offRequest(); offResponse(); offFailed(); offFinished(); }
 };
}
