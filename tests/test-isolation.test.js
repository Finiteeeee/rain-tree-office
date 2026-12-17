const test=require('node:test'),assert=require('node:assert/strict'),{randomBytes,randomUUID}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');const {initialCloudMigration}=require('../scripts/migrate-cloud');
const {scopedSql,validateIsolation}=require('../server/platform/test-isolation');
const {createCloudFoundation}=require('../server/services/cloud-foundation');const {createEncryption}=require('../server/platform/encryption');const {dispatchSql}=require('../server/platform/cloud-sql');
test('测试对象存储只能写入隔离前缀',async()=>{
 const fs=require('node:fs'),vm=require('node:vm');const captured=[],mod={exports:{}};
 class COS{async putObject(p){captured.push(p);}async getObject(p){captured.push(p);return {Body:Buffer.from('test')};}}
 vm.runInNewContext(fs.readFileSync(require.resolve('../server/platform/object-storage'),'utf8'),{require:()=>COS,module:mod,Buffer,process:{env:{}}});
 const storage=mod.exports.createObjectStorage({TENCENTCLOUD_SECRETID:'test',TENCENTCLOUD_SECRETKEY:'test',TENCENTCLOUD_SESSIONTOKEN:'test',ROSTER_STORAGE_PREFIX:'rain-tree-test/roster/'});
 await storage.put('rain-tree/roster/abc-def/123-456/chunks/0',Buffer.from('x'));await storage.get('rain-tree/roster/abc-def/123-456/chunks/0');
 assert.ok(captured.every(p=>p.Key.startsWith('rain-tree-test/roster/')));await assert.rejects(storage.get('../rain-tree/roster/x'));
});
test('测试客户端副本只连接测试服务，不改原客户端',async()=>{
 const fs=require('node:fs'),path=require('node:path');const original=fs.readFileSync(path.resolve(__dirname,'../miniprogram/platform/cloud-config.js'),'utf8'),published=path.resolve(__dirname,'../work/test-release/client.json'),before=fs.existsSync(published)?fs.readFileSync(published):null;
 fs.mkdirSync(path.resolve(__dirname,'../work'),{recursive:true});
 const outputDirectory=fs.mkdtempSync(path.resolve(__dirname,'../work/client-unit-'));
 await require('../scripts/release-test').run('client',{outputDirectory});
 const generated=fs.readFileSync(path.join(outputDirectory,'client/miniprogram/platform/cloud-config.js'),'utf8');assert.match(generated,/rain-tree-api-test/);assert.equal(fs.readFileSync(path.resolve(__dirname,'../miniprogram/platform/cloud-config.js'),'utf8'),original);
 const metadata=JSON.parse(fs.readFileSync(path.join(outputDirectory,'client.json'),'utf8'));assert.equal(metadata.version,'0.4.2-test.20261125');assert.match(metadata.sourceCommit,/^[a-f0-9]{40}$/);
 await require('../scripts/release-test').run('client',{outputDirectory,version:'0.4.1-test.20261124'});assert.equal(JSON.parse(fs.readFileSync(path.join(outputDirectory,'client.json'),'utf8')).version,'0.4.1-test.20261124');await assert.rejects(require('../scripts/release-test').run('client',{version:'invalid'}));await assert.rejects(require('../scripts/release-test').run('client',{outputDirectory:path.resolve(__dirname,'../docs')}));
 if(before)assert.deepEqual(fs.readFileSync(published),before,'单元测试不能覆写真实发布元信息');else assert.equal(fs.existsSync(published),false);
});
test('同一SQL实例测试schema与原schema身份、客户、审计隔离，拒绝错误配置',async()=>{
 const db=new PGlite();try{
 await db.exec(initialCloudMigration());await db.exec(scopedSql(initialCloudMigration(),'rain_tree_test'));
 function api(schema){return createCloudFoundation({encryption:createEncryption(randomBytes(32).toString('hex'),randomBytes(32).toString('hex')),exchangeWechat:async code=>({appId:'test-isolation',openid:code}),sql:{call:async(op,p)=>(await db.query(scopedSql(dispatchSql(op,{requestId:randomUUID(),...p}),schema))).rows[0].result}});}
 const original=api('rain_tree'),isolated=api('rain_tree_test'),a=await original.login('same-wechat'),b=await isolated.login('same-wechat');assert.notEqual(a.userId,b.userId);
 const team=await isolated.createTeam(b.token,{name:'隔离虚构团队',creationKey:'test-isolation-0001'});await isolated.createCustomer(b.token,team.id,{name:'隔离虚构客人',documents:[{typeCode:'passport:GB',number:'TEST-ISO-1',isPrimary:true}]});
 assert.equal((await db.query('SELECT count(*)n FROM rain_tree.customers')).rows[0].n,0);assert.equal((await db.query('SELECT count(*)n FROM rain_tree.audit_events')).rows[0].n,0);
 assert.equal((await isolated.listCustomers(b.token,team.id)).customers.length,1);await assert.rejects(original.me(b.token),{code:'SESSION_EXPIRED'});
 assert.throws(()=>scopedSql('SELECT 1','public'));assert.throws(()=>validateIsolation({RAIN_TREE_MODE:'test'}));
 validateIsolation({RAIN_TREE_MODE:'test',CLOUDBASE_DB_SCHEMA:'rain_tree_test',ROSTER_STORAGE_PREFIX:'rain-tree-test/roster/',API_PREFIX:'/rain-tree-api-test'});
 }finally{await db.close();}
});
