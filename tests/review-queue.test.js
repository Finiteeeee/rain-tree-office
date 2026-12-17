const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {createRemediationEnvironment}=require('../docs/acceptance-report/development-fixes/scripts/environment.cjs');
async function upload(env,name,bytes){
 const token=env.sessions.creator.token,team=env.teamId;
 let task=await env.api.createUpload(token,team,{creationKey:randomUUID(),files:[{name,size:bytes.length,digest:createHash('sha1').update(bytes).digest('hex')}]});
 const file=task.files[0];
 await env.api.uploadChunk(token,team,task.id,file.id,{index:0,base64:bytes.toString('base64')});
 return env.api.parseUpload(token,team,task.id,file.id);
}
test('原25组日期异常查重前即隔离，队列全量可达；处理中分页不漏项，保存及重开统计一致',async t=>{
 const env=await createRemediationEnvironment('remediation-stage-1');t.after(()=>env.close());
 const token=env.sessions.creator.token,team=env.teamId;
 const file=fs.readFileSync(path.resolve(__dirname,'../docs/acceptance-handoff/fixtures/15-over20-issues.csv'));
 const task=await upload(env,'15-over20-issues.csv',file);
 const r=await env.api.analyzeUpload(token,team,task.id);
 assert.equal(r.summary.pendingRows,25);assert.equal(r.summary.archivableRows,0);
 const saved=await env.api.archiveCheck(token,team,task.id,{reportId:r.reportId});
 assert.equal(saved.pendingRows,25);assert.equal(saved.created,0);assert.equal(saved.issueCount,25);assert.equal(saved.issuesNext,20);
 const first=await env.api.getCheckReport(token,team,task.id,{kind:'pending',reportId:r.reportId});
 assert.equal(first.groups.length,20);assert.equal(first.nextOffset,20);
 await env.api.archiveCheck(token,team,task.id,{reportId:r.reportId,manual:true,groupId:first.groups[0].id});
 const second=await env.api.getCheckReport(token,team,task.id,{kind:'pending',offset:first.nextOffset,reportId:r.reportId});
 assert.equal(second.groups.length,5);assert.equal(second.nextOffset,null);
 assert.equal(new Set([...first.groups,...second.groups].map(g=>g.id)).size,25);
 for(const group of [...first.groups.slice(1),...second.groups])await env.api.archiveCheck(token,team,task.id,{reportId:r.reportId,manual:true,groupId:group.id});
 const reopened=await env.api.getCheckReport(token,team,task.id,{kind:'pending',reportId:r.reportId});
 assert.equal(reopened.summary.pendingRows,0);assert.equal(reopened.summary.savedRows,25);assert.equal(reopened.summary.originalReviewRows,25);assert.ok(reopened.groups.every(g=>g.saved));
 assert.equal(Number((await env.db.query('SELECT count(*) FROM rain_tree.customers WHERE team_id=$1',[team])).rows[0].count),26);
 const retry=await env.api.archiveCheck(token,team,task.id,{reportId:r.reportId,manual:true,groupId:second.groups[4].id});assert.equal(retry.status,'already');
 await assert.rejects(env.api.getCheckReport(env.sessions.outsider.token,team,task.id,{kind:'pending'}),{code:'TEAM_ACCESS_DENIED'});
});
test('原30组资料冲突完整审核；保存无冲突客户不掩盖剩余；旧报告并发访问被拒绝',async t=>{
 const env=await createRemediationEnvironment('remediation-stage-1');t.after(()=>env.close());
 const token=env.sessions.creator.token,team=env.teamId;
 const bytes=fs.readFileSync(path.resolve(__dirname,'../测试名单/验收测试数据_补充生成/独立验收-30组资料冲突.csv'));
 const task=await upload(env,'30组资料冲突.csv',bytes),r=await env.api.analyzeUpload(token,team,task.id);
 assert.equal(r.summary.pendingRows,60);assert.equal(r.summary.archivableRows,0);
 const groups=[];for(let offset=0;offset!==null;){const p=await env.api.getCheckReport(token,team,task.id,{kind:'pending',offset,reportId:r.reportId});groups.push(...p.groups);offset=p.nextOffset;}
 assert.equal(groups.length,30);assert.ok(groups.every(g=>g.warnings.some(w=>w.includes('联系电话不一致'))));
 for(const group of groups)await env.api.archiveCheck(token,team,task.id,{reportId:r.reportId,manual:true,groupId:group.id});
 const complete=await env.api.getCheckReport(token,team,task.id,{kind:'pending'});assert.equal(complete.summary.pendingRows,0);assert.equal(complete.summary.savedRows,60);
 const next=await env.api.analyzeUpload(token,team,task.id);assert.notEqual(next.reportId,r.reportId);
 await assert.rejects(env.api.getCheckReport(token,team,task.id,{reportId:r.reportId}),{code:'VERSION_CONFLICT'});
});
test('原UTF8、GB18030、Big5样本真实解析并查重为1行；无法确定的旧编码明确拒绝',async t=>{
 const {parseWorkbook}=require('../server/roster/parser');
 const env=await createRemediationEnvironment('remediation-stage-1');t.after(()=>env.close());
 for(const encoding of ['utf-8-sig','gb18030','big5']){
  const name=`独立验收-编码-${encoding}.csv`,bytes=fs.readFileSync(path.resolve(__dirname,'../测试名单/验收测试数据_补充生成',name));
  const parsed=parseWorkbook(bytes,name);
  assert.equal(parsed.sheets[0].rows[0].cells[0].value,encoding==='big5'?'驗收編碼客人':'验收编码客人');
  assert.equal(parsed.sheets[0].mapping.documentNumber,1,encoding);
  assert.equal(parsed.sheets[0].mapping.phone,3,encoding);
  const task=await upload(env,name,bytes),report=await env.api.analyzeUpload(env.sessions.creator.token,env.teamId,task.id);
  assert.equal(report.summary.totalRows,1,encoding);
  assert.equal(report.summary.checkedRows,1,encoding);
  assert.equal(report.summary.pendingRows,0,encoding);
 }
 assert.throws(()=>parseWorkbook(Buffer.from([0xff,0xfe,0xff]),'ambiguous.csv'),e=>e.code==='CSV_ENCODING_REVIEW');
});

test('部分自动保存后的待核实数量与筛选一致；多本证件命中同客户只计算一位历史客人',async t=>{
 const env=await createRemediationEnvironment('remediation-stage-1');t.after(()=>env.close());
 const token=env.sessions.creator.token,team=env.teamId;
 const task=await upload(env,'07-conflicts.xlsx',fs.readFileSync(path.resolve(__dirname,'../docs/acceptance-handoff/fixtures/07-conflicts.xlsx')));
 const before=await env.api.analyzeUpload(token,team,task.id);
 const outcome=await env.api.archiveCheck(token,team,task.id,{reportId:before.reportId});
 assert.equal(outcome.created,1);assert.equal(before.summary.pendingRows,outcome.pendingRows);
 const after=await env.api.getCheckReport(token,team,task.id,{kind:'pending'});
 assert.equal(after.summary.pendingRows,outcome.pendingRows);
 assert.ok(after.groups.some(g=>g.warnings.some(w=>w.includes('联系电话不一致'))));
 const old=await upload(env,'10-old-documents.xlsx',fs.readFileSync(path.resolve(__dirname,'../docs/acceptance-handoff/fixtures/10-old-documents.xlsx')));
 const history=await env.api.analyzeUpload(token,team,old.id);
 assert.equal(history.summary.historicalCustomerGroups,1);
 assert.equal(history.summary.historicalDocumentGroups,2);
});
