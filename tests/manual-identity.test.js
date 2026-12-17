const test=require('node:test'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createRemediationEnvironment}=require('../docs/acceptance-report/development-fixes/scripts/environment.cjs');
test('无号码跨批只提供候选，人明确关联后不新增；同来源重算幂等、同名异人仍可明确新建',async t=>{
 const env=await createRemediationEnvironment('remediation-stage-2');t.after(()=>env.close());
 const api=env.api,token=env.sessions.creator.token,team=env.teamId;
 async function batch(){const bytes=Buffer.from('姓名,证件号码,联系电话\n无号合成客人,,000-identity\n');let task=await api.createUpload(token,team,{creationKey:randomUUID(),files:[{name:'synthetic.csv',size:bytes.length}]});await api.uploadChunk(token,team,task.id,task.files[0].id,{index:0,base64:bytes.toString('base64')});task=await api.parseUpload(token,team,task.id,task.files[0].id);const report=await api.analyzeUpload(token,team,task.id);return {task,report,body:{reportId:report.reportId,manual:true,groupId:report.groups[0].id}};}
 const count=async()=>Number((await env.db.query('SELECT count(*) FROM rain_tree.customers WHERE team_id=$1',[team])).rows[0].count);
 const first=await batch(),created=await api.archiveCheck(token,team,first.task.id,first.body);assert.equal(created.status,'saved');assert.equal(await count(),2);
 const nextReport=await api.analyzeUpload(token,team,first.task.id);
 const repeated=await api.archiveCheck(token,team,first.task.id,{...first.body,reportId:nextReport.reportId,groupId:nextReport.groups[0].id});assert.equal(repeated.status,'already');assert.equal(await count(),2);
 const second=await batch(),info=await api.archiveCheck(token,team,second.task.id,{...second.body,reviewAction:'inspect'});
 assert.equal(info.identityUncertain,true);assert.equal(info.candidates.length,1);assert.equal(info.candidates[0].id,created.customerId);assert.equal(await count(),2);
 const target=await api.archiveCheck(token,team,second.task.id,{...second.body,identityTarget:created.customerId,reviewAction:'inspect'});
 const linked=await api.archiveCheck(token,team,second.task.id,{...second.body,identityTarget:created.customerId,customerVersion:target.customerVersion,reviewVersion:target.reviewVersion,decisions:{}});
 assert.equal(linked.customerId,created.customerId);assert.equal(await count(),2);
 const third=await batch();await api.archiveCheck(token,team,third.task.id,third.body);assert.equal(await count(),3,'明确独立新建不能被姓名自动合并');
 const foreign=await api.createCustomer(env.sessions.outsider.token,env.externalTeamId,{name:'外部合成客户',documents:[{typeCode:'national_id:GB',number:'FOREIGN-IDENTITY',isPrimary:true}]});
 const fourth=await batch();await assert.rejects(api.archiveCheck(token,team,fourth.task.id,{...fourth.body,identityTarget:foreign.id}),{code:'CUSTOMER_NOT_FOUND'});assert.equal(await count(),3);
 await assert.rejects(api.archiveCheck(env.sessions.outsider.token,team,third.task.id,{...third.body,reviewAction:'inspect'}),{code:'TEAM_ACCESS_DENIED'});
 const audit=await env.db.query("SELECT count(*) FROM rain_tree.audit_events WHERE action='customer:manual-identity-link'");assert.equal(Number(audit.rows[0].count),1);
 const documents=await env.db.query('SELECT count(*) FROM rain_tree.documents WHERE customer_id=$1',[created.customerId]);assert.equal(Number(documents.rows[0].count),0,'人工关联不制造证件也不改变证件归属');
});
