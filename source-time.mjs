export function sourceTime(item={}){
 const value=item.create_time??item.createTime??item.publish_time??item.publishTime??item.time;
 if(value===undefined||value===null||value==='')return null;
 const n=Number(value),ms=Number.isFinite(n)?(n<1e12?n*1000:n):Date.parse(value);
 return Number.isFinite(ms)&&ms>=946684800000&&ms<Date.now()+86400000?new Date(ms).toISOString():null;
}
