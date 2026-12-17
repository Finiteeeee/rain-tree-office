const test=require('node:test'),assert=require('node:assert/strict'),{randomBytes}=require('node:crypto');
const {capture,verify,cloudReaders,comparableRows}=require('../scripts/test-cloud-recovery');
const logical=require('../scripts/logical-recovery');
test('跨时区恢复按真实时间比较并保留微秒，行排序不影响结果，业务JSON和文本不做时间转换',()=>{
 const a=[{id:1,created_at:'2026-11-25T08:00:00.123456+08:00',extra:{when:'2026-11-25T08:00:00+08:00'}},{id:2,created_at:null}];
 const b=[{id:2,created_at:null},{extra:{when:'2026-11-25T08:00:00+08:00'},created_at:'2026-11-25T00:00:00.123456+00:00',id:1}];
 assert.deepEqual(comparableRows(a,['created_at']),comparableRows(b,['created_at']));
 b[1].created_at='2026-11-25T00:00:00.123457Z';assert.notDeepEqual(comparableRows(a,['created_at']),comparableRows(b,['created_at']));
 b[1].created_at='2026-11-25T00:00:00.123456Z';b[1].extra.when='2026-11-25T00:00:00Z';assert.notDeepEqual(comparableRows(a,['created_at']),comparableRows(b,['created_at']));
 assert.notDeepEqual(comparableRows([{v:[1,2]}],[]),comparableRows([{v:[2,1]}],[]));
 assert.deepEqual(comparableRows([{t:'1969-12-31T23:59:59.999999Z'}],['t']),comparableRows([{t:'1970-01-01T07:59:59.999999+08:00'}],['t']));
});
test('云导出执行器只允许固定测试SELECT和对象前缀，不提供写入或原库目标',async()=>{
 const calls=[];let config;
 class Client{async ExecutePGSql(p){calls.push(p);return {Columns:['snapshot'],Rows:[JSON.stringify(['{}'])]};}}
 const reader=cloudReaders({secretId:'temporary-test',secretKey:'temporary-test',token:'temporary-test'},{Client,createStorage:env=>{config=env;return {get:async k=>Buffer.from(k)};}});
 await assert.rejects(reader.execute('DROP SCHEMA rain_tree_test'),/fixed read-only/);
 await assert.rejects(reader.execute(logical.captureSql('rain_tree')),/fixed read-only/);
 assert.equal(calls.length,0);assert.deepEqual(await reader.execute(logical.captureSql()),[{snapshot:'{}'}]);assert.equal(calls.length,1);assert.equal(calls[0].EnvId,'example-cloud-env');assert.equal(config.ROSTER_STORAGE_PREFIX,'rain-tree-test/roster/');assert.deepEqual(Object.keys(reader).sort(),['execute','getObject']);
});
test('测试区逻辑快照与密钥加密后可用新加密器恢复空本地库，失败不返回成功产物',async()=>{
 const keys={dataEncryptionKey:randomBytes(32).toString('hex'),documentIndexKey:randomBytes(32).toString('hex')},password=randomBytes(32).toString('hex');
 const env=await require('../docs/acceptance-report/development-fixes/scripts/environment.cjs').createRemediationEnvironment('remediation-stage-12',keys);let closed=false;
 try{
  const fs=require('node:fs'),path=require('node:path'),bytes=fs.readFileSync(path.resolve(__dirname,'../docs/acceptance-handoff/fixtures/03-round2-a.csv')),token=env.sessions.creator.token;
  const task=await env.api.createUpload(token,env.teamId,{creationKey:require('node:crypto').randomUUID(),files:[{name:'03-round2-a.csv',size:bytes.length}]});await env.api.uploadChunk(token,env.teamId,task.id,task.files[0].id,{index:0,base64:bytes.toString('base64')});await env.api.parseUpload(token,env.teamId,task.id,task.files[0].id);await env.api.analyzeUpload(token,env.teamId,task.id);
  const source=(await env.db.query(logical.captureSql('rain_tree'))).rows[0].snapshot;source.schema='rain_tree_test';
  // Source database's timezone differs from the fresh UTC restore target.
  source.tables.users[0].created_at='2026-11-25T08:00:00.123456+08:00';source.tables.users.reverse();
  const execute=async sql=>{assert.equal(sql,logical.captureSql());return [{snapshot:JSON.stringify(source)}];};
  let calls=0;await assert.rejects(capture({execute:async()=>{calls++;},getObject:async()=>{},keys,password:'short'}));assert.equal(calls,0);
  await assert.rejects(capture({execute:async()=>[{snapshot:{...source,schema:'rain_tree'}}],keys,password}),/Only the test schema/);
  const artifact=await capture({execute,getObject:async k=>env.objects.get(k),keys,password});assert.equal(artifact.summary.cloudWrites,false);assert.equal(artifact.summary.cloudRestoreVerified,false);assert.ok(!artifact.keys.includes(Buffer.from(keys.dataEncryptionKey)));
  await env.close();closed=true;assert.equal(env.objects.size,0);
  const result=await verify(artifact,password);assert.equal(result.objects,3);assert.equal(result.allRowsEqual,true);assert.equal(result.newCipherFromEncryptedKeys,true);assert.equal(result.cloudRestoreVerified,false);
  await assert.rejects(verify(artifact,'wrong-password-long-enough'));await assert.rejects(verify({...artifact,data:Buffer.from('broken')},password));
 }finally{if(!closed)await env.close();}
});
