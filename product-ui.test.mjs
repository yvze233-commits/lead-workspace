import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const script=readFileSync(new URL('./public/app.js',import.meta.url),'utf8');
function render(kind,state,scope=''){
 const source=script.slice(script.indexOf('function productTable('),script.indexOf("document.addEventListener('submit',e=>{if(e.target.id!=='product-filter')"));
 const context={state,executionScope:'',dashboardExecutionId:'',campaignScope:scope,esc:x=>String(x??'').replaceAll('<','&lt;').replaceAll('"','&quot;'),time:x=>String(x),title:x=>'<h1>'+x+'</h1>',name:x=>x||'未分配',executionResult:x=>x.status,originalNoteUrl:x=>x.url||'',customerSignal:x=>x.signals[0],customerAnalysisLabel:x=>x?.value||'未分析'};
 vm.createContext(context);vm.runInContext(source,context);return vm.runInContext(kind==='home'?'productHome()':`productDataPage('${kind}')`,context);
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
// Execute the application module against a minimal DOM contract, without a browser or network.
test('所有新主页面在空数据下可渲染，保留主要表单入口',async()=>{
 const elements=new Map();const el=key=>{if(!elements.has(key))elements.set(key,{innerHTML:'',textContent:'',dataset:{},style:{},value:'',querySelectorAll:()=>[],setAttribute(){}});return elements.get(key);};
 const fixture={accounts:[],leads:[],customers:[],executions:[],campaigns:[],collections:[],followups:[],feedback:[],tasks:[],events:[],calls:[],schedules:[],analysisJobs:[],settings:{},tikhub:{},executor:{},workflow:{jobs:[]},analysisConfig:{},automation:{exceptions:[]},reporting:{},health:{queues:{analysis:{}},backups:[]}};
 const context={console,URL,Intl,Date,crypto,FormData,setInterval(){},setTimeout(){},clearTimeout(){},sessionStorage:{setItem(){}},fetch:async()=>({ok:true,json:async()=>fixture}),document:{addEventListener(){},querySelector:el,querySelectorAll:()=>[]}};
 vm.createContext(context);
 const source=script.replace(/^import .*;\r?\n/gm,'').replace("refresh().catch(e=>toast(e.message));",'');
 vm.runInContext(source,context);
 context.fixture=fixture;vm.runInContext('state=fixture;',context);
 const expectations={overview:'最近任务',team:'hub-shared-form',hotposts:'hot-post-pin-form',sources:'脚本采集批次',customers:'客户工作台',deliveries:'发布记录',feedback:'互动收件箱',collect:'campaign-goal',accounts:'account-form',executor:'execution-prepare-form',health:'处理队列',ai:'接口与服务',automation:'当前执行规则',reports:'模型调用',tasks:'跟进记录',sync:'reporting-form',leads:'采集数据'};
 // campaignWorkspace is imported separately; retain its real renderer in this contract.
 context.campaignWorkspace=(await import('./public/campaign-view.js')).campaignWorkspace;
 for(const [page,expected] of Object.entries(expectations)){vm.runInContext(`page='${page}';render();`,context);const html=el('#content').innerHTML;assert.ok(html.includes(expected),page+' missing '+expected);assert.ok(!html.includes('NaN'),page+' has invalid number');}
 vm.runInContext(`page='overview';render();`,context);
 const masterHtml=el('#content').innerHTML;
 for(const item of ['双平台账号与直扫舱','Clash / DNS 网络自愈舱','运行模式与 AI 引擎舱','追问群提醒与防撞白名单','高转化热帖持续蹲守池','团队在线设备与实时日志监控']){
  assert.ok(masterHtml.includes(item),'overview missing '+item);
 }
 // 员工分机模式：严格隐藏团队设备监控、全团队配置广播与接入密钥
 vm.runInContext(`state={...fixture,hub:{enabled:false,isMaster:false,role:'client'}};page='overview';render();`,context);
 const clientOverview=el('#content').innerHTML;
 assert.ok(clientOverview.includes('运营工作台'));
 assert.ok(!clientOverview.includes('团队在线设备与实时日志监控'));
 assert.ok(!el('#nav').innerHTML.includes('团队与日志'));
 vm.runInContext(`page='team';render();`,context);
 const clientTeam=el('#content').innerHTML;
 assert.ok(clientTeam.includes('当前为员工分机工作台'));
 assert.ok(!clientTeam.includes('hub-shared-form'));
 assert.ok(!clientTeam.includes('client-config-box'));
 vm.runInContext(`state=fixture;`,context);
 for(const tab of ['rules','publish','budget','monitor','schedule']){vm.runInContext(`page='automation';settingsTab='${tab}';render();`,context);assert.ok(!el('#content').innerHTML.includes('NaN'),tab);}
});

test('任务创建网格闭合，记录区不会被嵌入预算侧栏',async()=>{
 const {campaignWorkspace}=await import('./public/campaign-view.js');
 const html=campaignWorkspace({state:{},esc:x=>String(x),time:String,title:()=>'',preview:''});
 const stack=[];const voids=new Set(['input','br','hr','img','meta','link']);
 for(const match of html.matchAll(/<(\/?)([a-z][\w-]*)\b[^>]*>/gi)){const [,close,tag]=match;if(voids.has(tag))continue;if(close)assert.equal(stack.pop(),tag,'invalid closing '+tag);else stack.push(tag);}
 assert.deepEqual(stack,[]);assert.ok(html.includes('</aside></div>'));
});
test('原文缺失的历史发布仍能查看核验详情',()=>{
 const html=render('deliveries',{leads:[],executions:[{id:'orphan',status:'结果未知'}]});assert.ok(html.includes('data-publication-detail="orphan"'));
});

test('非空任务按新结构分区，长目标留在详情，恢复与暂停入口保留',async()=>{
 const {campaignWorkspace}=await import('./public/campaign-view.js');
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
