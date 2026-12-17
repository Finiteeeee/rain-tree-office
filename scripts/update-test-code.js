// Updates existing test code only; never changes configuration or creates resources.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process'),{createHash}=require('node:crypto');
const envId='example-cloud-env',functionName='rain-tree-api-test';
function checkCodeResponse(response){if(response.SCFErrorCode)throw Object.assign(Error(response.SCFErrorMsg||'SCF rejected test code'),{code:response.SCFErrorCode});if(!response.RequestId)throw Error('Missing code update receipt');return response;}
function testUpdatePayload(target,zip){
 if(target.envId!==envId||target.functionName!==functionName||target.release?.deployment!==functionName||target.release.sourceDirty!==false||!/^[a-f0-9]{40}$/.test(target.release.sourceCommit||'')||!/^\d+\.\d+\.\d+$/.test(target.release.version||''))throw Error('Refuse non-test or uncommitted deployment');
 if(!Buffer.isBuffer(zip)||zip.length<4||zip.length>12*1024*1024||zip.readUInt32LE(0)!==0x04034b50)throw Error('Invalid or oversized test code archive');
 const direct=zip.length<=1.5*1024*1024,hash=createHash('sha256').update(zip).digest('hex');
 return {EnvId:envId,FunctionName:functionName,InstallDependency:'FALSE',Publish:'FALSE',CodeSource:direct?'ZipFile':'Cos',Code:direct?{ZipFile:zip.toString('base64')}:{CosBucketName:'7769-example-cloud-env',CosBucketRegion:'ap-shanghai',CosObjectName:'/rain-tree-test/releases/code-'+target.release.version.replaceAll('.','-')+'-'+hash+'.zip'}};
}
async function run(){
 const root=path.resolve(__dirname,'..'),out=path.join(root,'work/test-release'),bundle=JSON.parse(fs.readFileSync(path.join(out,'bundle.json'),'utf8'));
 const directory=path.resolve(bundle.destination);if(!directory.startsWith(path.join(root,'work')+path.sep)||path.basename(directory)!==functionName)throw Error('Invalid test bundle path');
 if(!/^\d+\.\d+\.\d+$/.test(bundle.release?.version||''))throw Error('Invalid release archive version');
 const archive=path.join(out,'code-'+bundle.release.version+'.zip');
 const python="import pathlib,sys,zipfile\nroot=pathlib.Path(sys.argv[1])\nwith zipfile.ZipFile(sys.argv[2],'w',zipfile.ZIP_DEFLATED,compresslevel=6) as z:\n for p in sorted(root.rglob('*')):\n  if p.is_file():\n   name=p.relative_to(root).as_posix()\n   if p.name.startswith('.env'): raise RuntimeError('private file in bundle')\n   info=zipfile.ZipInfo(name);info.create_system=3;info.compress_type=zipfile.ZIP_DEFLATED;info.external_attr=(0o100755 if name=='scf_bootstrap' else 0o100644)<<16\n   z.writestr(info,p.read_bytes())\n";
 execFileSync('python',['-c',python,directory,archive],{stdio:'pipe',timeout:60000});
 const zip=fs.readFileSync(archive),payload=testUpdatePayload({envId,functionName,release:bundle.release},zip);
 const credential=require('./cloud-credentials').cliCredentials(envId);
 if(payload.CodeSource==='Cos'){
  const COS=require('cos-nodejs-sdk-v5'),cos=new COS({SecretId:credential.secretId,SecretKey:credential.secretKey,SecurityToken:credential.token,Timeout:120000,MaxRetryTimes:0});
  await cos.putObject({Bucket:payload.Code.CosBucketName+'-1000000000',Region:payload.Code.CosBucketRegion,Key:payload.Code.CosObjectName.slice(1),Body:zip,ContentType:'application/zip'});
 }
 const Client=require('tencentcloud-sdk-nodejs-tcb').tcb.v20180608.Client,c=new Client({credential,region:'ap-shanghai',profile:{httpProfile:{reqTimeout:120}}});
 const response=checkCodeResponse(await c.UpdateFunctionCode(payload)),result={submittedAt:new Date().toISOString(),envId,functionName,release:bundle.release,archiveBytes:zip.length,sha256:createHash('sha256').update(zip).digest('hex'),requestId:response.RequestId,configurationChanged:false,resourceCreated:false};
 fs.writeFileSync(path.join(out,'sdk-update.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return result;
}
if(require.main===module)run().catch(e=>{console.error(JSON.stringify({updated:false,code:e.code||'TEST_CODE_UPDATE_FAILED',message:e.code?undefined:e.message}));process.exitCode=1;});
module.exports={testUpdatePayload,checkCodeResponse};
