const test=require('node:test'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createRemediationEnvironment}=require('../docs/acceptance-report/development-fixes/scripts/environment.cjs');
test('不同来源的冲突不隐式采用首文件，非法决策和无效日期明确拒绝',()=>{
 const {resolveFields}=require('../server/services/review-fields');
 const {normalizeBirthDate}=require('../server/services/dedup-archive');
 const rows=[{profile:{phone:'a'}},{profile:{phone:'b'}}],limits={phone:40,birthDate:10};
 assert.throws(()=>resolveFields({},rows,{phone:{mode:'new'}},limits,normalizeBirthDate),{code:'INVALID_REVIEW'});
 assert.equal(resolveFields({},rows,{phone:{mode:'new',sourceIndex:1}},limits,normalizeBirthDate).profile.phone,'b');
 assert.throws(()=>resolveFields({},rows,{birthDate:{mode:'input',value:'1980-02-30'}},limits,normalizeBirthDate),{code:'INVALID_REVIEW'});
 assert.throws(()=>resolveFields({},rows,{phone:{mode:'overwrite'}},limits,normalizeBirthDate),{code:'INVALID_REVIEW'});
});
test('真实SQL字段审核支持旧值/新值/手输/暂存，草稿重开、并发、权限及审计均有效',async t=>{
 const env=await createRemediationEnvironment('remediation-stage-2');t.after(()=>env.close());
 const api=env.api,token=env.sessions.creator.token,team=env.teamId;
 async function scenario(mode,value){
  const number='REVIEW-'+randomUUID(),old=await api.createCustomer(token,team,{name:'合成决策客人',phone:'old-phone',documents:[{typeCode:'national_id:GB',number,isPrimary:true}]});
  const bytes=Buffer.from(`姓名,证件号码,证件类型,联系电话\n合成决策客人,${number},national_id:GB,new-phone\n`);
  let task=await api.createUpload(token,team,{creationKey:randomUUID(),files:[{name:'synthetic.csv',size:bytes.length}]});
  await api.uploadChunk(token,team,task.id,task.files[0].id,{index:0,base64:bytes.toString('base64')});task=await api.parseUpload(token,team,task.id,task.files[0].id);
  const report=await api.analyzeUpload(token,team,task.id),g=report.groups[0];
  const body={reportId:report.reportId,manual:true,groupId:g.id};
  const inspect=await api.archiveCheck(token,team,task.id,{...body,reviewAction:'inspect'});
  assert.equal(inspect.fields.find(f=>f.key==='phone').oldValue,'old-phone');
  const choice={...body,customerVersion:inspect.customerVersion,reviewVersion:inspect.reviewVersion,decisions:{phone:{mode,...(value?{value}:{}),sourceIndex:0}}};
  if(mode==='defer'){
   const draft=await api.archiveCheck(token,team,task.id,choice);assert.equal(draft.status,'deferred');
   assert.equal((await api.getCustomer(token,team,old.id)).phone,'old-phone');
   const reopened=await api.archiveCheck(token,team,task.id,{...body,reviewAction:'inspect'});
   assert.equal(reopened.draft.decisions.phone.mode,'defer');assert.equal(reopened.reviewVersion,1);
   await assert.rejects(api.archiveCheck(token,team,task.id,{...choice,reviewAction:'draft'}),{code:'VERSION_CONFLICT'});
   await assert.rejects(api.archiveCheck(env.sessions.outsider.token,team,task.id,{...body,reviewAction:'inspect'}),{code:'TEAM_ACCESS_DENIED'});
   const published=await api.archiveCheck(token,team,task.id,{...choice,reviewVersion:1,decisions:{phone:{mode:'new',sourceIndex:0}}});assert.equal(published.status,'saved');
   assert.equal((await api.getCustomer(token,team,old.id)).phone,'new-phone');
  }else{
   const result=await api.archiveCheck(token,team,task.id,choice);assert.equal(result.status,'saved');
   assert.equal((await api.getCustomer(token,team,old.id)).phone,mode==='old'?'old-phone':mode==='new'?'new-phone':value);
   assert.equal((await api.archiveCheck(token,team,task.id,choice)).status,'already');
  }
 }
 for(const [mode,value]of [['old'],['new'],['input','manual-phone'],['defer']])await scenario(mode,value);
 const drafts=await env.db.query('SELECT detail_enc FROM rain_tree.review_drafts');assert.ok(drafts.rows.every(r=>!r.detail_enc.includes('defer')));
 const logs=await env.db.query("SELECT count(*) FROM rain_tree.audit_events WHERE action='upload:review-draft'");assert.equal(Number(logs.rows[0].count),1);
});
