const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict'),{randomBytes,randomUUID}=require('node:crypto'),{execFileSync}=require('node:child_process'),{PGlite}=require('@electric-sql/pglite');
const {sealKeys,openKeys}=require('../../../../server/platform/recovery-keys'),{seal,open}=require('../../../../server/platform/recovery-bundle');
const context='synthetic-key-recovery-only';
async function child(directory){
 const keys=openKeys(fs.readFileSync(path.join(directory,'keys.enc')),process.env.RAIN_TREE_DRILL_UNLOCK,context);delete process.env.RAIN_TREE_DRILL_UNLOCK;
 const data=open(fs.readFileSync(path.join(directory,'data.enc')),Buffer.from(keys.bundleKey,'hex')),metadata=JSON.parse(fs.readFileSync(path.join(directory,'metadata.json'),'utf8'));
 const encryption=require('../../../../server/platform/encryption').createEncryption(keys.dataEncryptionKey,keys.documentIndexKey);for(const key of Object.keys(keys))keys[key]='';
 const db=new PGlite({loadDataDir:new Blob([data.database])});await db.waitReady;try{
 const api=require('../../../../server/services/cloud-foundation').createCloudFoundation({encryption,sql:{call:async(op,p)=>(await db.query(require('../../../../server/platform/cloud-sql').dispatchSql(op,{requestId:randomUUID(),...p}))).rows[0].result},storage:{get:async k=>{if(!data.objects.has(k))throw Error('Missing object');return data.objects.get(k);}},exchangeWechat:async code=>{assert.equal(code,'acceptance-creator');return {appId:'acceptance-local-only',openid:code};}});
 const session=await api.login('acceptance-creator'),people=await api.searchCustomers(session.token,metadata.teamId,{kind:'document',query:'Z100000002'});assert.equal(people.customers.length,1);const detail=await api.getCustomer(session.token,metadata.teamId,people.customers[0].id);assert.ok(detail.documents.some(d=>d.number==='Z100000002'));assert.equal((await api.getCheckReport(session.token,metadata.teamId,metadata.taskId)).reportId,metadata.reportId);
 return {childPid:process.pid,indexLookup:true,documentDecryption:true,reportObjectDecryption:true,newCipherFromDiskKeys:true};
 }finally{await db.close();}
}
async function drill(){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'rain-tree-key-recovery-'));const keys={dataEncryptionKey:randomBytes(32).toString('hex'),documentIndexKey:randomBytes(32).toString('hex'),bundleKey:randomBytes(32).toString('hex')};let password=randomBytes(32).toString('hex');let env,closed=false;
 try{env=await require('./environment.cjs').createRemediationEnvironment('remediation-stage-11',keys);const {api,teamId,sessions}=env,token=sessions.creator.token,bytes=fs.readFileSync(path.resolve(__dirname,'../../../acceptance-handoff/fixtures/03-round2-a.csv'));
 const task=await api.createUpload(token,teamId,{creationKey:randomUUID(),files:[{name:'03-round2-a.csv',size:bytes.length}]});await api.uploadChunk(token,teamId,task.id,task.files[0].id,{index:0,base64:bytes.toString('base64')});await api.parseUpload(token,teamId,task.id,task.files[0].id);const report=await api.analyzeUpload(token,teamId,task.id);
 const database=Buffer.from(await(await env.db.dumpDataDir('gzip')).arrayBuffer());fs.writeFileSync(path.join(directory,'data.enc'),seal(database,env.objects,Buffer.from(keys.bundleKey,'hex')),{flag:'wx',mode:0o600});fs.writeFileSync(path.join(directory,'keys.enc'),sealKeys(keys,password,context),{flag:'wx',mode:0o600});fs.writeFileSync(path.join(directory,'metadata.json'),JSON.stringify({teamId,taskId:task.id,reportId:report.reportId}),{flag:'wx',mode:0o600});
 await env.close();closed=true;assert.equal(env.objects.size,0);for(const key of Object.keys(keys))keys[key]='';
 const result=JSON.parse(execFileSync(process.execPath,[__filename,'--child',directory],{encoding:'utf8',timeout:60000,env:{...process.env,RAIN_TREE_DRILL_UNLOCK:password}}));assert.notEqual(result.childPid,process.pid);
 return {...result,sourceClosed:true,sourceObjectsCleared:true,separateEncryptedKeyFile:true,plaintextKeyFileWritten:false,cloudRecoveryVerified:false,productionKeysAccessed:false};
 }finally{if(env&&!closed)await env.close();password='';for(const key of Object.keys(keys))keys[key]='';for(const name of ['data.enc','keys.enc','metadata.json']){const file=path.join(directory,name);if(fs.existsSync(file))fs.unlinkSync(file);}fs.rmdirSync(directory);}
}
if(require.main===module)(process.argv[2]==='--child'?child(process.argv[3]):drill()).then(r=>console.log(JSON.stringify(r))).catch(()=>{console.error('Isolated key recovery failed');process.exitCode=1;});
module.exports={drill};
