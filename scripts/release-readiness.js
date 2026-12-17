// Local, read-only checks. Does not load secrets or invoke deployment/cloud APIs.
const fs=require('node:fs'),path=require('node:path');
const {validateProject}=require('./build');
function readiness(root=path.resolve(__dirname,'..')){
 const checks=[];const add=(id,passed)=>checks.push({id,passed});
 const config=JSON.parse(fs.readFileSync(path.join(root,'project.config.json'),'utf8'));
 add('real-app-id',/^wx[a-f0-9]{16}$/.test(config.appid||''));
 add('native-source-valid',validateProject().pages>=8);
 add('migration-010-present',fs.existsSync(path.join(root,'database/migrations/010_delivery.sql')));
 const ignored=require('node:child_process').spawnSync('git',['check-ignore','--quiet','.env.local'],{cwd:root});add('private-config-ignored',ignored.status===0);
 const tracked=require('node:child_process').execFileSync('git',['ls-files','.env.local'],{cwd:root,encoding:'utf8'}).trim();add('private-config-not-tracked',!tracked);
 return {localChecks:checks,localPassed:checks.every(c=>c.passed),productionAccess:false,readyForProduction:false,externalGates:['Cloud database and object backup restoration','Encryption/index key escrow and recovery','Two real WeChat accounts sharing and membership revocation','Native cold startup and XLSX sharing','Cloud pricing and retention policy confirmation','Approved migration and release window']};
}
if(require.main===module)console.log(JSON.stringify(readiness(),null,2));
module.exports={readiness};
