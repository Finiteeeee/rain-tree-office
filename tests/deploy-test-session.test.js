const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),{deploymentInvocation}=require('../scripts/deploy-test-session');
test('部署子进程仅在环境接收临时凭据，参数固定测试目标且不打印密钥',()=>{
 const c={secretId:'synthetic-id',secretKey:'synthetic-secret',token:'synthetic-token'},r=deploymentInvocation(path.resolve('fake-cli'),path.resolve('work/fake-test-bundle'),c);
 assert.equal(r.options.env.TENCENTCLOUD_SECRETKEY,c.secretKey);assert.equal(r.options.env.TENCENTCLOUD_SESSIONTOKEN,c.token);assert.ok(r.args.includes('rain-tree-api-test'));assert.ok(!r.args.includes('rain-tree-api'));assert.ok(!r.args.some(v=>Object.values(c).some(secret=>v.includes(secret))));assert.throws(()=>deploymentInvocation(path.resolve('cli'),path.resolve('work'),{}));
});
