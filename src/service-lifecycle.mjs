export function restartBackoff() {
 let failures=0;
 return startedAt=>{
  if(Date.now()-startedAt>=60000)failures=0;
  return Math.min(120000,5000*2**Math.min(failures++,5));
 };
}

export function onServiceShutdown(cleanup) {
 let stopping=false;
 return async function shutdown(code=0) {
  if(stopping)return;
  stopping=true;
  const deadline=setTimeout(()=>process.exit(code),8000);
  try{await cleanup(code);}
  catch(error){console.warn('关闭服务资源失败：'+error.message);}
  finally{clearTimeout(deadline);process.exit(code);}
 };
}

export function listenForShutdown(shutdown) {
 for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>shutdown());
 if(process.send)process.on('message',message=>{if(message==='lead:shutdown')shutdown();});
}
