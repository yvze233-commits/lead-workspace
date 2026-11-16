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
 assert.ok(html.includes('data-publication-detail="e"'));assert.ok(html.includes('target="_blank"'));assert.ok(html.includes('尚未确认'));
});
