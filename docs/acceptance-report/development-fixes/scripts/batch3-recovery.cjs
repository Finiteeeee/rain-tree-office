// Explicit synthetic offline drill. Never loads .env or calls a cloud service.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto'),{PGlite}=require('@electric-sql/pglite');
const {createRemediationEnvironment}=require('./environment.cjs');
const {seal,open}=require('../../../../server/platform/recovery-bundle');
const {dispatchSql}=require('../../../../server/platform/cloud-sql');
const {createCloudFoundation}=require('../../../../server/services/cloud-foundation');
async function drill(){
 const env=await createRemediationEnvironment('remediation-stage-5');let restored,closed=false;
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'rain-tree-recovery-')),key=randomBytes(32);
 try{
  const {api,teamId:team,sessions,encryption}=env,token=sessions.creator.token;
  const file=fs.readFileSync(path.resolve(__dirname,'../../../acceptance-handoff/fixtures/03-round2-a.csv'));
  const task=await api.createUpload(token,team,{creationKey:randomUUID(),files:[{name:'03-round2-a.csv',size:file.length}]});
  await api.uploadChunk(token,team,task.id,task.files[0].id,{index:0,base64:file.toString('base64')});await api.parseUpload(token,team,task.id,task.files[0].id);
  const report=await api.analyzeUpload(token,team,task.id);await api.archiveCheck(token,team,task.id,{reportId:report.reportId});
  const trip=await api.createTrip(token,team,{name:'恢复演练虚构团期',departureDate:'2027-01-01'});
  await api.linkTrip(token,team,trip.id,{taskId:task.id,reportId:report.reportId,strategy:'append',expectedVersion:1});
  const pendingBytes=fs.readFileSync(path.resolve(__dirname,'../../../acceptance-handoff/fixtures/15-over20-issues.csv'));
  const pending=await api.createUpload(token,team,{creationKey:randomUUID(),files:[{name:'15-over20-issues.csv',size:pendingBytes.length}]});
  await api.uploadChunk(token,team,pending.id,pending.files[0].id,{index:0,base64:pendingBytes.toString('base64')});await api.parseUpload(token,team,pending.id,pending.files[0].id);await api.analyzeUpload(token,team,pending.id);
  const tables=['customers','documents','trip_participants','upload_tasks','upload_files','dedup_reports','dedup_saved','review_drafts','audit_events','schema_migrations'];
  async function counts(db){const r={};for(const table of tables)r[table]=(await db.query('SELECT count(*) AS n FROM rain_tree.'+table)).rows[0].n;return r;}
  const before=await counts(env.db),objectCount=env.objects.size;
  const snapshot=Buffer.from(await (await env.db.dumpDataDir('gzip')).arrayBuffer());
  const filename=path.join(directory,'snapshot.enc');fs.writeFileSync(filename,seal(snapshot,env.objects,key),{flag:'wx',mode:0o600});
  // Destroy the live source before loading the on-disk artifact.
  await env.close();closed=true;assert.equal(env.objects.size,0);
  const bytes=fs.readFileSync(filename);assert.throws(()=>open(bytes,randomBytes(32)));
  const corrupt=JSON.parse(bytes.toString());corrupt.data=(corrupt.data[0]==='A'?'B':'A')+corrupt.data.slice(1);assert.throws(()=>open(Buffer.from(JSON.stringify(corrupt)),key));
  const recovered=open(bytes,key);assert.equal(recovered.objects.size,objectCount);
  restored=new PGlite({loadDataDir:new Blob([recovered.database])});await restored.waitReady;
  assert.deepEqual(await counts(restored),before);
  const recoveredApi=createCloudFoundation({encryption,sql:{call:async(op,p)=>(await restored.query(dispatchSql(op,{requestId:randomUUID(),...p}))).rows[0].result},storage:{get:async k=>{if(!recovered.objects.has(k))throw Error('Object unavailable');return recovered.objects.get(k);},put:async(k,v)=>recovered.objects.set(k,Buffer.from(v))},exchangeWechat:async()=>{throw Error('Real WeChat is not tested');}});
  assert.equal((await recoveredApi.tripRoster(token,team,trip.id)).total,1);
  assert.equal((await recoveredApi.getCheckReport(token,team,task.id)).reportId,report.reportId);
  assert.equal((await recoveredApi.getCheckReport(token,team,pending.id,{kind:'pending'})).summary.pendingRows,25);
  assert.equal((await recoveredApi.exportData(token,team,{kind:'roster',tripId:trip.id})).rowCount,1);
  const profiles=await recoveredApi.listCustomers(token,team);assert.ok((await recoveredApi.getCustomer(token,team,profiles.customers[0].id)).documents.length);
  await assert.rejects(recoveredApi.tripRoster(sessions.outsider.token,team,trip.id),{code:'TEAM_ACCESS_DENIED'});
  const missing=[...recovered.objects.keys()].find(k=>k.includes('/'+task.id+'/reports/'));recovered.objects.delete(missing);await assert.rejects(recoveredApi.getCheckReport(token,team,task.id));
  const orphan=(await restored.query("SELECT count(*) AS n FROM rain_tree.trip_participants p LEFT JOIN rain_tree.customers c ON c.team_id=p.team_id AND c.id=p.customer_id LEFT JOIN rain_tree.trips t ON t.team_id=p.team_id AND t.id=p.trip_id WHERE c.id IS NULL OR t.id IS NULL")).rows[0].n;assert.equal(orphan,0);
  return {passed:true,kind:'offline encrypted database + object recovery',sourceClosedBeforeRestore:true,artifactReadFromDisk:true,databaseCountsBefore:before,countsMatchBeforeBusinessReads:true,objectCount,pendingRowsRestored:25,checks:['wrong-key rejected','tamper rejected','customer documents decrypt','roster and report recovered','25 pending rows retained','XLSX export works','outsider denied','missing report object fails','no orphan trip memberships'],productionAccess:false,cloudRecoveryVerified:false,realWechatVerified:false,backupKeyPersisted:false};
 }finally{if(!closed)await env.close();if(restored)await restored.close();key.fill(0);const artifact=path.join(directory,'snapshot.enc');if(fs.existsSync(artifact))fs.unlinkSync(artifact);fs.rmdirSync(directory);}
}
if(require.main===module)drill().then(r=>{const out=path.resolve(__dirname,'../evidence/batch-3');fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'recovery-result.json'),JSON.stringify(r,null,2));console.log(JSON.stringify(r));}).catch(e=>{console.error(e);process.exitCode=1;});
module.exports={drill};
