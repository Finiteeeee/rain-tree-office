const {fail}=require('../platform/errors');
const {normalizeDocumentNumber}=require('../../miniprogram/shared/domain/identity');
const normalize=value=>String(value||'').normalize('NFKC').replace(/\s/g,'').toUpperCase();
const {nameSearch}=require('./name-matching');
function createWorkbench({call,encryption,storage}){
 return {
  async searchCustomers(token,teamId,body={}){
   if(!['name','document'].includes(body.kind)||typeof body.query!=='string'||!body.query.trim()||body.query.length>128)fail(400,'INVALID_INPUT','请输入姓名或证件号码');
   if(body.cursor&&!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(body.cursor))fail(400,'INVALID_PAGE','搜索分页无效');
   let hashes;if(body.kind==='document'){const r=await call('workbench',token,{teamId,mode:'types'});hashes=r.types.map(type=>encryption.documentHash(teamId,type,normalizeDocumentNumber(body.query)));}
   const customers=[];let afterId=body.cursor||null,more=false,scanned=0;
   do{
    const {records}=await call('workbench',token,{teamId,mode:'search',afterId,...(hashes?{hashes}:{})});more=records.length>200;
    for(const row of records.slice(0,200)){
     afterId=row.id;scanned++;const profile=encryption.decrypt(row.profile_enc,`customer:${teamId}:${row.id}`);
     if(body.kind==='document'||nameSearch(body.query,profile.name))customers.push({id:row.id,name:profile.name||'未填写姓名',version:row.version,createdAt:row.created_at});
     if(customers.length===50)return {customers,nextOffset:row.id,scanLimited:false};
    }
    if(!more)break;
   }while(scanned<1000);
   return {customers,nextOffset:more?afterId:null,scanLimited:more};
  },
  async listUploads(token,teamId,offset=0){
   if(!Number.isSafeInteger(offset)||offset<0||offset>1000000)fail(400,'INVALID_PAGE','分页参数不正确');
   const {tasks}=await call('workbench',token,{teamId,mode:'history',offset});
   const readTask=async task=>{
    const files=task.files.map(f=>encryption.decrypt(f.nameEnc,`upload:${teamId}:${task.id}:${f.id}:name`));
    const output={id:task.id,status:task.status,created_at:task.created_at,files,trips:task.trips||[],uploader:task.uploader||'未设置姓名的成员',statusLabel:'上传或解析未完成',remainingRows:null,totalRows:null,savedRows:null};
    if(!task.report_id){if(task.files.length&&task.files.every(f=>f.parsed))output.statusLabel='已解析，待查重';return output;}
    if(task.report_version!==task.version){output.statusLabel='字段已调整，需重新查重';return output;}
    try{
     if(!storage)throw Error('No report storage');
     const reference=encryption.decrypt(task.reference_enc,`dedup:${teamId}:${task.report_id}:reference`);
     const bytes=await storage.get(`rain-tree/roster/${teamId}/${task.id}/reports/${reference}`);
     const report=encryption.decrypt(bytes.toString(),`dedup:${teamId}:${task.report_id}:report`),rows=new Map(report.rows.map(r=>[r.id,r])),saved=new Set(task.saved_hashes||[]);
     const done=new Set();for(const g of report.groups.filter(g=>!g.nameCandidate))if(g.rowIds.some(id=>saved.has(rows.get(id)?.numberHash))||saved.has(encryption.documentHash(teamId,'manual-row',`${report.id}:${g.id}`)))for(const id of g.rowIds)done.add(id);
     const review=new Set();for(const group of report.groups.filter(g=>!g.nameCandidate))if(report.reviewOriginal?.[group.id]?.length||group.rowIds.some(id=>rows.get(id)?.pending))for(const id of group.rowIds)if(!done.has(id))review.add(id);
     Object.assign(output,{totalRows:report.rows.length,savedRows:done.size,remainingRows:report.rows.length-done.size,reviewRows:review.size,statusLabel:!report.rows.length?'未识别到名单，请核对字段':done.size===report.rows.length?'已处理完成':done.size?'部分处理，待继续':'待处理'});
    }catch{output.statusLabel='报告暂不可读，请打开核对';}
    return output;
   };
   const result=[];for(let i=0;i<Math.min(tasks.length,50);i+=3)result.push(...await Promise.all(tasks.slice(i,Math.min(i+3,50)).map(readTask)));
   return {tasks:result,nextOffset:tasks.length>50?offset+50:null};
  }
 };
}
module.exports={createWorkbench};
