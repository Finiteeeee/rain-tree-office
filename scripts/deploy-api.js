const fs=require('node:fs');const path=require('node:path');const {execFileSync}=require('node:child_process');
const {packageApi}=require('./package-api');
function deployApi(){
 const cli=process.env.CLOUDBASE_CLI_PATH;
 if(!cli||!fs.existsSync(cli))throw new Error('请设置本机官方CLI入口 CLOUDBASE_CLI_PATH 后再部署');
 const npm=process.env.npm_execpath||path.join(path.dirname(process.execPath),'node_modules/npm/bin/npm-cli.js');
 if(!fs.existsSync(npm))throw new Error('请通过 npm run deploy:api 执行');
 const bundle=packageApi();
 // Dependencies are pure JavaScript. Never copy the workspace node_modules,
 // development fixtures, cloud credentials or real customer files.
 execFileSync(process.execPath,[npm,'ci','--omit=dev','--ignore-scripts','--no-fund','--no-audit'],{cwd:bundle.destination,stdio:'inherit',timeout:180000});
 execFileSync(process.execPath,['-e',"for(const p of ['xlsx','cos-nodejs-sdk-v5','pg','tencentcloud-sdk-nodejs-tcb'])require(p)"],{cwd:bundle.destination,stdio:'inherit',timeout:30000});
 execFileSync(process.execPath,[cli,'fn','deploy','rain-tree-api','-e','example-cloud-env','--yes','--install-dependency','false','--metadata-file','api-deployment.json','--json'],{cwd:bundle.directory,stdio:'inherit',timeout:300000});
 console.log(JSON.stringify({bundleDirectory:bundle.directory,privateConfigurationIncluded:false}));
}
if(require.main===module){try{deployApi();}catch(e){console.error('API部署未完成，请检查CLI授权、依赖安装或云端状态；未输出私有配置。');process.exitCode=1;}}
module.exports={deployApi};
