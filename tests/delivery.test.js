const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),XLSX=require('xlsx');
const {randomUUID}=require('node:crypto');
const {createRemediationEnvironment}=require('../docs/acceptance-report/development-fixes/scripts/environment.cjs');
const {workbook}=require('../server/services/xlsx-export');
const {createServer}=require('../server');
function decode(value){return XLSX.utils.sheet_to_json(XLSX.read(Buffer.from(value.base64,'base64'),{type:'buffer'}).Sheets['名单'],{defval:''});}
test('批次二：真实SQL导出、完整审核范围、团期幂等/移除历史/权限及HTTP',async t=>{
 const env=await createRemediationEnvironment('remediation-stage-4');t.after(()=>env.close());
 const api=env.api,token=env.sessions.creator.token,team=env.teamId;
 async function upload(names){const files=names.map(name=>({name,bytes:fs.readFileSync(path.resolve(__dirname,'../docs/acceptance-handoff/fixtures',name))}));let task=await api.createUpload(token,team,{creationKey:randomUUID(),files:files.map(f=>({name:f.name,size:f.bytes.length}))});for(let i=0;i<files.length;i++){await api.uploadChunk(token,team,task.id,task.files.find(f=>f.sourceIndex===i).id,{index:0,base64:files[i].bytes.toString('base64')});await api.parseUpload(token,team,task.id,task.files.find(f=>f.sourceIndex===i).id);}return {task,report:await api.analyzeUpload(token,team,task.id)};}
 const a=await upload(['01-round1-a.xlsx','02-round1-b.xlsx']);
 assert.equal((await api.exportCheck(token,team,a.task.id,{kind:'report',reportId:a.report.reportId})).rowCount,4);
 assert.equal((await api.exportCheck(token,team,a.task.id,{kind:'duplicates'})).rowCount,2);
 assert.equal((await api.exportCheck(token,team,a.task.id,{kind:'pending'})).rowCount,0);
 const trip=await api.createTrip(token,team,{name:'批次二虚构团期',departureDate:'2026-12-01'});
 let roster=await api.tripRoster(token,team,trip.id);assert.equal(roster.customers.length,0);
 const link=()=>api.linkTrip(token,team,trip.id,{taskId:a.task.id,reportId:a.report.reportId,strategy:'append',expectedVersion:roster.trip.rosterVersion});
 await assert.rejects(link(),{code:'INVALID_TARGET'});
 await api.archiveCheck(token,team,a.task.id,{reportId:a.report.reportId});
 assert.equal((await api.listTrips(token,team)).trips.length,3,'保存客户不会自动新增团期');
 await link();roster=await api.tripRoster(token,team,trip.id);assert.equal(roster.customers.length,3);assert.ok(roster.customers.every(c=>c.tripCount===1));
 await link();roster=await api.tripRoster(token,team,trip.id);assert.equal(roster.customers.length,3);
 assert.ok((await api.listUploads(token,team)).tasks.find(t=>t.id===a.task.id).trips.some(t=>t.name==='批次二虚构团期'));
 const allIds=roster.customers.map(c=>c.id);
 const exported=decode(await api.exportData(token,team,{kind:'roster',tripId:trip.id,fields:['name','number','tripName']}));assert.equal(exported.length,3);assert.equal(Object.keys(exported[0]).length,3);
 const split=await api.createTrip(token,team,{name:'分工作表虚构团期',departureDate:'2026-12-02'});
 const sheetKey=a.report.settings.find(s=>s.fileName==='01-round1-a.xlsx').key;
 await api.linkTrip(token,team,split.id,{taskId:a.task.id,reportId:a.report.reportId,strategy:'append',expectedVersion:1,sheetKeys:[sheetKey]});
 assert.equal((await api.tripRoster(token,team,split.id)).total,2,'多文件分团只纳入指定工作表客户');
 await assert.rejects(api.linkTrip(token,team,split.id,{taskId:a.task.id,reportId:a.report.reportId,strategy:'append',expectedVersion:2,sheetKeys:['fake']}),{code:'INVALID_MAPPING'});
 await assert.rejects(api.linkTrip(token,team,trip.id,{taskId:a.task.id,reportId:a.report.reportId,strategy:'append',expectedVersion:1}),{code:'VERSION_CONFLICT'});
 const b=await upload(['03-round2-a.csv','04-round2-b.csv']);await api.archiveCheck(token,team,b.task.id,{reportId:b.report.reportId});
 await api.linkTrip(token,team,trip.id,{taskId:b.task.id,reportId:b.report.reportId,strategy:'replace',expectedVersion:roster.trip.rosterVersion});
 roster=await api.tripRoster(token,team,trip.id);assert.equal(roster.customers.length,2);
 const removed=allIds.find(id=>!roster.customers.some(c=>c.id===id)),history=await api.customerHistory(token,team,removed);assert.equal(history.tripCount,0);assert.match(history.history[0].status,/移除/);assert.ok(history.history[0].removedAt);
 assert.equal(decode(await api.exportData(token,team,{kind:'history',customerId:removed})).length,1);
 const second=await api.createTrip(token,team,{name:'批次二第二团',departureDate:'2027-01-01'});
 await api.linkTrip(token,team,second.id,{taskId:b.task.id,reportId:b.report.reportId,strategy:'append',expectedVersion:1});
 assert.equal((await api.customerHistory(token,team,roster.customers[0].id)).tripCount,roster.customers[0].tripCount+1);
 const pending=await upload(['15-over20-issues.csv']);
 await assert.rejects(api.linkTrip(token,team,trip.id,{taskId:pending.task.id,reportId:pending.report.reportId,strategy:'replace',expectedVersion:roster.trip.rosterVersion}),{code:'ROSTER_NOT_READY'});
 let p=await api.exportCheck(token,team,pending.task.id,{kind:'pending'});assert.equal(p.rowCount,25);assert.ok(decode(p).every(r=>r['待处理原因']));
 await api.archiveCheck(token,team,pending.task.id,{reportId:pending.report.reportId,manual:true,groupId:pending.report.groups[0].id});
 p=await api.exportCheck(token,team,pending.task.id,{kind:'pending'});assert.equal(p.rowCount,24);
 const partialTrip=await api.createTrip(token,team,{name:'仅追加已入库虚构客人',departureDate:'2027-02-01'});
 await api.linkTrip(token,team,partialTrip.id,{taskId:pending.task.id,reportId:pending.report.reportId,strategy:'append',expectedVersion:1});
 assert.equal((await api.tripRoster(token,team,partialTrip.id)).total,1,'异常不得混入最终名单');
 const profiles=await api.exportData(token,team,{kind:'customers'});assert.ok(profiles.rowCount>=4);
 await assert.rejects(api.exportData(env.sessions.outsider.token,team,{kind:'customers'}),{code:'TEAM_ACCESS_DENIED'});
 await assert.rejects(api.tripRoster(env.sessions.outsider.token,team,trip.id),{code:'TEAM_ACCESS_DENIED'});
 await assert.rejects(api.customerHistory(env.sessions.outsider.token,team,removed),{code:'TEAM_ACCESS_DENIED'});
 await assert.rejects(api.exportCheck(env.sessions.outsider.token,team,a.task.id,{kind:'report'}),{code:'TEAM_ACCESS_DENIED'});
 await assert.rejects(api.exportData(token,team,{kind:'roster',tripId:trip.id,fields:['secret']}),{code:'INVALID_EXPORT_FIELDS'});
 await assert.rejects(api.tripRoster(token,env.externalTeamId,trip.id),{code:'TEAM_ACCESS_DENIED'});
 await assert.rejects(api.customerHistory(token,team,removed,-1),{code:'INVALID_PAGE'});
 const member=env.sessions.member;assert.equal((await api.tripRoster(member.token,team,trip.id)).total,2);
 const state=await api.getTeam(token,team);await api.removeMember(token,team,{userId:member.userId,expectedVersion:state.version});
 await assert.rejects(api.exportData(member.token,team,{kind:'customers'}),{code:'TEAM_ACCESS_DENIED'});
 // Audit failure must roll back membership changes, not report a successful roster update.
 const beforeFailure=await api.tripRoster(token,team,trip.id);
 await env.db.exec("CREATE FUNCTION rain_tree.delivery_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'delivery audit failure'; END $$; CREATE TRIGGER delivery_audit_failure BEFORE INSERT ON rain_tree.audit_events FOR EACH STATEMENT EXECUTE FUNCTION rain_tree.delivery_audit_failure()");
 await assert.rejects(api.linkTrip(token,team,trip.id,{taskId:a.task.id,reportId:a.report.reportId,strategy:'append',expectedVersion:beforeFailure.trip.rosterVersion}),/delivery audit failure/);
 assert.equal((await env.db.query('SELECT roster_version FROM rain_tree.trips WHERE id=$1',[trip.id])).rows[0].roster_version,beforeFailure.trip.rosterVersion);
 assert.equal((await env.db.query("SELECT count(*)FROM rain_tree.trip_participants WHERE trip_id=$1 AND status='active'",[trip.id])).rows[0].count,2);
 await env.db.exec('DROP TRIGGER delivery_audit_failure ON rain_tree.audit_events; DROP FUNCTION rain_tree.delivery_audit_failure()');
 const audits=await env.db.query("SELECT action FROM rain_tree.audit_events WHERE team_id=$1 AND action IN('updateTripRoster','exportOrViewRoster')",[team]);assert.ok(audits.rows.length>=10);
 // All new routes use actual HTTP handlers, not static success objects.
 const server=createServer({foundation:api});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));const base='http://127.0.0.1:'+server.address().port;
 for(const [route,method,body]of [[`trips/${trip.id}/roster`,'GET'],[`customers/${removed}/history`,'GET'],['exports','POST',{kind:'roster',tripId:trip.id}],[`uploads/${a.task.id}/export`,'POST',{kind:'report'}],[`trips/${partialTrip.id}/roster`,'POST',{taskId:pending.task.id,reportId:pending.report.reportId,strategy:'append',expectedVersion:2}]]){const res=await fetch(base+'/v1/teams/'+team+'/'+route,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});assert.equal(res.status,200);assert.ok(await res.json());}
});
test('XLSX preserves IDs and untrusted formula-like strings; fields and empty results',()=>{
 const value=workbook('test',[{name:'=HYPERLINK("x")',number:'001234567890123456789',phone:'+123',notes:'@SUM(1)'}],['name','number','phone','notes']);
 const sheet=XLSX.read(Buffer.from(value.base64,'base64'),{type:'buffer'}).Sheets['名单'];for(const cell of ['A2','B2','C2','D2']){assert.equal(sheet[cell].t,'s');assert.equal(sheet[cell].f,undefined);}assert.equal(sheet.B2.v,'001234567890123456789');assert.equal(workbook('empty',[],['name']).rowCount,0);assert.throws(()=>workbook('bad',[],['name'],[]),{code:'INVALID_EXPORT_FIELDS'});
});
test('名单和参团历史跨50条分页，导出全量且多证件客户仍只有一行',async t=>{
 const env=await createRemediationEnvironment('remediation-stage-4');t.after(()=>env.close());const api=env.api,token=env.sessions.creator.token,team=env.teamId;
 const trip=await api.createTrip(token,team,{name:'分页边界虚构团期',departureDate:'2027-03-01'});
 const bytes=fs.readFileSync(path.resolve(__dirname,'../docs/acceptance-handoff/fixtures/03-round2-a.csv'));
 const task=await api.createUpload(token,team,{creationKey:randomUUID(),files:[{name:'03-round2-a.csv',size:bytes.length}]});
 // Seed only disposable membership rows to exercise pagination, never production SQL.
 let customer;
 for(let i=0;i<52;i++){
  customer=await api.createCustomer(token,team,{name:'分页合成客人'+i,documents:[{typeCode:'passport:GB',number:'PAGING-'+i,isPrimary:true},...(i===51?[{typeCode:'national_id:GB',number:'OLD-PAGING-'+i,isPrimary:true}]:[])]});
  await env.db.query("INSERT INTO rain_tree.trip_participants(team_id,trip_id,customer_id,status,source_task_id) VALUES($1,$2,$3,'active',$4)",[team,trip.id,customer.id,task.id]);
 }
 const first=await api.tripRoster(token,team,trip.id),last=await api.tripRoster(token,team,trip.id,first.nextOffset);
 assert.equal(first.total,52);assert.equal(first.customers.length,50);assert.equal(last.customers.length,2);assert.equal(last.nextOffset,null);assert.equal(new Set(first.customers.concat(last.customers).map(c=>c.id)).size,52);
 const exported=decode(await api.exportData(token,team,{kind:'roster',tripId:trip.id}));assert.equal(exported.length,52);assert.ok(exported.find(r=>r['姓名']==='分页合成客人51')['证件号码'].includes('\n'));
 for(let i=0;i<51;i++){
  const tr=await api.createTrip(token,team,{name:'历史分页虚构'+i,departureDate:'2027-04-01'});
  await env.db.query("INSERT INTO rain_tree.trip_participants(team_id,trip_id,customer_id,status,source_task_id) VALUES($1,$2,$3,'active',$4)",[team,tr.id,customer.id,task.id]);
 }
 const h=await api.customerHistory(token,team,customer.id),h2=await api.customerHistory(token,team,customer.id,h.nextOffset);assert.equal(h.tripCount,52);assert.equal(h.history.length,50);assert.equal(h2.history.length,2);assert.equal(h2.nextOffset,null);
 assert.equal((await api.exportData(token,team,{kind:'history',customerId:customer.id})).rowCount,52);
});
