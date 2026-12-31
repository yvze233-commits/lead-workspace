import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import http from 'node:http';
import tls from 'node:tls';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {connectViaUpstreamProxy,parseProxyUrl,startProxyRelayServer} from '../src/account-sandbox.mjs';
import {parseTunnelTarget,resolvePublicProxyTarget} from '../src/proxy-target.mjs';
import {validateLocalRequest} from '../src/http-guard.mjs';
import {isLocalOrLan,validatedReportingUrl} from '../src/reporting-url.mjs';
import {installReporting} from '../src/reporting.mjs';
import {configureSqlite} from '../src/storage-utils.mjs';
import {installNotifier} from '../src/notifier.mjs';

test('P0-11 代理只允许已校验公网端点，支持 IPv6 且检查端口',async()=>{
 assert.deepEqual(parseTunnelTarget('[2606:4700::1111]:65535'),{host:'2606:4700::1111',port:65535});
 for(const authority of ['example.com:0','example.com:65536','example.com:1.5','[not-ip]:443'])assert.throws(()=>parseTunnelTarget(authority));
 for(const host of ['127.0.0.1','192.168.1.1','100.64.0.1','169.254.1.1','[::1]','::ffff:127.0.0.1','fd00::1','printer.local']){
  await assert.rejects(resolvePublicProxyTarget(host),/仅允许公网/);
 }
 assert.equal(await resolvePublicProxyTarget('2606:4700::1111'),'2606:4700::1111');
 await assert.rejects(resolvePublicProxyTarget('host.example',async()=>[{address:'8.8.8.8',family:4},{address:'10.0.0.1',family:4}]),/仅允许公网/);
 assert.equal(await resolvePublicProxyTarget('host.example',async()=>[{address:'8.8.8.8',family:4}]),'8.8.8.8');
});

test('P0-11 代理默认回环，LAN 认证覆盖普通请求和 CONNECT，拦截目标不会连接上游',async()=>{
 let upstreamCalls=0;
 const upstream=http.createServer();
 let forwardedRequest;
 upstream.on('connect',(req,socket)=>{
  upstreamCalls++;
  if(req.url==='8.8.8.8:80'){
   socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
   socket.once('data',data=>{forwardedRequest=data.toString('utf8');socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n');});
  }else socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
 });
 await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
 const upstreamUrl=`http://127.0.0.1:${upstream.address().port}`;
 const relay=await startProxyRelayServer({upstreamUrl,listenPort:0});
 let lan;
 try{
  assert.equal(relay.server.address().address,'127.0.0.1');
  await assert.rejects(startProxyRelayServer({upstreamUrl,listenHost:'0.0.0.0',listenPort:0}),/必须设置代理认证/);
  lan=await startProxyRelayServer({upstreamUrl,listenHost:'0.0.0.0',listenPort:0,proxyToken:'fixture-token'});
  const send=(method,target,auth)=>new Promise((resolve,reject)=>{
   const request=http.request({host:'127.0.0.1',port:lan.listenPort,method,path:target,headers:auth?{'Proxy-Authorization':auth}:{}},response=>{
    response.resume();resolve(response.statusCode);
   });
   request.on('connect',(response,socket)=>{socket.destroy();resolve(response.statusCode);});
   request.on('error',reject);
   request.setTimeout(3000,()=>request.destroy(Error('proxy test timeout')));
   request.end();
  });
  const auth='Basic '+Buffer.from('relay:fixture-token').toString('base64');
  assert.equal(await send('GET','http://8.8.8.8/'),407);
  assert.equal(await send('CONNECT','8.8.8.8:443','Basic invalid'),407);
  assert.equal(await send('GET','http://127.0.0.1/',auth),403);
  assert.equal(await send('CONNECT','[::1]:443',auth),403);
  assert.equal(await send('CONNECT','8.8.8.8:65536',auth),400);
  assert.equal(upstreamCalls,0);
  assert.equal(await send('CONNECT','8.8.8.8:443',auth),502);
  assert.equal(upstreamCalls,1);
  assert.equal(await send('GET','http://8.8.8.8/example?q=1',auth),200);
  assert.match(forwardedRequest,/^GET \/example\?q=1 HTTP\/1\.1\r\n/i);
  assert.match(forwardedRequest,/\r\nhost: 8\.8\.8\.8\r\n/i);
  assert.doesNotMatch(forwardedRequest,/proxy-authorization/i);
 }finally{await lan?.close();await relay.close();await new Promise(resolve=>upstream.close(resolve));}
});

test('P0-11 Trojan 兼容家宽自签证书默认放行，显式配置 allowInsecure=false/verifyTls=1 时严格校验',async t=>{
 const options=[];
 t.mock.method(tls,'connect',opts=>{
  options.push(opts);
  const socket=new EventEmitter();
  socket.destroy=()=>{};
  queueMicrotask(()=>socket.emit('error',Error('fixture certificate')));
  return socket;
 });
 for(const query of ['','?allowInsecure=false','?verifyTls=1','?allowInsecure=true']){
  await assert.rejects(connectViaUpstreamProxy(parseProxyUrl('trojan://sample@example.com'+query),'8.8.8.8',443),/fixture certificate/);
 }
 assert.deepEqual(options.map(option=>option.rejectUnauthorized),[false,true,true,false]);
});

test('P0-13 LAN 访问根据连接来源鉴权，Host 不能代替凭证',()=>{
 const req={method:'POST',headers:{host:'127.0.0.1:8770','content-type':'application/json'},socket:{remoteAddress:'192.168.1.20'}};
 const opts={lan:true,token:'fixture-admin'};
 assert.throws(()=>validateLocalRequest(req,opts),{statusCode:401});
 assert.throws(()=>validateLocalRequest({...req,headers:{...req.headers,authorization:'Bearer wrong'}},opts),{statusCode:401});
 assert.doesNotThrow(()=>validateLocalRequest({...req,headers:{...req.headers,authorization:'Bearer fixture-admin'}},opts));
 assert.doesNotThrow(()=>validateLocalRequest({...req,headers:{...req.headers,authorization:'Basic '+Buffer.from('admin:fixture-admin').toString('base64')}},opts));
 assert.throws(()=>validateLocalRequest(req,{...opts,lan:false}),{statusCode:403});
 assert.doesNotThrow(()=>validateLocalRequest({...req,socket:{remoteAddress:'::ffff:127.0.0.1'}},opts));
 assert.throws(()=>validateLocalRequest({...req,headers:{...req.headers,origin:'http://foreign.local:8770',authorization:'Bearer fixture-admin'}},opts),/跨域/);
});

test('P0-14 明文上报只允许指定网段，旧配置在发送前也做校验',async()=>{
 for(const host of ['127.1.2.3','10.1.2.3','172.16.0.1','172.31.255.255','192.168.5.10','100.64.0.0','100.127.255.255','localhost','hub.local']){
  assert.equal(isLocalOrLan(host),true,host);
  assert.equal(validatedReportingUrl('http://'+host).protocol,'http:');
 }
 for(const host of ['1.1.1.1','172.15.0.1','172.32.0.1','100.128.0.1','169.254.1.1','hub.local.example']){
  assert.equal(isLocalOrLan(host),false,host);
  assert.throws(()=>validatedReportingUrl('http://'+host),/必须使用 HTTPS/);
 }
 assert.equal(validatedReportingUrl('https://1.1.1.1/api/ingest').hostname,'1.1.1.1');
 const rows=new Map([['reporting-config',{id:'reporting-config',deviceId:'legacy',url:'http://1.1.1.1/api/ingest',token:'fixture-token',enabled:true}]]);
 let transmissions=0;
 const reporting=installReporting({all:()=>[],get:id=>rows.get(id),put:(_kind,value)=>rows.set(value.id,value),now:()=>new Date().toISOString(),fetcher:async()=>{transmissions++;}});
 assert.match((await reporting.flush({force:true})).error,/必须使用 HTTPS/);
 assert.equal(transmissions,0);
});

test('P0-17 两个 SQLite 连接共享 WAL，服务连接使用五秒 busy_timeout',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'lead-wal-'));
 const db=new DatabaseSync(path.join(dir,'leads.db'));
 const backup=new DatabaseSync(path.join(dir,'leads.db'));
 try{
  configureSqlite(db);configureSqlite(backup);
  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode,'wal');
  assert.equal(backup.prepare('PRAGMA busy_timeout').get().timeout,5000);
  db.exec('CREATE TABLE sample(id INTEGER); BEGIN IMMEDIATE; INSERT INTO sample VALUES(1)');
  assert.equal(backup.prepare('SELECT COUNT(*) c FROM sample').get().c,0);
  db.exec('COMMIT');
  assert.equal(backup.prepare('SELECT COUNT(*) c FROM sample').get().c,1);
 } finally {backup.close();db.close();rmSync(dir,{recursive:true,force:true});}
});

test('P0-20 / OD-18 Webhook 退避 30/60/180/600 秒，五次后停止且每条只弹窗一次；更换地址重置近期失败项',async()=>{
 let time=Date.parse('2026-11-26T08:00:00Z'),pushed=0,alerts=0;
 const rows=new Map([['notification-config',{enabled:true,webhookUrl:'https://webhook.example/send',desktopNotify:true}]]);
 const event={id:'event',action:'收到回复',note:'需要试听'};
 const options={all:kind=>kind==='event'?[event]:kind==='notification-retry'?[...rows.values()].filter(v=>v?.id?.startsWith('notification-retry:')):[] ,get:id=>rows.get(id),put:(_kind,value)=>rows.set(value.id,value),now:()=>new Date(time).toISOString(),
  desktopAlert:()=>alerts++,fetcher:async()=>{pushed++;return new Response(null,{status:503});}};
 let notifier=installNotifier(options);
 await notifier.tick();
 assert.equal(rows.get('notification-retry:event').attempts,1);
 time+=29000;await notifier.tick();assert.deepEqual([pushed,alerts],[1,1]);
 time+=1000;await notifier.tick();assert.deepEqual([pushed,alerts],[2,1]);
 time+=59000;await notifier.tick();assert.deepEqual([pushed,alerts],[2,1]);
 time+=1000;await notifier.tick();assert.deepEqual([pushed,alerts],[3,1]);
 time+=180000;await notifier.tick();assert.deepEqual([pushed,alerts],[4,1]);
 time+=600000;await notifier.tick();assert.deepEqual([pushed,alerts],[5,1]);
 assert.equal(rows.get('notification-retry:event').status,'失败');
 notifier=installNotifier(options);
 time+=3600000;await notifier.tick();assert.deepEqual([pushed,alerts],[5,1]);
 notifier.configure({enabled:true,webhookUrl:'https://webhook.example/fixed'});
 assert.equal(rows.get('notification-retry:event').status,'待重试');
 assert.equal(rows.get('notification-retry:event').attempts,0);
});

test('没有通知配置时不在工作台启动阶段弹出桌面提醒',async()=>{
 let alerts=0;
 const rows=new Map();
 const event={id:'startup-reply',action:'收到回复',note:'求试听'};
 const notifier=installNotifier({
  all:kind=>kind==='event'?[event]:[],
  get:id=>rows.get(id),
  put:(_kind,value)=>rows.set(value.id,value),
  now:()=> '2026-11-26T08:00:00.000Z',
  desktopAlert:()=>alerts++
 });
 const result=await notifier.tick();
 assert.equal(result.sent,0);
 assert.equal(alerts,0);
 assert.equal(rows.size,0);
});
