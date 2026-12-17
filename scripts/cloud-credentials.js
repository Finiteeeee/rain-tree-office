const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
function cliCredentials(envId) {
  if(envId!==undefined&&!/^[a-z0-9-]{3,80}$/.test(envId))throw new Error('云环境标识无效');
  const configured = process.env.CLOUDBASE_CLI_PATH;
  const npmCli = process.env.npm_execpath || path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  const args = configured ? [configured, 'secrets', 'get', '--json'] : [npmCli, 'exec', '--yes', '--package=@cloudbase/cli@3.9.4', '--', 'tcb', 'secrets', 'get', '--json'];
  if(envId)args.splice(args.length-1,0,'-e',envId);
  if (!fs.existsSync(args[0])) throw new Error('找不到官方CLI入口，请通过npm运行或设置CLOUDBASE_CLI_PATH');
  let result;
  try { result = JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] })); }
  catch { throw new Error('无法获取CLI临时授权，请先运行官方tcb login完成授权'); }
  if(envId&&result.data?.envId!==envId)throw new Error('CLI凭据所属环境不匹配');
  const { secretId, secretKey, token, isTemporary } = result.data || {};
  if (!secretId || !secretKey || !token || isTemporary !== true) throw new Error('仅允许使用官方CLI临时凭据');
  return { secretId, secretKey, token };
}
module.exports = { cliCredentials };
