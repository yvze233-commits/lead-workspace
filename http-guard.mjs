// Local-only server: do not trust arbitrary Host headers (DNS rebinding).
export function validateLocalRequest(req){
  const host=req.headers.host||'';
  if(!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host))throw Error('仅允许本机地址访问');
  if(req.headers.origin&&req.headers.origin!=='http://'+host)throw Error('不允许跨域访问');
  if(req.headers['sec-fetch-site']==='cross-site')throw Error('不允许跨站访问');
  if(req.method==='POST'&&!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))throw Error('请求必须使用 application/json');
}
