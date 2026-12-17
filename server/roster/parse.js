const {Worker}=require('node:worker_threads');
function parse(buffer,name) {
  return new Promise((resolve,reject)=>{
    const worker=new Worker(require.resolve('./worker'),{workerData:{buffer,name},resourceLimits:{maxOldGenerationSizeMb:96}});
    let settled=false;
    const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);worker.terminate();error?reject(error):resolve(value);};
    const timer=setTimeout(()=>finish(Object.assign(new Error('文件解析超时，请拆分文件后重试'),{code:'PARSE_TIMEOUT'})),12000);
    worker.once('message',r=>finish(r.error?Object.assign(new Error(r.message),{code:r.error}):null,r.value));
    worker.once('error',()=>finish(Object.assign(new Error('文件过于复杂或解析资源不足，请拆分后重试'),{code:'PARSE_FAILED'})));
    worker.once('exit',code=>{if(!settled)finish(Object.assign(new Error('解析进程中断，请重试或拆分文件'),{code:'PARSE_FAILED'}));});
  });
}
module.exports={parse};
