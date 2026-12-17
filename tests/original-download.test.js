const test=require('node:test'),assert=require('node:assert/strict'),{downloadOriginal}=require('../miniprogram/platform/original-download');
function device(){const files=new Map(),removed=[];return {files,removed,env:{USER_DATA_PATH:'/local'},base64ToArrayBuffer:s=>Uint8Array.from(Buffer.from(s,'base64')).buffer,getFileSystemManager:()=>({writeFile(o){files.set(o.filePath,Buffer.from(o.data));o.success();},appendFile(o){files.set(o.filePath,Buffer.concat([files.get(o.filePath),Buffer.from(o.data)]));o.success();},unlink(o){files.delete(o.filePath);removed.push(o.filePath);}})};}
test('原件下载依次写入实际片段，出错、身份失效或离开均删除临时文件',async()=>{
 const bytes=Buffer.alloc(512*1024+7,55),request={teamId:'team',taskId:'task',id:'file'};let calls=[];
 const api={originalFileChunk:async(t,task,id,index)=>{calls.push(index);return {index,name:'虚构.csv',size:bytes.length,chunkCount:2,base64:bytes.subarray(index*512*1024,(index+1)*512*1024).toString('base64')};}};
 const wx=device(),ready=await downloadOriginal(wx,api,request);assert.deepEqual(calls,[0,1]);assert.deepEqual(wx.files.get(ready.filePath),bytes);assert.equal(ready.name,'虚构.csv');
 const denied=device();let attempted=0;await assert.rejects(downloadOriginal(denied,{originalFileChunk:async(...args)=>{if(attempted++)throw Object.assign(Error('已离队'),{code:'TEAM_ACCESS_DENIED'});return api.originalFileChunk(...args);}},request),{code:'TEAM_ACCESS_DENIED'});assert.equal(denied.files.size,0);assert.equal(denied.removed.length,1);
 const cancelled=device();let stop=false;await assert.rejects(downloadOriginal(cancelled,api,request,{isCancelled:()=>stop,onProgress:()=>{stop=true;}}),/已取消/);assert.equal(cancelled.files.size,0);
 const broken=device();await assert.rejects(downloadOriginal(broken,{originalFileChunk:async()=>({index:0,name:'虚构.csv',size:2,chunkCount:1,base64:'QQ=='})},request),/片段不完整/);assert.equal(broken.files.size,0);
});
