const test=require('node:test'),assert=require('node:assert/strict'),{randomBytes}=require('node:crypto'),{sealKeys,openKeys}=require('../server/platform/recovery-keys');
test('独立密钥包拒绝错误口令、篡改和跨环境打开，不接受弱口令或重复密钥',()=>{
 const keys={dataEncryptionKey:randomBytes(32).toString('hex'),documentIndexKey:randomBytes(32).toString('hex'),bundleKey:randomBytes(32).toString('hex')},password=randomBytes(32).toString('hex'),bytes=sealKeys(keys,password,'test-context');assert.deepEqual(openKeys(bytes,password,'test-context'),keys);assert.ok(!bytes.toString().includes(keys.dataEncryptionKey));assert.notDeepEqual(bytes,sealKeys(keys,password,'test-context'));
 assert.throws(()=>openKeys(bytes,'incorrect-but-long-password','test-context'));assert.throws(()=>openKeys(bytes,password,'another-context'));const altered=JSON.parse(bytes);altered.tag='0'.repeat(32);assert.throws(()=>openKeys(Buffer.from(JSON.stringify(altered)),password,'test-context'));assert.throws(()=>sealKeys(keys,'short','test-context'));assert.throws(()=>sealKeys({...keys,documentIndexKey:keys.dataEncryptionKey},password,'test-context'));
});
test('关闭源库清空对象后，全新进程仅从磁盘数据与密钥包恢复解密和HMAC检索',async()=>{
 const result=await require('../docs/acceptance-report/development-fixes/scripts/key-recovery-drill.cjs').drill();assert.equal(result.newCipherFromDiskKeys,true);assert.equal(result.indexLookup,true);assert.equal(result.cloudRecoveryVerified,false);
});
