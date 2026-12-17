const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { createFoundation, customerInput, hashToken } = require('../server/services/foundation');
const { createEncryption } = require('../server/platform/encryption');
const { createWechatExchange } = require('../server/platform/wechat');
const { createServer, configuredFoundation } = require('../server');
const { createPostgres } = require('../server/platform/postgres');
const { prepare } = require('../scripts/prepare-local-config');
const { migrate } = require('../scripts/migrate');
const { packageApi } = require('../scripts/package-api');
const keys = () => [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')];
function storeFor(db) {
  return { transaction: fn => db.transaction(tx => fn({ query: (sql, params) => params ? tx.query(sql, params) : tx.exec(sql).then(result => result.at(-1)) })) };
}
const specimen = name => ({ name, documents: [{ typeCode: 'passport:GB', number: 'TEST-00-123', isPrimary: true }] });

test('密文随机化、团队绑定、篡改检测及独立索引密钥', () => {
  const encryption = createEncryption(...keys());
  const first = encryption.encrypt('TEST-SECRET', 'team:a');
  const second = encryption.encrypt('TEST-SECRET', 'team:a');
  assert.notEqual(first, second); assert.ok(!first.includes('TEST-SECRET'));
  assert.equal(encryption.decrypt(first, 'team:a'), 'TEST-SECRET');
  assert.throws(() => encryption.decrypt(first, 'team:b'));
  const parts = first.split('.'); parts[2] = randomBytes(16).toString('base64');
  assert.throws(() => encryption.decrypt(parts.join('.'), 'team:a'));
  assert.notEqual(encryption.documentHash('a', 'passport:GB', '001'), encryption.documentHash('b', 'passport:GB', '001'));
  assert.notEqual(encryption.documentHash('a', 'passport:GB', '001'), encryption.documentHash('a', 'national_id:GB', '001'));
  const same = randomBytes(32).toString('hex'); assert.throws(() => createEncryption(same, same));
});

test('微信适配器只请求官方地址、不向下游泄露session_key、code错误/异常响应拒绝', async () => {
  const appId = 'wx0000000000000000'; const appSecret = '1'.repeat(32);
  let captured;
  const exchange = createWechatExchange({ appId, appSecret, fetchImpl: async (url, options) => {
    captured = url; assert.equal(options.redirect, 'error');
    return { ok: true, json: async () => ({ openid: 'test_openid', session_key: 'not-for-client' }) };
  } });
  assert.deepEqual(await exchange('test-code'), { appId, openid: 'test_openid' });
  assert.equal(captured.origin, 'https://api.weixin.qq.com');
  assert.equal(captured.searchParams.get('grant_type'), 'authorization_code');
  await assert.rejects(exchange('bad&code'), { code: 'INVALID_CODE' });
  for (const payload of [{ errcode: 40029 }, { errcode: 40163 }, {}, { openid: 'test' }]) {
    const bad = createWechatExchange({ appId, appSecret, fetchImpl: async () => ({ ok: true, json: async () => payload }) });
    await assert.rejects(bad('test-code'));
  }
  const upstream = createWechatExchange({ appId, appSecret, fetchImpl: async () => { throw new Error(`url=${appSecret}`); } });
  await assert.rejects(upstream('test-code'), error => error.code === 'WECHAT_UNAVAILABLE' && !error.message.includes(appSecret));
});

test('手动建档全球证件规则、日期和字段类型在服务端校验', () => {
  assert.equal(customerInput(specimen('境外测试客户')).documents[0].number, 'TEST00123');
  assert.throws(() => customerInput({ ...specimen(''), name: ' ' }), { code: 'INVALID_INPUT' });
  assert.throws(() => customerInput({ ...specimen('客户'), birthDate: '2025-02-30' }), { code: 'INVALID_BIRTH_DATE' });
  assert.throws(() => customerInput({ ...specimen('客户'), documents: [{ typeCode: 'passport:GB', number: 123, isPrimary: true }] }), { code: 'INVALID_DOCUMENT' });
  assert.throws(() => customerInput({ ...specimen('客户'), documents: [{ typeCode: 'passport:GB', number: 'A', isPrimary: false }] }), { code: 'PRIMARY_DOCUMENT_REQUIRED' });
  const duplicate = specimen('客户'); duplicate.documents.push({ ...duplicate.documents[0], number: 'test00123' });
  assert.throws(() => customerInput(duplicate), { code: 'DUPLICATE_DOCUMENT' });
});

test('私有配置创建不覆盖、远程数据库不允许关闭TLS、缺配置不开放业务', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rain-tree-config-'));
  const filename = path.join(directory, '.env.local');
  try {
    assert.equal(prepare(filename).created, true); const first = fs.readFileSync(filename, 'utf8');
    assert.match(first, /WX_APP_SECRET=\n/); assert.equal(prepare(filename).created, false);
    assert.equal(fs.readFileSync(filename, 'utf8'), first);
    const values = Object.fromEntries(first.split('\n').filter(line => !line.startsWith('#')).map(line => line.split('=')));
    assert.notEqual(values.DATA_ENCRYPTION_KEY, values.DOCUMENT_INDEX_KEY);
    assert.throws(() => createPostgres({ PGHOST: 'remote.example', PGDATABASE: 'db', PGUSER: 'user', PGPASSWORD: 'test', PGSSLMODE: 'disable' }));
    assert.equal(configuredFoundation({}), null);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('业务部署包白名单不包含私有配置、名单、PGlite或前端页面，缺配置仍关闭业务', async () => {
  const bundle = packageApi();
  try {
    function walk(dir) { return fs.readdirSync(dir, { withFileTypes: true }).flatMap(item => item.isDirectory() ? walk(path.join(dir, item.name)) : [path.relative(bundle.destination, path.join(dir, item.name)).replace(/\\/g, '/')]); }
    assert.deepEqual(walk(bundle.destination).sort(), [...bundle.sources, 'package.json','package-lock.json', 'scf_bootstrap'].sort());
    assert.deepEqual(Object.keys(require(path.join(bundle.destination, 'package.json')).dependencies).sort(), ['cos-nodejs-sdk-v5','opencc-js','pg','pinyin-pro','tencentcloud-sdk-nodejs-tcb','xlsx']);
    assert.doesNotMatch(fs.readFileSync(path.join(bundle.destination, 'scf_bootstrap'), 'utf8'), /\r/);
    assert.equal(require(path.join(bundle.destination, 'server/index.js')).configuredFoundation({}), null);
    const deployment = JSON.parse(fs.readFileSync(path.join(bundle.directory, 'cloudbaserc.json'), 'utf8'));
    assert.equal('envVariables' in deployment.functions[0], false, '更新包不能覆盖云函数私有密钥');
    assert.equal(deployment.functions[0].installDependency,false);
    const lock=require(path.join(bundle.destination,'package-lock.json'));
    assert.equal(lock.packages['node_modules/xlsx'].version,'0.20.3');
    assert.equal(lock.packages[''].devDependencies,undefined);
    assert.deepEqual(lock.packages[''].dependencies,require(path.join(bundle.destination,'package.json')).dependencies);
  } finally { fs.rmSync(bundle.directory, { recursive: true, force: true }); }
});

test('隔离PostgreSQL引擎：真实DDL、事务、持久化、团队权限和HTTP流程（不代表云端验证）', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rain-tree-pg-'));
  let db = new PGlite(directory); let store = storeFor(db);
  const encryption = createEncryption(...keys());
  // Explicit test-only upstream stub. Production exports no fake-login mode.
  const exchangeWechat = async code => ({ appId: 'wx0000000000000000', openid: `test-${code}` });
  let api = createFoundation({ store, encryption, exchangeWechat });
  let alice; let bob; let team; let customer;
  try {
    await t.test('迁移首次执行并可重复运行；失败整体回滚', async () => {
      assert.deepEqual(await migrate(store), ['001_foundation.sql', '002_cloud_dispatch.sql', '003_teams_trips.sql','004_roster_upload.sql','005_dedup_reports.sql','006_manual_archive.sql','007_review_drafts.sql','008_manual_identity.sql','009_workbench.sql','010_delivery.sql','011_delivery_record_type.sql','012_customer_management.sql','013_customer_merge.sql','014_file_retention.sql']);
      assert.deepEqual(await migrate(store), []);
      await assert.rejects(store.transaction(async client => {
        await client.query('CREATE TABLE rain_tree.rollback_check(id integer)'); throw new Error('test rollback');
      }));
      assert.equal((await db.query("SELECT to_regclass('rain_tree.rollback_check') AS name")).rows[0].name, null);
    });
    await t.test('同一微信身份不重复建用户，会话只存摘要且拒绝伪造', async () => {
      alice = await api.login('alice'); bob = await api.login('bob');
      const repeated = await api.login('alice'); assert.equal(alice.userId, repeated.userId);
      assert.notEqual(alice.token, repeated.token);
      const stored = await db.query('SELECT token_hash FROM rain_tree.sessions WHERE user_id=$1', [alice.userId]);
      assert.ok(stored.rows.some(row => row.token_hash === hashToken(alice.token)));
      assert.ok(stored.rows.every(row => row.token_hash !== alice.token));
      await assert.rejects(api.me('fake'), { code: 'UNAUTHORIZED' });
    });
    await t.test('创建团队事务写创建者及审计；重试同请求不重复创建', async () => {
      const body = { name: '隔离测试团队', creationKey: 'test-request-0001' };
      team = await api.createTeam(alice.token, body);
      assert.deepEqual(await api.createTeam(alice.token, body), team);
      await assert.rejects(api.createTeam(alice.token, { ...body, name: '改名' }), { code: 'IDEMPOTENCY_CONFLICT' });
      assert.equal((await api.listTeams(alice.token)).teams.length, 1);
      assert.equal((await api.listTeams(bob.token)).teams.length, 0);
      assert.equal((await db.query("SELECT count(*) FROM rain_tree.audit_events WHERE action='team:create'")).rows[0].count, 1);
    });
    await t.test('手动护照建档持久化；跨团队访问拒绝；列表不暴露证件', async () => {
      await assert.rejects(api.createCustomer(bob.token, team.id, specimen('无权测试')), { code: 'TEAM_ACCESS_DENIED' });
      customer = await api.createCustomer(alice.token, team.id, specimen('境外测试客户'));
      const list = await api.listCustomers(alice.token, team.id);
      assert.equal(list.customers[0].name, '境外测试客户');
      assert.ok(!JSON.stringify(list).includes('TEST00123'));
      const raw = await db.query('SELECT number_enc FROM rain_tree.documents');
      assert.ok(!raw.rows[0].number_enc.includes('TEST00123'));
      await assert.rejects(api.getCustomer(bob.token, team.id, customer.id), { code: 'TEAM_ACCESS_DENIED' });
    });
    await t.test('重复证件返回冲突并回滚客户/审计；不同类型同号允许', async () => {
      const before = (await db.query('SELECT count(*) FROM rain_tree.customers')).rows[0].count;
      await assert.rejects(api.createCustomer(alice.token, team.id, specimen('重复测试')), { code: 'DOCUMENT_EXISTS' });
      assert.equal((await db.query('SELECT count(*) FROM rain_tree.customers')).rows[0].count, before);
      const otherType = specimen('身份证测试'); otherType.documents[0].typeCode = 'national_id:GB';
      await api.createCustomer(alice.token, team.id, otherType);
    });
    await t.test('审计写入失败时不返回完整证件；日志不能更新、删除或清空', async () => {
      const failingStore = { transaction: fn => store.transaction(client => fn({ query: (sql, args) => {
        if (sql.startsWith('INSERT INTO rain_tree.audit_events')) throw new Error('test audit outage');
        return client.query(sql, args);
      } })) };
      const failingApi = createFoundation({ store: failingStore, encryption, exchangeWechat });
      await assert.rejects(failingApi.getCustomer(alice.token, team.id, customer.id));
      const detail = await api.getCustomer(alice.token, team.id, customer.id);
      assert.equal(detail.documents[0].number, 'TEST00123');
      assert.equal((await db.query("SELECT count(*) FROM rain_tree.audit_events WHERE action='document:read'")).rows[0].count, 1);
      for (const sql of ["UPDATE rain_tree.audit_events SET action='fake'", 'DELETE FROM rain_tree.audit_events', 'TRUNCATE rain_tree.audit_events']) await assert.rejects(db.exec(sql), /append-only/);
    });
    await t.test('普通成员拥有客户业务权限；成员移除后同一会话立即失权', async () => {
      await db.query("INSERT INTO rain_tree.memberships(team_id,user_id,role) VALUES($1,$2,'member')", [team.id, bob.userId]);
      assert.equal((await api.getCustomer(bob.token, team.id, customer.id)).id, customer.id);
      await db.query("UPDATE rain_tree.memberships SET status='removed',removed_at=now() WHERE team_id=$1 AND user_id=$2", [team.id, bob.userId]);
      await assert.rejects(api.getCustomer(bob.token, team.id, customer.id), { code: 'TEAM_ACCESS_DENIED' });
      assert.equal((await api.listTeams(bob.token)).teams.length, 0);
    });
    await t.test('外键阻止客户证件跨团队关联', async () => {
      const other = await api.createTeam(alice.token, { name: '另一个测试团队', creationKey: 'test-request-0002' });
      await assert.rejects(db.query('INSERT INTO rain_tree.documents(id,team_id,customer_id,type_code,number_enc,number_hmac,is_primary) VALUES($1,$2,$3,$4,$5,$6,true)', [randomUUID(), other.id, customer.id, 'passport:GB', 'invalid', 'invalid']), error => error.code === '23503');
    });
    await t.test('进程数据库关闭后重新打开仍可读取同一会话及客户', async () => {
      await db.close(); db = new PGlite(directory); store = storeFor(db);
      api = createFoundation({ store, encryption, exchangeWechat });
      assert.equal((await api.getCustomer(alice.token, team.id, customer.id)).name, '境外测试客户');
      assert.deepEqual(await migrate(store), []);
    });
    await t.test('真实HTTP：登录、团队、客户、参数错误和伪造角色拒绝', async () => {
      const server = createServer({ foundation: api, apiPrefix: '/rain-tree-api' });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      const base = `http://127.0.0.1:${server.address().port}/rain-tree-api`;
      try {
        const request = (route, { token = alice.token, data, method = 'GET', headers = {} } = {}) => fetch(`${base}${route}`, { method, headers: { authorization: `Bearer ${token}`, ...(data !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: data === undefined ? undefined : JSON.stringify(data) });
        const loggedIn = await request('/v1/auth/wechat', { method: 'POST', data: { code: 'http-user' } });
        assert.equal(loggedIn.status, 200); assert.equal((await loggedIn.json()).token.length, 43);
        assert.equal((await request('/v1/teams')).status, 200);
        assert.equal((await request(`/v1/teams/${team.id}/customers/${customer.id}`, { token: bob.token, headers: { 'x-role': 'creator', 'x-user-id': alice.userId } })).status, 403);
        assert.equal((await request(`/v1/teams/${team.id}/customers?offset=-1`)).status, 400);
        assert.equal((await request('/v1/teams', { method: 'POST', data: [] })).status, 400);
        assert.equal((await request('/v1/teams', { method: 'POST', data: { name: 'x'.repeat(33000) } })).status, 413);
        assert.equal((await request('/v1/teams', { method: 'POST' })).status, 415);
      } finally { await new Promise(resolve => server.close(resolve)); }
    });
    await t.test('退出与过期会话立即拒绝', async () => {
      await api.logout(alice.token);
      await assert.rejects(api.me(alice.token), { code: 'SESSION_EXPIRED' });
      const expiring = await api.login('expiry');
      await db.query("UPDATE rain_tree.sessions SET expires_at=now()-interval '1 second' WHERE token_hash=$1", [hashToken(expiring.token)]);
      await assert.rejects(api.me(expiring.token), { code: 'SESSION_EXPIRED' });
    });
  } finally { await db.close(); fs.rmSync(directory, { recursive: true, force: true }); }
});
