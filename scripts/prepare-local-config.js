const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
function prepare(filename = path.resolve(__dirname, '../.env.local')) {
  // Never replace existing secrets. Never print key material.
  const value = `# 私有配置，不要发送到聊天或提交Git。\nWX_APP_ID=wx0000000000000000\nWX_APP_SECRET=\nPGHOST=\nPGPORT=5432\nPGDATABASE=\nPGUSER=\nPGPASSWORD=\nPGSSLMODE=verify-full\nDATA_ENCRYPTION_KEY=${randomBytes(32).toString('hex')}\nDOCUMENT_INDEX_KEY=${randomBytes(32).toString('hex')}\nPORT=3000\n`;
  try { fs.writeFileSync(filename, value, { flag: 'wx', mode: 0o600 }); return { created: true }; }
  catch (error) { if (error.code === 'EEXIST') return { created: false }; throw error; }
}
if (require.main === module) console.log(prepare().created ? '已创建被Git忽略的.env.local，请在本地填写WX_APP_SECRET和数据库连接项。' : '.env.local已存在，未覆盖。');
module.exports = { prepare };
