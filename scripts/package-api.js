const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const sources = [
  'server/index.js', 'server/platform/authorization.js', 'server/platform/errors.js',
  'server/platform/encryption.js', 'server/platform/postgres.js', 'server/platform/wechat.js',
  'server/services/foundation.js', 'server/services/cloud-foundation.js', 'server/services/team.js', 'server/platform/cloud-sql.js', 'server/platform/wechat-code.js',
  'miniprogram/shared/domain/identity.js', 'miniprogram/shared/domain/trip.js', 'miniprogram/shared/domain/upload.js',
  'server/services/roster.js','server/services/dedup.js','server/services/dedup-archive.js','server/roster/parser.js','server/roster/parse.js','server/roster/worker.js','server/roster/regions.js','server/roster/identity-rules.js','server/roster/zip-check.js','server/platform/object-storage.js',
  'vendor/xlsx-0.20.3.tgz'
];
function packageApi(options = {}) {
  const envId=options.envId||'example-cloud-env',functionName=options.functionName||'rain-tree-api';
  if(!/^[a-z0-9-]{3,80}$/.test(envId)||!/^rain-tree-api(?:-test)?$/.test(functionName))throw Error('Invalid deployment target');
  // Follow local dependencies instead of relying on a stale hand-maintained list.
  const included=new Set(sources);
  for(const filename of included){
    if(!filename.endsWith('.js'))continue;
    for(const [,specifier]of fs.readFileSync(path.join(root,filename),'utf8').matchAll(/require\(['"](\.[^'"]+)['"]\)/g)){
      const target=path.resolve(root,path.dirname(filename),specifier)+'.js';
      if(!target.startsWith(root+path.sep)||!fs.existsSync(target))throw Error('Missing or unsafe local API dependency: '+filename);
      included.add(path.relative(root,target).replace(/\\/g,'/'));
    }
  }
  const directory = path.join(root, 'work', `cloud-api-${randomUUID()}`);
  const destination = path.join(directory, 'functions', functionName);
  for (const filename of included) {
    const target = path.join(destination, filename);
    fs.mkdirSync(path.dirname(target), { recursive: true }); fs.copyFileSync(path.join(root, filename), target);
  }
  const manifest = require('../package.json');
  const {execFileSync}=require('node:child_process');
  const release={version:require('../server/release').version,sourceCommit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),sourceDirty:!!execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}).trim(),deployment:functionName};
  fs.writeFileSync(path.join(destination,'server/release.js'),'module.exports='+JSON.stringify(release)+';\n');
  const apiManifest={ name: 'rain-tree-api', version: release.version, private: true, engines: { node: '>=20' }, dependencies: manifest.dependencies, overrides: manifest.overrides };
  fs.writeFileSync(path.join(destination, 'package.json'), JSON.stringify(apiManifest, null, 2));
  const lock=JSON.parse(fs.readFileSync(path.join(root,'package-lock.json'),'utf8'));
  lock.name=apiManifest.name;lock.version=apiManifest.version;lock.packages['']={name:apiManifest.name,version:apiManifest.version,dependencies:manifest.dependencies,engines:apiManifest.engines};
  fs.writeFileSync(path.join(destination,'package-lock.json'),JSON.stringify(lock,null,2));
  fs.writeFileSync(path.join(destination, 'scf_bootstrap'), `#!/bin/bash\ncd /var/user || exit 1\nexport PORT=9000\nexport HOST=0.0.0.0\nexport API_PREFIX=/${functionName}\nexec /var/lang/node20/bin/node server/index.js\n`, { mode: 0o755 });
  if(functionName==='rain-tree-api-test'){
    const bootstrap=path.join(destination,'scf_bootstrap');
    fs.writeFileSync(bootstrap,fs.readFileSync(bootstrap,'utf8').replace('exec /var/lang', 'export RAIN_TREE_MODE=test\nexport CLOUDBASE_DB_SCHEMA=rain_tree_test\nexport ROSTER_STORAGE_PREFIX=rain-tree-test/roster/\nexec /var/lang'));
  }
  fs.writeFileSync(path.join(directory, 'cloudbaserc.json'), JSON.stringify({
    envId, functionRoot: './functions',
    // No envVariables here: an update must preserve the deployed private keys.
    functions: [{ name: functionName, type: 'HTTP', runtime: 'Nodejs20.19', memorySize: 256, timeout: 60, installDependency: false, public: true, gatewayPath: '/'+functionName }]
  }, null, 2));
  return { directory, destination, sources:[...included],release };
}
if (require.main === module) console.log(JSON.stringify(packageApi(), null, 2));
module.exports = { packageApi };
