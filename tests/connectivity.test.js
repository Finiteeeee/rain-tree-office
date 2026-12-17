const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { createProbeServer } = require('../cloudfunctions/rain-tree-connectivity-probe');
const { probeConnection } = require('../miniprogram/platform/connectivity');
const config = require('../miniprogram/platform/cloud-config');

async function serve(t, options) {
  const server = createProbeServer(options);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('真实HTTP探针回显本次challenge，不假报数据库或登录成功，不接收业务写入', async t => {
  const base = await serve(t, { envId: config.envId });
  const response = await fetch(`${base}/health?challenge=probe-1234567890`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const body = await response.json();
  assert.equal(body.challenge, 'probe-1234567890');
  assert.equal(body.envId, config.envId);
  assert.equal(body.businessReady, false);
  assert.deepEqual(body.checks, { runtime: 'ok', database: 'not-tested', wechatLogin: 'not-tested' });
  assert.ok(Date.parse(body.checkedAt));
  assert.equal((await fetch(`${base}/health?challenge=probe-1234567890`, { method: 'POST', body: 'test' })).status, 405);
  assert.equal((await fetch(`${base}/v1/teams/a/customers`)).status, 404);
  assert.equal((await fetch(`${base}/rain-tree-probe/health?challenge=probe-1234567890`)).status, 200);
});

test('缺失、重复或非法challenge被拒绝，环境未配置不可假报成功', async t => {
  const base = await serve(t, { envId: config.envId });
  for (const query of ['', '?challenge=short', '?challenge=probe-1234567890&challenge=probe-1234567890', '?challenge=%3Cscript%3Ebad%3C/script%3E']) {
    assert.equal((await fetch(`${base}/health${query}`)).status, 400);
  }
  const unconfigured = await serve(t, { envId: '' });
  assert.equal((await fetch(`${unconfigured}/health?challenge=probe-1234567890`)).status, 503);
});

test('小程序请求适配器与真实本地HTTP探针契约一致（不等于已验证云端）', async t => {
  const base = await serve(t, { envId: config.envId });
  let requestOptions;
  const wx = { request(options) {
    requestOptions = options;
    const url = new URL(options.url);
    fetch(`${base}${url.pathname}${url.search}`).then(async response => options.success({ statusCode: response.status, data: await response.json() })).catch(error => options.fail({ errMsg: error.message }));
  } };
  const result = await probeConnection(wx, { envId: config.envId, serviceBaseUrl: 'https://example.invalid/rain-tree-probe' });
  assert.equal(result.envId, config.envId);
  assert.ok(result.requestId);
  assert.equal(requestOptions.timeout, 8000);
  assert.equal(requestOptions.method, 'GET');
  assert.equal(requestOptions.enableCache, false);
  assert.equal(requestOptions.data, undefined);
});

test('无效服务地址不会发请求，身份/缓存/协议不符的响应不能通过', async () => {
  let calls = 0;
  await assert.rejects(probeConnection({ request() { calls++; } }, { ...config, serviceBaseUrl: '' }), { code: 'ENDPOINT_NOT_CONFIGURED' });
  await assert.rejects(probeConnection({ request() { calls++; } }, { ...config, serviceBaseUrl: 'http://example.invalid' }), { code: 'ENDPOINT_NOT_CONFIGURED' });
  assert.equal(calls, 0);
  const testConfig = { ...config, serviceBaseUrl: 'https://example.invalid' };
  const response = options => ({
    service: 'rain-tree-office-probe', protocol: 1, status: 'ok', envId: config.envId,
    challenge: new URL(options.url).searchParams.get('challenge'), checkedAt: new Date().toISOString(), requestId: 'synthetic-test-request',
    checks: { runtime: 'ok', database: 'not-tested', wechatLogin: 'not-tested' }, businessReady: false
  });
  for (const change of [{ envId: 'other-environment' }, { challenge: 'previous-request' }, { businessReady: true }, { protocol: 2 }, { checkedAt: 'invalid' }, { checks: { runtime: 'ok', database: 'ok', wechatLogin: 'ok' } }]) {
    const wx = { request(options) { options.success({ statusCode: 200, data: { ...response(options), ...change } }); } };
    await assert.rejects(probeConnection(wx, testConfig), { code: 'INVALID_RESPONSE' });
  }
  await assert.rejects(probeConnection({ request(options) { options.success({ statusCode: 200, data: '<html>not json</html>' }); } }, testConfig), { code: 'INVALID_RESPONSE' });
});

test('域名校验、超时、HTTP拒绝提示各自原因，不提示关闭安全校验', async () => {
  const testConfig = { ...config, serviceBaseUrl: 'https://example.invalid' };
  for (const [message, code] of [['url not in domain list', 'DOMAIN_NOT_ALLOWED'], ['request:fail timeout', 'TIMEOUT'], ['network disconnected', 'NETWORK_ERROR']]) {
    await assert.rejects(probeConnection({ request(options) { options.fail({ errMsg: message }); } }, testConfig), { code });
  }
  for (const statusCode of [401, 403, 404, 500]) {
    await assert.rejects(probeConnection({ request(options) { options.success({ statusCode }); } }, testConfig), { code: 'HTTP_ERROR' });
  }
});

test('连接页防重按，失败后退出loading，不把团队标记为已连接', async () => {
  const filename = path.resolve(__dirname, '../miniprogram/pages/connection/index.js');
  let definition; let resolveProbe; let rejectProbe; let calls = 0;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    Page(value) { definition = value; }, wx: {},
    require(specifier) {
      if (specifier === '../../platform/connectivity') return { probeConnection() { calls++; return new Promise((resolve, reject) => { resolveProbe = resolve; rejectProbe = reject; }); } };
      return createRequire(filename)(specifier);
    }
  });
  const page = { ...definition, data: structuredClone(definition.data), setData(value) { Object.assign(this.data, value); } };
  const first = page.checkConnection();
  await page.checkConnection();
  assert.equal(calls, 1);
  assert.equal(page.data.checking, true);
  resolveProbe({ checkedAt: '2026-11-19T00:00:00.000Z' });
  await first;
  assert.equal(page.data.checking, false);
  assert.equal(page.data.checkState, 'reachable');
  assert.match(page.data.checkMessage, /仍待验证/);
  assert.equal(page.data.connected, undefined);
  const second = page.checkConnection();
  rejectProbe(new Error('连接超时'));
  await second;
  assert.equal(page.data.checking, false);
  assert.equal(page.data.checkState, 'failed');
  assert.equal(page.data.checkedAt, '');
});

test('部署清单只包含现有环境中的独立无依赖探针，启动文件使用LF', () => {
  const deployment = require('../cloudbaserc.json');
  assert.equal(deployment.envId, config.envId);
  assert.equal(deployment.functions.length, 1);
  const fn = deployment.functions[0];
  assert.equal(fn.name, 'rain-tree-connectivity-probe');
  assert.equal(fn.type, 'HTTP');
  assert.equal(fn.installDependency, false);
  const directory = path.resolve(__dirname, '..', deployment.functionRoot, fn.name);
  assert.deepEqual(fs.readdirSync(directory).sort(), ['index.js', 'package.json', 'scf_bootstrap']);
  const bootstrap = fs.readFileSync(path.join(directory, 'scf_bootstrap'), 'utf8');
  assert.ok(bootstrap.startsWith('#!/bin/bash\n'));
  assert.doesNotMatch(bootstrap, /\r/);
  assert.match(bootstrap, /\/var\/lang\/node20\/bin\/node/);
});
