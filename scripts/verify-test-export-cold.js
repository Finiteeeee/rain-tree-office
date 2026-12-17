// Real cloud regression in a rollback-only synthetic team. Never queries original schema.
const {randomUUID,randomBytes}=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
async function verify(){
 const Client=require('tencentcloud-sdk-nodejs-tcb').tcb.v20180608.Client;
 const EnvId='example-cloud-env',client=new Client({credential:require('./cloud-credentials').cliCredentials(EnvId),region:'ap-shanghai',profile:{httpProfile:{reqTimeout:30}}});
 const actor=randomUUID(),team=randomUUID(),hash=randomBytes(32).toString('hex');
 const Sql=`DO $probe$ DECLARE result jsonb; BEGIN BEGIN
 INSERT INTO rain_tree_test.users(id,app_id,openid)VALUES('${actor}','export-cold-probe','${actor}');
 INSERT INTO rain_tree_test.sessions(token_hash,user_id,expires_at)VALUES('${hash}','${actor}',now()+interval '1 minute');
 INSERT INTO rain_tree_test.teams(id,name,creator_user_id,creation_key)VALUES('${team}','导出冷启动回归（临时回滚）','${actor}','${team}');
 INSERT INTO rain_tree_test.memberships(team_id,user_id,role)VALUES('${team}','${actor}','creator');
 result:=rain_tree_test.delivery(jsonb_build_object('teamId','${team}','tokenHash','${hash}','mode','customers'));
 IF result->'records' IS DISTINCT FROM '[]'::jsonb THEN RAISE EXCEPTION 'export cold regression failed';END IF;
 RAISE SQLSTATE 'P9001';
 EXCEPTION WHEN SQLSTATE 'P9001' THEN NULL;END;END $probe$;`;
 await client.ExecutePGSql({EnvId,Sql});
 const checked=await client.ExecutePGSql({EnvId,Sql:"SELECT EXISTS(SELECT 1 FROM rain_tree_test.schema_migrations WHERE filename='011_delivery_record_type.sql') AS migrated,position('tr rain_tree_test.trips%ROWTYPE' in pg_get_functiondef('rain_tree_test.delivery(jsonb)'::regprocedure))>0 AS typed,NOT EXISTS(SELECT 1 FROM rain_tree_test.users WHERE app_id='export-cold-probe') AS probe_rolled_back"});
 const row=require('../server/platform/cloud-sql').parseRows(checked)[0];
 if(!['migrated','typed','probe_rolled_back'].every(k=>row[k]==='true'))throw Error('Cloud verification failed');
 const result={verifiedAt:new Date().toISOString(),schema:'rain_tree_test',migration:'011_delivery_record_type.sql',firstCustomerQueryPassed:true,typedTripVariable:true,syntheticProbeRolledBack:true,originalSchemaAccessed:false,realPhoneExportRetest:'pending',requestId:checked.RequestId};
 const output=path.resolve(__dirname,'../docs/acceptance-report/development-fixes/evidence/export-cold-fix/cloud-check.json');fs.writeFileSync(output,JSON.stringify(result,null,2));console.log(JSON.stringify(result));return result;
}
if(require.main===module)verify().catch(e=>{console.error(JSON.stringify({verified:false,code:e.code||'CLOUD_CHECK_FAILED'}));process.exitCode=1;});
module.exports={verify};
