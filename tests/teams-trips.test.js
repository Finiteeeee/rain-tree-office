const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { initialCloudMigration, upgradeCloudMigration } = require('../scripts/migrate-cloud');
const { dispatchSql } = require('../server/platform/cloud-sql');
const { createCloudFoundation } = require('../server/services/cloud-foundation');
const { createEncryption } = require('../server/platform/encryption');
const { createInvitationCode } = require('../server/platform/wechat-code');
const { createServer } = require('../server');
const { countsRetained } = require('../scripts/verify-team-cloud');

test('升级聚合验证拒绝数据数量减少或基线缺项，不读取业务字段', () => {
  const counts = { users: 1, teams: 1, memberships: 1, customers: 1, documents: 2, audits: 3 };
  assert.equal(countsRetained(counts, { ...counts, audits: 4 }), true);
  assert.equal(countsRetained(counts, { ...counts, customers: 0 }), false);
  assert.equal(countsRetained({}, counts), false);
});

test('从原两项迁移增量升级保留已存在的加密客户与会话，并拒绝修改过的迁移摘要', async () => {
  const db = new PGlite();
  try {
    await db.exec('CREATE SCHEMA migration_fixture');
    for (const filename of ['001_foundation.sql', '002_cloud_dispatch.sql']) await db.exec(fs.readFileSync(path.resolve(__dirname, '../database/migrations', filename), 'utf8'));
    await db.exec('CREATE TABLE rain_tree.schema_migrations(filename text PRIMARY KEY,digest text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
    for (const filename of ['001_foundation.sql', '002_cloud_dispatch.sql']) {
      const source = fs.readFileSync(path.resolve(__dirname, '../database/migrations', filename), 'utf8').replace(/\r\n/g, '\n');
      await db.query('INSERT INTO rain_tree.schema_migrations(filename,digest) VALUES($1,$2)', [filename, createHash('sha256').update(source).digest('hex')]);
    }
    const encryption = createEncryption(randomBytes(32).toString('hex'), randomBytes(32).toString('hex'));
    const api = createCloudFoundation({ sql: { call: async (op, payload) => (await db.query(dispatchSql(op, { requestId: randomUUID(), ...payload }))).rows[0].result }, encryption, exchangeWechat: async () => ({ appId: 'wx0000000000000000', openid: 'upgrade-test' }) });
    const login = await api.login('test-code'); const team = await api.createTeam(login.token, { name: '升级测试团队', creationKey: 'upgrade-test-0001' });
    const customer = await api.createCustomer(login.token, team.id, { name: '升级测试客户', documents: [{ typeCode: 'passport:GB', number: 'TEST-UPGRADE', isPrimary: true }] });
    const before = (await db.query('SELECT profile_enc FROM rain_tree.customers WHERE id=$1', [customer.id])).rows[0].profile_enc;
    await db.exec(upgradeCloudMigration()); await db.exec(upgradeCloudMigration());
    assert.equal((await db.query('SELECT profile_enc FROM rain_tree.customers WHERE id=$1', [customer.id])).rows[0].profile_enc, before);
    assert.equal((await api.me(login.token)).userId, login.userId);
    assert.equal((await api.getTeam(login.token, team.id)).version, 1);
    assert.equal((await api.getCustomer(login.token, team.id, customer.id)).name, '升级测试客户');
    await db.query("UPDATE rain_tree.schema_migrations SET digest='bad' WHERE filename='001_foundation.sql'");
    await assert.rejects(db.exec(upgradeCloudMigration()), /migration digest mismatch/);
    assert.equal((await db.query('SELECT count(*) FROM rain_tree.customers')).rows[0].count, 1);
  } finally { await db.close(); }
});

test('邀请、角色、退出及团期使用单次PG事务，权限和数据保留回归', async t => {
  const db = new PGlite();
  await db.exec(initialCloudMigration());
  await db.exec(upgradeCloudMigration());
  const encryption = createEncryption(randomBytes(32).toString('hex'), randomBytes(32).toString('hex'));
  let qrCalls = 0;
  const sql = { call: async (op, data) => (await db.query(dispatchSql(op, { requestId: randomUUID(), ...data }))).rows[0].result };
  const api = createCloudFoundation({ sql, encryption, exchangeWechat: async code => ({ appId: 'wx0000000000000000', openid: code }), invitationCode: async () => { qrCalls++; return { base64: 'test-only-image' }; } });
  const owner = await api.login('owner'); const b = await api.login('member-b'); const c = await api.login('member-c'); const outsider = await api.login('outsider');
  const team = await api.createTeam(owner.token, { name: '隔离测试团队', creationKey: 'team-test-00001' });
  const fresh = () => api.getTeam(owner.token, team.id);
  let customer; let trip; let reusable;
  try {
    await t.test('邀请只存摘要，单次限额原子消费，已加入者重试不重复计数', async () => {
      reusable = await api.createInvite(owner.token, team.id, { hours: 24, maxUses: 10 });
      assert.match(reusable.inviteToken, /^[a-f0-9]{32}$/);
      const stored = await db.query('SELECT token_hash FROM rain_tree.invitations WHERE id=$1', [reusable.id]);
      assert.notEqual(stored.rows[0].token_hash, reusable.inviteToken);
      const once = await api.createInvite(owner.token, team.id, { hours: 1, maxUses: 1 });
      const joined = await Promise.allSettled([api.joinTeam(b.token, { inviteToken: once.inviteToken, displayName: '测试成员B' }), api.joinTeam(c.token, { inviteToken: once.inviteToken, displayName: '测试成员C' })]);
      assert.equal(joined.filter(result => result.status === 'fulfilled').length, 1);
      await api.joinTeam(b.token, { inviteToken: reusable.inviteToken, displayName: '测试成员B' });
      await api.joinTeam(c.token, { inviteToken: reusable.inviteToken, displayName: '测试成员C' });
      const before = (await db.query('SELECT used_count FROM rain_tree.invitations WHERE id=$1', [reusable.id])).rows[0].used_count;
      assert.equal((await api.joinTeam(b.token, { inviteToken: reusable.inviteToken, displayName: '测试成员B' })).alreadyJoined, true);
      assert.equal((await db.query('SELECT used_count FROM rain_tree.invitations WHERE id=$1', [reusable.id])).rows[0].used_count, before);
    });
    await t.test('普通成员不能管理邀请或生成码，失效/撤销邀请拒绝且不消费次数', async () => {
      await assert.rejects(api.createInvite(b.token, team.id, { hours: 1, maxUses: 1 }), { code: 'ADMIN_REQUIRED' });
      await assert.rejects(api.inviteCode(b.token, team.id, reusable.id, { inviteToken: reusable.inviteToken }), { code: 'ADMIN_REQUIRED' });
      assert.equal(qrCalls, 0);
      await api.inviteCode(owner.token, team.id, reusable.id, { inviteToken: reusable.inviteToken }); assert.equal(qrCalls, 1);
      await assert.rejects(api.inviteCode(owner.token, team.id, reusable.id, { inviteToken: 'a'.repeat(32) }), { code: 'INVITE_UNAVAILABLE' });
      const revoked = await api.createInvite(owner.token, team.id, { hours: 24, maxUses: 2 });
      await api.revokeInvite(owner.token, team.id, revoked.id);
      await assert.rejects(api.joinTeam(outsider.token, { inviteToken: revoked.inviteToken, displayName: '测试外部成员' }), { code: 'INVITE_UNAVAILABLE' });
      const expired = await api.createInvite(owner.token, team.id, { hours: 1, maxUses: 2 });
      await db.query("UPDATE rain_tree.invitations SET expires_at=now()-interval '1 second' WHERE id=$1", [expired.id]);
      await assert.rejects(api.invitationInfo(outsider.token, expired.inviteToken), { code: 'INVITE_UNAVAILABLE' });
      await assert.rejects(api.listInvites(outsider.token, team.id), { code: 'TEAM_ACCESS_DENIED' });
      assert.ok(!(JSON.stringify(await api.listInvites(owner.token, team.id))).includes(reusable.inviteToken));
    });
    await t.test('普通成员可建档和团期；规范名称+日期复用，修改版本冲突不覆盖', async () => {
      customer = await api.createCustomer(b.token, team.id, { name: '合成客户', documents: [{ typeCode: 'passport:GB', number: 'TEST123', isPrimary: true }] });
      trip = await api.createTrip(b.token, team.id, { name: '  台北  A团  ', departureDate: '2027-02-01' });
      const repeated = await api.createTrip(c.token, team.id, { name: '台北 A团', departureDate: '2027-02-01' });
      assert.equal(repeated.id, trip.id); assert.equal(repeated.existing, true);
      const changed = await api.updateTrip(c.token, team.id, trip.id, { name: '台北 B团', departureDate: '2027-02-02', expectedVersion: 1 });
      assert.equal(changed.version, 2);
      await assert.rejects(api.updateTrip(b.token, team.id, trip.id, { name: '旧页面覆盖', departureDate: '2027-02-03', expectedVersion: 1 }), { code: 'VERSION_CONFLICT' });
      const other = await api.createTrip(b.token, team.id, { name: '台北 C团', departureDate: '2027-02-03' });
      await assert.rejects(api.updateTrip(b.token, team.id, other.id, { name: changed.name, departureDate: changed.departureDate, expectedVersion: 1 }), { code: 'TRIP_EXISTS' });
      assert.equal((await api.listTrips(b.token, team.id)).trips.length, 2);
      await assert.rejects(api.listTrips(outsider.token, team.id), { code: 'TEAM_ACCESS_DENIED' });
      await assert.rejects(api.createTrip(b.token, team.id, { name: '日期测试', departureDate: '2027-02-30' }), { code: 'INVALID_TRIP' });
    });
    await t.test('只有创建者任免管理员，管理员不能移除其他管理员', async () => {
      let snapshot = await fresh();
      await assert.rejects(api.changeRole(b.token, team.id, { userId: c.userId, role: 'admin', expectedVersion: snapshot.version }), { code: 'CREATOR_REQUIRED' });
      await api.changeRole(owner.token, team.id, { userId: b.userId, role: 'admin', expectedVersion: snapshot.version });
      snapshot = await fresh();
      await api.changeRole(owner.token, team.id, { userId: c.userId, role: 'admin', expectedVersion: snapshot.version });
      snapshot = await fresh();
      await assert.rejects(api.removeMember(b.token, team.id, { userId: c.userId, expectedVersion: snapshot.version }), { code: 'ADMIN_REQUIRED' });
      await assert.rejects(api.changeRole(owner.token, team.id, { userId: b.userId, role: 'member', expectedVersion: 1 }), { code: 'VERSION_CONFLICT' });
      await api.setDisplayName(owner.token, team.id, { displayName: '测试创建者' });
      assert.equal((await fresh()).members.find(member => member.isSelf).displayName, '测试创建者');
    });
    await t.test('移除立即失权且保留业务数据，旧邀请不可绕过，重新邀请按普通成员加入', async () => {
      let snapshot = await fresh();
      await api.removeMember(owner.token, team.id, { userId: b.userId, expectedVersion: snapshot.version });
      await assert.rejects(api.getCustomer(b.token, team.id, customer.id), { code: 'TEAM_ACCESS_DENIED' });
      await assert.rejects(api.listTrips(b.token, team.id), { code: 'TEAM_ACCESS_DENIED' });
      await assert.rejects(api.joinTeam(b.token, { inviteToken: reusable.inviteToken, displayName: '旧邀请' }), { code: 'NEW_INVITE_REQUIRED' });
      assert.equal((await api.getCustomer(owner.token, team.id, customer.id)).id, customer.id);
      const newInvite = await api.createInvite(owner.token, team.id, { hours: 24, maxUses: 1 });
      await api.joinTeam(b.token, { inviteToken: newInvite.inviteToken, displayName: '重新加入B' });
      assert.equal((await api.getTeam(b.token, team.id)).role, 'member');
    });
    await t.test('转让创建者始终只有一个创建者，原创建者成为管理员；退出保留档案', async () => {
      let snapshot = await fresh();
      await assert.rejects(api.leaveTeam(owner.token, team.id, { expectedVersion: snapshot.version }), { code: 'CREATOR_PROTECTED' });
      await api.transferCreator(owner.token, team.id, { userId: c.userId, expectedVersion: snapshot.version });
      assert.equal((await api.getTeam(c.token, team.id)).role, 'creator');
      assert.equal((await fresh()).role, 'admin');
      assert.equal((await db.query("SELECT count(*) FROM rain_tree.memberships WHERE team_id=$1 AND role='creator' AND status='active'", [team.id])).rows[0].count, 1);
      snapshot = await fresh();
      await assert.rejects(api.transferCreator(owner.token, team.id, { userId: b.userId, expectedVersion: snapshot.version }), { code: 'CREATOR_REQUIRED' });
      await api.leaveTeam(owner.token, team.id, { expectedVersion: snapshot.version });
      await assert.rejects(api.getTeam(owner.token, team.id), { code: 'TEAM_ACCESS_DENIED' });
      assert.equal((await api.getCustomer(c.token, team.id, customer.id)).id, customer.id);
      assert.equal((await db.query("SELECT retention_class FROM rain_tree.audit_events WHERE action='creator:transfer'")).rows[0].retention_class, 'critical');
    });
    await t.test('审计失败回滚邀请及团期，不能产生无日志变更', async () => {
      await db.exec("CREATE FUNCTION rain_tree.test_block_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit blocked'; END $$; CREATE TRIGGER test_block_audit BEFORE INSERT ON rain_tree.audit_events FOR EACH STATEMENT EXECUTE FUNCTION rain_tree.test_block_audit()");
      const before = (await db.query('SELECT count(*) FROM rain_tree.invitations')).rows[0].count;
      await assert.rejects(api.createInvite(c.token, team.id, { hours: 24, maxUses: 10 }), /audit blocked/);
      assert.equal((await db.query('SELECT count(*) FROM rain_tree.invitations')).rows[0].count, before);
      await assert.rejects(api.createTrip(c.token, team.id, { name: '不应保存', departureDate: '2027-03-01' }), /audit blocked/);
      assert.equal((await api.listTrips(c.token, team.id)).trips.length, 2);
      await db.exec('DROP TRIGGER test_block_audit ON rain_tree.audit_events');
    });
    await t.test('HTTP邀请和团期路由使用路径对象及服务端身份，伪造role无效', async () => {
      const server = createServer({ foundation: api }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      const base = `http://127.0.0.1:${server.address().port}`;
      const request = (route, method = 'GET', body, token = c.token) => fetch(`${base}${route}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-role': 'creator' }, body: body === undefined ? undefined : JSON.stringify(body) });
      try {
        assert.equal((await request(`/v1/teams/${team.id}`)).status, 200);
        assert.equal((await request(`/v1/teams/${team.id}/trips`, 'POST', { name: 'HTTP团期', departureDate: '2027-04-01' })).status, 201);
        assert.equal((await request(`/v1/teams/${team.id}/invitations`, 'GET', undefined, b.token)).status, 403);
        assert.equal((await request('/v1/invitations/inspect', 'POST', { inviteToken: 'not-valid' })).status, 400);
      } finally { await new Promise(resolve => server.close(resolve)); }
    });
  } finally { await db.close(); }
});

test('微信小程序码只使用后台token，scene不超过32字符，失败不泄露上游信息', async () => {
  const seen = []; const png = Buffer.from([137,80,78,71,13,10,26,10,0]);
  const generator = createInvitationCode({ appId: 'wx0000000000000000', appSecret: 'test-secret-not-real', fetchImpl: async (url, options) => {
    seen.push({ url, body: JSON.parse(options.body) });
    return url.endsWith('/stable_token') ? { ok: true, json: async () => ({ access_token: 'test-upstream-token', expires_in: 7200 }) } : { ok: true, arrayBuffer: async () => png };
  } });
  const first = await generator('a'.repeat(32)); await generator('b'.repeat(32));
  assert.equal(first.extension, 'png'); assert.equal(seen.filter(item => item.url.endsWith('/stable_token')).length, 1);
  assert.equal(seen[1].body.scene.length, 32); assert.equal(seen[1].body.page, 'pages/join/index'); assert.equal(seen[1].body.env_version, 'trial');
  assert.ok(!JSON.stringify(first).includes('test-upstream-token'));
  const failing = createInvitationCode({ appId: 'test', appSecret: 'test', fetchImpl: async () => { throw new Error('secret in upstream error'); } });
  await assert.rejects(failing('a'.repeat(32)), error => error.code === 'WECHAT_CODE_UNAVAILABLE' && !error.message.includes('secret'));
  const personal = createInvitationCode({ appId: 'test', appSecret: 'test', fetchImpl: async url => url.endsWith('/stable_token') ? { ok: true, json: async () => ({ access_token: 'test-token', expires_in: 7200 }) } : { ok: true, arrayBuffer: async () => Buffer.from(JSON.stringify({ errcode: 85412, errmsg: 'personal entity not verified' })) } });
  await assert.rejects(personal('a'.repeat(32)), error => error.code === 'WECHAT_PERSONAL_NOT_VERIFIED' && /口令/.test(error.message));
});
