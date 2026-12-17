const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
function migrationSources() {
  const files = fs.readdirSync(path.resolve(__dirname, '../database/migrations')).filter(name => /^\d{3}_[a-z_]+\.sql$/.test(name)).sort();
  return files.map(name => ({ name, sql: fs.readFileSync(path.resolve(__dirname, '../database/migrations', name), 'utf8').replace(/\r\n/g, '\n') }));
}
function initialCloudMigration() {
  const files = migrationSources();
  const sources = files;
  const statements = sources.map((source, index) => `EXECUTE $rain_migration_${index}$${source.sql}$rain_migration_${index}$;`).join('\n');
  const digests = sources.map(source => `('${source.name}','${createHash('sha256').update(source.sql).digest('hex')}')`).join(',');
  return `DO $rain_bootstrap$ BEGIN
    PERFORM pg_advisory_xact_lock(721197134);
    IF to_regnamespace('rain_tree') IS NOT NULL THEN RAISE EXCEPTION 'rain_tree already exists; refuse overwrite'; END IF;
    ${statements}
    CREATE TABLE rain_tree.schema_migrations(filename text PRIMARY KEY,digest text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now());
    REVOKE ALL ON rain_tree.schema_migrations FROM PUBLIC;
    INSERT INTO rain_tree.schema_migrations(filename,digest) VALUES ${digests};
  END $rain_bootstrap$`;
}
function upgradeCloudMigration() {
  const steps = migrationSources().map((source, index) => {
    const digest = createHash('sha256').update(source.sql).digest('hex');
    return `IF EXISTS(SELECT 1 FROM rain_tree.schema_migrations WHERE filename='${source.name}') THEN
      IF NOT EXISTS(SELECT 1 FROM rain_tree.schema_migrations WHERE filename='${source.name}' AND digest='${digest}') THEN RAISE EXCEPTION 'migration digest mismatch'; END IF;
    ELSE EXECUTE $rain_upgrade_${index}$${source.sql}$rain_upgrade_${index}$;
      INSERT INTO rain_tree.schema_migrations(filename,digest) VALUES('${source.name}','${digest}'); END IF;`;
  });
  return `DO $rain_upgrade$ BEGIN PERFORM pg_advisory_xact_lock(721197134); ${steps.join('\n')} END $rain_upgrade$`;
}
if (require.main === module) {
  (async () => {
    const { cliCredentials } = require('./cloud-credentials');
    const Client = require('tencentcloud-sdk-nodejs-tcb').tcb.v20180608.Client;
    const client = new Client({ credential: cliCredentials(), region: 'ap-shanghai', profile: { httpProfile: { reqTimeout: 20 } } });
    const response = await client.ExecutePGSql({ EnvId: 'example-cloud-env', Sql: process.argv.includes('--upgrade') ? upgradeCloudMigration() : initialCloudMigration() });
    console.log(JSON.stringify({ migrated: true, requestId: response.RequestId }));
  })().catch(error => { console.error(JSON.stringify({ migrated: false, code: error.code || 'MIGRATION_FAILED' })); process.exitCode = 1; });
}
module.exports = { initialCloudMigration, upgradeCloudMigration };
