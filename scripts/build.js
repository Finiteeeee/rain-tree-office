const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { XMLValidator } = require('fast-xml-parser');
const root = path.resolve(__dirname, '..');

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

function validateWxmlExpressions(source, filename = 'WXML') {
  // WXML bindings use raw expression syntax. XML parsers can silently decode
  // &amp;&amp; into && and hide an error that the real WeChat compiler rejects.
  for (const [, expression] of source.matchAll(/{{([\s\S]*?)}}/g)) {
    try { new vm.Script(`(${expression})`, { filename }); }
    catch { throw new Error(`${filename}: WXML绑定表达式语法无效；逻辑运算符须直接写&&，不能写&amp;&amp;`); }
  }
}

function validateProject(directory = path.join(root, 'miniprogram')) {
  const app = JSON.parse(fs.readFileSync(path.join(directory, 'app.json'), 'utf8'));
  if (new Set(app.pages).size !== app.pages.length) throw new Error('重复页面路由');
  const entries = [...app.pages, ...Object.values(app.usingComponents).map(route => route.replace(/^\//, ''))];
  for (const entry of entries) {
    for (const extension of ['js', 'json', 'wxml', 'wxss']) {
      if (!fs.existsSync(path.join(directory, `${entry}.${extension}`))) throw new Error(`缺失 ${entry}.${extension}`);
    }
  }
  for (const file of walk(directory)) {
    const source = fs.readFileSync(file, 'utf8');
    if (file.endsWith('.json')) JSON.parse(source);
    if (file.endsWith('.js')) {
      new vm.Script(source, { filename: file });
      for (const [, target] of source.matchAll(/require\(['"]([^'"]+)['"]\)/g)) {
        if (!target.startsWith('.')) throw new Error(`小程序不允许外部依赖：${target}`);
        if (!fs.existsSync(path.resolve(path.dirname(file), `${target}.js`))) throw new Error(`无法解析依赖 ${target}`);
      }
    }
    if (file.endsWith('.wxml')) {
      validateWxmlExpressions(source, file);
      const result = XMLValidator.validate(`<root>${source}</root>`, { allowBooleanAttributes: true });
      if (result !== true) throw new Error(`${file}: ${result.err.msg}`);
    }
    if (file.endsWith('.wxss')) {
      if ((source.match(/{/g) || []).length !== (source.match(/}/g) || []).length) throw new Error(`${file}: 样式括号不平衡`);
      if (file.includes(`${path.sep}components${path.sep}`)) {
        for (const [, , selectors] of source.matchAll(/(^|})\s*([^{}]+)\{/g)) {
          if (/\[[^\]]+\]|#[\w-]+|(?:^|[\s,>+~])(?:button|view|text|image)\b/.test(selectors)) {
            throw new Error(`${file}: 原生组件WXSS不能使用标签、ID或属性选择器`);
          }
        }
      }
      for (const [, target] of source.matchAll(/@import\s+['"]([^'"]+)['"]/g)) {
        if (!fs.existsSync(path.resolve(path.dirname(file), target))) throw new Error(`样式依赖不存在：${target}`);
      }
    }
  }
  return { pages: app.pages.length, components: Object.keys(app.usingComponents).length, files: walk(directory).length };
}

function build() {
  const result = validateProject();
  // Copy only into the dedicated generated directory; never delete the project or user files.
  const destination = path.join(root, 'dist');
  fs.mkdirSync(destination, { recursive: true });
  fs.cpSync(path.join(root, 'miniprogram'), path.join(destination, 'miniprogram'), { recursive: true });
  fs.copyFileSync(path.join(root, 'project.config.json'), path.join(destination, 'project.config.json'));
  fs.writeFileSync(path.join(destination, 'build-report.json'), JSON.stringify({ ...result, kind: 'source-package-check', wechatCompilation: 'not-run' }, null, 2));
  console.log(`源文件打包检查通过：${result.pages} 页面，${result.components} 组件，${result.files} 文件。微信官方编译尚未执行。`);
}
if (require.main === module) build();
module.exports = { validateProject, validateWxmlExpressions, build };
