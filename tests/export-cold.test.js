const test=require('node:test'),assert=require('node:assert/strict');
const {createRemediationEnvironment}=require('../docs/acceptance-report/development-fixes/scripts/environment.cjs');
test('冷启动首先导出客户资料，无需先打开任何团期',async t=>{
 const env=await createRemediationEnvironment('remediation-stage-5');t.after(()=>env.close());
 const result=await env.api.exportData(env.sessions.creator.token,env.teamId,{kind:'customers'});
 assert.equal(result.rowCount,1);assert.ok(result.base64);
 const X=require('xlsx'),book=X.read(Buffer.from(result.base64,'base64'),{type:'buffer'}),rows=X.utils.sheet_to_json(book.Sheets['名单']);assert.ok(rows[0]['证件类型'].includes('身份证'));assert.ok(!rows[0]['证件类型'].includes('national_id:'));
});
