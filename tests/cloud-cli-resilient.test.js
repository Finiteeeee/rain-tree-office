const test=require('node:test'),assert=require('node:assert/strict');const {resilientSource}=require('../scripts/cloud-cli-resilient');
test('可选云CLI网络配置禁用连接复用但不关闭TLS证书校验',()=>{
 const https=require('node:https'),previous=https.globalAgent;try{require('../scripts/cloud-network.cjs');assert.equal(https.globalAgent.options.keepAlive,false);assert.equal(https.globalAgent.options.family,4);assert.notEqual(https.globalAgent.options.rejectUnauthorized,false);}finally{https.globalAgent=previous;}
});
test('授权网络重试仅接受已知CLI片段、仅重试NETWORK_ERROR且保留超时及其他错误',()=>{
 const marker='catch (e) {\n                // 已是带码错误 → 原样抛出（不二次包装，避免丢失原始 code / source）';
 const original='const deadline = Date.now() + expires_in * 1000;\n'+marker+'\n throw e; }';
 const patched=resilientSource(original);assert.match(patched,/e.code === 'NETWORK_ERROR' && Date.now\(\) < deadline/);assert.ok(patched.endsWith('throw e; }'));assert.throws(()=>resilientSource('unknown'));assert.throws(()=>resilientSource(original+marker));
});
