// Synthetic SQL probe rolls back all probe rows; never reads the original schema.
const {randomUUID,randomBytes,createHash}=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const envId='example-cloud-env';
function buildProbe(){
 const actor=randomUUID(),team=randomUUID(),master=randomUUID(),source=randomUUID(),merge=randomUUID(),d1=randomUUID(),d2=randomUUID(),hash=randomBytes(32).toString('hex');
 const encryption=require('../server/platform/encryption').createEncryption(randomBytes(32).toString('hex'),randomBytes(32).toString('hex'));
 const literal=value=>`convert_from(decode('${Buffer.from(JSON.stringify(value)).toString('hex')}','hex'),'UTF8')::jsonb`;
 const cipher=id=>encryption.encrypt({name:'发布验证虚构客户'},`customer:${team}:${id}`),a=cipher(master),b=cipher(source);
 const payload=extra=>{const auditId=randomUUID();return literal({teamId:team,tokenHash:hash,requestId:randomUUID(),auditId,auditEnc:encryption.encrypt({synthetic:true},`audit:${team}:${auditId}`),...extra});};
 return `DO $probe$ DECLARE r jsonb; BEGIN BEGIN
 INSERT INTO rain_tree_test.users(id,app_id,openid)VALUES('${actor}','release-040-probe','${actor}');
 INSERT INTO rain_tree_test.sessions(token_hash,user_id,expires_at)VALUES('${hash}','${actor}',now()+interval '1 minute');
 INSERT INTO rain_tree_test.teams(id,name,creator_user_id,creation_key)VALUES('${team}','发布探针（回滚）','${actor}','${team}');
 INSERT INTO rain_tree_test.memberships(team_id,user_id,role)VALUES('${team}','${actor}','creator');
 INSERT INTO rain_tree_test.customers(id,team_id,profile_enc,created_by)VALUES('${master}','${team}','${a}','${actor}'),('${source}','${team}','${b}','${actor}');
 INSERT INTO rain_tree_test.documents(id,team_id,customer_id,type_code,number_enc,number_hmac,is_primary)VALUES('${d1}','${team}','${master}','passport:GB','${encryption.encrypt('SYNTHETIC-1',`document:${team}:${d1}`)}','probe-1',true),('${d2}','${team}','${source}','passport:GB','${encryption.encrypt('SYNTHETIC-2',`document:${team}:${d2}`)}','probe-2',true);
 r:=rain_tree_test.customer_management(${payload({mode:'profile',customerId:master,expectedVersion:1,profileEnc:a})});IF r->>'version' IS DISTINCT FROM '2' THEN RAISE EXCEPTION 'profile probe failed';END IF;
 r:=rain_tree_test.merge_customer(${payload({mode:'merge',masterId:master,sourceId:source,masterVersion:2,sourceVersion:1,mergeId:merge,profileEnc:a})});IF r->>'status' IS DISTINCT FROM 'merge' OR(SELECT count(*)FROM rain_tree_test.documents WHERE customer_id='${master}')<>2 THEN RAISE EXCEPTION 'merge probe failed';END IF;
 r:=rain_tree_test.merge_customer(${payload({mode:'undo',mergeId:merge})});IF r->>'status' IS DISTINCT FROM 'undo' OR(SELECT count(*)FROM rain_tree_test.documents WHERE customer_id='${source}')<>1 THEN RAISE EXCEPTION 'undo probe failed';END IF;
 r:=rain_tree_test.customer_management(${payload({mode:'logs',offset:0})});IF jsonb_array_length(r->'records') IS DISTINCT FROM 3 THEN RAISE EXCEPTION 'audit probe failed';END IF;
 r:=rain_tree_test.file_retention(${payload({mode:'list',offset:0,all:false})});IF r->'records' IS DISTINCT FROM '[]'::jsonb OR r->>'dueCount' IS DISTINCT FROM '0' THEN RAISE EXCEPTION 'retention probe failed';END IF;
 UPDATE rain_tree_test.memberships SET status='removed' WHERE team_id='${team}' AND user_id='${actor}';
 r:=rain_tree_test.file_retention(${payload({mode:'list',offset:0})});IF r->>'error' IS DISTINCT FROM 'TEAM_ACCESS_DENIED' THEN RAISE EXCEPTION 'revocation probe failed';END IF;
 RAISE SQLSTATE 'P9001';EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL;END;END $probe$;`;
}
async function verify(){
 const Client=require('tencentcloud-sdk-nodejs-tcb').tcb.v20180608.Client,c=new Client({credential:require('./cloud-credentials').cliCredentials(envId),region:'ap-shanghai',profile:{httpProfile:{reqTimeout:30}}}),{parseRows}=require('../server/platform/cloud-sql');
 const probe=await c.ExecutePGSql({EnvId:envId,Sql:buildProbe()});
 const checked=await c.ExecutePGSql({EnvId:envId,Sql:"SELECT filename,digest,(NOT EXISTS(SELECT 1 FROM rain_tree_test.users WHERE app_id='release-040-probe'))AS rolled_back FROM rain_tree_test.schema_migrations ORDER BY filename"}),rows=parseRows(checked);
 const files=fs.readdirSync(path.resolve(__dirname,'../database/migrations')).filter(f=>/^\d{3}_.*\.sql$/.test(f)).sort();
 if(rows.length!==files.length||rows.some((r,i)=>r.filename!==files[i]||r.digest!==createHash('sha256').update(fs.readFileSync(path.resolve(__dirname,'../database/migrations',files[i]),'utf8').replace(/\r\n/g,'\n')).digest('hex')||r.rolled_back!=='true'))throw Error('Cloud test migration or rollback mismatch');
 const result={checkedAt:new Date().toISOString(),schema:'rain_tree_test',migrationCount:rows.length,allMigrationDigestsMatch:true,profileMergeUndoAuditRetentionRevocationSql:true,syntheticRowsRolledBack:true,originalSchemaAccessed:false,probeRequestId:probe.RequestId,checkRequestId:checked.RequestId,realPhoneNewFeaturesVerified:false};
 fs.writeFileSync(path.resolve(__dirname,'../docs/acceptance-report/development-fixes/evidence/release-040/cloud-sql-check.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));return result;
}
if(require.main===module)verify().catch(e=>{console.error(JSON.stringify({verified:false,code:e.code||'SQL_PROBE_FAILED',message:e.code?undefined:e.message}));process.exitCode=1;});
module.exports={buildProbe};
