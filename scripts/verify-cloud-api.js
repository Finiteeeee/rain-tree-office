const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { cliCredentials } = require('./cloud-credentials');
const { parseRows } = require('../server/platform/cloud-sql');
async function verify() {
  const base = require('../miniprogram/platform/cloud-config').apiBaseUrl;
  const health = await fetch(`${base}/health`, { signal: AbortSignal.timeout(20000) });
  const healthData = await health.json(); assert.equal(health.status, 200); assert.equal(healthData.phase, 'foundation-api');
  const unauthorized = await fetch(`${base}/v1/me`, { headers: { authorization: `Bearer ${'a'.repeat(43)}` }, signal: AbortSignal.timeout(20000) });
  const unauthorizedData = await unauthorized.json(); assert.equal(unauthorized.status, 401); assert.equal(unauthorizedData.code, 'SESSION_EXPIRED');
  const Client = require('tencentcloud-sdk-nodejs-tcb').tcb.v20180608.Client;
  const client = new Client({ credential: cliCredentials(), region: 'ap-shanghai' });
  const response = await client.ExecutePGSql({ EnvId: 'example-cloud-env', Sql: "SELECT (SELECT count(*) FROM rain_tree.schema_migrations) AS migrations,has_schema_privilege('anon','rain_tree','USAGE') AS anon_access,(SELECT count(*) FROM rain_tree.customers) AS customer_count" });
  const row = parseRows(response)[0]; assert.equal(Number(row.migrations), fs.readdirSync(path.resolve(__dirname, '../database/migrations')).filter(name => /^\d{3}_[a-z_]+\.sql$/.test(name)).length); assert.equal(row.anon_access, 'false');
  const result = { verifiedAt: new Date().toISOString(), apiBaseUrl: base, healthStatus: health.status, rejectedSessionStatus: unauthorized.status, rejectedSessionCode: unauthorizedData.code, databaseMigrations: Number(row.migrations), anonymousSchemaAccess: false, customerCount: Number(row.customer_count), requestId: response.RequestId, wechatLogin: 'not-tested-by-this-script', clientFilesUploaded: false };
  const directory = path.resolve(__dirname, '../work/cloudbase'); fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'foundation-verification.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
}
if (require.main === module) verify().catch(error => { console.error(JSON.stringify({ verified: false, code: error.code || 'VERIFICATION_FAILED' })); process.exitCode = 1; });
module.exports = { verify };
