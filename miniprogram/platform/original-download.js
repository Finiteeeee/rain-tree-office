async function downloadOriginal(wx,api,{teamId,taskId,id},{isCancelled=()=>false,onProgress=()=>{}}={}){
 const fs=wx.getFileSystemManager();let filename='';
 const invoke=(method,args)=>new Promise((resolve,reject)=>fs[method]({...args,success:resolve,fail:()=>reject(Error('原文件保存失败，请检查手机空间后重试'))}));
 try{
  let metadata,total=0;
  for(let index=0;!metadata||index<metadata.chunkCount;index++){
   if(isCancelled())throw Error('下载已取消');
   const part=await api.originalFileChunk(teamId,taskId,id,index);if(isCancelled())throw Error('下载已取消');
   if(part.index!==index||!Number.isInteger(part.size)||part.size<1||part.size>20*1024*1024||part.chunkCount!==Math.ceil(part.size/(512*1024))||metadata&&(part.name!==metadata.name||part.size!==metadata.size||part.chunkCount!==metadata.chunkCount))throw Error('原文件信息不一致，请重新下载');
   if(!metadata){metadata=part;const ext=/\.(xlsx|xls|csv)$/i.exec(part.name||'');if(!ext)throw Error('原文件类型不支持');filename=wx.env.USER_DATA_PATH+'/rain-tree-original-'+Date.now()+'-'+Math.random().toString(36).slice(2)+'.'+ext[1].toLowerCase();await invoke('writeFile',{filePath:filename,data:''});}
   const data=wx.base64ToArrayBuffer(part.base64);if(data.byteLength!==Math.min(512*1024,part.size-index*512*1024))throw Error('原文件片段不完整，请重新下载');
   await invoke('appendFile',{filePath:filename,data});total+=data.byteLength;onProgress(index+1,part.chunkCount);
  }
  if(isCancelled())throw Error('下载已取消');if(total!==metadata.size)throw Error('原文件未下载完整');return {filePath:filename,name:metadata.name,size:total};
 }catch(error){if(filename)fs.unlink({filePath:filename,fail(){}});throw error;}
}
module.exports={downloadOriginal};
