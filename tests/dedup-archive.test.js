const test=require('node:test'),assert=require('node:assert/strict');
const {normalizeBirthDate,mergeProfile,mergeProfileDetail}=require('../server/services/dedup-archive');

test('并发资料变化被数据库拒绝后重新核对，回执不能把新增冲突继续报成0待核实',async()=>{
 const {createArchiveService}=require('../server/services/dedup-archive');
 let changed=false;
 const report={id:'report',groups:[{id:'g1',rowIds:['r1']}],rows:[{id:'r1',name:'合成客人',number:'TEST-1',numberHash:'hash',typeCode:'national_id:GB',warnings:[],profile:{name:'合成客人',phone:'new'},fileName:'synthetic.csv',sheetName:'Sheet1',rowNumber:2}]};
 const service=createArchiveService({loadReport:async()=>({record:{id:'report',savedHashes:[]},report}),audit:()=>({}),encryption:{documentHash:()=>'',encrypt:v=>v,decrypt:v=>v},call:async op=>{
  if(op==='dedupLookup')return {customers:[{numberHash:'hash',customerId:'customer',version:1,profileEnc:{name:'合成客人',phone:changed?'other':'new'}}]};
  if(op==='dedupArchive'){changed=true;return {results:[{status:'conflict'}]};}
  throw Error('Unexpected operation');
 }});
 const outcome=await service.archiveCheck('token','team','task',{reportId:'report'});
 assert.equal(outcome.conflicts,1);assert.equal(outcome.pendingRows,1);assert.equal(outcome.issueCount,1);
 assert.match(outcome.issues[0].reason,/联系电话不一致/);
});
test('出生日期接受明确的点号/斜杠/中文年月日，严格检查日期而不猜测歧义',()=>{
 for(const v of ['1980.06.18','1980/6/18','1980-6-18','1980年6月18日','１９８０．０６．１８'])assert.equal(normalizeBirthDate(v),'1980-06-18');
 assert.equal(normalizeBirthDate('2000.02.29'),'2000-02-29');
 for(const v of ['1980.02.30','1900.02.29','80.6.18','06/18/1980','43831','1980.6/18'])assert.equal(normalizeBirthDate(v),null);
 assert.equal(normalizeBirthDate(''),'');
 assert.equal(mergeProfile({birthDate:'1980-06-18'},{birthDate:'1980.06.18'}).birthDate,'1980-06-18');
});
test('入库失败说明具体字段、新旧值及限制，不使用泛化资料冲突',()=>{
 assert.match(mergeProfileDetail({}, {birthDate:'1980.02.30'}).error,/出生日期.*1980.02.30.*完整年月日/);
 assert.match(mergeProfileDetail({phone:'123'},{phone:'456'}).error,/联系电话.*已有“123”.*本次“456”/);
 assert.match(mergeProfileDetail({}, {phone:'1'.repeat(41)}).error,/联系电话超过40字.*41字/);
 assert.equal(mergeProfile({phone:'123'},{phone:'456'}),null);
});
