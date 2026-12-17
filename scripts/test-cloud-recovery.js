// Test-only cloud reads; restoration is always a new, local, unexposed database.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const logical=require('./logical-recovery'),{sealKeys,openKeys}=require('../server/platform/recovery-keys');
const {open}=require('../server/platform/recovery-bundle'),{createEncryption}=require('../server/platform/encryption');
const ENV_ID='example-cloud-env',CONTEXT='rain-tree-test-logical-recovery-v1';
function timestamp(value){
 if(typeof value!=='string')return value;
 const match=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
 if(!match)return value;
 const milliseconds=Date.parse(match[1]+match[3]);if(!Number.isFinite(milliseconds))return value;
 return 'instant:'+String(BigInt(milliseconds)*1000n+BigInt((match[2]||'').padEnd(6,'0')));
}
function canonical(value){
 if(Array.isArray(value))return value.map(canonical);
 if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
 return value;
}
function comparableRows(rows,timeColumns){
 // Normalize only SQL timestamptz columns. Business JSON/text and array order stay exact.
 return rows.map(row=>JSON.stringify(canonical(Object.fromEntries(Object.entries(row).map(([k,v])=>[k,timeColumns.includes(k)?timestamp(v):v]))))).sort();
}
async function capture({execute,getObject,keys,password}){
 const bundleKey=randomBytes(32),recoveryKeys={...keys,bundleKey:bundleKey.toString('hex')};
 try{
  // Validate the wrapping password and keys before making any cloud request.
  const keyEnvelope=sealKeys(recoveryKeys,password,CONTEXT);
  const rows=await execute(logical.captureSql());
  if(!Array.isArray(rows)||rows.length!==1)throw Error('Invalid snapshot response');
  const snapshot=typeof rows[0].snapshot==='string'?JSON.parse(rows[0].snapshot):rows[0].snapshot;
  if(snapshot?.schema!=='rain_tree_test')throw Error('Only the test schema may be exported');
  const data=await logical.encryptedBackup(snapshot,createEncryption(keys.dataEncryptionKey,keys.documentIndexKey),getObject,bundleKey);
  return {data,keys:keyEnvelope,summary:{kind:CONTEXT,envId:ENV_ID,schema:'rain_tree_test',capturedAt:snapshot.capturedAt,tables:logical.tables().length,rows:Object.values(snapshot.tables).reduce((n,r)=>n+r.length,0),objects:logical.objectReferences(snapshot,createEncryption(keys.dataEncryptionKey,keys.documentIndexKey)).length,cloudWrites:false,cloudRestoreVerified:false}};
 }finally{bundleKey.fill(0);for(const name of Object.keys(recoveryKeys))recoveryKeys[name]='';}
}
async function verify(artifact,password){
 const keys=openKeys(artifact.keys,password,CONTEXT),bundleKey=Buffer.from(keys.bundleKey,'hex');let db;
 try{
  const encryption=createEncryption(keys.dataEncryptionKey,keys.documentIndexKey),restored=open(artifact.data,bundleKey),snapshot=JSON.parse(restored.database);
  if(snapshot.schema!=='rain_tree_test')throw Error('Only test snapshots may be restored');
  // Re-check every stored reference/authentication before creating the local target.
  await logical.encryptedBackup(snapshot,encryption,async name=>restored.objects.get(name),bundleKey);
  const expected=logical.objectReferences(snapshot,encryption);assert.deepEqual([...restored.objects.keys()].sort(),expected);
  db=new(require('@electric-sql/pglite').PGlite)();
  try{await db.exec(logical.restoreSql(snapshot));}catch(error){await db.exec('ROLLBACK');throw error;}
  const actual=(await db.query(logical.captureSql())).rows[0].snapshot;
  const timeColumns=(await db.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='rain_tree_test' AND data_type='timestamp with time zone'")).rows;
  for(const table of logical.tables()){
   const columns=timeColumns.filter(c=>c.table_name===table).map(c=>c.column_name);
   assert.deepEqual(comparableRows(actual.tables[table],columns),comparableRows(snapshot.tables[table],columns),`Restored table mismatch: ${table}`);
  }
  return {capturedAt:snapshot.capturedAt,schema:snapshot.schema,tables:logical.tables().length,rows:Object.values(snapshot.tables).reduce((n,r)=>n+r.length,0),objects:expected.length,allRowsEqual:true,newLocalDatabase:true,newCipherFromEncryptedKeys:true,cloudWrites:false,cloudRestoreVerified:false};
 }finally{if(db)await db.close();bundleKey.fill(0);for(const name of Object.keys(keys))keys[name]='';}
}
function cloudReaders(credentials,dependencies={}){
 const Client=dependencies.Client||require('tencentcloud-sdk-nodejs-tcb').tcb.v20180608.Client;
 const client=new Client({credential:credentials,region:'ap-shanghai',profile:{httpProfile:{reqTimeout:30}}});
 const storage=(dependencies.createStorage||require('../server/platform/object-storage').createObjectStorage)({TENCENTCLOUD_SECRETID:credentials.secretId,TENCENTCLOUD_SECRETKEY:credentials.secretKey,TENCENTCLOUD_SESSIONTOKEN:credentials.token,ROSTER_STORAGE_PREFIX:'rain-tree-test/roster/',CLOUDBASE_REGION:'ap-shanghai'});
 return {execute:async sql=>{if(sql!==logical.captureSql())throw Error('Only the fixed read-only test snapshot query is allowed');return require('../server/platform/cloud-sql').parseRows(await client.ExecutePGSql({EnvId:ENV_ID,Sql:sql}));},getObject:async name=>storage.get(name)};
}
async function main(mode,directory){
 const password=process.env.RAIN_TREE_BACKUP_PASSWORD;delete process.env.RAIN_TREE_BACKUP_PASSWORD;
 if(typeof password!=='string'||password.length<16)throw Error('Set a private recovery password of at least 16 characters in the process environment');
 if(mode==='capture'){
  if(directory)throw Error('Capture uses a new private backup directory only');
  const env=require('node:util').parseEnv(fs.readFileSync(path.resolve(__dirname,'../.env.test.local'),'utf8'));
  const keys={dataEncryptionKey:env.DATA_ENCRYPTION_KEY,documentIndexKey:env.DOCUMENT_INDEX_KEY};
  // No .env.local, original schema, cloud writes or paid resource operations.
  const artifact=await capture({...cloudReaders(require('./cloud-credentials').cliCredentials(ENV_ID)),keys,password});
  const verified=await verify(artifact,password),dest=path.resolve(__dirname,'../work/test-backups',randomUUID());fs.mkdirSync(dest,{recursive:true,mode:0o700});
  try{fs.writeFileSync(path.join(dest,'data.enc'),artifact.data,{flag:'wx',mode:0o600});fs.writeFileSync(path.join(dest,'keys.enc'),artifact.keys,{flag:'wx',mode:0o600});fs.writeFileSync(path.join(dest,'summary.json'),JSON.stringify({...artifact.summary,verification:verified},null,2),{flag:'wx',mode:0o600});}
  catch(error){for(const name of ['data.enc','keys.enc','summary.json']){const file=path.join(dest,name);if(fs.existsSync(file))fs.unlinkSync(file);}fs.rmdirSync(dest);throw error;}
  console.log(JSON.stringify({directory:dest,...artifact.summary,verification:verified}));
 }else if(mode==='verify'){
  const base=path.resolve(__dirname,'../work/test-backups'),dest=path.resolve(directory||'');if(path.dirname(dest)!==base)throw Error('Verify only a generated private test backup directory');
  console.log(JSON.stringify(await verify({data:fs.readFileSync(path.join(dest,'data.enc')),keys:fs.readFileSync(path.join(dest,'keys.enc'))},password)));
 }else throw Error('Use capture or verify');
}
if(require.main===module)main(process.argv[2],process.argv[3]).catch(error=>{console.error(JSON.stringify({completed:false,code:error.code||'TEST_RECOVERY_FAILED',message:error.code?undefined:error.message}));process.exitCode=1;});
module.exports={capture,verify,cloudReaders,main,comparableRows};
