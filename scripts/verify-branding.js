// Vector rendering and platform export checks; no image generation/editing model is involved.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const directory = path.resolve(__dirname, '../outputs/branding');
const scratch = path.resolve(__dirname, '../work/logo');

async function main() {
  fs.mkdirSync(scratch, { recursive: true });
  const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  const checks = [];
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    for (const letter of ['a', 'b', 'c']) {
      const svg = fs.readFileSync(path.join(directory, `concept-${letter}.svg`), 'utf8');
      for (const size of [16, 32, 64, 144, 512]) {
        await page.setViewportSize({ width: size, height: size });
        await page.setContent(`<style>html,body{margin:0;background:white}svg{display:block;width:100vw;height:100vh}</style>${svg}`);
        const geometry = await page.locator('svg').evaluate(element => {
          const box = element.getBBox();
          const corners = [[box.x, box.y], [box.x + box.width, box.y], [box.x, box.y + box.height], [box.x + box.width, box.y + box.height]];
          return { circleSafe: corners.every(([x, y]) => Math.hypot(x - 128, y - 128) < 128), x: box.x, y: box.y, width: box.width, height: box.height };
        });
        assert.equal(geometry.circleSafe, true, `${letter}: 圆形裁切不能切掉标志`);
        const exportName = letter === 'a' && [144, 512].includes(size) ? path.join(directory, `rain-tree-avatar-${size}.png`) : path.join(scratch, `${letter}-${size}.png`);
        await page.screenshot({ path: exportName, omitBackground: false });
        const dataUrl = `data:image/png;base64,${fs.readFileSync(exportName).toString('base64')}`;
        const pixels = await page.evaluate(async source => {
          const picture = new Image(); picture.src = source; await picture.decode();
          const canvas = document.createElement('canvas'); canvas.width = picture.width; canvas.height = picture.height;
          const context = canvas.getContext('2d'); context.drawImage(picture, 0, 0);
          const bytes = context.getImageData(0, 0, canvas.width, canvas.height).data;
          let ink = 0; let transparent = 0;
          for (let i = 0; i < bytes.length; i += 4) { if (bytes[i] < 100 && bytes[i + 1] < 100 && bytes[i + 2] < 100) ink++; if (bytes[i + 3] !== 255) transparent++; }
          return { ink, transparent, corner: [...context.getImageData(0, 0, 1, 1).data] };
        }, dataUrl);
        // Sparse symbols retain their whitespace; this is only a nonempty export check.
        // Small-size recognizability is checked visually, not inferred from ink coverage.
        assert.ok(pixels.ink > size * size * .04 && pixels.ink < size * size * .5, `${letter}@${size}: 图形不应空白或满版`);
        assert.equal(pixels.transparent, 0);
        assert.deepEqual(pixels.corner, [255, 255, 255, 255]);
        checks.push({ concept: letter, size, geometry, ...pixels });
      }
    }
    const cards = ['a', 'b', 'c'].map(letter => {
      const svg = fs.readFileSync(path.join(directory, `concept-${letter}.svg`), 'utf8');
      return `<section><h2>${letter.toUpperCase()}</h2><div class="views"><div class="round">${svg}</div><div class="reverse">${svg.replaceAll('#1b1e20', '#ffffff')}</div><div class="mirror">${svg}</div></div><div class="sizes">${[16, 32, 64].map(size => `<div><img width="${size}" height="${size}" src="data:image/png;base64,${fs.readFileSync(path.join(scratch, `${letter}-${size}.png`)).toString('base64')}"><span>${size}px</span></div>`).join('')}</div></section>`;
    }).join('');
    await page.setViewportSize({ width: 1080, height: 790 });
    await page.setContent(`<style>*{box-sizing:border-box}body{font:16px sans-serif;background:#f5f5f5;margin:0;padding:28px;display:flex;gap:20px}section{background:#fff;width:328px;padding:24px}h2{margin:0 0 24px}.views{display:flex;flex-wrap:wrap;gap:16px}.views>div{width:128px;height:128px}.views svg{width:100%;height:100%;display:block}.round{border-radius:50%;overflow:hidden;background:#eee}.reverse{background:#1b1e20}.mirror{transform:scaleX(-1)}.sizes{display:flex;gap:28px;align-items:end;margin-top:28px}.sizes>div{display:flex;flex-direction:column;align-items:center;gap:16px}</style>${cards}`);
    await page.screenshot({ path: path.join(scratch, 'checks.png'), fullPage: true });
    fs.writeFileSync(path.join(directory, 'verification.json'), JSON.stringify({ circleCrop: 'bounding-corners-inside-circle', sizes: [16, 32, 64, 144, 512], checks }, null, 2));
    console.log(`头像导出验证通过：${checks.length}组尺寸，PNG均不透明、白底，圆形裁切安全。`);
  } finally { await browser.close(); }
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
