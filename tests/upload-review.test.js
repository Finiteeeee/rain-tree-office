const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function reviewPage(api = {}) {
  api={checkReport:async()=>({summary:{pendingRows:0},saveState:{}}),...api};
  const filename = path.resolve(__dirname, '../miniprogram/tools/roster/pages/upload/index.js');
  const requireFile = createRequire(filename), scrolls = [], toasts = [];
  let definition;
  const wx = {pageScrollTo: value=>scrolls.push(value), showToast:value=>toasts.push(value)};
  vm.runInNewContext(fs.readFileSync(filename,'utf8'), {
    Page: value=>{definition=value;}, wx,
    require: target=>target==='../../../../platform/api'?{getApi:()=>api}:requireFile(target)
  });
  const page = {...definition,data:structuredClone(definition.data),setData(values){Object.assign(this.data,values);}};
  Object.assign(page.data,{teamId:'team',task:{id:'task'},report:{reportId:'report'},resultGroups:[{id:'g1'},{id:'g2'},{id:'g3'}],archiveResult:{issues:[{groupId:'g1'},{groupId:'g2'},{groupId:'g3'}]}});
  return {page,scrolls,toasts};
}

test('连续人工接受三个异常保持审核位置，同时标记已入库和给出可见反馈',async()=>{
  const calls=[];
  const {page,scrolls,toasts}=reviewPage({archiveCheck:async(...args)=>{calls.push(args);return {status:'saved',message:'已手动入库；原异常保留'};}});
  for (const id of ['g1','g2','g3']) await page.manualSave({currentTarget:{dataset:{id}}});
  assert.equal(calls.length,3);
  assert.ok(page.data.resultGroups.every(g=>g.saved));
  assert.ok(page.data.archiveResult.issues.every(g=>g.saved));
  assert.equal(scrolls.length,0,'人工接受成功不应回顶');
  assert.equal(toasts.length,3,'留在原位置时仍有即时反馈');
  assert.ok(toasts.every(t=>t.title.includes('已保存')));
  assert.equal(page.data.busy,false);
});

test('人工入库失败不标记成功，保留原行并定位可见错误；可以重试',async()=>{
  let fails=true;
  const {page,scrolls,toasts}=reviewPage({archiveCheck:async()=>{if(fails)throw new Error('网络中断，请重试');return {status:'saved',message:'已手动入库'};}});
  await page.manualSave({currentTarget:{dataset:{id:'g2'}}});
  assert.equal(page.data.resultGroups[1].saved,undefined);
  assert.match(page.data.error,/网络中断/);
  assert.equal(scrolls[0].scrollTop,0);
  assert.equal(toasts.length,0);
  fails=false;
  await page.manualSave({currentTarget:{dataset:{id:'g2'}}});
  assert.equal(page.data.resultGroups[1].saved,true);
  assert.equal(scrolls.length,1);
});

test('正常批量保存的反馈定位不变，字段已调整时不能人工保存旧报告',async()=>{
  let calls=0;
  const {page,scrolls,toasts}=reviewPage({archiveCheck:async()=>{calls++;return {status:'already',message:'已保存过'};}});
  await page.run(async()=>page.setData({message:'正常批量保存完成'}));
  assert.equal(scrolls[0].scrollTop,0);
  page.data.settingsDirty=true;
  await page.manualSave({currentTarget:{dataset:{id:'g1'}}});
  assert.equal(calls,0);
  assert.match(page.data.message,/重新查重/);
  assert.ok(toasts.some(t=>t.title.includes('重新查重')));
});

test('人工入库实际成功但统计刷新失败时保留已保存状态并明确提示，不重复提交',async()=>{
 let calls=0;
 const {page,scrolls,toasts}=reviewPage({archiveCheck:async()=>{calls++;return {status:'saved',message:'已手动入库'};},checkReport:async()=>{throw new Error('统计网络中断');}});
 await page.manualSave({currentTarget:{dataset:{id:'g1'}}});
 assert.equal(calls,1);assert.equal(page.data.resultGroups[0].saved,true);
 assert.match(page.data.message,/已保存，统计刷新失败/);assert.equal(scrolls.length,0);
 assert.equal(toasts.at(-1).title,'已保存，统计待刷新');
});

test('异常字段编辑器恢复草稿，暂存不标记入库，明确采用新值后才保存并原位更新',async()=>{
 let published=false;const requests=[];
 const {page,toasts}=reviewPage({archiveCheck:async(team,task,report,options)=>{
  requests.push(options);
  if(options.reviewAction==='inspect')return {status:'review',groupId:'g1',customerVersion:1,reviewVersion:0,draft:null,fields:[{key:'phone',requiresDecision:true,label:'联系电话',oldValue:'old',sources:[{sourceIndex:0,value:'new',source:'synthetic.csv 第2行'}]},{key:'name',requiresDecision:false,label:'姓名',oldValue:'合成客人',sources:[{sourceIndex:0,value:'合成客人'}]}]};
  if(options.reviewAction==='draft')return {status:'deferred',version:1,message:'已暂存审核决定'};
  published=true;assert.equal(options.reviewVersion,1);assert.equal(options.decisions.phone.mode,'new');return {status:'saved',message:'已按选择保存'};
 }});
 await page.openReview({currentTarget:{dataset:{id:'g1'}}});assert.equal(published,false);assert.equal(page.data.review.fields.length,1);assert.equal(page.data.review.fields[0].choice.mode,'old');
 await page.saveReview({currentTarget:{dataset:{draft:'true'}}});assert.equal(published,false);assert.equal(page.data.resultGroups[0].saved,undefined);assert.equal(page.data.review.reviewVersion,1);assert.equal(toasts.at(-1).title,'审核已暂存');
 page.changeReview({currentTarget:{dataset:{key:'phone',part:'mode'}},detail:{value:'1'}});
 await page.saveReview({currentTarget:{dataset:{}}});assert.equal(published,true);assert.equal(page.data.resultGroups[0].saved,true);assert.equal(page.data.review,null);assert.equal(requests.length,3);
});

test('缺少可靠身份只展示候选，未选身份处理不能提交，明确关联才发送已有客户ID',async()=>{
 let writes=0;
 const {page}=reviewPage({archiveCheck:async(team,task,report,options)=>{
  if(options.reviewAction==='inspect')return {status:'review',groupId:'g1',identityUncertain:true,fields:[],customerVersion:options.identityTarget?2:0,reviewVersion:0,candidates:[{id:'candidate',name:'同名客人',phone:'000',birthDate:'1980-01-01'}]};
  writes++;assert.equal(options.identityTarget,'candidate');assert.equal(options.customerVersion,2);return {status:'saved',message:'已人工关联'};
 }});
 page.data.resultGroups[0].identityUncertain=true;
 await page.manualSave({currentTarget:{dataset:{id:'g1'}}});assert.equal(writes,0);assert.equal(page.data.review.identityIndex,0);
 await page.saveReview({currentTarget:{dataset:{}}});assert.equal(writes,0);assert.match(page.data.error,/请明确选择/);
 await page.changeIdentity({detail:{value:'2'}});assert.equal(writes,0);assert.equal(page.data.review.identityTarget,'candidate');
 await page.saveReview({currentTarget:{dataset:{}}});assert.equal(writes,1);assert.equal(page.data.resultGroups[0].saved,true);
});
