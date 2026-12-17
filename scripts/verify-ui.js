const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { createPreviewServer, document: renderDocument } = require('./preview');
const { pages } = require('../miniprogram/app.json');

async function verifyUI() {
  const directory = path.resolve(__dirname, '../work/ui');
  fs.mkdirSync(directory, { recursive: true });
  const server = createPreviewServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  const results = [];
  try {
    browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
    for (const width of [320, 390, 430]) {
      const page = await browser.newPage({ viewport: { width, height: 844 }, deviceScaleFactor: 1 });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      for (const [index, route] of pages.entries()) {
        await page.goto(`${base}/?page=${route}`);
        await page.locator('.title').waitFor();
        const measurement = await page.evaluate(() => ({
          overflow: document.documentElement.scrollWidth > window.innerWidth,
          brokenImages: [...document.images].filter(image => !image.complete || image.naturalWidth === 0).length,
          title: document.querySelector('.title').textContent,
          outerPadding: Number.parseFloat(getComputedStyle(document.querySelector('.page')).paddingLeft)
        }));
        assert.equal(measurement.overflow, false, `${route}@${width}: 横向溢出`);
        assert.equal(measurement.brokenImages, 0, `${route}: 图标未加载`);
        assert.ok(measurement.outerPadding >= 13, `${route}: 页面留白缺失`);
        assert.deepEqual(errors, []);
        const filename = `${width}-${index + 1}.png`;
        await page.screenshot({ path: path.join(directory, filename), fullPage: true });
        results.push({ width, route, ...measurement, screenshot: filename });
      }
      for (const [state, data] of Object.entries({
        'save-error': { formMessage: '请填写姓名及主要证件号码' },
        'save-success': { savedMessage: '已保存客户：合成测试客户', loaded: true }
      })) {
        await page.setContent(renderDocument('pages/customers/index', data));
        const feedback = page.getByRole(state === 'save-error' ? 'alert' : 'status');
        const save = page.getByRole('button', { name: '保存客户', exact: true });
        const saveBox = await save.boundingBox(); const feedbackBox = await feedback.boundingBox();
        assert.ok(feedbackBox.y > saveBox.y && feedbackBox.y - (saveBox.y + saveBox.height) < 40, '保存结果必须紧邻保存操作');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        const filename = `${width}-customers-${state}.png`;
        await page.screenshot({ path: path.join(directory, filename), fullPage: true });
        results.push({ width, route: 'pages/customers/index', state, syntheticData: true, screenshot: filename });
      }
      for (const fixture of require('./ui-states')) {
        await page.setContent(renderDocument(fixture.route, fixture.data));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${fixture.name}@${width}: 横向溢出`);
        if (fixture.name === 'team-member') assert.equal(await page.getByRole('button', { name: '生成新邀请', exact: true }).count(), 0);
        if (fixture.name === 'team-creator') assert.equal(await page.getByRole('button', { name: '分享微信邀请卡片', exact: true }).count(), 1);
        const filename = `${width}-${fixture.name}.png`;
        await page.screenshot({ path: path.join(directory, filename), fullPage: true });
        results.push({ width, route: fixture.route, state: fixture.name, syntheticData: true, screenshot: filename });
      }
      await page.goto(base);
      await page.getByRole('button', { name: '上传名单查重', exact: true }).click();
      await page.waitForURL('**/?page=tools/roster/pages/upload/index');
      assert.equal(await page.getByRole('button', { name: '选择名单文件', exact: true }).isDisabled(), true);
      await page.getByRole('button', { name: '前往登录或连接团队', exact: true }).click();
      await page.waitForURL('**/?page=pages/connection/index');
      await page.getByRole('link', { name: '返回', exact: true }).click();
      await page.waitForURL('**/?page=pages/home/index');
      await page.close();
    }
    fs.writeFileSync(path.join(directory, 'report.json'), JSON.stringify({ kind: 'WXML-source-layout-preview', nativeWechatVerified: false, results }, null, 2));
    console.log(`界面预览检查通过：${results.length}个手机宽度/页面组合，无横向溢出，导航及禁用状态正常。不是微信真机验收。`);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}
if (require.main === module) verifyUI().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { verifyUI };
