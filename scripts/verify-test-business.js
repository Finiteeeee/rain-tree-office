// Real HTTP smoke in a new synthetic team. No original schema or real identities.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{randomUUID,randomBytes,createHash}=require('node:crypto'),XLSX=require('xlsx');
const ENV='example-cloud-env',BASE='https://example.invalid/rain-tree-api-test';
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function seedSql(actors){
 if(actors.length!==3||actors.some(a=>!uuid.test(a.id)||!/^[a-f0-9]{64}$/.test(a.hash)))throw Error('Synthetic identities invalid');
 return `DO $seed$ BEGIN ${actors.map(a=>`INSERT INTO rain_tree_test.users(id,app_id,openid)VALUES('${a.id}','wx0000000000000000','release-smoke-${a.id}');INSERT INTO rain_tree_test.sessions(token_hash,user_id,expires_at)VALUES('${a.hash}','${a.id}',now()+interval '20 minutes');`).join('')} END $seed$;`;
}
function fixture(name,rows){const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['姓名','身份证号码','团名','出发日期'],...rows.map(r=>[...r,'发布验证虚构团','2026-12-20'])]),'客人名单');return {name,bytes:XLSX.write(wb,{type:'buffer',bookType:'xlsx',compression:true})};}
async function revokeSessions(clients,fallback){const results=await Promise.allSettled(clients.map(client=>client.logout().catch(e=>{if(!['SESSION_EXPIRED','UNAUTHORIZED'].includes(e.code))throw e;})));if(results.every(r=>r.status==='fulfilled'))return true;await fallback();return true;}
async function probeRequest(o,onRetry=()=>{},fetchImpl=fetch){
 const safe=o.method==='GET'||o.data?.creationKey||/\/(chunk|parse|check|archive|export|exports|original|trips)$/.test(new URL(o.url).pathname);
 for(let attempt=0;;attempt++){
  let r;try{r=await fetchImpl(o.url,{method:o.method,headers:o.header,body:o.method==='GET'?undefined:JSON.stringify(o.data||{}),signal:AbortSignal.timeout(Math.max(o.timeout||12000,30000))});}
  catch(e){if(safe&&attempt<2){onRetry(e.cause?.code||e.code||'NETWORK_ERROR');await new Promise(resolve=>setTimeout(resolve,500));continue;}o.fail();return;}
  let data;try{data=await r.json();}catch{data={code:'INVALID_RESPONSE'};}o.success({statusCode:r.status,data});return;
 }
}
async function verify(){
 const Client=require('tencentcloud-sdk-nodejs-tcb').tcb.v20180608.Client,c=new Client({credential:require('./cloud-credentials').cliCredentials(ENV),region:'ap-shanghai',profile:{httpProfile:{reqTimeout:30}}});
 const actors=Array.from({length:3},()=>{const token=randomBytes(32).toString('base64url');return {id:randomUUID(),token,hash:createHash('sha256').update(token).digest('hex')};});
 const result={checkedAt:new Date().toISOString(),expectedVersion:require('../server/release').version,target:'rain-tree-api-test',syntheticIdentity:true,realWechatLoginTested:false,originalSchemaAccessed:false,checks:[],sessionsRevoked:false};
 let seeded=false;
 const out=path.resolve(__dirname,'../docs/acceptance-report/development-fixes/evidence/release-042/business.json');
 const save=()=>fs.writeFileSync(out,JSON.stringify(result,null,2));
 const clients=actors.map(actor=>require('../miniprogram/platform/api').createApi({getStorageSync:()=>({token:actor.token,expiresAt:new Date(Date.now()+1200000).toISOString()}),removeStorageSync:()=>{},request:o=>probeRequest(o,code=>{result.transportRetries=(result.transportRetries||0)+1;result.lastTransportCode=code;})},{apiBaseUrl:BASE}));
 try{
  const health=await(await fetch(BASE+'/health',{signal:AbortSignal.timeout(20000)})).json();assert.equal(health.release.version,result.expectedVersion);assert.equal(health.release.deployment,'rain-tree-api-test');result.release=health.release;
  await c.ExecutePGSql({EnvId:ENV,Sql:seedSql(actors)});seeded=true;
  const [owner,member,outsider]=clients,team=await owner.createTeam('发布验证虚构团队-'+randomUUID().slice(0,8),randomUUID()),id=team.id;
  await assert.rejects(outsider.customers(id),{code:'TEAM_ACCESS_DENIED'});
  const invite=await owner.createInvite(id,1,1);await member.joinTeam(invite.inviteToken,'发布验证虚构成员');await assert.rejects(member.createInvite(id,1,1),{code:'ADMIN_REQUIRED'});result.checks.push('真实HTTP团队共享、跨团队和普通成员管理权限拒绝');
  async function upload(files){const task=await owner.createUpload(id,files.map(f=>({name:f.name,size:f.bytes.length})),randomUUID());for(const file of task.files){const source=files[file.sourceIndex];await owner.uploadChunk(id,task.id,file.id,0,source.bytes.toString('base64'));await owner.parseUpload(id,task.id,file.id);}return {task,report:await owner.analyzeUpload(id,task.id)};}
  const a=['虚构客人甲','A123456789'],b=['虚构客人乙','A223456781'];
  const first=await upload([fixture('发布验证A.xlsx',[a]),fixture('发布验证B.xlsx',[a,b])]);assert.equal(first.report.summary.totalRows,3);assert.equal(first.report.summary.pendingRows,0);assert.equal(first.report.summary.duplicateGroups,1);
  await owner.archiveCheck(id,first.task.id,first.report.reportId);assert.equal((await member.customers(id)).customers.length,2);result.checks.push('两份XLSX跨文件重复、正常客户直接保存、同事共享可见');
  const second=await upload([fixture('发布验证后批A.xlsx',[a]),fixture('发布验证后批B.xlsx',[b])]);assert.equal(second.report.summary.historicalCustomerGroups,2);await owner.archiveCheck(id,second.task.id,second.report.reportId);assert.equal((await owner.customers(id)).customers.length,2);result.checks.push('下一批各出现一次仍提示历史客户、重复保存不增档案');
  const trip=await owner.createTrip(id,'发布验证虚构团','2026-12-20');let roster=await owner.tripRoster(id,trip.id);const link=()=>owner.linkTrip(id,trip.id,{taskId:first.task.id,reportId:first.report.reportId,strategy:'append',expectedVersion:roster.trip.rosterVersion});await link();roster=await owner.tripRoster(id,trip.id);await link();roster=await owner.tripRoster(id,trip.id);assert.equal(roster.total,2);assert.ok(roster.customers.every(x=>x.tripCount===1));const person=roster.customers[0];assert.equal((await owner.customerHistory(id,person.id)).tripCount,1);result.checks.push('真实团期名单、重复追加同团只计一次及参团历史');
  for(const kind of ['report','duplicates','pending']){const x=await owner.exportCheck(id,first.task.id,{kind,reportId:first.report.reportId});assert.equal(x.rowCount,{report:3,duplicates:2,pending:0}[kind]);assert.ok(XLSX.read(Buffer.from(x.base64,'base64'),{type:'buffer'}).Sheets['名单']);}
  for(const [kind,extra,count]of [['customers',{},2],['roster',{tripId:trip.id},2],['history',{customerId:person.id},1]]){const x=await owner.exportData(id,{kind,...extra});assert.equal(x.rowCount,count);assert.ok(XLSX.read(Buffer.from(x.base64,'base64'),{type:'buffer'}).Sheets['名单']);}result.checks.push('六类XLSX经真实服务生成且可重新读取');
  const exception=await upload([{name:'发布验证异常.csv',bytes:Buffer.from('姓名,身份证号码\n虚构异常客人,TEST-ONLY\n')}]);assert.equal(exception.report.summary.pendingRows,1);await owner.archiveCheck(id,exception.task.id,exception.report.reportId,{manual:true,groupId:exception.report.groups[0].id});assert.equal((await owner.checkReport(id,exception.task.id)).summary.pendingRows,0);assert.equal((await owner.customers(id)).customers.length,3);result.checks.push('CSV异常可见、手动入库持久化、待处理数归零');
  const original=await owner.originalFileChunk(id,first.task.id,first.task.files[0].id,0);assert.ok(original);const logs=await owner.audit(id);assert.ok(logs.events.length>0);result.checks.push('原件授权读取及真实操作日志');
  const snapshot=await owner.team(id);await owner.removeMember(id,actors[1].id,snapshot.version);await assert.rejects(member.customers(id),{code:'TEAM_ACCESS_DENIED'});await assert.rejects(member.exportData(id,{kind:'customers'}),{code:'TEAM_ACCESS_DENIED'});await owner.revokeInvite(id,invite.id);result.checks.push('移除成员后客户及导出立即拒绝，邀请撤销');
  result.passed=true;
 }catch(error){result.passed=false;result.failedCode=error.code||'BUSINESS_SMOKE_FAILED';throw error;}
 finally{if(seeded){
  // Revoke through the real logout API; do not physically remove session history.
  try{result.sessionsRevoked=await revokeSessions(clients,()=>c.ExecutePGSql({EnvId:ENV,Sql:`UPDATE rain_tree_test.sessions SET revoked_at=now() WHERE user_id IN(${actors.map(a=>`'${a.id}'`).join(',')})`}));}catch(error){result.cleanupCode=error.code||'CLEANUP_FAILED';result.sessionsRevoked=false;result.passed=false;}
 }save();}
 if(!result.passed||!result.sessionsRevoked)throw Error('Cloud verification incomplete');return result;
}
if(require.main===module)verify().then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(JSON.stringify({passed:false,code:e.code||'BUSINESS_SMOKE_FAILED',message:e.code?undefined:e.message}));process.exitCode=1;});
module.exports={seedSql,fixture,verify,revokeSessions,probeRequest};
