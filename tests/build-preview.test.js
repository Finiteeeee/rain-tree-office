const test = require('node:test');
const assert = require('node:assert/strict');
const { validateProject, validateWxmlExpressions } = require('../scripts/build');
const { createPreviewServer, document: renderDocument } = require('../scripts/preview');
const { pages } = require('../miniprogram/app.json');
const fs = require('node:fs');
const path = require('node:path');

test('微信项目使用真实AppID，导入目录正确指向原生小程序入口', () => {
  const root = path.resolve(__dirname, '..');
  const config = JSON.parse(fs.readFileSync(path.join(root, 'project.config.json'), 'utf8'));
  assert.match(config.appid, /^wx[a-f0-9]{16}$/);
  assert.equal(config.compileType, 'miniprogram');
  assert.ok(fs.existsSync(path.join(root, config.miniprogramRoot, 'app.json')));
});

test('所有原生页面、组件、模板及本地依赖完整可打包', () => {
  assert.deepEqual({ ...validateProject(), files: undefined }, { pages: 11, components: 5, files: undefined });
});
test('新增导出页真实复选框预览保留勾选与禁用状态',()=>{
 const html=renderDocument('pages/export/index',{ready:true,options:[{label:'查重报告'}],fields:[{key:'name',label:'姓名',checked:true}],busy:true});
 assert.match(html,/type="checkbox" checked disabled/);
});

test('调试配置保留全部文件，所有页面从独立模块注册表加载成功', () => {
  const root = path.resolve(__dirname, '..');
  const config = JSON.parse(fs.readFileSync(path.join(root, 'project.config.json'), 'utf8'));
  assert.equal(config.setting.compileHotReLoad, false);
  assert.equal(config.setting.ignoreDevUnusedFiles, false);
  const directory = path.join(root, config.miniprogramRoot);
  // Do not use Node require: load dependencies only from the mini program's
  // own file registry, including new shared modules used by multiple pages.
  const registry = new Map();
  function collect(folder) {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) collect(file);
      else if (file.endsWith('.js')) registry.set(path.relative(directory, file).replace(/\\/g, '/'), fs.readFileSync(file, 'utf8'));
    }
  }
  collect(directory);
  for (const route of pages) {
    const cache = new Map(); let page;
    function load(id) {
      if (cache.has(id)) return cache.get(id).exports;
      assert.ok(registry.has(id), `未注册的小程序模块 ${id}`);
      const module = { exports: {} }; cache.set(id, module);
      const context = { module, exports: module.exports, Page: definition => { page = definition; },
        require(target) {
          assert.ok(target.startsWith('.'), `外部依赖 ${target}`);
          return load(path.posix.normalize(path.posix.join(path.posix.dirname(id), `${target}.js`)));
        } };
      require('node:vm').runInNewContext(registry.get(id), context, { filename: id });
      return module.exports;
    }
    load(`${route}.js`);
    assert.ok(page && page.data, `${route} 未注册页面`);
    assert.ok(fs.existsSync(path.join(directory, `${route}.wxml`)));
    if (['pages/team/index', 'pages/trips/index'].includes(route)) {
      assert.ok(cache.has('platform/page-utils.js'), `${route} 未加载公共页面模块`);
    }
  }
});

test('WXML绑定按原始表达式检查，拦截XML解码掩盖的运算符转义错误', () => {
  const valid = '<view wx:if="{{loaded && customers.length === 0}}">空名单</view>';
  assert.doesNotThrow(() => validateWxmlExpressions(valid));
  for (const expression of ['loaded &amp;&amp; customers.length === 0', 'count &lt; 2', 'loaded &&']) {
    assert.throws(() => validateWxmlExpressions(`<view wx:if="{{${expression}}}" />`), /WXML绑定表达式语法无效/);
  }
  // Entity text inside a JS string is legal; only expression syntax is checked.
  assert.doesNotThrow(() => validateWxmlExpressions('<text>{{"A&amp;B"}}</text>'));
  const filename = path.resolve(__dirname, '../miniprogram/pages/customers/index.wxml');
  validateWxmlExpressions(fs.readFileSync(filename, 'utf8'), filename);
});

test('布局预览正确处理相邻绑定表达式及复用组件的连字符属性', () => {
  const fixture = require('../scripts/ui-states').find(item => item.name === 'team-creator');
  const html = renderDocument(fixture.route, fixture.data);
  assert.match(html, /合成测试创建者（我）/);
  assert.match(html, /open-type="share"/);
  assert.doesNotMatch(html, /{{|undefined|NaN/);
  const loading = renderDocument(fixture.route, { ...fixture.data, busy: true });
  assert.doesNotMatch(loading, /open-type="share"/);
});
test('原生嵌套来源循环保留外层客人和独立别名，不泄露内部档案字段',()=>{
  const fixture=require('../scripts/ui-states').find(item=>item.name==='check-duplicates');
  const html=renderDocument(fixture.route,fixture.data);
  assert.match(html,/合成张三/);assert.match(html,/第二份合成名单.xlsx/);assert.match(html,/第 8 行/);assert.match(html,/第 13 行/);
  assert.doesNotMatch(html,/test-private-hash|{{|undefined|NaN/);
  const clear=require('../scripts/ui-states').find(item=>item.name==='check-clear');assert.match(renderDocument(clear.route,clear.data),/本批未发现重复号码/);
});
test('源码预览真实渲染所有路由，拒绝读取名单和任意本地文件', async t => {
  const server = createPreviewServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const page of pages) {
    const response = await fetch(`${base}/?page=${page}`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /本地界面预览/);
    assert.doesNotMatch(html, /{{|undefined|NaN/);
    assert.match(html, /\.page \{ padding:/);
    assert.doesNotMatch(html, /\.\.native-page/);
  }
  assert.equal((await fetch(`${base}/?page=../AGENTS`)).status, 404);
  assert.equal((await fetch(`${base}/AGENTS.md`)).status, 404);
  assert.equal((await fetch(`${base}/customer.xlsx`)).status, 404);
  assert.equal((await fetch(`${base}/assets/icons/file.svg`)).status, 200);
});
