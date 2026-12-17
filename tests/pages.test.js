const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function load(relative, wx = {}, kind = 'Page') {
  const filename = path.resolve(__dirname, '..', relative);
  let definition;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { [kind]: value => { definition = value; }, require: createRequire(filename), wx });
  const page = { ...definition, data: structuredClone(definition.data || {}), setData(values) { Object.assign(this.data, values); } };
  return page;
}
const upload = wx => load('miniprogram/tools/roster/pages/upload/index.js', wx);

test('原生文件选择累加多次选择，移除只改本地选择；没有上传成功伪状态', () => {
  let chosen;
  const page = upload({ chooseMessageFile: options => { chosen = options; } });
  page.selectFiles();
  assert.equal(page.data.selecting, true);
  chosen.success({ tempFiles: [{ name: 'synthetic-a.xlsx', size: 100, path: 'tmp/a' }] }); chosen.complete();
  page.selectFiles();
  chosen.success({ tempFiles: [{ name: 'synthetic-b.csv', size: 200, path: 'tmp/b' }, { name: 'synthetic-a.xlsx', size: 100, path: 'tmp/a' }] }); chosen.complete();
  assert.equal(page.data.files.length, 2);
  assert.equal(page.data.selecting, false);
  page.removeFile({ currentTarget: { dataset: { index: 0 } } });
  assert.equal(page.data.files[0].name, 'synthetic-b.csv');
  assert.equal(page.data.uploaded, undefined);
});
test('超限和不支持的文件不污染原列表，取消不报错，选择失败可重试', () => {
  let chosen;
  const page = upload({ chooseMessageFile: options => { chosen = options; } });
  page.selectFiles();
  chosen.success({ tempFiles: [{ name: 'bad.exe', size: 5, path: 'tmp/bad' }] }); chosen.complete();
  assert.equal(page.data.files.length, 0);
  assert.match(page.data.error, /仅支持/);
  page.selectFiles(); chosen.fail({ errMsg: 'chooseMessageFile:fail cancel' }); chosen.complete();
  assert.equal(page.data.error, '');
  page.selectFiles(); chosen.fail({ errMsg: 'chooseMessageFile:fail denied' }); chosen.complete();
  assert.match(page.data.error, /重新选择/);
});
test('选择按钮防止重复点击，工具入口只使用注册路由', () => {
  let calls = 0;
  const page = upload({ chooseMessageFile: () => { calls++; } });
  page.selectFiles(); page.selectFiles(); assert.equal(calls, 1);
  let url;
  const home = load('miniprogram/pages/home/index.js', { navigateTo: options => { url = options.url; } });
  home.openTool({ currentTarget: { dataset: { id: 'unknown' } } }); assert.equal(url, undefined);
  home.openTool({ currentTarget: { dataset: { id: 'roster' } } }); assert.equal(url, '/tools/roster/pages/upload/index');
});
test('复用按钮禁用和loading时不能触发业务动作', () => {
  const component = load('miniprogram/components/ui-button/index.js', {}, 'Component');
  let presses = 0;
  const context = { data: { disabled: true, loading: false }, triggerEvent: () => { presses++; } };
  component.methods.onPress.call(context);
  context.data = { disabled: false, loading: true }; component.methods.onPress.call(context);
  assert.equal(presses, 0);
  context.data.loading = false; component.methods.onPress.call(context); assert.equal(presses, 1);
});
