const { randomUUID } = require('node:crypto');
const allowed = new Set(['login', 'me', 'logout', 'listTeams', 'createTeam', 'createCustomer', 'listCustomers', 'getCustomer']);
const teamOperations = new Set(['getTeam', 'listInvites', 'createInvite', 'revokeInvite', 'verifyInviteCode', 'invitationInfo', 'joinTeam', 'setDisplayName', 'changeRole', 'removeMember', 'leaveTeam', 'transferCreator', 'listTrips', 'createTrip', 'getTrip', 'updateTrip']);
const rosterOperations=new Set(['createUpload','listUploads','getUpload','saveUploadChunk','saveUploadParse','saveUploadConfig','confirmUpload']);
const dedupOperations=new Set(['createUploadWithSources','dedupLookup','dedupBegin','dedupStage','dedupFinish','dedupGet','dedupArchive']);
function dispatchSql(operation, payload) {
  if(operation==='fileRetention'){const hex=Buffer.from(JSON.stringify(payload),'utf8').toString('hex');return `SELECT rain_tree.file_retention(convert_from(decode('${hex}','hex'),'UTF8')::jsonb) AS result`;}
  if(operation==='customerMerge'){const hex=Buffer.from(JSON.stringify(payload),'utf8').toString('hex');return `SELECT rain_tree.merge_customer(convert_from(decode('${hex}','hex'),'UTF8')::jsonb) AS result`;}
  if(operation==='customerManagement'){const hex=Buffer.from(JSON.stringify(payload),'utf8').toString('hex');return `SELECT rain_tree.customer_management(convert_from(decode('${hex}','hex'),'UTF8')::jsonb) AS result`;}
  if(operation==='delivery'){const hex=Buffer.from(JSON.stringify(payload),'utf8').toString('hex');return `SELECT rain_tree.delivery(convert_from(decode('${hex}','hex'),'UTF8')::jsonb) AS result`;}
  if(operation==='workbench'){const hex=Buffer.from(JSON.stringify(payload),'utf8').toString('hex');return `WITH checked AS(SELECT rain_tree.workbench(convert_from(decode('${hex}','hex'),'UTF8')::jsonb) AS result) SELECT CASE WHEN result ? 'tasks' THEN jsonb_set(result,'{tasks}',(SELECT COALESCE(jsonb_agg(t||jsonb_build_object('trips',(SELECT COALESCE(jsonb_agg(DISTINCT v),'[]') FROM (SELECT value AS v FROM jsonb_array_elements(t->'trips') UNION SELECT jsonb_build_object('name',tr.name,'date',tr.departure_date) FROM rain_tree.trip_sources s JOIN rain_tree.trips tr ON tr.id=s.trip_id AND tr.team_id=s.team_id WHERE s.task_id=(t->>'id')::uuid AND s.team_id=(convert_from(decode('${hex}','hex'),'UTF8')::jsonb->>'teamId')::uuid)q))),'[]') FROM jsonb_array_elements(result->'tasks')t)) ELSE result END AS result FROM checked`;}
  if(operation==='reviewDraft'){const hex=Buffer.from(JSON.stringify(payload),'utf8').toString('hex');return `SELECT rain_tree.review_draft(convert_from(decode('${hex}','hex'),'UTF8')::jsonb) AS result`;}
  if(operation==='dedupGet'){const hex=Buffer.from(JSON.stringify(payload),'utf8').toString('hex');return `WITH checked AS (SELECT rain_tree.dedup_dispatch('dedupGet',convert_from(decode('${hex}','hex'),'UTF8')::jsonb) AS result) SELECT result||jsonb_build_object('savedHashes',CASE WHEN result ? 'error' THEN '[]'::jsonb ELSE (SELECT COALESCE(jsonb_agg(number_hash),'[]'::jsonb) FROM rain_tree.dedup_saved WHERE report_id=(result->>'id')::uuid)END)||jsonb_build_object('savedCustomers',CASE WHEN result ? 'error' THEN '{}'::jsonb ELSE (SELECT COALESCE(jsonb_object_agg(number_hash,customer_id),'{}'::jsonb) FROM rain_tree.dedup_saved WHERE report_id=(result->>'id')::uuid)END) AS result FROM checked`;}
  if(operation==='manualArchive'){const hex=Buffer.from(JSON.stringify(payload),'utf8').toString('hex');return `SELECT rain_tree.manual_archive_guarded(convert_from(decode('${hex}','hex'),'UTF8')::jsonb) AS result`;}
  if (!allowed.has(operation) && !teamOperations.has(operation) && !rosterOperations.has(operation) && !dedupOperations.has(operation)) throw new Error('Unsupported database operation');
  // Only hex literals enter SQL. User text cannot close a string or inject SQL.
  const hex = Buffer.from(JSON.stringify(payload), 'utf8').toString('hex');
  return `SELECT rain_tree.${dedupOperations.has(operation)?'dedup_dispatch':rosterOperations.has(operation)?'roster_dispatch':teamOperations.has(operation) ? 'team_dispatch' : 'api_dispatch'}('${operation}',convert_from(decode('${hex}','hex'),'UTF8')::jsonb) AS result`;
}
function parseRows(response) {
  if (!Array.isArray(response.Columns) || !Array.isArray(response.Rows)) throw new Error('Invalid SQL response');
  return response.Rows.map(raw => {
    const values = JSON.parse(raw);
    if (!Array.isArray(values) || values.length !== response.Columns.length) throw new Error('Invalid SQL row');
    return Object.fromEntries(response.Columns.map((column, index) => [column, values[index]]));
  });
}
function createCloudSql(env = process.env) {
  if (!/^[a-z0-9-]{3,80}$/.test(env.CLOUDBASE_ENV_ID || '')) throw new Error('缺少CloudBase环境ID');
  const Client = require('tencentcloud-sdk-nodejs-tcb').tcb.v20180608.Client;
  // SCF rotating credentials are read for every call, never cached in source/config.
  const credentials = () => {
    const secretId = process.env.TENCENTCLOUD_SECRETID;
    const secretKey = process.env.TENCENTCLOUD_SECRETKEY;
    const token = process.env.TENCENTCLOUD_SESSIONTOKEN;
    if (!secretId || !secretKey || !token) throw new Error('需要云函数角色的临时凭据');
    return { secretId, secretKey, token };
  };
  return {
    async execute(sql) {
      const client = new Client({ credential: credentials(), region: env.CLOUDBASE_REGION || 'ap-shanghai', profile: { httpProfile: { endpoint: 'tcb.tencentcloudapi.com', reqTimeout: 10 } } });
      return parseRows(await client.ExecutePGSql({ EnvId: env.CLOUDBASE_ENV_ID, Sql: sql }));
    },
    async call(operation, payload) {
      const rows = await this.execute(require('./test-isolation').scopedSql(dispatchSql(operation, { requestId: randomUUID(), ...payload }),env.CLOUDBASE_DB_SCHEMA||'rain_tree'));
      if (rows.length !== 1 || typeof rows[0].result !== 'string') throw new Error('Invalid dispatch result');
      return JSON.parse(rows[0].result);
    }
  };
}
module.exports = { createCloudSql, dispatchSql, parseRows };
