const secretKey=/^(api_?key|authorization|cookies?|xsec_?token|access_?token)$/i;
const secretQuery=/^(xsec_token|token|access_token|api_key|apikey|authorization|auth|signature)$/i;
export function sanitizeReport(value){
 if(Array.isArray(value))return value.map(sanitizeReport);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([k])=>!secretKey.test(k)).map(([k,v])=>[k,sanitizeReport(v)]));
 if(typeof value!=='string')return value;
 return value.replace(/https?:\/\/[^\s<>"']+/g,raw=>{try{const u=new URL(raw);u.username='';u.password='';for(const key of [...u.searchParams.keys()])if(secretQuery.test(key))u.searchParams.delete(key);return u.href;}catch{return raw;}});
}
