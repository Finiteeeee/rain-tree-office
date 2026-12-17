const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('../miniprogram/platform/cloud-config');

async function probe(url = config.serviceBaseUrl) {
  if (!url || !url.startsWith('https://')) throw new Error('尚未配置已部署的HTTPS测试地址');
  const base = new URL(url);
  if (base.username || base.password || base.search || base.hash) throw new Error('测试地址不能包含密钥、查询参数或锚点');
  const challenge = `probe-${crypto.randomBytes(16).toString('hex')}`;
  const endpoint = `${url.replace(/\/$/, '')}/health?challenge=${challenge}`;
  const response = await fetch(endpoint, { signal: AbortSignal.timeout(15000), redirect: 'error' });
  if (!response.ok) throw new Error(`云端接口返回HTTP ${response.status}，未通过验证`);
  const data = await response.json();
  if (data.service !== 'rain-tree-office-probe' || data.protocol !== 1 || data.status !== 'ok' || data.challenge !== challenge || data.envId !== config.envId || data.businessReady !== false
    || data.checks?.runtime !== 'ok' || data.checks.database !== 'not-tested' || data.checks.wechatLogin !== 'not-tested'
    || !Number.isFinite(Date.parse(data.checkedAt)) || typeof data.requestId !== 'string' || !data.requestId) throw new Error('云端响应校验失败，不能标记连接成功');
  const directory = path.resolve(__dirname, '../work/cloudbase');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'probe-result.json'), JSON.stringify({ testedAt: new Date().toISOString(), endpoint: url, ...data }, null, 2));
  console.log('HTTPS测试接口真实响应通过；数据库、微信登录与业务权限尚未验证。');
  return data;
}
if (require.main === module) probe(process.argv[2]).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { probe };
