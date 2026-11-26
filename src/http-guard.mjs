// Keep Host validation strict while optionally allowing explicitly advertised LAN addresses.
function hostName(value){try{return new URL('http://'+String(value||'')).hostname.toLowerCase();}catch{return '';}}
function isPrivateIPv4(host){const parts=host.split('.').map(Number);if(parts.length!==4||parts.some(x=>!Number.isInteger(x)||x<0||x>255))return false;return parts[0]===10||(parts[0]===172&&parts[1]>=16&&parts[1]<=31)||(parts[0]===192&&parts[1]===168)||parts[0]===169&&parts[1]===254;}
function allowedLanHost(host){const configured=String(process.env.LEAD_ALLOWED_HOSTS||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);return configured.includes(host)||(process.env.LEAD_LAN==='1'&&(isPrivateIPv4(host)||host.endsWith('.local')));}
export function validateLocalRequest(req){
  const rawHost=req.headers.host||'';
  const host=hostName(rawHost);
  if(!host||!(host==='127.0.0.1'||host==='localhost'||allowedLanHost(host)))throw Error('仅允许本机或已配置的局域网地址访问');
  if(req.headers.origin&&req.headers.origin!=='http://'+rawHost)throw Error('不允许跨域访问');
  if(req.headers['sec-fetch-site']==='cross-site')throw Error('不允许跨站访问');
  if(req.method==='POST'&&!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))throw Error('请求必须使用 application/json');
}
