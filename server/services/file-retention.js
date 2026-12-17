const {createHash}=require('node:crypto'),{fail}=require('../platform/errors');
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i,CHUNK_BYTES=512*1024;
function createFileRetention({call,audit,encryption,storage}){
 const scope=(team,task,file,part)=>`upload:${team}:${task}:${file}:${part}`;
 return {
  async fileRetention(token,teamId,{offset=0,all=false,beforeTime}={}){
   if(!Number.isSafeInteger(offset)||offset<0||offset>1000000||typeof all!=='boolean'||beforeTime&&(!Number.isFinite(Date.parse(beforeTime))||beforeTime.length>40))fail(400,'INVALID_PAGE','文件列表分页参数不正确');
   const r=await call('fileRetention',token,{teamId,mode:'list',offset,all,...(beforeTime?{beforeTime}:{})});
   return {files:r.records.slice(0,50).map(f=>({id:f.id,taskId:f.task_id,name:encryption.decrypt(f.name_enc,scope(teamId,f.task_id,f.id,'name')),size:f.size,complete:Number(f.uploaded_chunks)===f.chunk_count,createdAt:f.created_at,retainUntil:f.retain_until})),dueCount:r.dueCount,overdueCount:r.overdueCount,snapshotTime:r.snapshotTime,nextOffset:r.records.length>50?offset+50:null,automaticDeletion:false};
  },
  async originalFileChunk(token,teamId,taskId,fileId,index){
   if(!uuid.test(taskId||'')||!uuid.test(fileId||'')||!Number.isInteger(index)||index<0||index>=40)fail(400,'INVALID_CHUNK','原文件片段参数无效');
   const {file:f}=await call('fileRetention',token,{teamId,mode:'file',taskId,fileId});
   if(Object.keys(f.manifest).length!==f.chunk_count)fail(409,'UPLOAD_INCOMPLETE','原文件尚未上传完整，请先恢复上传');
   if(index>=f.chunk_count)fail(400,'INVALID_CHUNK','原文件片段超出范围');
   if(!storage)fail(503,'STORAGE_NOT_CONFIGURED','原文件存储尚未配置');
   const digest=f.manifest[index];if(!/^[a-f0-9]{64}$/.test(digest||''))throw Error('Invalid original manifest');
   const encrypted=(await storage.get(`rain-tree/roster/${teamId}/${fileId}/chunks/${index}/${digest}`)).toString('utf8');
   const bytes=Buffer.from(encryption.decrypt(encrypted,scope(teamId,taskId,fileId,`chunk:${index}`)),'base64');
   if(bytes.length!==Math.min(CHUNK_BYTES,f.size-index*CHUNK_BYTES)||createHash('sha256').update(bytes).digest('hex')!==digest)throw Error('Original file integrity check failed');
   const name=encryption.decrypt(f.name_enc,scope(teamId,taskId,fileId,'name'));
   // Recheck current membership and durably audit before releasing decrypted data.
   await call('fileRetention',token,{teamId,mode:'audit',taskId,fileId,...audit(teamId,{taskId,fileId,fileName:name,chunk:index,totalChunks:f.chunk_count})});
   return {name,size:f.size,index,chunkCount:f.chunk_count,base64:bytes.toString('base64'),digest};
  }
 };
}
module.exports={createFileRetention};
