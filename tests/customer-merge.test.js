const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {createRemediationEnvironment}=require('../docs/acceptance-report/development-fixes/scripts/environment.cjs');
test('人工主档案合并和撤销保留证件/同团去重/原归属，后续更改阻止撤销',async t=>{
 const env=await createRemediationEnvironment('remediation-stage-7');t.after(()=>env.close());const {api,teamId:team,sessions}=env,token=sessions.creator.token;
 const names=['01-round1-a.xlsx','02-round1-b.xlsx'],files=names.map(name=>({name,bytes:fs.readFileSync(path.resolve(__dirname,'../docs/acceptance-handoff/fixtures',name))}));
 const task=await api.createUpload(token,team,{creationKey:randomUUID(),files:files.map(f=>({name:f.name,size:f.bytes.length}))});
 for(let i=0;i<files.length;i++){const f=task.files.find(f=>f.sourceIndex===i);await api.uploadChunk(token,team,task.id,f.id,{index:0,base64:files[i].bytes.toString('base64')});await api.parseUpload(token,team,task.id,f.id);}
 const report=await api.analyzeUpload(token,team,task.id);await api.archiveCheck(token,team,task.id,{reportId:report.reportId});
 const trip=await api.createTrip(token,team,{name:'合并撤销虚构团期',departureDate:'2027-01-01'});await api.linkTrip(token,team,trip.id,{taskId:task.id,reportId:report.reportId,strategy:'append',expectedVersion:1});
 const roster=await api.tripRoster(token,team,trip.id),master=await api.getCustomer(token,team,roster.customers[0].id),source=await api.getCustomer(token,team,roster.customers[1].id);
 const body=()=>({masterId:master.id,sourceId:source.id,masterVersion:master.version,sourceVersion:source.version,confirmed:true});
 const before=(await env.db.query('SELECT rain_tree.merge_state($1,ARRAY[$2::uuid,$3::uuid])s',[team,master.id,source.id])).rows[0].s;
 await assert.rejects(api.mergeCustomers(token,team,{...body(),confirmed:false}),{code:'INVALID_TARGET'});await assert.rejects(api.mergeCustomers(sessions.outsider.token,team,body()),{code:'TEAM_ACCESS_DENIED'});
 const merged=await api.mergeCustomers(token,team,body());assert.equal((await api.tripRoster(token,team,trip.id)).total,2);const after=await api.getCustomer(token,team,master.id);assert.equal(after.name,master.name);assert.equal(after.documents.length,master.documents.length+source.documents.length);
 assert.equal((await api.searchCustomers(token,team,{kind:'document',query:source.documents[0].number})).customers[0].id,master.id);
 assert.equal((await env.db.query('SELECT status FROM rain_tree.customers WHERE id=$1',[source.id])).rows[0].status,'merged');
 assert.equal((await api.getCustomer(token,team,source.id)).mergedInto,master.id);assert.equal((await api.listCustomerMerges(token,team)).merges[0].sourceName,source.name);
 await assert.rejects(api.undoCustomerMerge(sessions.outsider.token,team,merged.mergeId),{code:'TEAM_ACCESS_DENIED'});
 await api.undoCustomerMerge(token,team,merged.mergeId);assert.equal((await api.tripRoster(token,team,trip.id)).total,3);const restored=(await env.db.query('SELECT rain_tree.merge_state($1,ARRAY[$2::uuid,$3::uuid])s',[team,master.id,source.id])).rows[0].s;
 for(const key of ['documents','participants','receipts','manual'])assert.deepEqual(restored[key],before[key],key+'原归属恢复');
 assert.equal((await api.undoCustomerMerge(token,team,merged.mergeId)).status,'already-undone');
 master.version=(await api.getCustomer(token,team,master.id)).version;source.version=(await api.getCustomer(token,team,source.id)).version;
 const again=await api.mergeCustomers(token,team,body()),edited=await api.getCustomer(token,team,master.id);await api.updateCustomer(token,team,master.id,{name:edited.name,notes:'合并后新备注，不能被撤销覆盖',expectedVersion:edited.version});
 await assert.rejects(api.undoCustomerMerge(token,team,again.mergeId),{code:'VERSION_CONFLICT'});assert.equal((await api.getCustomer(token,team,master.id)).notes,'合并后新备注，不能被撤销覆盖');
 const logs=await api.listAudit(token,team);assert.ok(logs.events.some(e=>e.action==='customer:merge'));assert.ok(logs.events.some(e=>e.action==='customer:undo'));
 const critical=(await env.db.query("SELECT count(*)n FROM rain_tree.audit_events WHERE team_id=$1 AND action IN('customer:merge','customer:undo') AND retention_class='critical'",[team])).rows[0].n;assert.equal(critical,3);
});
test('连续合并可按逆序撤销；并发旧版本和审计失败不能留下半合并',async t=>{
 const env=await createRemediationEnvironment('remediation-stage-7');t.after(()=>env.close());const {api,teamId:team,sessions}=env,token=sessions.creator.token;
 const people=[];for(let i=0;i<3;i++)people.push(await api.createCustomer(token,team,{name:'合并边界虚构'+i,documents:[{typeCode:'passport:GB',number:'MERGE-EDGE-'+i,isPrimary:true}]}));
 async function body(source){const a=await api.getCustomer(token,team,people[0].id),b=await api.getCustomer(token,team,source.id);return {masterId:a.id,sourceId:b.id,masterVersion:a.version,sourceVersion:b.version,confirmed:true};}
 const b1=await body(people[1]),b2=await body(people[2]);const race=await Promise.allSettled([api.mergeCustomers(token,team,b1),api.mergeCustomers(token,team,b2)]);assert.equal(race.filter(r=>r.status==='fulfilled').length,1);assert.equal(race.find(r=>r.status==='rejected').reason.code,'VERSION_CONFLICT');await api.undoCustomerMerge(token,team,race.find(r=>r.status==='fulfilled').value.mergeId);
 const first=await api.mergeCustomers(token,team,await body(people[1])),second=await api.mergeCustomers(token,team,await body(people[2]));await api.undoCustomerMerge(token,team,second.mergeId);await api.undoCustomerMerge(token,team,first.mergeId);
 for(const person of people){const c=await api.getCustomer(token,team,person.id);assert.equal(c.documents.length,1);assert.equal(c.mergedInto,null);}
 const before=await body(people[1]);await env.db.exec("CREATE FUNCTION rain_tree.merge_audit_fail()RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.action='customer:merge' THEN RAISE EXCEPTION 'blocked merge audit';END IF;RETURN NEW;END$$;CREATE TRIGGER merge_audit_fail BEFORE INSERT ON rain_tree.audit_events FOR EACH ROW EXECUTE FUNCTION rain_tree.merge_audit_fail()");
 await assert.rejects(api.mergeCustomers(token,team,before),/blocked merge audit/);assert.equal((await api.getCustomer(token,team,people[0].id)).version,before.masterVersion);assert.equal((await api.getCustomer(token,team,people[1].id)).documents.length,1);
});
