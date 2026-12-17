const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {runJob,inventory}=require('../scripts/test-backup-job');
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rain-tree-job-')),files=[];t.after(()=>{for(const p of files.reverse())if(fs.existsSync(p))fs.unlinkSync(p);for(const entry of fs.readdirSync(dir)){const p=path.join(dir,entry);if(fs.statSync(p).isDirectory())fs.rmdirSync(p);else fs.unlinkSync(p);}fs.rmdirSync(dir);});return {dir,write(file,data){files.push(file);fs.writeFileSync(file,data);}};}
function backup(f,time='2026-11-25T01:00:00Z'){const id=randomUUID(),dest=path.join(f.dir,id);fs.mkdirSync(dest);for(const file of ['data.enc','keys.enc'])f.write(path.join(dest,file),'synthetic encrypted placeholder');f.write(path.join(dest,'summary.json'),JSON.stringify({kind:'rain-tree-test-logical-recovery-v1',envId:'example-cloud-env',schema:'rain_tree_test',capturedAt:time,tables:22,rows:1,objects:0,verification:{tables:22,rows:1,objects:0,allRowsEqual:true,newLocalDatabase:true,newCipherFromEncryptedKeys:true}}));return dest;}
const clock=()=>new Date('2026-11-25T05:00:00Z');
const checked=()=>({allRowsEqual:true,newCipherFromEncryptedKeys:true,schema:'rain_tree_test',capturedAt:'2026-11-25T01:00:00Z',tables:22,rows:1,objects:0});
test('每日任务先验证今日包，重复运行不重复云导出且不删除任何包',async t=>{
 const f=fixture(t),dest=backup(f),calls=[];
 for(let i=0;i<2;i++){const r=await runJob({directory:f.dir,clock,execute:async(mode,p)=>{calls.push(mode);assert.equal(p,dest);return checked();}});assert.equal(r.reused,true);assert.equal(r.retention.deletionEnabled,false);assert.equal(r.taskRegistration,'not-queried');assert.equal(Object.hasOwn(r,'schedulerInstalled'),false);}
 assert.deepEqual(calls,['verify','verify']);assert.ok(fs.existsSync(path.join(dest,'data.enc')));assert.ok(!fs.existsSync(path.join(f.dir,'.daily.lock')));
});
test('新备份落盘后必须重新验证，失败保留上次成功及旧文件，不记录成功也不泄漏错误',async t=>{
 const f=fixture(t),old=backup(f,'2026-11-24T01:00:00Z'),state=path.join(f.dir,'.daily-status.json');fs.writeFileSync(state,JSON.stringify({lastSuccess:{id:path.basename(old)}}));let fresh;
 await assert.rejects(runJob({directory:f.dir,clock,execute:async mode=>{if(mode==='capture'){fresh=backup(f);return {directory:fresh};}throw Error('secret must never be recorded');}}));
 const r=JSON.parse(fs.readFileSync(state));assert.equal(r.status,'failed');assert.equal(r.taskRegistration,'not-queried');assert.equal(Object.hasOwn(r,'schedulerInstalled'),false);assert.equal(r.lastSuccess.id,path.basename(old));assert.ok(!JSON.stringify(r).includes('secret'));assert.ok(fs.existsSync(path.join(fresh,'data.enc')));assert.ok(fs.existsSync(path.join(old,'data.enc')));
});
test('没有今日包则一次导出加磁盘验证，锁冲突禁止并行；不完整包保持保护状态',async t=>{
 const f=fixture(t),calls=[];let pending;
 const promise=runJob({directory:f.dir,clock,execute:async mode=>{calls.push(mode);if(mode==='capture'){await new Promise(r=>pending=r);return {directory:backup(f)};}return checked();}});
 await assert.rejects(runJob({directory:f.dir,clock,execute:async()=>{throw Error('must not run');}}),{code:'EEXIST'});pending();assert.equal((await promise).status,'ok');assert.deepEqual(calls,['capture','verify']);
 const broken=path.join(f.dir,randomUUID());fs.mkdirSync(broken);assert.equal(inventory(f.dir).protectedPaths.length,1);
});
test('未加密摘要日期或数量与实际包不一致时不得冒充今日成功，必须重新导出',async t=>{
 const f=fixture(t);backup(f);const calls=[];
 await assert.rejects(runJob({directory:f.dir,clock,execute:async mode=>{calls.push(mode);if(mode==='verify')return {...checked(),capturedAt:'2026-11-24T01:00:00Z'};throw Error('network unavailable');}}));
 assert.deepEqual(calls,['verify','capture']);assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir,'.daily-status.json'))).status,'failed');
});
test('同日候选按新到旧逐一验证，损坏或摘要伪装回退到较早有效包，不请求云导出',async t=>{
 const f=fixture(t),good=backup(f),damaged=backup(f,'2026-11-25T02:00:00Z'),forged=backup(f,'2026-11-25T03:00:00Z'),calls=[];
 const result=await runJob({directory:f.dir,clock,execute:async(mode,p)=>{assert.equal(mode,'verify');calls.push(p);if(p===forged)return {...checked(),capturedAt:'2026-11-24T01:00:00Z'};if(p===damaged)throw Error('synthetic damaged package');return checked();}});
 assert.deepEqual(calls,[forged,damaged,good]);assert.equal(result.reused,true);assert.equal(result.lastSuccess.id,path.basename(good));
 assert.ok(result.retention.keep.some(e=>e.id===path.basename(good)));assert.deepEqual(result.retention.protected.map(e=>e.id).sort(),[path.basename(damaged),path.basename(forged)].sort());assert.deepEqual(result.retention.expiredCandidates,[]);
 for(const dest of [good,damaged,forged])assert.ok(fs.existsSync(path.join(dest,'data.enc')));
});
test('全部同日候选失败后才导出，且新包必须通过落盘校验',async t=>{
 const f=fixture(t),one=backup(f),two=backup(f,'2026-11-25T02:00:00Z'),calls=[];let fresh;
 const r=await runJob({directory:f.dir,clock,execute:async(mode,p)=>{calls.push(mode);if(mode==='capture'){fresh=backup(f,'2026-11-25T04:00:00Z');return {directory:fresh};}if(p===one||p===two)throw Error('damaged');return {...checked(),capturedAt:'2026-11-25T04:00:00Z'};}});
 assert.deepEqual(calls,['verify','verify','capture','verify']);assert.equal(r.reused,false);assert.equal(r.lastSuccess.id,path.basename(fresh));assert.equal(r.retention.protected.length,2);
});
