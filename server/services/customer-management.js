const {randomUUID}=require('node:crypto'),{fail}=require('../platform/errors'),{customerInput,profileInput}=require('./foundation');
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function createCustomerManagement({call,audit,encryption,getCustomer}){
 async function current(token,teamId,customerId,version){if(!uuid.test(customerId||''))fail(404,'CUSTOMER_NOT_FOUND','客户不存在');if(!Number.isSafeInteger(version)||version<1)fail(400,'INVALID_VERSION','请重新打开客户资料后再操作');const value=await getCustomer(token,teamId,customerId);if(value.mergedInto)fail(409,'VERSION_CONFLICT','此档案已合并，请打开主档案后操作');if(value.version!==version)fail(409,'VERSION_CONFLICT','资料已更新，请重新打开客户核对后修改');return value;}
 return {
  async updateCustomer(token,teamId,customerId,body){
   const before=await current(token,teamId,customerId,body.expectedVersion);
   const profile=profileInput({...before,...body});
   return call('customerManagement',token,{teamId,customerId,mode:'profile',expectedVersion:body.expectedVersion,profileEnc:encryption.encrypt(profile,`customer:${teamId}:${customerId}`),...audit(teamId,{before:Object.fromEntries(Object.keys(profile).map(k=>[k,before[k]||''])),after:profile})});
  },
  async manageDocument(token,teamId,customerId,body){
   const before=await current(token,teamId,customerId,body.expectedVersion);let payload,after;
   if(body.action==='add'){
    const {documents}=customerInput({name:before.name||'未填写姓名',documents:[{typeCode:body.typeCode,number:body.number,isPrimary:true}]});const document=documents[0],documentId=randomUUID();
    payload={mode:'addDocument',documentId,typeCode:document.typeCode,numberHash:encryption.documentHash(teamId,document.typeCode,document.number),numberEnc:encryption.encrypt(document.number,`document:${teamId}:${documentId}`),isPrimary:body.isPrimary!==false};after={documentId,...document,isPrimary:payload.isPrimary};
   }else{
    if(!['primary','invalidate'].includes(body.action)||!uuid.test(body.documentId||'')||!before.documents.some(d=>d.id===body.documentId&&d.status==='valid'))fail(400,'INVALID_TARGET','请选择有效证件');
    payload={mode:body.action,documentId:body.documentId};after={action:body.action,documentId:body.documentId};
   }
   return call('customerManagement',token,{teamId,customerId,expectedVersion:body.expectedVersion,...payload,...audit(teamId,{before:{documents:before.documents},after})});
  },
  async listAudit(token,teamId,offset=0,beforeTime){
   if(!Number.isSafeInteger(offset)||offset<0||offset>1000000)fail(400,'INVALID_PAGE','分页参数不正确');
   if(beforeTime&&(!Number.isFinite(Date.parse(beforeTime))||beforeTime.length>40))fail(400,'INVALID_PAGE','日志分页时间无效');
   const value=await call('customerManagement',token,{teamId,mode:'logs',offset,...(beforeTime?{beforeTime}:{})});
   const events=value.records.slice(0,50).map(r=>({id:r.id,actorId:r.actor_id,actor:r.display_name||'未设置称呼的成员',action:r.action,targetId:r.target_id,createdAt:r.created_at,detail:encryption.decrypt(r.detail_enc,`audit:${teamId}:${r.id}`)}));
   await call('customerManagement',token,{teamId,mode:'logRead',...audit(teamId,{action:'viewAudit',offset,beforeTime:value.snapshotTime,readCount:events.length})});
   return {events,snapshotTime:value.snapshotTime,nextOffset:value.records.length>50?offset+50:null};
  }
 };
}
module.exports={createCustomerManagement};
