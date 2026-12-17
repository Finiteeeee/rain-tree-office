const test=require('node:test'),assert=require('node:assert/strict'),{PGlite}=require('@electric-sql/pglite');
const {captureSql,restoreSql,tables}=require('../scripts/logical-recovery'),{clearSql,verifyCleared,KEEP}=require('../scripts/clear-experience-business');
const {createRemediationEnvironment}=require('../docs/acceptance-report/development-fixes/scripts/environment.cjs');
test('断点续清只能读取固定备份目录中的普通文件，拒绝路径穿越和目录重定向',()=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{readBackup}=require('../scripts/clear-experience-business'),base=fs.mkdtempSync(path.join(os.tmpdir(),'rain-resume-')),id='11111111-1111-1111-1111-111111111111',directory=path.join(base,id);
 try{
  fs.mkdirSync(directory);for(const name of ['data.enc','keys.enc'])fs.writeFileSync(path.join(directory,name),'encrypted');fs.writeFileSync(path.join(directory,'summary.json'),'{}');
  assert.equal(readBackup(id,base).directory,directory);assert.throws(()=>readBackup('../outside',base),/UUID/);
  fs.unlinkSync(path.join(directory,'keys.enc'));fs.mkdirSync(path.join(directory,'keys.enc'));assert.throws(()=>readBackup(id,base),/Invalid/);
  fs.rmSync(directory,{recursive:true});fs.symlinkSync(path.join(base),directory,process.platform==='win32'?'junction':'dir');assert.throws(()=>readBackup(id,base),/Redirected/);fs.unlinkSync(directory);
 }finally{fs.rmSync(base,{recursive:true,force:true});}
});
test('体验区清理全部业务数据，保留逐行账号、团队、会话、邀请与审计；并发变化必须整体回滚',async t=>{
 const env=await createRemediationEnvironment('remediation-stage-12'),db=new PGlite();t.after(async()=>{await env.close();await db.close();});
 const source=(await env.db.query(captureSql('rain_tree'))).rows[0].snapshot;
 assert.throws(()=>clearSql(source),/Only/);
 await db.exec(restoreSql(source));await db.exec('CREATE SCHEMA rain_tree;CREATE TABLE rain_tree.keep_original(value text);INSERT INTO rain_tree.keep_original VALUES(\'unchanged\')');const before=(await db.query(captureSql())).rows[0].snapshot;
 assert.ok(before.tables.customers.length>0);
 await db.exec("UPDATE rain_tree_test.customers SET version=version+1");
 await assert.rejects(db.exec(clearSql(before)),/State changed since backup/);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM rain_tree_test.customers')).rows[0].n,before.tables.customers.length);
 const fresh=(await db.query(captureSql())).rows[0].snapshot;
 const {clearAndVerify}=require('../scripts/clear-experience-business');
 const recovered=await clearAndVerify(fresh,{execute:async sql=>{await db.exec(sql);throw Error('LOST_REPLY_AFTER_COMMIT');},capture:async()=>(await db.query(captureSql())).rows[0].snapshot});assert.equal(recovered.allBusinessTablesEmpty,true,'丢失回执后按实际数据库结果确认');
 const after=(await db.query(captureSql())).rows[0].snapshot;
 await clearAndVerify(fresh,{execute:async()=>assert.fail('已清空的断点恢复不得再次删除'),capture:async()=>after});
 const receipt=verifyCleared(fresh,after);assert.equal(receipt.allBusinessTablesEmpty,true);
 for(const table of tables())assert.deepEqual(after.tables[table],KEEP.includes(table)?fresh.tables[table]:[],table);
 await assert.rejects(db.exec('DELETE FROM rain_tree_test.audit_events'),/append-only/);
 await db.exec(clearSql(after));assert.equal(verifyCleared(after,(await db.query(captureSql())).rows[0].snapshot).preservedRowsEqual,true);
 assert.equal((await db.query('SELECT value FROM rain_tree.keep_original')).rows[0].value,'unchanged');
 const {dispatchSql}=require('../server/platform/cloud-sql'),{scopedSql}=require('../server/platform/test-isolation'),{randomUUID}=require('node:crypto');
 const api=require('../server/services/cloud-foundation').createCloudFoundation({encryption:env.encryption,sql:{call:async(op,p)=>(await db.query(scopedSql(dispatchSql(op,{requestId:randomUUID(),...p}),'rain_tree_test'))).rows[0].result},storage:{put:async(k,v)=>env.objects.set(k,Buffer.from(v)),get:async k=>env.objects.get(k)}});
 const token=env.sessions.creator.token;assert.equal((await api.getTeam(token,env.teamId)).id,env.teamId);
 assert.deepEqual((await api.listCustomers(token,env.teamId)).customers,[]);
 const bytes=require('node:fs').readFileSync(require('node:path').resolve(__dirname,'../docs/acceptance-handoff/fixtures/03-round2-a.csv'));
 const task=await api.createUpload(token,env.teamId,{creationKey:randomUUID(),files:[{name:'03-round2-a.csv',size:bytes.length}]});
 await api.uploadChunk(token,env.teamId,task.id,task.files[0].id,{index:0,base64:bytes.toString('base64')});await api.parseUpload(token,env.teamId,task.id,task.files[0].id);
 const report=await api.analyzeUpload(token,env.teamId,task.id);await api.archiveCheck(token,env.teamId,task.id,{reportId:report.reportId});
 assert.ok((await api.listCustomers(token,env.teamId)).customers.length>0,'清空后原账号仍能上传、查重和保存新客户');
});
