import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const script=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
function render(kind,state,scope=''){
 const source=script.slice(script.indexOf('function productTable('),script.indexOf("document.addEventListener('submit',e=>{if(e.target.id!=='product-filter')"));
 const context={URL,state,executionScope:'',dashboardExecutionId:'',campaignScope:scope,esc:x=>String(x??'').replaceAll('<','&lt;').replaceAll('"','&quot;'),time:x=>String(x),title:x=>'<h1>'+x+'</h1>',name:x=>x||'未分配',executionResult:x=>x.status,originalNoteUrl:x=>x.url||'',customerSignal:x=>x.signals[0],customerAnalysisLabel:x=>x?.value||'未分析'};
 vm.createContext(context);vm.runInContext(script.slice(script.indexOf('function safeHttpUrl('),script.indexOf('const labels='))+source,context);return vm.runInContext(kind==='home'?'productHome()':`productDataPage('${kind}')`,context);
}
test('采集表保留原文并转义，不生成外部恶意链接',()=>{
 const html=render('sources',{leads:[{id:'1',name:'用户',content:'<script>alert(1)</script>',url:'javascript:alert(1)',createdAt:'today'}]});
 assert.ok(html.includes('&lt;script>'));assert.ok(!html.includes('href="javascript:'));assert.ok(html.includes('原帖链接缺失'));
});
test('任务客户范围只显示本轮，并提供清除入口',()=>{
 const customer=(id,collectionId)=>({name:id,userId:id,signals:[{collectionId,content:id}],tasks:[]});
 const html=render('customers',{customers:[customer('included','run'),customer('excluded','other')]},'run');
 assert.ok(html.includes('included'));assert.ok(!html.includes('excluded'));assert.ok(html.includes('data-clear-customer-scope'));
});
test('发布记录展示核验详情与原帖入口',()=>{
 const html=render('deliveries',{leads:[{id:'l',url:'https://www.xiaohongshu.com/explore/abc',content:'求老师'}],executions:[{id:'e',leadId:'l',content:'回复',status:'结果未知',createdAt:'today'}]});
 assert.ok(html.includes('data-publication-detail="e"'));assert.ok(html.includes('target="_blank"'));assert.ok(html.includes('正在自动读取平台评论'));
});

test('P0-15 热帖仅生成 HTTP(S) 链接，二维码限定为栅格图片 Base64',()=>{
 const start=script.indexOf('const esc='),end=script.indexOf('const labels=');
 const context=vm.createContext({URL});
 vm.runInContext(script.slice(start,end),context);
 const run=(fn,value)=>{context.value=value;return vm.runInContext(fn+'(value)',context);};
 for(const url of ['javascript:void(0)','data:text/plain,fixture','//example.org/test','https://user:pass@example.org/test'])assert.equal(run('hotPostLink',url),'');
 assert.match(run('hotPostLink','https://example.org/?a=1&b=2'),/href="https:\/\/example\.org\/\?a=1&amp;b=2"/);
 for(const image of ['data:image/svg+xml;base64,YQ==','https://example.org/code.png','data:image/png;base64,YQ=="'])assert.equal(run('qrImageUrl',image),'');
 assert.equal(run('qrImageUrl','data:image/png;base64,YQ=='),'data:image/png;base64,YQ==');
 assert.equal(run('qrImageUrl','data:image/png;base64,YQ==\n'),'data:image/png;base64,YQ==');
 assert.equal(run('qrImageUrl','data:image/jpg;base64,YQ=='),'data:image/jpg;base64,YQ==');
 assert.equal(run('esc','"<marker>'), '&quot;&lt;marker&gt;');
});

test('P0-15 浏览器总控凭证只进入 Authorization 请求头',async()=>{
 let onSubmit;
 const element={hidden:true,elements:{token:{value:'fixture-admin'}},addEventListener:(_event,handler)=>{onSubmit=handler;}};
 const requests=[];
 const source=readFileSync(new URL('../public/hub-auth.js',import.meta.url),'utf8').replaceAll('export ','');
 const output={};
 const context=vm.createContext({document:{querySelector:()=>element},Headers,output,fetch:async(path,options)=>{
  requests.push({path,auth:options.headers.get('Authorization')});
  return {status:requests.length===1?403:200};
 }});
 vm.runInContext(source+'\noutput.fetch=hubFetch;output.bind=bindHubLogin;',context);
 await output.fetch('/api/logs?limit=10');
 assert.equal(element.hidden,false);
 let reload=0;
 output.bind(()=>reload++);
 onSubmit({preventDefault(){}});
 await output.fetch('/api/logs?limit=10');
 assert.equal(element.elements.token.value,'');
 assert.equal(reload,1);
 assert.deepEqual(requests,[{path:'/api/logs?limit=10',auth:null},{path:'/api/logs?limit=10',auth:'Bearer fixture-admin'}]);
});
// Execute the application module against a minimal DOM contract, without a browser or network.
test('所有新主页面在空数据下可渲染，保留主要表单入口',async()=>{
 const elements=new Map();const el=key=>{if(!elements.has(key))elements.set(key,{innerHTML:'',textContent:'',dataset:{},style:{},value:'',querySelectorAll:()=>[],setAttribute(){},addEventListener(){}});return elements.get(key);};
 const fixture={accounts:[],leads:[],customers:[],executions:[],campaigns:[],collections:[],followups:[],feedback:[],tasks:[],events:[],calls:[],schedules:[],analysisJobs:[],settings:{},tikhub:{},executor:{},workflow:{jobs:[]},analysisConfig:{},automation:{exceptions:[]},reporting:{},health:{queues:{analysis:{}},backups:[]}};
 const context={console,URL,Intl,Date,crypto,FormData,afterRender(){},setInterval(){},setTimeout(){},clearTimeout(){},sessionStorage:{getItem:()=> 'feedback',setItem(){}},fetch:async()=>({ok:true,json:async()=>fixture}),document:{addEventListener(){},querySelector:el,querySelectorAll:()=>[]}};
 vm.createContext(context);
 const source=script.replace(/^import .*;\r?\n/gm,'').replace("refresh().catch(e=>toast(e.message));",'');
 vm.runInContext(source,context);
 assert.equal(vm.runInContext('page',context),'feedback');
 context.fixture=fixture;vm.runInContext('state=fixture;',context);
 const expectations={overview:'最近任务',team:'hub-shared-form',hotposts:'hot-post-pin-form',sources:'脚本采集批次',customers:'客户工作台',deliveries:'发布记录',feedback:'互动收件箱',collect:'campaign-goal',accounts:'account-form',executor:'execution-prepare-form',health:'处理队列',ai:'接口与服务',automation:'当前执行规则',reports:'模型调用',tasks:'跟进记录',sync:'reporting-form',leads:'采集数据'};
 // campaignWorkspace is imported separately; retain its real renderer in this contract.
 context.campaignWorkspace=(await import('../public/campaign-view.js')).campaignWorkspace;
 for(const [page,expected] of Object.entries(expectations)){vm.runInContext(`page='${page}';render();`,context);const html=el('#content').innerHTML;assert.ok(html.includes(expected),page+' missing '+expected);assert.ok(!html.includes('NaN'),page+' has invalid number');}
 vm.runInContext(`page='overview';render();`,context);
 const masterHtml=el('#content').innerHTML;
 for(const item of ['mc-ready-bar','mc-kpi-4','发起 AI 找客任务','最近任务','客户新追问','设备与日志','热帖蹲守']){
  assert.ok(masterHtml.includes(item),'overview missing '+item);
 }
 // 员工分机模式：严格隐藏团队设备监控、全团队配置广播与接入密钥
 vm.runInContext(`state={...fixture,hub:{enabled:false,isMaster:false,role:'client'}};page='overview';render();`,context);
 const clientOverview=el('#content').innerHTML;
 assert.ok(clientOverview.includes('工作台'));
 assert.ok(!clientOverview.includes('设备与日志'));
 assert.ok(!el('#nav').innerHTML.includes('团队与日志'));
 vm.runInContext(`page='team';render();`,context);
 const clientTeam=el('#content').innerHTML;
 assert.ok(clientTeam.includes('当前为员工分机工作台'));
 assert.ok(!clientTeam.includes('hub-shared-form'));
 assert.ok(!clientTeam.includes('client-config-box'));
 vm.runInContext(`state=fixture;`,context);
 for(const tab of ['rules','publish','budget','monitor','schedule']){vm.runInContext(`page='automation';settingsTab='${tab}';render();`,context);assert.ok(!el('#content').innerHTML.includes('NaN'),tab);}
});

test('前端保留 JSON 错误详情，非 JSON 响应给出可读提示',async()=>{
 const context=vm.createContext({fetch:async()=>context.response});
 vm.runInContext(script.slice(script.indexOf('async function api('),script.indexOf('let toastTimer')),context);
 context.response=new Response('<html>Gateway unavailable</html>',{status:502});
 await assert.rejects(vm.runInContext("api('state')",context),/HTTP 502/);
 context.response=new Response('<html>Invalid response</html>');
 await assert.rejects(vm.runInContext("api('state')",context),/不是有效的 JSON/);
 context.response=Response.json({error:'保存失败'},{status:400});
 await assert.rejects(vm.runInContext("api('state')",context),/保存失败/);
});
test('立即上报失败后按钮恢复可用，不会把同步入口永久锁死',()=>{
 const start=script.indexOf("if(b.hasAttribute('data-report-now'))");
 const end=script.indexOf("if(b.dataset.customerNext)",start);
 assert.ok(start>=0&&end>start);
 const branch=script.slice(start,end);
 assert.match(branch,/catch\(err\)\{toast\('上报失败：'\+err\.message\);\}/);
 assert.match(branch,/finally\{b\.disabled=false;b\.textContent=orig;\}/);
});

test('写后刷新不复用旧轮询，迟到响应不能覆盖新状态',async()=>{
 const requests=[],rendered=[];
 const context=vm.createContext({api:()=>new Promise(resolve=>requests.push(resolve)),canRenderBackground:()=>true,render:()=>rendered.push(vm.runInContext('state.revision',context))});
 vm.runInContext('let state={};'+script.slice(script.indexOf('let refreshInFlight'),script.indexOf('function canRenderBackground()')),context);
 const poll=vm.runInContext('refresh({background:true})',context);
 assert.equal(vm.runInContext('refresh({background:true})',context),poll);
 const afterWrite=vm.runInContext('refresh()',context);
 assert.equal(requests.length,2);
 requests[1]({revision:2});await afterWrite;
 requests[0]({revision:1});await poll;
 assert.deepEqual(rendered,[2]);
});

test('任务创建网格闭合，记录区不会被嵌入预算侧栏',async()=>{
 const {campaignWorkspace}=await import('../public/campaign-view.js');
 const html=campaignWorkspace({state:{},esc:x=>String(x),time:String,title:()=>'',preview:''});
 const stack=[];const voids=new Set(['input','br','hr','img','meta','link']);
 for(const match of html.matchAll(/<(\/?)([a-z][\w-]*)\b[^>]*>/gi)){const [,close,tag]=match;if(voids.has(tag))continue;if(close)assert.equal(stack.pop(),tag,'invalid closing '+tag);else stack.push(tag);}
 assert.deepEqual(stack,[]);assert.ok(html.includes('</aside></div>'));
});
test('原文缺失的历史发布仍能查看核验详情',()=>{
 const html=render('deliveries',{leads:[],executions:[{id:'orphan',status:'结果未知'}]});assert.ok(html.includes('data-publication-detail="orphan"'));
});

test('非空任务按新结构分区，长目标留在详情，恢复与暂停入口保留',async()=>{
 const {campaignWorkspace}=await import('../public/campaign-view.js');
 const goal='寻找正在咨询日语课程的客户。'.repeat(30);
 const html=campaignWorkspace({state:{campaigns:[{id:'run',goal,keyword:'日语课程',status:'部分完成',collectionStatus:'部分完成',verified:2,targetCount:5,issues:['请求失败'],exclusionReasons:[{name:'客户',reason:'不符合需求',userId:'u'}]}]},esc:x=>String(x??''),time:String,title:()=>'',preview:''});
 assert.ok(html.includes('class="task-result"'));assert.ok(html.includes('value="40"'));assert.ok(html.includes('3 条待完成'));assert.ok(html.includes('data-campaign-resume="run"'));assert.ok(html.includes('data-campaign-toggle="run"'));assert.ok(html.includes(goal));
 const stack=[];for(const [,closing,tag] of html.matchAll(/<(\/?)([a-z][\w-]*)\b[^>]*>/gi)){if(['input','br','hr','img','meta','link'].includes(tag))continue;if(closing)assert.equal(stack.pop(),tag);else stack.push(tag);}assert.deepEqual(stack,[]);
});
test('不同数据采用独立列表布局，长原文可从详情继续读取',()=>{
 const content='很长的原文'.repeat(100),lead={id:'l',name:'测试用户',content,sourceType:'comment',createdAt:'today'};
 const source=render('sources',{leads:[lead]});assert.ok(source.includes('source-table'));assert.ok(source.includes('text-preview'));assert.ok(source.includes('data-detail="l"'));assert.ok(source.includes(content));
 const delivery=render('deliveries',{leads:[lead],executions:[{id:'x',leadId:'l',content:'我方回复',status:'已核验成功'}]});assert.ok(delivery.includes('delivery-copy'));assert.ok(delivery.includes('客户原话'));assert.ok(delivery.includes('我方回复'));assert.ok(delivery.includes('data-publication-detail="x"'));
});

test('客户档案缺少历史数组时仍可打开抽屉并进入编辑',()=>{
 const detail={innerHTML:'',dataset:{},open:false,classList:{contains(){return false;}},querySelector(){return null;},showModal(){this.open=true;},addEventListener(){}};
 const els=new Map([['#detail',detail],['#toast',{style:{},classList:{remove(){},add(){}},offsetWidth:0}]]);
 const source=script.replace(/^import .*;\r?\n/gm,'').replace("refresh().catch(e=>toast(e.message));",'');
 const context={console,URL,Intl,Date,crypto,FormData,HTMLDialogElement:undefined,afterRender(){},transition(fn){fn();},toggleLiteMode(){return false;},setInterval(){},setTimeout(){},clearTimeout(){},sessionStorage:{getItem:()=>null,setItem(){}},demandType:()=> '咨询',document:{hidden:false,addEventListener(){},querySelector:selector=>els.get(selector)||null,querySelectorAll:()=>[]}};
 vm.createContext(context);vm.runInContext(source,context);
 vm.runInContext("state={customers:[{userId:'u',name:'缺字段客户',stage:'待判断',signals:[{id:'l',content:'求推荐'}]}],executions:[],followups:[],analysisJobs:[],analysisHistory:[],workflow:{jobs:[]},leads:[],accounts:[]};customerDetail('u');",context);
 assert.ok(detail.open);
 assert.ok(detail.innerHTML.includes('缺字段客户'));
 assert.ok(detail.innerHTML.includes('暂无互动记录'));
 assert.ok(detail.innerHTML.includes('原始留言（1 条）'));
});
