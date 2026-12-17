const {randomUUID}=require('node:crypto'),{fail}=require('../platform/errors');
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function createCustomerMerge({call,audit,encryption,getCustomer}){
 return {
  async mergeCustomers(token,teamId,body){
   if(!uuid.test(body.masterId||'')||!uuid.test(body.sourceId||'')||body.masterId===body.sourceId||body.confirmed!==true)fail(400,'INVALID_TARGET','请明确选择不同的主档案和待合并档案，并确认合并');
   if(!Number.isSafeInteger(body.masterVersion)||!Number.isSafeInteger(body.sourceVersion))fail(400,'INVALID_VERSION','请重新载入两份档案后确认');
   const master=await getCustomer(token,teamId,body.masterId),source=await getCustomer(token,teamId,body.sourceId);
   if(master.version!==body.masterVersion||source.version!==body.sourceVersion)fail(409,'VERSION_CONFLICT','档案已更新，请核对最新资料后合并');
   const profile={};for(const k of ['name','phone','gender','birthDate','nationalityRegion','notes'])profile[k]=master[k]||source[k]||'';
   const mergeId=randomUUID();
   return call('customerMerge',token,{teamId,mode:'merge',mergeId,masterId:master.id,sourceId:source.id,masterVersion:master.version,sourceVersion:source.version,profileEnc:encryption.encrypt(profile,`customer:${teamId}:${master.id}`),...audit(teamId,{before:{master,source},after:{masterId:master.id,sourceId:source.id,profile,mergeId},rule:'保留主档案非空值，仅补充空值；身份由操作者明确确认'})});
  },
  async undoCustomerMerge(token,teamId,mergeId){if(!uuid.test(mergeId||''))fail(400,'INVALID_TARGET','请选择合并记录');return call('customerMerge',token,{teamId,mode:'undo',mergeId,...audit(teamId,{mergeId,action:'undoMerge',rule:'仅当前数据仍与合并后快照一致时恢复原始归属；后续更改阻止自动撤销'})});},
  async listCustomerMerges(token,teamId,offset=0){if(!Number.isSafeInteger(offset)||offset<0||offset>1000000)fail(400,'INVALID_PAGE','分页参数不正确');const r=await call('customerMerge',token,{teamId,mode:'list',offset});return {merges:r.records.slice(0,50).map(m=>({id:m.id,master_id:m.master_id,source_id:m.source_id,status:m.status,created_at:m.created_at,undone_at:m.undone_at,masterName:encryption.decrypt(m.master_profile_enc,`customer:${teamId}:${m.master_id}`).name||'未填写姓名',sourceName:encryption.decrypt(m.source_profile_enc,`customer:${teamId}:${m.source_id}`).name||'未填写姓名'})),nextOffset:r.records.length>50?offset+50:null};}
 };
}
module.exports={createCustomerMerge};
