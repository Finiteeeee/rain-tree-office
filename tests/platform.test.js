const test = require('node:test');
const assert = require('node:assert/strict');
const { canAct } = require('../server/platform/authorization');
const { createServer } = require('../server');

test('全成员可业务操作及看敏感信息，只有创建者任免管理员', () => {
  for (const role of ['creator', 'admin', 'member']) {
    const membership = { role, teamId: 'a', status: 'active' };
    for (const action of ['customer:read', 'customer:write', 'document:read', 'audit:read', 'export:create']) assert.equal(canAct(membership, 'a', action), true);
    assert.equal(canAct(membership, 'a', 'admin:appoint'), role === 'creator');
    assert.equal(canAct(membership, 'a', 'creator:transfer'), role === 'creator');
    assert.equal(canAct(membership, 'a', 'invite:manage'), role !== 'member');
    assert.equal(canAct(membership, 'a', 'audit:delete'), false);
    assert.equal(canAct(membership, 'b', 'document:read'), false);
  }
});
test('退出、移除、缺少成员及未知角色立即拒绝', () => {
  for (const membership of [null, { role: 'admin', teamId: 'a', status: 'removed' }, { role: 'member', teamId: 'a', status: 'left' }, { role: 'fake', teamId: 'a', status: 'active' }]) assert.equal(canAct(membership, 'a', 'customer:read'), false);
});
test('真实HTTP健康检查不假报业务ready，伪造token/角色也不能访问业务', async t => {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  const metadata=await health.json();assert.equal(metadata.businessReady,false);assert.equal(metadata.release.version,'0.4.2');assert.equal(metadata.release.deployment,'source');
  const business = await fetch(`${base}/v1/teams/a/customers`, { headers: { authorization: 'Bearer fake', 'x-role': 'creator' } });
  assert.equal(business.status, 503);
  assert.equal((await business.json()).code, 'AUTH_NOT_CONFIGURED');
  assert.equal(business.headers.get('cache-control'), 'no-store');
  assert.equal((await fetch(`${base}/unknown`)).status, 404);
});
