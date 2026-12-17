const test=require('node:test'),assert=require('node:assert/strict'),{PGlite}=require('@electric-sql/pglite'),{initialCloudMigration}=require('../scripts/migrate-cloud'),{scopedSql}=require('../server/platform/test-isolation'),{buildProbe}=require('../scripts/verify-test-release');
test('发布SQL探针只操作测试schema，验证新增操作后整体回滚，不留客户或审计',async t=>{
 const db=new PGlite();t.after(()=>db.close());await db.exec(scopedSql(initialCloudMigration(),'rain_tree_test'));const sql=buildProbe();assert.doesNotMatch(sql,/\brain_tree\./);await db.exec(sql);
 for(const table of ['users','teams','customers','documents','audit_events','customer_merges'])assert.equal((await db.query(`SELECT count(*)n FROM rain_tree_test.${table}`)).rows[0].n,0,table);
 await db.exec("CREATE OR REPLACE FUNCTION rain_tree_test.customer_management(payload jsonb)RETURNS jsonb LANGUAGE sql AS $$SELECT '{\"error\":\"PROBE_FAILURE\"}'::jsonb$$");await assert.rejects(db.exec(buildProbe()),/profile probe failed/);assert.equal((await db.query('SELECT count(*)n FROM rain_tree_test.users')).rows[0].n,0);
});
