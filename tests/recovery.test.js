const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {drill}=require('../docs/acceptance-report/development-fixes/scripts/batch3-recovery.cjs');
const {packageApi}=require('../scripts/package-api');
test('独立测试部署包使用指定环境、函数和路由，不覆盖默认正式目标',()=>{
 const bundle=packageApi({envId:'rain-tree-test-example',functionName:'rain-tree-api-test'});
 assert.equal(bundle.release.version,'0.4.2');assert.match(bundle.release.sourceCommit,/^[a-f0-9]{40}$/);assert.equal(require(require('node:path').join(bundle.destination,'server/release.js')).deployment,'rain-tree-api-test');
 const config=JSON.parse(fs.readFileSync(path.join(bundle.directory,'cloudbaserc.json'),'utf8'));
 assert.equal(config.envId,'rain-tree-test-example');assert.equal(config.functions[0].name,'rain-tree-api-test');assert.equal(config.functions[0].gatewayPath,'/rain-tree-api-test');
 assert.match(fs.readFileSync(path.join(bundle.destination,'scf_bootstrap'),'utf8'),/API_PREFIX=\/rain-tree-api-test/);
 assert.throws(()=>packageApi({envId:'invalid/path'}));
});
test('本地发布预检不把未验证云端或微信当成正式可用',()=>{const r=require('../scripts/release-readiness').readiness();assert.equal(r.localPassed,true);assert.equal(r.readyForProduction,false);assert.ok(r.externalGates.length>=5);});
test('关闭原数据库和对象存储后，从磁盘加密备份恢复业务、证件、权限和完整性',async()=>{const result=await drill();assert.equal(result.passed,true);assert.equal(result.cloudRecoveryVerified,false);});
test('正式打包递归包含新增服务依赖且排除密钥和测试文件',()=>{
 const bundle=packageApi();for(const name of ['workbench','delivery','xlsx-export','review-fields','identity-candidates'])assert.ok(bundle.sources.includes('server/services/'+name+'.js'),name);
 for(const file of bundle.sources){assert.ok(!/\.env|acceptance|tests\//.test(file));if(!file.endsWith('.js'))continue;for(const [,ref]of fs.readFileSync(path.join(bundle.destination,file),'utf8').matchAll(/require\(['"](\.[^'"]+)['"]\)/g))assert.ok(fs.existsSync(path.resolve(bundle.destination,path.dirname(file),ref)+'.js'),file+':'+ref);}
});
