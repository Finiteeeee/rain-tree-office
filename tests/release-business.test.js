const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID,randomBytes}=require('node:crypto');
const {seedSql,fixture}=require('../scripts/verify-test-business');
test('发布验证只构造三个临时合成身份的测试区SQL，样本身份证为有效台湾格式',()=>{
 const actors=Array.from({length:3},()=>({id:randomUUID(),hash:randomBytes(32).toString('hex')})),sql=seedSql(actors);
 assert.ok(!/\brain_tree\./.test(sql));assert.match(sql,/rain_tree_test\.sessions/);assert.match(sql,/20 minutes/);assert.throws(()=>seedSql([{id:'injection',hash:'x'}]));
 const file=fixture('合成.xlsx',[['虚构甲','A123456789']]),wb=require('xlsx').read(file.bytes,{type:'buffer'});assert.equal(wb.SheetNames[0],'客人名单');assert.equal(require('../server/roster/identity-rules').validateTaiwanId('A123456789').ok,true);
});
test('临时会话清理优先真实登出，失败才使用范围限定的撤销回退，失败不得伪报成功',async()=>{
 const {revokeSessions}=require('../scripts/verify-test-business');let fallback=0;
 assert.equal(await revokeSessions([{logout:async()=>{}}],async()=>{fallback++;}),true);assert.equal(fallback,0);
 assert.equal(await revokeSessions([{logout:async()=>{throw Object.assign(Error('expired'),{code:'SESSION_EXPIRED'});}}],async()=>{fallback++;}),true);assert.equal(fallback,0);
 assert.equal(await revokeSessions([{logout:async()=>{throw Error('network');}}],async()=>{fallback++;}),true);assert.equal(fallback,1);
 await assert.rejects(revokeSessions([{logout:async()=>{throw Error('network');}}],async()=>{throw Error('failed revocation');}),/failed revocation/);
});
test('发布探针仅对安全请求有限重试，不重试业务HTTP拒绝或非幂等邀请',async()=>{
 const {probeRequest}=require('../scripts/verify-test-business');let calls=0,retries=0,returned;
 const options={url:'https://test.example/v1/me',method:'GET',success:r=>returned=r,fail:()=>assert.fail('should recover')};
 await probeRequest(options,()=>retries++,async()=>{calls++;if(calls===1)throw Error('synthetic connection');return {status:403,json:async()=>({code:'TEAM_ACCESS_DENIED'})};});assert.equal(calls,2);assert.equal(retries,1);assert.equal(returned.statusCode,403);
 calls=0;let failed=false;await probeRequest({...options,url:'https://test.example/v1/teams/id/invitations',method:'POST',data:{hours:1},fail:()=>failed=true},()=>assert.fail('unsafe retry'),async()=>{calls++;throw Error('connection');});assert.equal(calls,1);assert.equal(failed,true);
});
