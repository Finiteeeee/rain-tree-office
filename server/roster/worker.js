const { parentPort,workerData }=require('node:worker_threads');
try { const {parseWorkbook}=require('./parser'); parentPort.postMessage({value:parseWorkbook(Buffer.from(workerData.buffer),workerData.name)}); }
catch(e) { parentPort.postMessage({error:e.code || 'PARSE_FAILED',message:e.code?e.message:'文件解析失败，请检查格式或拆分后重试'}); }
