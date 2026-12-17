const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{randomUUID,randomBytes}=require('node:crypto');
const {copyVerifiedBackup}=require('../scripts/copy-test-backup');
test('加密备份独立复制后从目标恢复，不复制口令，重复执行不覆盖，损坏已有目标拒绝',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'rain-tree-copy-')),source=path.join(root,randomUUID()),target=path.join(root,'destination');fs.mkdirSync(source);fs.mkdirSync(target);const files=[];
 t.after(()=>{for(const file of files.reverse())if(fs.existsSync(file))fs.unlinkSync(file);for(const dir of fs.readdirSync(target))fs.rmdirSync(path.join(target,dir));fs.rmdirSync(target);fs.rmdirSync(source);fs.rmdirSync(root);});
 const keys={dataEncryptionKey:randomBytes(32).toString('hex'),documentIndexKey:randomBytes(32).toString('hex')},password=randomBytes(32).toString('hex'),env=await require('../docs/acceptance-report/development-fixes/scripts/environment.cjs').createRemediationEnvironment('remediation-stage-12',keys);let snapshot;try{snapshot=(await env.db.query(require('../scripts/logical-recovery').captureSql('rain_tree'))).rows[0].snapshot;snapshot.schema='rain_tree_test';}finally{await env.close();}
 const artifact=await require('../scripts/test-cloud-recovery').capture({execute:async()=>[{snapshot}],getObject:async()=>{throw Error('no object expected');},keys,password});
 for(const [name,b]of Object.entries({'data.enc':artifact.data,'keys.enc':artifact.keys,'summary.json':JSON.stringify(artifact.summary)})){const p=path.join(source,name);fs.writeFileSync(p,b);files.push(p);}
 await assert.rejects(copyVerifiedBackup(source,root,password),/separate destination|alias/);
 if(process.platform==='win32')await assert.rejects(copyVerifiedBackup(source,root.toUpperCase(),password),/separate destination|alias/);
 await assert.rejects(copyVerifiedBackup(source,target,'wrong-password-long-enough'));assert.equal(fs.readdirSync(target).length,0);
 const copied=await copyVerifiedBackup(source,target,password);for(const name of ['data.enc','keys.enc','summary.json'])files.push(path.join(copied.destination,name));assert.equal(copied.verified,true);assert.equal(copied.unlockPasswordCopied,false);assert.deepEqual(fs.readdirSync(copied.destination).sort(),['data.enc','keys.enc','summary.json']);
 assert.equal((await copyVerifiedBackup(source,target,password)).verified,true);fs.writeFileSync(path.join(copied.destination,'data.enc'),'damaged');await assert.rejects(copyVerifiedBackup(source,target,password),/refuse overwrite/);assert.equal(fs.readFileSync(path.join(copied.destination,'data.enc'),'utf8'),'damaged');
});
