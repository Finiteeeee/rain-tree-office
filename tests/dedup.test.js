const test=require('node:test'),assert=require('node:assert/strict');
const {randomUUID,randomBytes,createHash}=require('node:crypto');const {PGlite}=require('@electric-sql/pglite');
const {initialCloudMigration}=require('../scripts/migrate-cloud'),{dispatchSql}=require('../server/platform/cloud-sql');
const {createCloudFoundation}=require('../server/services/cloud-foundation'),{createEncryption}=require('../server/platform/encryption');
const {createServer}=require('../server');
test('直接查重：无团期/无需客户入库，多文件同名文件及工作表来源，历史共享与权限',async t=>{
 const db=new PGlite();t.after(()=>db.close());await db.exec(initialCloudMigration());const encryption=createEncryption(randomBytes(32).toString('hex'),randomBytes(32).toString('hex')),objects=new Map();
 let failAuditOperation=null;
 const api=createCloudFoundation({sql:{call:async(op,p)=>{if(op===failAuditOperation)p=op==='dedupArchive'?{...p,entries:p.entries.map(e=>({...e,auditEnc:null}))}:{...p,auditEnc:null};return (await db.query(dispatchSql(op,{requestId:randomUUID(),...p}))).rows[0].result;}},encryption,storage:{put:async(k,v)=>objects.set(k,Buffer.from(v)),get:async k=>objects.get(k)},exchangeWechat:async code=>({appId:'wx0000000000000000',openid:code})});
 const alice=await api.login('alice'),bob=await api.login('bob'),outsider=await api.login('outsider');const team=await api.createTeam(alice.token,{name:'轻量查重团队',creationKey:'dedup-team-test-01'});
 const invitation=await api.createInvite(alice.token,team.id,{hours:1,maxUses:1});await api.joinTeam(bob.token,{inviteToken:invitation.inviteToken,displayName:'合成同事'});
 async function uploaded(token,contents){const files=contents.map(csv=>{const bytes=Buffer.from(csv);return {name:'同名.csv',size:bytes.length,bytes,digest:createHash('sha1').update(bytes).digest('hex')};});let task=await api.createUpload(token,team.id,{creationKey:'dedup-'+randomUUID(),files:files.map(({bytes,...f})=>f)});for(const f of task.files){const data=files[f.sourceIndex].bytes;for(let i=0;i<f.chunkCount;i++)await api.uploadChunk(token,team.id,task.id,f.id,{index:i,base64:data.subarray(i*524288,(i+1)*524288).toString('base64')});task=await api.parseUpload(token,team.id,task.id,f.id);}return task;}
 const prior=await uploaded(alice.token,['姓名,身份證字號\n合成历史,A123456789\n']);const first=await api.analyzeUpload(alice.token,team.id,prior.id);assert.equal(first.summary.duplicateGroups,0);assert.equal(first.summary.historicalRows,0);
 await api.createCustomer(alice.token,team.id,{name:'合成档案',documents:[{typeCode:'national_id:TW',number:'A223456781',isPrimary:true}]});
 const task=await uploaded(bob.token,['姓名,身份證字號\n合成历史,a1234-56789\n合成甲,A223456781\n合成错号,A123456788\n同名待核,A123456789\n','姓名,身份證字號\n合成历史,A123456789\n合成错号,A123456788\n同名待核,Z100000002\n缺证件,\n']);
 const report=await api.analyzeUpload(bob.token,team.id,task.id);assert.equal(report.summary.totalRows,8);assert.equal(report.summary.duplicateGroups,2);assert.equal(report.summary.duplicateRows,5);assert.equal(report.summary.historicalRows,4);assert.ok(report.summary.pendingRows>=3);assert.equal(report.summary.nameCandidates,1);
 const valid=report.groups.find(g=>g.number==='A123456789');assert.equal(valid.sourceCount,3);assert.equal(new Set(valid.sources.map(s=>s.fileName)).size,2);assert.ok(valid.sources.every(s=>s.rowNumber>=2));assert.equal(valid.historical[0].fileName,'同名.csv');assert.ok(valid.warnings.some(w=>w.includes('不同姓名')));
 const invalid=report.groups.find(g=>g.number==='A123456788');assert.equal(invalid.verified,false);assert.ok(invalid.warnings.some(w=>w.includes('检查码')));
 const history=await api.getCheckReport(alice.token,team.id,task.id,{kind:'history'});assert.ok(history.groups.some(g=>g.historical.some(h=>h.kind==='customer')));
 const detail=await api.getCheckReport(bob.token,team.id,task.id,{groupId:valid.id});assert.equal(detail.group.sources.length,3);
 const pending=await api.getCheckReport(bob.token,team.id,task.id,{kind:'pending'});assert.ok(pending.groups.some(g=>g.nameCandidate));
 await assert.rejects(api.getCheckReport(outsider.token,team.id,task.id),{code:'TEAM_ACCESS_DENIED'});
 assert.equal((await db.query('SELECT count(*) FROM rain_tree.trips')).rows[0].count,0);assert.equal((await db.query('SELECT count(*) FROM rain_tree.customers')).rows[0].count,1);
 // A rerun must not match the same task's earlier report as historical evidence.
 const rerun=await api.analyzeUpload(bob.token,team.id,task.id);assert.equal(rerun.summary.historicalRows,4);assert.ok(rerun.groups.every(g=>g.historical.every(h=>h.taskId!==task.id)));
 const stored=await db.query('SELECT number_hash,name_enc FROM rain_tree.dedup_history');assert.ok(stored.rows.every(r=>!r.name_enc.includes('合成')&&/^[a-f0-9]{64}$/.test(r.number_hash)));
 const server=createServer({foundation:api});await new Promise(r=>server.listen(0,'127.0.0.1',r));try{const base=`http://127.0.0.1:${server.address().port}/v1/teams/${team.id}/uploads/${task.id}`;const denied=await fetch(base+'/report');assert.equal(denied.status,401);const result=await fetch(base+'/check',{method:'POST',headers:{authorization:`Bearer ${bob.token}`,'content-type':'application/json'},body:'{}'});assert.equal(result.status,200);assert.equal((await result.json()).summary.duplicateGroups,2);}finally{await new Promise(r=>server.close(r));}
 // User's exact scenario: first two files repeat one person, save once;
 // next two files contain that person only once, but the customer database matches.
 const round1=await uploaded(alice.token,['姓名,身份证字号\n张三（合成）,A123456789\n','姓名,身份证字号\n张三（合成）,A123456789\n']);
 const check1=await api.analyzeUpload(alice.token,team.id,round1.id);assert.equal(check1.summary.duplicateGroups,1);
 const save1=await api.archiveCheck(alice.token,team.id,round1.id,{reportId:check1.reportId});assert.equal(save1.created,1);
 const savedReport=await api.getCheckReport(alice.token,team.id,round1.id);assert.equal(Number(savedReport.saveState.customers),1);
 const again=await api.archiveCheck(alice.token,team.id,round1.id,{reportId:check1.reportId});assert.equal(again.created,0);assert.equal(again.already,1);
 const round2=await uploaded(bob.token,['姓名,身份证字号,联系电话\n张三（合成）,A123456789,123\n','姓名,身份证字号\n合成新人,I100000003\n']);
 const check2=await api.analyzeUpload(bob.token,team.id,round2.id);assert.equal(check2.summary.duplicateGroups,0);assert.equal(check2.summary.historicalGroups,1);
 const past=await api.getCheckReport(bob.token,team.id,round2.id,{kind:'history'});assert.ok(past.groups[0].historical.some(h=>h.kind==='customer'&&h.name==='张三（合成）'));
 const save2=await api.archiveCheck(bob.token,team.id,round2.id,{reportId:check2.reportId});assert.equal(save2.matched,1);assert.equal(save2.created,1);
 const customerId=(await db.query('SELECT customer_id FROM rain_tree.documents WHERE team_id=$1 AND number_hmac=$2',[team.id,encryption.documentHash(team.id,'national_id:TW','A123456789')])).rows[0].customer_id;
 assert.equal((await api.getCustomer(alice.token,team.id,customerId)).phone,'123');
 const conflicting=await uploaded(bob.token,['姓名,身份证字号,联系电话\n张三（合成）,A123456789,456\n合成其他,O100000004,\n']);const conflictReport=await api.analyzeUpload(bob.token,team.id,conflicting.id);const partial=await api.archiveCheck(bob.token,team.id,conflicting.id,{reportId:conflictReport.reportId});assert.equal(partial.created,1);assert.equal(partial.pendingRows,1);assert.equal(partial.issues.length,1);assert.equal((await api.getCustomer(alice.token,team.id,customerId)).phone,'123');
 assert.match(partial.issues[0].reason,/联系电话.*已有“123”.*本次“456”/);assert.match(partial.issues[0].source,/同名.csv.*第2行/);
 const dated=await uploaded(alice.token,['姓名,身份证字号,出生日期\n合成日期修复,Z100000002,1980.06.18\n']);const datedReport=await api.analyzeUpload(alice.token,team.id,dated.id);const datedSaved=await api.archiveCheck(alice.token,team.id,dated.id,{reportId:datedReport.reportId});assert.equal(datedSaved.created,1);assert.equal(datedSaved.pendingRows,0);
 assert.equal((await db.query('SELECT count(*) FROM rain_tree.trips')).rows[0].count,0);
 const originalAgain=await api.analyzeUpload(alice.token,team.id,round1.id);const originalHistory=await api.getCheckReport(alice.token,team.id,round1.id,{kind:'history'});assert.ok(originalHistory.groups.every(g=>g.historical.every(h=>h.kind!=='customer')));const saveRerun=await api.archiveCheck(alice.token,team.id,round1.id,{reportId:originalAgain.reportId});assert.equal(saveRerun.created,0);assert.equal(saveRerun.matched,1);
 await t.test('5000条边界、分页与同证件多行明细，不要求团期',async()=>{
  const csv='姓名,证件号码,证件类型\n'+Array.from({length:5000},(_,i)=>`合成压测${i},LOAD${i},national_id:GB`).join('\n');const large=await uploaded(alice.token,[csv]);const checked=await api.analyzeUpload(alice.token,team.id,large.id);assert.equal(checked.summary.totalRows,5000);assert.equal(checked.summary.duplicateGroups,0);const listed=await api.getCheckReport(alice.token,team.id,large.id,{kind:'new'});assert.equal(listed.groups.length,20);assert.equal(listed.nextOffset,20);
  const many=await uploaded(alice.token,['姓名,证件号码,证件类型\n'+Array.from({length:80},()=>`合成多位置,REPEAT,national_id:GB`).join('\n')]);const repeated=await api.analyzeUpload(alice.token,team.id,many.id);const positions=await api.getCheckReport(alice.token,team.id,many.id,{groupId:repeated.groups[0].id});assert.equal(positions.group.sources.length,25);assert.equal(positions.group.moreSources,25);const last=await api.getCheckReport(alice.token,team.id,many.id,{groupId:repeated.groups[0].id,offset:75});assert.equal(last.group.sources.length,5);assert.equal(last.group.moreSources,null);
  const tooMany=await uploaded(alice.token,[csv+'\n合成超限,OVER,national_id:GB']);await assert.rejects(api.analyzeUpload(alice.token,team.id,tooMany.id),{code:'TOO_MANY_RECORDS'});
 });
 await t.test('报告发布和客户保存必须与审计同事务；失败不发布半报告或半客户',async()=>{
  const isolated=await uploaded(alice.token,['姓名,证件号码,证件类型\n合成事务保护,AUDIT,national_id:GB\n']);
  failAuditOperation='dedupFinish';await assert.rejects(api.analyzeUpload(alice.token,team.id,isolated.id));failAuditOperation=null;
  await assert.rejects(api.getCheckReport(alice.token,team.id,isolated.id),{code:'REPORT_NOT_FOUND'});
  const ready=await api.analyzeUpload(alice.token,team.id,isolated.id);const before=(await db.query('SELECT count(*) FROM rain_tree.customers')).rows[0].count;
  failAuditOperation='dedupArchive';await assert.rejects(api.archiveCheck(alice.token,team.id,isolated.id,{reportId:ready.reportId}));failAuditOperation=null;
  assert.equal((await db.query('SELECT count(*) FROM rain_tree.customers')).rows[0].count,before);assert.equal((await api.getCheckReport(alice.token,team.id,isolated.id)).saveState.customers,0);
  assert.equal((await api.archiveCheck(alice.token,team.id,isolated.id,{reportId:ready.reportId})).created,1);
 });
 await t.test('人工仍然入库：错号/无证件/字段冲突可保存，幂等与权限/审计仍生效',async()=>{
  const task=await uploaded(alice.token,['姓名,身份证字号,联系电话,出生日期\n合成人工错号,NOTTAIWAN,123,1980.02.30\n合成人工无号码,,456,\n']);
  const report=await api.analyzeUpload(alice.token,team.id,task.id);const pending=await api.getCheckReport(alice.token,team.id,task.id,{kind:'pending'});const wrong=pending.groups.find(g=>g.number==='NOTTAIWAN');assert.ok(wrong.warnings.includes('这个客人身份证格式不是台湾地区的'));
  const saved=await api.archiveCheck(alice.token,team.id,task.id,{reportId:report.reportId,manual:true,groupId:wrong.id});assert.equal(saved.status,'saved');assert.equal(saved.identityUsable,true);
  assert.equal((await api.archiveCheck(alice.token,team.id,task.id,{reportId:report.reportId,manual:true,groupId:wrong.id})).status,'already');
  const resumed=await api.getCheckReport(alice.token,team.id,task.id,{kind:'pending'});assert.equal(resumed.groups.find(g=>g.id===wrong.id).saved,true);assert.ok(resumed.savedGroupIds.includes(wrong.id));
  const profile=await api.getCustomer(alice.token,team.id,saved.customerId);assert.equal(profile.birthDate,'1980.02.30');assert.ok(profile.lastManualImport.reasons.length);
  const missing=pending.groups.find(g=>!g.number);const noId=await api.archiveCheck(alice.token,team.id,task.id,{reportId:report.reportId,manual:true,groupId:missing.id});assert.equal(noId.status,'saved');assert.equal(noId.identityUsable,false);assert.equal((await db.query('SELECT count(*) FROM rain_tree.documents WHERE customer_id=$1',[noId.customerId])).rows[0].count,0);
  await assert.rejects(api.archiveCheck(outsider.token,team.id,task.id,{reportId:report.reportId,manual:true,groupId:wrong.id}),{code:'TEAM_ACCESS_DENIED'});
  const kept=await api.archiveCheck(alice.token,team.id,conflicting.id,{reportId:conflictReport.reportId,manual:true,groupId:partial.issues[0].groupId});assert.equal(kept.status,'saved');assert.equal((await api.getCustomer(alice.token,team.id,customerId)).phone,'123');
  const another=await uploaded(alice.token,['姓名,身份证字号\n合成人工回滚,ANOTHERBAD\n']);const checked=await api.analyzeUpload(alice.token,team.id,another.id);const groups=await api.getCheckReport(alice.token,team.id,another.id,{kind:'pending'});const before=(await db.query('SELECT count(*) FROM rain_tree.customers')).rows[0].count;
  failAuditOperation='manualArchive';await assert.rejects(api.archiveCheck(alice.token,team.id,another.id,{reportId:checked.reportId,manual:true,groupId:groups.groups[0].id}));failAuditOperation=null;assert.equal((await db.query('SELECT count(*) FROM rain_tree.customers')).rows[0].count,before);
 });
 await db.query("UPDATE rain_tree.memberships SET status='removed' WHERE team_id=$1 AND user_id=$2",[team.id,bob.userId]);await assert.rejects(api.getCheckReport(bob.token,team.id,task.id),{code:'TEAM_ACCESS_DENIED'});await assert.rejects(api.archiveCheck(bob.token,team.id,round2.id,{reportId:check2.reportId}),{code:'TEAM_ACCESS_DENIED'});
});
