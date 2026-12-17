const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{randomUUID,randomBytes}=require('node:crypto'),{PGlite}=require('@electric-sql/pglite');
const {captureSql,restoreSql,validate,objectReferences,tables,encryptedBackup}=require('../scripts/logical-recovery'),{createRemediationEnvironment}=require('../docs/acceptance-report/development-fixes/scripts/environment.cjs'),{open}=require('../server/platform/recovery-bundle');
test('一致性单条SQL逻辑快照可在空库恢复全部表及引用对象，不覆盖现有schema',async t=>{
 const env=await createRemediationEnvironment('remediation-stage-12');let restored,sourceClosed=false;t.after(async()=>{if(!sourceClosed)await env.close();if(restored)await restored.close();});const {api,teamId,sessions,encryption}=env,token=sessions.creator.token;
 const bytes=fs.readFileSync(path.resolve(__dirname,'../docs/acceptance-handoff/fixtures/03-round2-a.csv')),task=await api.createUpload(token,teamId,{creationKey:randomUUID(),files:[{name:'03-round2-a.csv',size:bytes.length}]});await api.uploadChunk(token,teamId,task.id,task.files[0].id,{index:0,base64:bytes.toString('base64')});await api.parseUpload(token,teamId,task.id,task.files[0].id);const report=await api.analyzeUpload(token,teamId,task.id);await api.archiveCheck(token,teamId,task.id,{reportId:report.reportId});
 const snapshot=(await env.db.query(captureSql('rain_tree'))).rows[0].snapshot;validate(snapshot);const refs=objectReferences(snapshot,encryption);assert.ok(refs.length>=3);const key=randomBytes(32),bundle=await encryptedBackup(snapshot,encryption,async k=>env.objects.get(k),key),recovered=open(bundle,key);assert.deepEqual([...recovered.objects.keys()].sort(),refs);
 await assert.rejects(encryptedBackup(snapshot,encryption,async()=>undefined,key),/Missing/);
 for(const damaged of refs)await assert.rejects(encryptedBackup(snapshot,encryption,async k=>k===damaged?Buffer.from('damaged'):env.objects.get(k),key));
 const chunk=refs.find(k=>k.includes('/chunks/')),file=snapshot.tables.upload_files[0];
 await assert.rejects(encryptedBackup(snapshot,encryption,async k=>k===chunk?Buffer.from(encryption.encrypt('d3Jvbmc=',`upload:${file.team_id}:${file.task_id}:${file.id}:chunk:0`)):env.objects.get(k),key),/checksum/);
 await env.close();sourceClosed=true;env.objects.clear();
 restored=new PGlite();await restored.exec(restoreSql(JSON.parse(recovered.database)));const again=(await restored.query(captureSql())).rows[0].snapshot;
 for(const table of tables())assert.deepEqual(again.tables[table],snapshot.tables[table],table+'逐行一致');
 await assert.rejects(restored.exec(restoreSql(snapshot)),/already exists/);await restored.exec('ROLLBACK');
 const recoveredApi=require('../server/services/cloud-foundation').createCloudFoundation({encryption,sql:{call:async(op,p)=>(await restored.query(require('../server/platform/test-isolation').scopedSql(require('../server/platform/cloud-sql').dispatchSql(op,{requestId:randomUUID(),...p}),'rain_tree_test'))).rows[0].result},storage:{get:async k=>{if(!recovered.objects.has(k))throw Error('Missing object');return recovered.objects.get(k);}}});assert.equal((await recoveredApi.getCheckReport(token,teamId,task.id)).reportId,report.reportId);assert.equal((await recoveredApi.searchCustomers(token,teamId,{kind:'document',query:'Z100000002'})).customers.length,1);
 const bad=structuredClone(snapshot);bad.catalog.push('untracked_table');assert.throws(()=>validate(bad),/table set/);bad.catalog.pop();bad.tables.schema_migrations[0].digest='wrong';assert.throws(()=>validate(bad),/digest/);assert.throws(()=>captureSql('public'));
 const tooMany=structuredClone(snapshot);tooMany.tables.users=Array(10001).fill({});assert.throws(()=>validate(tooMany),/row limit/);
 const empty=new PGlite();try{for(const table of tables()){
  const invalid=structuredClone(snapshot);if(!invalid.tables[table].length)invalid.tables[table].push({});invalid.tables[table][0].unexpected_column=true;
  await assert.rejects(empty.exec(restoreSql(invalid)),/unsupported backup column/,table+'未知列必须拒绝');await empty.exec('ROLLBACK');assert.equal((await empty.query("SELECT to_regnamespace('rain_tree_test') AS target")).rows[0].target,null,table+'失败后目标必须回滚');
 }}finally{await empty.close();}
 t.diagnostic(JSON.stringify({tables:tables().length,rows:Object.values(snapshot.tables).reduce((n,rows)=>n+rows.length,0),objects:refs.length,sourceClosed,restoredRowsEqual:true,existingTargetRefused:true,failedRestoreRolledBack:true,cloudRecoveryVerified:false}));
});
