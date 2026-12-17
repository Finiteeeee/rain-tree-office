const { cliCredentials } = require('./cloud-credentials');
const { createEncryption } = require('../server/platform/encryption');
async function configure() {
  const env = process.env;
  if (!/^wx[a-f0-9]{16}$/.test(env.WX_APP_ID || '') || !/^[a-f0-9]{32}$/i.test(env.WX_APP_SECRET || '')) throw new Error('微信配置未就绪');
  createEncryption(env.DATA_ENCRYPTION_KEY, env.DOCUMENT_INDEX_KEY);
  const Client = require('tencentcloud-sdk-nodejs-tcb').tcb.v20180608.Client;
  const client = new Client({ credential: cliCredentials(), region: 'ap-shanghai' });
  const variables = { WX_APP_ID: env.WX_APP_ID, WX_APP_SECRET: env.WX_APP_SECRET, DATA_ENCRYPTION_KEY: env.DATA_ENCRYPTION_KEY, DOCUMENT_INDEX_KEY: env.DOCUMENT_INDEX_KEY, CLOUDBASE_ENV_ID: 'example-cloud-env', CLOUDBASE_REGION: 'ap-shanghai' };
  const result = await client.UpdateFunctionConfiguration({ EnvId: variables.CLOUDBASE_ENV_ID, FunctionName: 'rain-tree-api', Environment: { Variables: Object.entries(variables).map(([Key, Value]) => ({ Key, Value })) } });
  return { configured: true, function: 'rain-tree-api', requestId: result.RequestId };
}
if (require.main === module) configure().then(value => console.log(JSON.stringify(value))).catch(error => { console.error(JSON.stringify({ configured: false, code: error.code || 'CONFIGURATION_FAILED' })); process.exitCode = 1; });
module.exports = { configure };
