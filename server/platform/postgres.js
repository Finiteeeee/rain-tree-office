const { Pool } = require('pg');
function createPostgres(env = process.env) {
  if (!env.PGHOST || !env.PGDATABASE || !env.PGUSER || !env.PGPASSWORD) throw new Error('缺少PostgreSQL服务端连接配置');
  // Only a loopback database may explicitly use plaintext transport.
  const local = ['127.0.0.1', 'localhost', '::1'].includes(env.PGHOST);
  if (env.PGSSLMODE === 'disable' && !local) throw new Error('远程数据库必须使用TLS并验证证书');
  const pool = new Pool({
    host: env.PGHOST, port: Number(env.PGPORT || 5432), database: env.PGDATABASE,
    user: env.PGUSER, password: env.PGPASSWORD,
    ssl: env.PGSSLMODE === 'disable' && local ? false : { rejectUnauthorized: true, ...(env.PGSSLROOTCERT ? { ca: env.PGSSLROOTCERT.replace(/\\n/g, '\n') } : {}) },
    max: 3, connectionTimeoutMillis: 8000, idleTimeoutMillis: 10000,
    options: '-c statement_timeout=8000 -c lock_timeout=3000 -c idle_in_transaction_session_timeout=10000'
  });
  // Do not dump driver errors which may contain infrastructure/credentials.
  pool.on('error', () => {});
  return {
    async transaction(fn) {
      const client = await pool.connect();
      try { await client.query('BEGIN'); const value = await fn(client); await client.query('COMMIT'); return value; }
      catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
      finally { client.release(); }
    },
    close: () => pool.end()
  };
}
module.exports = { createPostgres };
