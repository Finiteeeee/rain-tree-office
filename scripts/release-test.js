// Explicit test-only release. Never targets the original API or schema.
const fs=require('node:fs'),path=require('node:path'),{randomBytes}=require('node:crypto'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),out=path.join(root,'work/test-release'),envId='example-cloud-env';
const {packageApi}=require('./package-api'),{scopedSql}=require('../server/platform/test-isolation');
function save(name,value){fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,name),JSON.stringify(value,null,2));}
function client(){const Client=require('tencentcloud-sdk-nodejs-tcb').tcb.v20180608.Client;return new Client({credential:require('./cloud-credentials').cliCredentials(envId),region:'ap-shanghai',profile:{httpProfile:{reqTimeout:30}}});}
async function run(stage,options={}){
 if(stage==='prepare'){
  const bundle=packageApi({envId,functionName:'rain-tree-api-test'});save('bundle.json',bundle);
  const npm=path.join(path.dirname(process.execPath),'node_modules/npm/bin/npm-cli.js');
  execFileSync(process.execPath,[npm,'ci','--omit=dev','--ignore-scripts','--no-fund','--no-audit'],{cwd:bundle.destination,stdio:'inherit',timeout:180000});
  const secretPath=path.join(root,'.env.test.local');
  if(!fs.existsSync(secretPath))fs.writeFileSync(secretPath,`DATA_ENCRYPTION_KEY=${randomBytes(32).toString('hex')}\nDOCUMENT_INDEX_KEY=${randomBytes(32).toString('hex')}\n`,{flag:'wx',mode:0o600});
  console.log('测试部署包及独立私有密钥已准备，未部署。');
 }else if(stage==='migrate'){
  const c=client(),result=await c.ExecutePGSql({EnvId:envId,Sql:"SELECT to_regnamespace('rain_tree_test') IS NOT NULL AS present"});
  const rows=require('../server/platform/cloud-sql').parseRows(result);
  if(rows[0].present!=='true')await c.ExecutePGSql({EnvId:envId,Sql:scopedSql(require('./migrate-cloud').initialCloudMigration(),'rain_tree_test')});
  else await c.ExecutePGSql({EnvId:envId,Sql:scopedSql(require('./migrate-cloud').upgradeCloudMigration(),'rain_tree_test')});
  const verified=await c.ExecutePGSql({EnvId:envId,Sql:"SELECT count(*) AS migrations FROM rain_tree_test.schema_migrations"});
  if(Number(require('../server/platform/cloud-sql').parseRows(verified)[0].migrations)!==fs.readdirSync(path.join(root,'database/migrations')).filter(f=>/^\d{3}_.*\.sql$/.test(f)).length)throw Error('Test schema version mismatch');
  console.log('仅rain_tree_test初始化/版本检查完成，未读取原客户表。');
 }else if(stage==='deploy'){
  const bundle=require(path.join(out,'bundle.json'));
  execFileSync(process.execPath,[process.env.CLOUDBASE_CLI_PATH,'fn','deploy','rain-tree-api-test','-e',envId,'--yes','--install-dependency','false','--metadata-file','test-deployment.json','--json'],{cwd:bundle.directory,stdio:'inherit',timeout:300000});
 }else if(stage==='configure'){
  const c=client(),keys={};for(const line of fs.readFileSync(path.join(root,'.env.test.local'),'utf8').split(/\r?\n/)){const m=/^(\w+)=(.+)$/.exec(line);if(m)keys[m[1]]=m[2];}
  const variables={WX_APP_ID:process.env.WX_APP_ID,WX_APP_SECRET:process.env.WX_APP_SECRET,...keys,CLOUDBASE_ENV_ID:envId,CLOUDBASE_REGION:'ap-shanghai',RAIN_TREE_MODE:'test',CLOUDBASE_DB_SCHEMA:'rain_tree_test',ROSTER_STORAGE_PREFIX:'rain-tree-test/roster/',WECHAT_CODE_ENV:'trial'};
  if(!/^wx[a-f0-9]{16}$/.test(variables.WX_APP_ID||'')||! /^[a-f0-9]{32}$/i.test(variables.WX_APP_SECRET||''))throw Error('Private WeChat settings missing');
  require('../server/platform/encryption').createEncryption(variables.DATA_ENCRYPTION_KEY,variables.DOCUMENT_INDEX_KEY);
  await c.UpdateFunctionConfiguration({EnvId:envId,FunctionName:'rain-tree-api-test',Environment:{Variables:Object.entries(variables).map(([Key,Value])=>({Key,Value}))}});console.log('仅测试函数私有配置已更新。');
 }else if(stage==='gateway'){
  await client().request('CreateCloudBaseGWAPI',{Type:6,Path:'/rain-tree-api-test',Name:'rain-tree-api-test',ServiceId:envId,EnableUnion:true});
  console.log('仅测试HTTP路由已创建。');
 }else if(stage==='client'){
  const release=require('../server/release'),version=options.version||release.version+'-test.'+release.releaseDate;
  if(!/^\d+\.\d+\.\d+-test\.\d{8}$/.test(version))throw Error('Invalid test client version');
  const clientOut=options.outputDirectory?path.resolve(options.outputDirectory):out;
  if(!clientOut.startsWith(path.join(root,'work')+path.sep))throw Error('Client output must remain in private work directory');
  const destination=path.join(clientOut,'client');fs.mkdirSync(destination,{recursive:true});fs.cpSync(path.join(root,'miniprogram'),path.join(destination,'miniprogram'),{recursive:true});
  const config=require('../project.config.json');config.projectname='rain-tree-test-20261121';fs.writeFileSync(path.join(destination,'project.config.json'),JSON.stringify(config,null,2));
  const publicConfig=require('../miniprogram/platform/cloud-config'),apiBaseUrl=publicConfig.apiBaseUrl.replace(/\/rain-tree-api$/,'/rain-tree-api-test');
  if(!apiBaseUrl.endsWith('/rain-tree-api-test'))throw Error('Invalid test client endpoint');
  fs.writeFileSync(path.join(destination,'miniprogram/platform/cloud-config.js'),'module.exports='+JSON.stringify({...publicConfig,apiBaseUrl})+';');
  const app=require('../miniprogram/app.json');app.window.navigationBarTitleText='雨树助手·测试版';fs.writeFileSync(path.join(destination,'miniprogram/app.json'),JSON.stringify(app,null,2));
  fs.writeFileSync(path.join(clientOut,'client.json'),JSON.stringify({path:destination,apiBaseUrl,version,sourceCommit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()},null,2));console.log('独立测试客户端已生成：'+destination);
 }else throw Error('Use prepare/migrate/deploy/configure/gateway/client');
}
if(require.main===module)run(process.argv[2]).catch(e=>{console.error(JSON.stringify({stage:process.argv[2],failed:true,code:e.code||'TEST_RELEASE_FAILED',message:e.code?undefined:e.message}));process.exitCode=1;});
module.exports={run};
