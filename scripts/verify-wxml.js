const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
function verifyWxml() {
  const compiler = process.env.WXML_COMPILER || 'E:/微信web开发者工具/resources/app.asar.unpacked/node_modules/wcc-exec/wcc.exe';
  if (!fs.existsSync(compiler)) throw new Error('未找到微信WXML编译器，请设置WXML_COMPILER为官方工具内wcc路径');
  const sourceRoot = path.join(root, 'miniprogram');
  function walk(directory) {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
      const full = path.join(directory, entry.name);
      return entry.isDirectory() ? walk(full) : entry.name.endsWith('.wxml') ? [path.relative(sourceRoot, full).replace(/\\/g, '/')] : [];
    });
  }
  const templates = walk(sourceRoot);
  const output = path.join(root, 'work/wxml-native'); fs.mkdirSync(output, { recursive: true });
  execFileSync(compiler, ['-o', path.join(output, 'compiled.js'), ...templates], { cwd: sourceRoot, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
  const result = { kind: 'wechat-wcc-template-compilation', verifiedAt: new Date().toISOString(), passed: true, templates, fullProjectCompilation: 'not-verified', wechatLogin: 'not-verified' };
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(result, null, 2));
  console.log(`微信自带WXML编译器通过：${templates.length}个模板；不代表整项目运行或微信登录已验收。`);
  return result;
}
if (require.main === module) {
  try { verifyWxml(); }
  catch (error) { console.error(error.stderr ? error.stderr.toString() : error.message); process.exitCode = 1; }
}
module.exports = { verifyWxml };
