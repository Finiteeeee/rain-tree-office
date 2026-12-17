const COS=require('cos-nodejs-sdk-v5');
const BUCKET='7769-example-cloud-env-1000000000';
function createObjectStorage(env=process.env) {
  function client() {
    const SecretId=env.TENCENTCLOUD_SECRETID,SecretKey=env.TENCENTCLOUD_SECRETKEY,SecurityToken=env.TENCENTCLOUD_SESSIONTOKEN;
    if(!SecretId || !SecretKey || !SecurityToken) throw new Error('Storage temporary credentials unavailable');
    return new COS({SecretId,SecretKey,SecurityToken,Timeout:10000,MaxRetryTimes:1});
  }
  function params(key) {
    if(!/^rain-tree\/roster\/[a-f0-9-]+\/[a-f0-9-]+\/[a-z0-9/-]+$/.test(key))throw new Error('Invalid private storage key');
    const prefix=env.ROSTER_STORAGE_PREFIX||'rain-tree/roster/';
    if(!['rain-tree/roster/','rain-tree-test/roster/'].includes(prefix))throw Error('Invalid storage namespace');
    return {Bucket:env.ROSTER_STORAGE_BUCKET || BUCKET,Region:env.CLOUDBASE_REGION || 'ap-shanghai',Key:key.replace(/^rain-tree\/roster\//,prefix)};
  }
  return {
    async put(key,content) { await client().putObject({...params(key),Body:content,ContentType:'application/octet-stream'}); },
    async get(key) { const r=await client().getObject(params(key));return Buffer.isBuffer(r.Body)?r.Body:Buffer.from(r.Body); }
  };
}
module.exports={createObjectStorage};
