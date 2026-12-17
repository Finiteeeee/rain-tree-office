// Explicit maintenance only: no app endpoint, original schema or account deletion.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const logical=require('./logical-recovery'),recovery=require('./test-cloud-recovery');
const ENV='example-cloud-env';
const KEEP=['users','sessions','teams','memberships','audit_events','invitations','schema_migrations'];
function clearSql(snapshot){
 logical.validate(snapshot);if(snapshot.schema!=='rain_tree_test')throw Error('Only the experience test schema can be cleared');
 const tables=logical.tables(),remove=tables.filter(t=>!KEEP.includes(t)).reverse();
 // Lock and compare the entire backed-up state; any intervening write aborts all deletes.
 const checks=tables.map(t=>{
  const hex=Buffer.from(JSON.stringify(snapshot.tables[t])).toString('hex');
  const expected=`jsonb_populate_recordset(NULL::rain_tree_test.${t},convert_from(decode('${hex}','hex'),'UTF8')::jsonb)`;
  return `IF (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text),'[]') FROM rain_tree_test.${t} r) IS DISTINCT FROM (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text),'[]') FROM ${expected} r) THEN RAISE EXCEPTION 'State changed since backup: ${t}';END IF;`;
 });
 const catalog=JSON.stringify([...tables].sort()).replace(/'/g,"''");
 return `DO $clear$ BEGIN LOCK TABLE ${tables.map(t=>'rain_tree_test.'+t).join(',')} IN EXCLUSIVE MODE;IF (SELECT jsonb_agg(tablename ORDER BY tablename) FROM pg_catalog.pg_tables WHERE schemaname='rain_tree_test') IS DISTINCT FROM '${catalog}'::jsonb THEN RAISE EXCEPTION 'Table catalog changed since backup';END IF;${checks.join('')} ${remove.map(t=>'DELETE FROM rain_tree_test.'+t+';').join('')} END $clear$;`;
}
function verifyCleared(before,after){
 logical.validate(before);logical.validate(after);
 if(before.schema!=='rain_tree_test'||after.schema!=='rain_tree_test')throw Error('Wrong cleanup schema');
 for(const t of logical.tables()){
  if(KEEP.includes(t)){
   if(JSON.stringify(before.tables[t])!==JSON.stringify(after.tables[t]))throw Error('Preserved table changed: '+t);
  }else if(after.tables[t].length)throw Error('Business table is not empty: '+t);
 }
 return {schema:'rain_tree_test',deleted:Object.fromEntries(logical.tables().filter(t=>!KEEP.includes(t)).map(t=>[t,before.tables[t].length])),preserved:Object.fromEntries(KEEP.map(t=>[t,after.tables[t].length])),allBusinessTablesEmpty:true,preservedRowsEqual:true};
}
function readBackup(id,base=path.resolve(__dirname,'../work/test-backups')){
 if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id||''))throw Error('Generated backup UUID required');
 const directory=path.join(base,id),normal=p=>process.platform==='win32'?p.toLowerCase():p;
 for(const folder of [base,directory])if(fs.lstatSync(folder).isSymbolicLink()||normal(fs.realpathSync(folder))!==normal(path.resolve(folder)))throw Error('Redirected backup refused');
 const files={};for(const [name,limit]of Object.entries({'data.enc':34*1024*1024,'keys.enc':8192,'summary.json':16384})){
  const file=path.join(directory,name),s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.size>limit)throw Error('Invalid backup artifact');files[name]=fs.readFileSync(file);
 }
 return {directory,artifact:{data:files['data.enc'],keys:files['keys.enc'],summary:JSON.parse(files['summary.json'])}};
}
async function clearAndVerify(snapshot,{execute,capture}){
 const current=await capture();
 if(logical.tables().filter(t=>!KEEP.includes(t)).every(t=>current.tables[t]?.length===0))return verifyCleared(snapshot,current);
 let failure;try{await execute(clearSql(snapshot));}catch(error){failure=error;}
 // A lost response may follow a committed transaction. Read actual state rather than repeat deletes.
 const after=await capture();try{return verifyCleared(snapshot,after);}catch(error){throw failure||error;}
}
async function main(confirmation,resumeId){
 if(confirmation!=='--clear-experience-business-keep-teams')throw Error('Explicit experience-only confirmation required');
 const password=process.env.RAIN_TREE_BACKUP_PASSWORD;delete process.env.RAIN_TREE_BACKUP_PASSWORD;
 const env=require('node:util').parseEnv(fs.readFileSync(path.resolve(__dirname,'../.env.test.local'),'utf8'));
 const credentials=require('./cloud-credentials').cliCredentials(ENV);
 console.log(JSON.stringify({stage:'temporary-authorization-obtained'}));
 const Client=require('tencentcloud-sdk-nodejs-tcb').tcb.v20180608.Client;
 const client=new Client({credential:credentials,region:'ap-shanghai',profile:{httpProfile:{reqTimeout:30,proxy:process.env.http_proxy}}});
 const readers=recovery.cloudReaders(credentials,{Client:class {constructor(){return client;}}});
 const execute=readers.execute;readers.execute=async sql=>{const r=await execute(sql);console.log(JSON.stringify({stage:'snapshot-read'}));return r;};
 const get=readers.getObject;let read=0;readers.getObject=async name=>{const b=await get(name);read++;if(read%5===0)console.log(JSON.stringify({stage:'objects-backed-up',count:read}));return b;};
 const previous=resumeId?readBackup(resumeId):null;
 const artifact=previous?.artifact||await recovery.capture({...readers,keys:{dataEncryptionKey:env.DATA_ENCRYPTION_KEY,documentIndexKey:env.DOCUMENT_INDEX_KEY},password});
 const verified=await recovery.verify(artifact,password),directory=previous?.directory||path.resolve(__dirname,'../work/test-backups',randomUUID());
 if(artifact.summary.schema!=='rain_tree_test'||artifact.summary.envId!==ENV||artifact.summary.capturedAt!==verified.capturedAt)throw Error('Backup target mismatch');
 if(!previous){fs.mkdirSync(directory,{recursive:true,mode:0o700});
  for(const [name,bytes]of Object.entries({'data.enc':artifact.data,'keys.enc':artifact.keys,'summary.json':JSON.stringify({...artifact.summary,verification:verified},null,2)}))fs.writeFileSync(path.join(directory,name),bytes,{flag:'wx',mode:0o600});
 }
 // Keep the fresh verified backup even if any subsequent step fails.
 console.log(JSON.stringify({stage:previous?'resumed-backup-verified':'fresh-backup-verified',directory,...verified}));
 const keys=require('../server/platform/recovery-keys').openKeys(artifact.keys,password,'rain-tree-test-logical-recovery-v1');
 const restored=require('../server/platform/recovery-bundle').open(artifact.data,Buffer.from(keys.bundleKey,'hex'));
 const snapshot=JSON.parse(restored.database),encryption=require('../server/platform/encryption').createEncryption(keys.dataEncryptionKey,keys.documentIndexKey);
 const names=logical.objectReferences(snapshot,encryption);
 // Require an off-computer verified copy before deleting cloud records.
 // Copy helper uses its own fixed USB target and independently verifies recovery.
 await require('./copy-test-backup').copyVerifiedBackup(directory,'F:/RainTree-Backups/test',password);
 const result=await clearAndVerify(snapshot,{execute:Sql=>client.ExecutePGSql({EnvId:ENV,Sql}),capture:async()=>{const rows=await readers.execute(logical.captureSql());return typeof rows[0].snapshot==='string'?JSON.parse(rows[0].snapshot):rows[0].snapshot;}});
 console.log(JSON.stringify({stage:'business-cleared-and-verified',...result}));
 const cos=new(require('cos-nodejs-sdk-v5'))({SecretId:credentials.secretId,SecretKey:credentials.secretKey,SecurityToken:credentials.token,Timeout:10000,MaxRetryTimes:1});
 let removedObjects=0;const failedObjects=[];
 for(const name of names){
  try{await cos.deleteObject({Bucket:'7769-example-cloud-env-1000000000',Region:'ap-shanghai',Key:name.replace(/^rain-tree\/roster\//,'rain-tree-test/roster/')});removedObjects++;}
  catch{failedObjects.push(name);}
 }
 const receipt={...result,backup:directory,removedObjects,failedObjects,completed:failedObjects.length===0,completedAt:new Date().toISOString()};
 fs.writeFileSync(path.join(directory,'cleanup-receipt.json'),JSON.stringify(receipt,null,2),{flag:'wx',mode:0o600});
 console.log(JSON.stringify(receipt));if(failedObjects.length)process.exitCode=1;
}
if(require.main===module)main(process.argv[2],process.argv[3]).catch(e=>{console.error(JSON.stringify({completed:false,message:e.message}));process.exitCode=1;});
module.exports={KEEP,clearSql,verifyCleared,readBackup,clearAndVerify};
