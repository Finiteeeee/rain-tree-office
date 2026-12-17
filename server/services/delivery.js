const {fail}=require('../platform/errors');
const {workbook}=require('./xlsx-export');
const {documentTypeLabel}=require('./document-type-label');
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function id(value){if(!uuid.test(value||''))fail(400,'INVALID_TARGET','请重新选择有效的团期、客户或查重任务');return value;}
const profileFields=['name','typeCode','number','phone','gender','birthDate','nationalityRegion','notes','customerId','tripCount'];
function createDelivery({call,audit,encryption,prepareTrip}){
 const read=(token,teamId,mode,payload={})=>call('delivery',token,{teamId,mode,...payload});
 const record=(token,teamId,targetId,detail)=>read(token,teamId,'audit',{targetId,...audit(teamId,detail)});
 function offset(value=0){if(!Number.isSafeInteger(value)||value<0||value>10000)fail(400,'INVALID_PAGE','分页参数不正确');return value;}
 function customers(teamId,records){if(records.length>10000)fail(400,'EXPORT_TOO_LARGE','客户超过10000位，请按团期分别导出');return records.map(r=>({id:r.id,customerId:r.id,...encryption.decrypt(r.profile_enc,`customer:${teamId}:${r.id}`),tripCount:Number(r.trip_count),documents:r.documents.map(d=>({typeCode:d.type_code,number:encryption.decrypt(d.number_enc,`document:${teamId}:${d.id}`),isPrimary:d.is_primary}))}));}
 // One guest per row, including guests with multiple valid old/new documents.
 function exportRows(list){return list.map(c=>({...c,typeCode:c.documents.map(d=>documentTypeLabel(d.typeCode)).join('\n'),number:c.documents.map(d=>d.number).join('\n')}));}
 return {
  async linkTrip(token,teamId,tripId,body){
   id(tripId);id(body.taskId);id(body.reportId);
   if(!['append','replace'].includes(body.strategy)||!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<1)fail(400,'INVALID_TARGET','请选择追加或完整更新名单，并刷新团期版本');
   const selection=await prepareTrip(token,teamId,body.taskId,body);
   if(body.strategy==='replace'&&(selection.saved!==selection.total||!selection.total||selection.mappingIssues))fail(409,'ROSTER_NOT_READY','所选工作表还有未入库或未识别记录，请先处理完成；也可选择只追加已入库客户');
   const sourceCustomerIds=selection.customerIds;
   const snapshot=await read(token,teamId,'preview',{tripId,taskId:body.taskId,reportId:body.reportId,sourceCustomerIds});
   if(snapshot.version!==body.expectedVersion)fail(409,'VERSION_CONFLICT','团期名单已更新，请刷新后重试');
   return read(token,teamId,'link',{tripId,taskId:body.taskId,reportId:body.reportId,sourceCustomerIds,strategy:body.strategy,expectedVersion:body.expectedVersion,customerIds:snapshot.customerIds,...audit(teamId,{before:snapshot.beforeIds,after:body.strategy==='replace'?snapshot.customerIds:[...new Set(snapshot.beforeIds.concat(snapshot.customerIds))],taskId:body.taskId,reportId:body.reportId,sheetKeys:selection.sheetKeys,strategy:body.strategy})});
  },
  async tripRoster(token,teamId,tripId,page=0){
   offset(page);
   const value=await read(token,teamId,'roster',{tripId:id(tripId),offset:page});
   const list=customers(teamId,value.records);
   await record(token,teamId,tripId,{action:'viewTripRoster',count:list.length});
   return {trip:{id:value.trip.id,name:value.trip.name,departureDate:value.trip.departure_date,rosterVersion:value.trip.roster_version},customers:list.slice(0,50),total:Number(value.total),nextOffset:list.length>50?page+50:null};
  },
  async customerHistory(token,teamId,customerId,page=0){
   offset(page);
   const value=await read(token,teamId,'history',{customerId:id(customerId),offset:page});
   if(value.history.length>10000)fail(400,'EXPORT_TOO_LARGE','参团历史超过单次读取限制，请联系管理员分段查询');
   return {tripCount:Number(value.tripCount),total:Number(value.total),nextOffset:value.history.length>50?page+50:null,history:value.history.slice(0,50).map(h=>({tripId:h.id,tripName:h.name,departureDate:h.departure_date,status:h.status==='active'?'在名单中':'已从名单移除（保留历史）',joinedAt:h.joined_at,removedAt:h.removed_at,sourceTaskId:h.source_task_id}))};
  },
  async exportData(token,teamId,body){
   let rows,defaults,targetId;
   if(body.kind==='roster'){
    const r=await read(token,teamId,'roster',{tripId:id(body.tripId),full:true});targetId=body.tripId;rows=exportRows(customers(teamId,r.records)).map(c=>({...c,tripName:r.trip.name,departureDate:r.trip.departure_date}));defaults=['tripName','departureDate',...profileFields];
   }else if(body.kind==='customers'){
    const r=await read(token,teamId,'customers');rows=exportRows(customers(teamId,r.records));defaults=profileFields;targetId=teamId;
   }else if(body.kind==='history'){
    const r=await read(token,teamId,'history',{customerId:id(body.customerId),full:true});rows=r.history.map(h=>({tripName:h.name,departureDate:h.departure_date,status:h.status==='active'?'在名单中':'已从名单移除（保留历史）',joinedAt:h.joined_at,removedAt:h.removed_at}));defaults=['tripName','departureDate','status','joinedAt','removedAt'];targetId=body.customerId;
   }else fail(400,'INVALID_EXPORT_KIND','请选择最终名单、客户资料或参团历史');
   const value=workbook(body.kind,rows,defaults,body.fields);
   await record(token,teamId,targetId,{action:'export',kind:body.kind,rowCount:rows.length,fields:value.fields});
   return value;
  }
 };
}
module.exports={createDelivery};
