const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createPostgres } = require('../server/platform/postgres');
const directory = path.resolve(__dirname, '../database/migrations');
async function migrate(store) {
  return store.transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(721197134)');
    let exists = (await db.query("SELECT to_regclass('rain_tree.schema_migrations') AS name")).rows[0].name;
    const applied = [];
    for (const filename of fs.readdirSync(directory).filter(name => /^\d{3}_[a-z_]+\.sql$/.test(name)).sort()) {
      const sql = fs.readFileSync(path.join(directory, filename), 'utf8');
      const digest = createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');
      const existing = exists ? (await db.query('SELECT digest FROM rain_tree.schema_migrations WHERE filename=$1', [filename])).rows[0] : null;
      if (existing) {
        if (existing.digest !== digest) throw new Error('已执行迁移与本地文件不一致，停止部署');
        continue;
      }
      await db.query(sql);
      if (!exists) {
        await db.query('CREATE TABLE rain_tree.schema_migrations(filename text PRIMARY KEY,digest text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
        await db.query('REVOKE ALL ON rain_tree.schema_migrations FROM PUBLIC'); exists = true;
      }
      await db.query('INSERT INTO rain_tree.schema_migrations(filename,digest) VALUES($1,$2)', [filename, digest]);
      applied.push(filename);
    }
    return applied;
  });
}
if (require.main === module) {
  let store;
  (async () => { store = createPostgres(); console.log(JSON.stringify({ applied: await migrate(store) })); })()
    .catch(() => { console.error('迁移失败；事务已回滚。请检查连接、权限、已有schema及迁移记录。'); process.exitCode = 1; })
    .finally(async () => { await store?.close(); });
}
module.exports = { migrate };
