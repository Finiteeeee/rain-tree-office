const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { cliCredentials } = require('./cloud-credentials');
const { parseRows } = require('../server/platform/cloud-sql');
function countsRetained(before, after) {
  return ['users', 'teams', 'memberships', 'customers', 'documents', 'audits'].every(key => Number.isFinite(Number(before[key])) && Number.isFinite(Number(after[key])) && Number(after[key]) >= Number(before[key]));
}
async function verifyTeamCloud() {
  const base = require('../miniprogram/platform/cloud-config').apiBaseUrl;
  const team = '00000000-0000-4000-8000-000000000000'; const endpoints = [];
  for (const route of [`/v1/teams/${team}`, `/v1/teams/${team}/trips`, `/v1/teams/${team}/invitations`]) {
    const response = await fetch(base + route, { headers: { authorization: `Bearer ${'a'.repeat(43)}` }, signal: AbortSignal.timeout(20000) });
    const body = await response.json(); assert.equal(response.status, 401); assert.equal(body.code, 'SESSION_EXPIRED');
    endpoints.push({ route, status: response.status, code: body.code });
  }
  const Client = require('tencentcloud-sdk-nodejs-tcb').tcb.v20180608.Client;
  const client = new Client({ credential: cliCredentials(), region: 'ap-shanghai' });
  const response = await client.ExecutePGSql({ EnvId: 'example-cloud-env', Sql: "SELECT (SELECT count(*) FROM rain_tree.schema_migrations) AS migrations,(SELECT count(*) FROM rain_tree.users) AS users,(SELECT count(*) FROM rain_tree.teams) AS teams,(SELECT count(*) FROM rain_tree.memberships) AS memberships,(SELECT count(*) FROM rain_tree.customers) AS customers,(SELECT count(*) FROM rain_tree.documents) AS documents,(SELECT count(*) FROM rain_tree.audit_events) AS audits,has_schema_privilege('anon','rain_tree','USAGE') AS anon_schema_access,has_function_privilege('anon','rain_tree.team_dispatch(text,jsonb)','EXECUTE') AS anon_function_access" });
  const row = parseRows(response)[0]; assert.equal(row.migrations, String(require('node:fs').readdirSync(require('node:path').resolve(__dirname,'../database/migrations')).filter(f=>/^\d{3}_.*\.sql$/.test(f)).length)); assert.equal(row.anon_schema_access, 'false'); assert.equal(row.anon_function_access, 'false');
  const baselinePath = path.resolve(__dirname, '../work/cloudbase/team-upgrade-baseline.json');
  const dataCountsRetained = fs.existsSync(baselinePath) ? countsRetained(JSON.parse(fs.readFileSync(baselinePath, 'utf8')), row) : 'baseline-unavailable';
  assert.notEqual(dataCountsRetained, false);
  const result = { verifiedAt: new Date().toISOString(), protectedEndpoints: endpoints, databaseMigrations: Number(row.migrations), anonymousSchemaAccess: false, anonymousFunctionAccess: false, existingDataCountsNonDecreasing: dataCountsRetained, requestId: response.RequestId, realInvitationJoin: 'requires-second-wechat-user', realTripCreate: 'requires-user-input', productionTestDataCreated: false };
  const output = path.resolve(__dirname, '../work/cloudbase/team-verification.json'); fs.writeFileSync(output, JSON.stringify(result, null, 2)); console.log(JSON.stringify(result));
  return result;
}
if (require.main === module) verifyTeamCloud().catch(error => { console.error(JSON.stringify({ verified: false, code: error.code || 'TEAM_VERIFICATION_FAILED' })); process.exitCode = 1; });
module.exports = { countsRetained, verifyTeamCloud };
