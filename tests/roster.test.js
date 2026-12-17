const test=require('node:test');const assert=require('node:assert/strict');
const XLSX=require('xlsx');const {randomBytes,randomUUID}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const {initialCloudMigration}=require('../scripts/migrate-cloud');const {dispatchSql}=require('../server/platform/cloud-sql');
const {createCloudFoundation}=require('../server/services/cloud-foundation');const {createEncryption}=require('../server/platform/encryption');
const {parseWorkbook}=require('../server/roster/parser');const {parse}=require('../server/roster/parse');
const {createServer}=require('../server');
function workbook(rows,type='xlsx',extra){const b=XLSX.utils.book_new();XLSX.utils.book_append_sheet(b,XLSX.utils.aoa_to_sheet(rows),'客人表');if(extra)XLSX.utils.book_append_sheet(b,XLSX.utils.aoa_to_sheet(extra),'说明');return XLSX.write(b,{type:'buffer',bookType:type});}
test('真实XLSX/XLS/CSV解析：多表、独立表头、前导零、UTF8及GB18030、不执行公式',async()=>{
 for(const type of ['xlsx','xls']){
  const b=workbook([['团期名称','合成团期'],['出发日期','2027-01-01'],['姓名','证件号码','联系电话'],['合成人','00001234','012345678']],type,[['使用说明']]);
  const p=parseWorkbook(b,`test.${type}`);assert.equal(p.sheets.length,2);assert.equal(p.sheets[0].headerRow,3);assert.equal(p.sheets[0].rows[0].cells[1].value,'00001234');assert.equal(p.sheets[0].mapping.documentNumber,1);assert.equal(p.sheets[0].suggestions.tripName,'合成团期');assert.equal(p.sheets[1].recognized,false);
 }
 const csv=parseWorkbook(Buffer.from('姓名,证件号码\n合成人,00001234\n'),'test.csv');assert.equal(csv.sheets[0].rows[0].cells[1].value,'00001234');assert.equal(csv.sheets[0].rows[0].cells[1].numeric,false);
 const gb=Buffer.from('d0d5c3fb2cd6a4bcfebac5c2eb0ad5c5c8fd2c30303030313233340a','hex');assert.equal(parseWorkbook(gb,'gb.csv').sheets[0].mapping.name,0);
 const isolated=await parse(workbook([['姓名','证件号码'],['合成人','TEST']]),'test.xlsx');assert.equal(isolated.sheets[0].rows.length,1);
 assert.throws(()=>parseWorkbook(Buffer.from('wrong format'),'bad.xlsx'),/内容与扩展名/);
 assert.throws(()=>parseWorkbook(Buffer.alloc(20*1024*1024+1),'bad.csv'),/20MB/);
 const forged=Buffer.from(workbook([['姓名','证件号码'],['合成人','TEST']]));const directory=forged.indexOf(Buffer.from('504b0102','hex'));forged.writeUInt32LE(50*1024*1024,directory+24);
 assert.throws(()=>parseWorkbook(forged,'forged.xlsx'),/展开内容过大/);
 const repeated=parseWorkbook(workbook([['中文姓名','身份證字號','護照','性別','备注/日期'],['合成人','TEXT-ID','PTEST','女',''],['中文姓名','身份證字號','護照','性別','备注'],['合成人2','TEXT-ID2','PTEST2','女','']]),'traditional.xlsx').sheets[0];
 assert.equal(repeated.headerRow,1);assert.equal(repeated.mapping.documentNumber,1);assert.equal(repeated.mapping.gender,3);assert.equal(repeated.rows.length,2);
 const literalFormula=parseWorkbook(Buffer.from('姓名,证件号码\n合成人,=1+1\n'),'formula.csv').sheets[0].rows[0].cells[1];assert.equal(literalFormula.value,'=1+1');assert.equal(literalFormula.formula,true);
 const dateBook=XLSX.utils.book_new();dateBook.Workbook={WBProps:{date1904:true}};const dateSheet=XLSX.utils.aoa_to_sheet([['姓名','出生日期','证件号码'],['合成人',{t:'n',v:0,z:'yyyy-mm-dd'},1234567890123456]]);XLSX.utils.book_append_sheet(dateBook,dateSheet,'日期测试');
 const dateRow=parseWorkbook(XLSX.write(dateBook,{type:'buffer',bookType:'xlsx'}),'date.xlsx').sheets[0].rows[0];assert.equal(dateRow.cells[1].value,'1904-01-01');assert.equal(dateRow.cells[2].numeric,true);
});
test('持久上传：分片幂等、密文存储、独立映射、5000上限、隔离记录、跨团队和移除权限',async t=>{
 const db=new PGlite();t.after(()=>db.close());await db.exec(initialCloudMigration());
 const encryption=createEncryption(randomBytes(32).toString('hex'),randomBytes(32).toString('hex'));const objects=new Map();
 const storage={put:async(k,v)=>objects.set(k,Buffer.from(v)),get:async k=>{assert.ok(objects.has(k));return objects.get(k);}};
 const api=createCloudFoundation({sql:{call:async(op,p)=>(await db.query(dispatchSql(op,{requestId:randomUUID(),...p}))).rows[0].result},encryption,storage,exchangeWechat:async code=>({appId:'wx0000000000000000',openid:code})});
 const owner=await api.login('owner'),other=await api.login('other');const team=await api.createTeam(owner.token,{name:'合成上传团队',creationKey:'roster-test-key-01'});
 const bytes=workbook([['姓名','证件号码','证件类型'],['合成有效','00001234','national_id:GB'],['合成护照','PTEST','passport:GB'],['合成缺失','','national_id:CN']]);
 let task=await api.createUpload(owner.token,team.id,{creationKey:'roster-upload-key-01',files:[{name:'synthetic.xlsx',size:bytes.length}]});
 const taskId=task.id,fileId=task.files[0].id;const chunk={index:0,base64:bytes.toString('base64')};
 await assert.rejects(api.getUpload(other.token,team.id,taskId),{code:'TEAM_ACCESS_DENIED'});
 await assert.rejects(api.parseUpload(owner.token,team.id,taskId,fileId),{code:'UPLOAD_INCOMPLETE'});
 await api.uploadChunk(owner.token,team.id,taskId,fileId,chunk);await api.uploadChunk(owner.token,team.id,taskId,fileId,chunk);assert.equal(objects.size,1);
 const different=Buffer.from(bytes);different[50]^=1;await assert.rejects(api.uploadChunk(owner.token,team.id,taskId,fileId,{...chunk,base64:different.toString('base64')}),{code:'CHUNK_CONFLICT'});
 assert.ok([...objects.values()].every(v=>!v.includes(Buffer.from('00001234'))));
 task=await api.parseUpload(owner.token,team.id,taskId,fileId);assert.equal(task.files[0].parsed,true);assert.equal(task.files[0].sheets[0].rowCount,3);
 const body={expectedVersion:task.version,sheets:[{fileId,sheetId:'0',selected:true,mapping:task.files[0].sheets[0].mapping,tripName:'合成团期',departureDate:'2027-01-01',fixedType:''}]};
 const draft=await api.saveUpload(owner.token,team.id,taskId,body);assert.equal(draft.status,'draft');
 await assert.rejects(api.saveUpload(owner.token,team.id,taskId,body,true),{code:'VERSION_CONFLICT'});
 const confirmed=await api.saveUpload(owner.token,team.id,taskId,{...body,expectedVersion:draft.version},true);
 assert.equal(confirmed.status,'confirmed');assert.equal(confirmed.config.recordCount,3);assert.equal(confirmed.config.readyCount,1);assert.equal(confirmed.config.pendingCount,2);
 assert.equal((await db.query('SELECT count(*) FROM rain_tree.customers')).rows[0].count,0);
 assert.equal((await api.listTrips(owner.token,team.id)).trips.length,1);
 assert.equal((await api.listUploads(owner.token,team.id)).tasks.length,1);
 await assert.rejects(api.saveUpload(owner.token,team.id,taskId,{...body,expectedVersion:confirmed.version},true),{code:'UPLOAD_CONFIRMED'});
 const same=await api.createUpload(owner.token,team.id,{creationKey:'roster-upload-key-01',files:[{name:'synthetic.xlsx',size:bytes.length}]});assert.equal(same.id,taskId);
 const logs=await db.query("SELECT action FROM rain_tree.audit_events WHERE action LIKE 'roster:%'");assert.ok(logs.rows.some(x=>x.action==='roster:confirm'));
 const server=createServer({foundation:api});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const base=`http://127.0.0.1:${server.address().port}/v1/teams/${team.id}/uploads`;
  const anonymous=await fetch(base);assert.equal(anonymous.status,401);
  const listing=await fetch(base,{headers:{authorization:`Bearer ${owner.token}`}});assert.equal(listing.status,200);assert.equal((await listing.json()).tasks.length,1);
  const tooLarge=await fetch(`${base}/${taskId}/files/${fileId}/chunk`,{method:'POST',headers:{authorization:`Bearer ${owner.token}`,'content-type':'application/json'},body:JSON.stringify({index:0,base64:'a'.repeat(730000)})});assert.equal(tooLarge.status,413);
 }finally{await new Promise(resolve=>server.close(resolve));}
 async function createParsed(counts){
  const files=counts.map((count,i)=>{const data=Buffer.from('姓名,证件号码\n'+Array.from({length:count},(_,r)=>`合成人${r},TEST${r}`).join('\n'));return {name:`synthetic-${i}.csv`,size:data.length,data};});
  let next=await api.createUpload(owner.token,team.id,{creationKey:`roster-${randomUUID()}`,files:files.map(({name,size})=>({name,size}))});
  for(const f of next.files){const source=files.find(x=>x.name===f.name);for(let i=0;i<f.chunkCount;i++)await api.uploadChunk(owner.token,team.id,next.id,f.id,{index:i,base64:source.data.subarray(i*524288,(i+1)*524288).toString('base64')});next=await api.parseUpload(owner.token,team.id,next.id,f.id);}
  return next;
 }
 const over=await createParsed([2501,2500]);const configure=task=>({expectedVersion:task.version,sheets:task.files.flatMap(f=>f.sheets.map(s=>({fileId:f.id,sheetId:s.id,selected:true,mapping:s.mapping,fixedType:'national_id:CN',tripName:'边界合成团期',departureDate:'2027-01-02'})))});
 await assert.rejects(api.saveUpload(owner.token,team.id,over.id,configure(over),true),{code:'TOO_MANY_RECORDS'});
 const exact=await createParsed([5000]);const incomplete=configure(exact);incomplete.sheets[0].departureDate='2027-02-30';
 await assert.rejects(api.saveUpload(owner.token,team.id,exact.id,incomplete,true),{code:'INVALID_TRIP'});
 const unset=configure(exact);unset.sheets[0].selected=false;const unchecked=await api.saveUpload(owner.token,team.id,exact.id,unset);assert.equal(unchecked.config.sheets[0].selected,false);
 const large=await api.saveUpload(owner.token,team.id,exact.id,configure(unchecked),true);assert.equal(large.config.recordCount,5000);assert.equal(large.config.readyCount,5000);assert.equal(large.tripLinks.length,1);
 assert.equal((await db.query('SELECT count(*) FROM rain_tree.customers')).rows[0].count,0);
 const rollback=await createParsed([1]);
 await db.exec("CREATE FUNCTION rain_tree.reject_roster_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='roster:confirm' THEN RAISE EXCEPTION 'test audit rejection'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_roster_audit BEFORE INSERT ON rain_tree.audit_events FOR EACH ROW EXECUTE FUNCTION rain_tree.reject_roster_audit()");
 await assert.rejects(api.saveUpload(owner.token,team.id,rollback.id,configure(rollback),true),/test audit rejection/);
 assert.equal((await api.getUpload(owner.token,team.id,rollback.id)).status,'draft');assert.equal((await api.getUpload(owner.token,team.id,rollback.id)).tripLinks.length,0);
 await db.exec('DROP TRIGGER reject_roster_audit ON rain_tree.audit_events; DROP FUNCTION rain_tree.reject_roster_audit()');
 await db.query("UPDATE rain_tree.memberships SET status='removed' WHERE team_id=$1 AND user_id=$2",[team.id,owner.userId]);
 await assert.rejects(api.getUpload(owner.token,team.id,taskId),{code:'TEAM_ACCESS_DENIED'});
 assert.equal((await db.query('SELECT count(*) FROM rain_tree.upload_tasks')).rows[0].count,4);
});
