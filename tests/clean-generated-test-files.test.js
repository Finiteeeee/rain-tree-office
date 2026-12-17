const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {clean}=require('../scripts/clean-generated-test-files');
test('只清除旧生成包和临时客户端，保留当前发布包、备份、源测试、配置和报告',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'rain-clean-')),active='cloud-api-11111111-1111-1111-1111-111111111111',old='cloud-api-22222222-2222-2222-2222-222222222222';
 try{
  for(const dir of ['work/test-release',`work/${active}`,`work/${old}`,'work/client-unit-temporary','work/test-backups','work/backup-task','tests','docs/acceptance-report']){fs.mkdirSync(path.join(root,dir),{recursive:true});fs.writeFileSync(path.join(root,dir,'keep.txt'),'x');}
  fs.writeFileSync(path.join(root,'work/test-release/bundle.json'),JSON.stringify({directory:path.join(root,'work',active)}));fs.writeFileSync(path.join(root,'.env.local'),'private');
  assert.equal(clean(root).candidates.length,2);assert.ok(fs.existsSync(path.join(root,'work',old)));
  const result=clean(root,true);assert.equal(result.removedFiles,2);assert.equal(fs.existsSync(path.join(root,'work',old)),false);
  for(const name of [`work/${active}`,'work/test-backups','work/backup-task','tests','docs/acceptance-report','.env.local'])assert.ok(fs.existsSync(path.join(root,name)),name);
  const redirected=path.join(root,'work','client-unit-redirected');fs.symlinkSync(path.join(root,'tests'),redirected,process.platform==='win32'?'junction':'dir');
  assert.equal(clean(root,true).skipped.length,1);assert.ok(fs.existsSync(path.join(root,'tests/keep.txt')));fs.unlinkSync(redirected);
  fs.writeFileSync(path.join(root,'work/test-release/bundle.json'),'{}');assert.throws(()=>clean(root,true));
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
