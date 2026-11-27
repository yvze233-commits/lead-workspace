const secretKey=/^(api[_-]?key|authorization|cookies?|(?:xsec|access|auth|refresh|admin|executor)[_-]?token|token|password|secret|webhook[_-]?url|_deployment|_localMaster)$/i;
const proxyUrlKey=/^(?:(?:upstream[_-]?)?proxy[_-]?url|upstream[_-]?url|(?:https?|all)_proxy)$/i;
const secretQuery=/^(xsec_token|token|access_token|api_key|apikey|authorization|auth|signature|password|secret)$/i;
const proxyEnvName=/^(http|https|all)_proxy$/i;
function redactUrl(raw){
 try{
  const url=new URL(raw);
  const webhookLike=/hook/i.test(url.pathname)||url.hostname.toLowerCase().endsWith('weixin.qq.com');
  const keys=[...url.searchParams.keys()].filter(key=>secretQuery.test(key)||(webhookLike&&/^key$/i.test(key)));
  if(!url.username&&!url.password&&!keys.length)return raw;
  url.username='';url.password='';for(const key of keys)url.searchParams.delete(key);
  return url.href;
 }catch{
  return raw.includes('@')?'[已隐藏的含凭证 URL]':raw;
 }
}
export function sanitizeReport(value, ancestors = new WeakSet()){
 if(value&&typeof value==='object'){
  if(ancestors.has(value))return null;
  ancestors.add(value);
  try{
   if(Array.isArray(value))return value.map(item=>sanitizeReport(item,ancestors));
   return Object.fromEntries(Object.entries(value).filter(([key])=>!secretKey.test(key)).map(([key,item])=>{
    if((proxyUrlKey.test(key)||(key==='value'&&proxyEnvName.test(value.key||'')))&&typeof item==='string'){
     return [key,item?redactUrl(item):''];
    }
    return [key,sanitizeReport(item,ancestors)];
   }));
  }finally{ancestors.delete(value);}
 }
 if(typeof value!=='string')return value;
 return value.replace(/(?:https?|socks5h?|trojan):\/\/[^\s<>"'\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+/gi,redactUrl);
}
