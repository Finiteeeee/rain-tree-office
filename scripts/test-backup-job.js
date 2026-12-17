// One scheduled invocation, test target only. No scheduler registration or deletion.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto'),{execFileSync}=require('node:child_process');
const {retentionPlan,calendar}=require('./backup-retention');
const root=path.resolve(__dirname,'../work/test-backups'),UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function safeRoot(directory){
 fs.mkdirSync(directory,{recursive:true});
 const actual=fs.realpathSync(directory),expected=path.resolve(directory),normalize=s=>process.platform==='win32'?s.toLowerCase():s;
 if(fs.lstatSync(directory).isSymbolicLink()||normalize(actual)!==normalize(expected))throw Error('Backup root must not be a redirected path');
}
function inventory(directory){
 const entries=[],protectedPaths=[];
 for(const id of fs.readdirSync(directory)){
  if(!UUID.test(id))continue;
  try{
   const dest=path.join(directory,id);if(!fs.lstatSync(dest).isDirectory()||fs.lstatSync(dest).isSymbolicLink())throw Error('redirected');
   for(const file of ['data.enc','keys.enc','summary.json']){const stat=fs.lstatSync(path.join(dest,file));if(!stat.isFile()||stat.isSymbolicLink())throw Error('invalid artifact');}
   const s=JSON.parse(fs.readFileSync(path.join(dest,'summary.json'),'utf8'));
   if(s.kind!=='rain-tree-test-logical-recovery-v1'||s.schema!=='rain_tree_test'||s.envId!=='example-cloud-env'||s.verification?.allRowsEqual!==true||s.verification?.newLocalDatabase!==true||s.verification?.newCipherFromEncryptedKeys!==true)throw Error('unverified');
   if(!['tables','rows','objects'].every(k=>Number.isSafeInteger(s[k])&&s[k]>=0&&s.verification[k]===s[k]))throw Error('inconsistent counts');
   entries.push({id,capturedAt:s.capturedAt,tables:s.tables,rows:s.rows,objects:s.objects,verified:true});
  }catch{protectedPaths.push({id,reason:'incomplete-or-unrecognized-backup'});}
 }
 return {entries,protectedPaths};
}
function readState(file){try{if(fs.lstatSync(file).isSymbolicLink())throw Error('redirected');return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return {};}}
function writeState(file,state){const temp=file+'.'+randomUUID()+'.tmp';fs.writeFileSync(temp,JSON.stringify(state,null,2),{flag:'wx',mode:0o600});try{fs.renameSync(temp,file);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}}
function child(mode,directory){
 const args=['--env-file='+path.resolve(__dirname,'../.env.backup-test.local'),path.join(__dirname,'test-cloud-recovery.js'),mode];if(directory)args.push(directory);
 try{return JSON.parse(execFileSync(process.execPath,args,{encoding:'utf8',timeout:600000,windowsHide:true,stdio:['ignore','pipe','pipe']}));}
 catch(error){const safe=new Error('Backup subprocess failed');safe.code=error.code==='ETIMEDOUT'?'BACKUP_TIMEOUT':'BACKUP_SUBPROCESS_FAILED';throw safe;}
}
function verified(result,entry){return result?.allRowsEqual===true&&result.newCipherFromEncryptedKeys===true&&result.schema==='rain_tree_test'&&result.capturedAt===entry.capturedAt&&['tables','rows','objects'].every(k=>result[k]===entry[k]);}
async function runJob({directory=root,clock=()=>new Date(),execute=child}={}){
 let now=clock();
 safeRoot(directory);const lock=path.join(directory,'.daily.lock'),stateFile=path.join(directory,'.daily-status.json'),nonce=randomUUID();
 const handle=fs.openSync(lock,'wx',0o600);fs.writeFileSync(handle,nonce);fs.closeSync(handle);
 const previous=readState(stateFile);
 try{
  const listed=inventory(directory),rejected=new Set();let selected,reused=false;
  const candidates=listed.entries.filter(e=>Number.isFinite(Date.parse(e.capturedAt))&&Date.parse(e.capturedAt)<=new Date(now).getTime()&&calendar(e.capturedAt).day===calendar(now).day).sort((a,b)=>Date.parse(b.capturedAt)-Date.parse(a.capturedAt)||a.id.localeCompare(b.id));
  for(const candidate of candidates){
   try{const v=await execute('verify',path.join(directory,candidate.id));if(!verified(v,candidate))throw Error('Verification failed');selected=candidate;reused=true;break;}
   catch{rejected.add(candidate.id);}
  }
  if(!selected){
   const result=await execute('capture');now=clock();const dest=path.resolve(result.directory||'');
   if(path.dirname(dest)!==path.resolve(directory)||!UUID.test(path.basename(dest)))throw Error('Unexpected backup destination');
   selected=inventory(directory).entries.find(e=>e.id===path.basename(dest));if(!selected||Date.parse(selected.capturedAt)>new Date(now).getTime()||calendar(selected.capturedAt).day!==calendar(now).day)throw Error('New backup has invalid date or metadata');
   const v=await execute('verify',dest);if(!verified(v,selected))throw Error('Persisted backup verification failed');
  }
  const final=inventory(directory),plan=retentionPlan(final.entries.filter(e=>!rejected.has(e.id)),now);plan.protected.push(...final.protectedPaths,...[...rejected].map(id=>({id,reason:'verification-failed'})));
  const result={status:'ok',checkedAt:new Date(now).toISOString(),lastSuccess:{id:selected.id,capturedAt:selected.capturedAt},reused,retention:plan,metadataOnlyRetentionPlan:true,cloudWrites:false,taskRegistration:'not-queried'};writeState(stateFile,result);return result;
 }catch(error){writeState(stateFile,{status:'failed',checkedAt:new Date(now).toISOString(),lastSuccess:previous.lastSuccess||null,code:/^[A-Z0-9_-]{1,60}$/.test(error.code||'')?error.code:'BACKUP_JOB_FAILED',cloudWrites:false,taskRegistration:'not-queried'});throw error;}
 finally{if(fs.existsSync(lock)&&fs.readFileSync(lock,'utf8')===nonce)fs.unlinkSync(lock);}
}
if(require.main===module)runJob().then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(JSON.stringify({status:'failed',code:e.code==='EEXIST'?'BACKUP_JOB_LOCKED':e.code||'BACKUP_JOB_FAILED'}));process.exitCode=1;});
module.exports={runJob,inventory};
