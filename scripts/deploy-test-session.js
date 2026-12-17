// Reuse official environment-scoped temporary credentials without a second login.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
function deploymentInvocation(cli,directory,credential){
 if(!path.isAbsolute(cli)||!path.isAbsolute(directory)||!credential.secretId||!credential.secretKey||!credential.token)throw Error('Temporary test deployment credentials required');
 return {args:[cli,'fn','deploy','rain-tree-api-test','-e','example-cloud-env','--yes','--install-dependency','false','--metadata-file','test-deployment-session.json','--json'],options:{cwd:directory,env:{...process.env,TENCENTCLOUD_SECRETID:credential.secretId,TENCENTCLOUD_SECRETKEY:credential.secretKey,TENCENTCLOUD_SESSIONTOKEN:credential.token},encoding:'utf8',timeout:240000,stdio:['ignore','pipe','pipe']}};
}
function run(){
 const out=path.resolve(__dirname,'../work/test-release'),bundle=JSON.parse(fs.readFileSync(path.join(out,'bundle.json'),'utf8'));
 if(bundle.release?.deployment!=='rain-tree-api-test'||bundle.release.sourceDirty!==false)throw Error('Refuse non-test or uncommitted bundle');
 const c=require('./cloud-credentials').cliCredentials('example-cloud-env'),inv=deploymentInvocation(process.env.CLOUDBASE_CLI_PATH,bundle.directory,c);
 console.log('已读取官方环境临时凭据，仅注入测试部署子进程；未写入配置文件。');
 try{const output=execFileSync(process.execPath,inv.args,inv.options);fs.writeFileSync(path.join(out,'session-deploy.log'),output);console.log('测试部署命令完成；仍须线上版本验证。');}catch(e){fs.writeFileSync(path.join(out,'session-deploy.log'),String(e.stdout||'')+'\n'+String(e.stderr||''));throw Object.assign(Error('Test deployment failed; private work log retained'),{code:e.code||'TEST_DEPLOY_FAILED'});}
}
if(require.main===module)try{run();}catch(e){console.error(JSON.stringify({deployed:false,code:e.code||'TEST_DEPLOY_FAILED',message:e.code?undefined:e.message}));process.exitCode=1;}
module.exports={deploymentInvocation};
