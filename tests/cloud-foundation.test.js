const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createCloudFoundation } = require('../server/services/cloud-foundation');
const { createEncryption } = require('../server/platform/encryption');
const { dispatchSql, parseRows } = require('../server/platform/cloud-sql');
const { initialCloudMigration } = require('../scripts/migrate-cloud');

test('云SQL响应解析遵循官方Columns/Rows协议，拒绝任意操作和列数不符', () => {
  assert.deepEqual(parseRows({ Columns: ['a', 'b'], Rows: ['["1",null]'] }), [{ a: '1', b: null }]);
  assert.throws(() => parseRows({ Columns: ['a'], Rows: ['[1,2]'] }));
  assert.throws(() => dispatchSql('arbitrary-sql', {}));
  const sql = dispatchSql('createTeam', { name: "'); DROP SCHEMA rain_tree CASCADE; --" });
  assert.ok(!sql.includes('DROP SCHEMA')); assert.match(sql, /decode\('[a-f0-9]+','hex'\)/);
  for(const op of ['workbench','delivery'])assert.ok(!dispatchSql(op,{mode:'history',teamId:"'); DROP SCHEMA rain_tree CASCADE; --"}).includes('DROP SCHEMA'));
});

test('CloudBase单调用事务契约使用真实PG函数执行，权限/冲突/审计与直连一致', async () => {
  const db = new PGlite();
  try {
    // Same one-statement wrapper that will be used for cloud bootstrap.
    await db.exec(initialCloudMigration());
    await assert.rejects(db.exec(initialCloudMigration()), /refuse overwrite/);
    const sql = { call: async (operation, payload) => (await db.query(dispatchSql(operation, { requestId: randomUUID(), ...payload }))).rows[0].result };
    const encryption = createEncryption(randomBytes(32).toString('hex'), randomBytes(32).toString('hex'));
    const api = createCloudFoundation({ sql, encryption, exchangeWechat: async code => ({ appId: 'wx0000000000000000', openid: code }) });
    const alice = await api.login('alice'); const bob = await api.login('bob');
    assert.equal((await api.login('alice')).userId, alice.userId);
    const body = { name: "测试'团队", creationKey: 'cloud-request-0001' };
    const team = await api.createTeam(alice.token, body);
    assert.equal((await api.createTeam(alice.token, body)).id, team.id);
    assert.equal((await api.listTeams(alice.token)).teams.length, 1);
    assert.deepEqual((await api.listTeams(bob.token)).teams, []);
    await assert.rejects(api.createTeam(alice.token, { ...body, name: '不同名称' }), { code: 'IDEMPOTENCY_CONFLICT' });
    const input = { name: '合成测试客户', documents: [{ typeCode: 'passport:GB', number: 'TEST-123', isPrimary: true }] };
    await assert.rejects(api.createCustomer(bob.token, team.id, input), { code: 'TEAM_ACCESS_DENIED' });
    const customer = await api.createCustomer(alice.token, team.id, input);
    assert.equal((await api.listCustomers(alice.token, team.id)).customers[0].name, input.name);
    assert.equal((await api.getCustomer(alice.token, team.id, customer.id)).documents[0].number, 'TEST123');
    await assert.rejects(api.createCustomer(alice.token, team.id, input), { code: 'DOCUMENT_EXISTS' });
    assert.equal((await db.query('SELECT count(*) FROM rain_tree.customers')).rows[0].count, 1);
    assert.equal((await db.query("SELECT count(*) FROM rain_tree.audit_events WHERE action='customer:create'")).rows[0].count, 1);
    await assert.rejects(api.getCustomer(bob.token, team.id, customer.id), { code: 'TEAM_ACCESS_DENIED' });
    await db.query("INSERT INTO rain_tree.memberships(team_id,user_id,role) VALUES($1,$2,'member')", [team.id, bob.userId]);
    assert.equal((await api.getCustomer(bob.token, team.id, customer.id)).id, customer.id);
    await db.query("UPDATE rain_tree.memberships SET status='removed' WHERE team_id=$1 AND user_id=$2", [team.id, bob.userId]);
    await assert.rejects(api.getCustomer(bob.token, team.id, customer.id), { code: 'TEAM_ACCESS_DENIED' });
    await db.exec("CREATE FUNCTION rain_tree.test_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test audit unavailable'; END $$; CREATE TRIGGER test_audit_failure BEFORE INSERT ON rain_tree.audit_events FOR EACH STATEMENT EXECUTE FUNCTION rain_tree.test_audit_failure()");
    await assert.rejects(api.getCustomer(alice.token, team.id, customer.id), /test audit unavailable/);
    await assert.rejects(api.createCustomer(alice.token, team.id, { ...input, documents: [{ ...input.documents[0], number: 'TEST456' }] }), /test audit unavailable/);
    assert.equal((await db.query('SELECT count(*) FROM rain_tree.customers')).rows[0].count, 1);
    await api.logout(alice.token); await assert.rejects(api.me(alice.token), { code: 'SESSION_EXPIRED' });
  } finally { await db.close(); }
});
