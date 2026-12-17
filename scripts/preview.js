// Local visual harness for the actual WXML/WXSS; it is not a second product frontend.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const { XMLParser } = require('fast-xml-parser');
const base = path.resolve(__dirname, '../miniprogram');
const app = require('../miniprogram/app.json');
const parser = new XMLParser({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', textNodeName: '#text', parseTagValue: false });
const escape = text => String(text ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const scripts=new Map(),contexts=new WeakMap();
function evaluate(expression, scope) {
  if(!scripts.has(expression))scripts.set(expression,new vm.Script(expression));
  if(!contexts.has(scope))contexts.set(scope,vm.createContext(scope));
  // Trusted template bindings only; reuse one context per scope rather than
  // creating hundreds of VMs for a nested result list under concurrent tests.
  return scripts.get(expression).runInContext(contexts.get(scope),{timeout:500});
}
function value(text, scope) {
  if (typeof text !== 'string') return text;
  const bindings = [...text.matchAll(/{{([\s\S]*?)}}/g)];
  if (bindings.length === 1 && bindings[0][0] === text) return evaluate(bindings[0][1], scope);
  return text.replace(/{{([\s\S]*?)}}/g, (_, exp) => String(evaluate(exp, scope) ?? ''));
}

function render(nodes, scope, slots = '') {
  return nodes.map(node => {
    if ('#text' in node) return escape(value(node['#text'], scope));
    const tag = Object.keys(node).find(key => key !== ':@');
    if (!tag) return '';
    const attributes = node[':@'] || {};
    if (attributes['wx:for']) {
      const items = value(attributes['wx:for'], scope);
      return items.map((item, index) => {
        const attr = { ...attributes }; delete attr['wx:for']; delete attr['wx:key']; delete attr['wx:for-item']; delete attr['wx:for-index'];
        return render([{ [tag]: node[tag], ':@': attr }], { ...scope, [attributes['wx:for-item']||'item']:item, [attributes['wx:for-index']||'index']:index }, slots);
      }).join('');
    }
    if (attributes['wx:if'] && !value(attributes['wx:if'], scope)) return '';
    if (tag === 'slot') return slots;
    const attrs = Object.fromEntries(Object.entries(attributes).map(([key, text]) => [key, value(text, scope)]));
    if (app.usingComponents[tag]) {
      const componentPath = path.join(base, app.usingComponents[tag]);
      const properties = Object.fromEntries(Object.entries(attrs).filter(([key]) => !key.includes(':')).map(([key, item]) => [key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), item]));
      const defaults = tag === 'ui-button' ? { disabled: false, loading: false, variant: 'primary', openType: '' } : tag === 'ui-status' ? { tone: 'neutral' } : {};
      const inner = render(parser.parse(fs.readFileSync(`${componentPath}.wxml`, 'utf8')), { ...defaults, ...properties }, render(node[tag], scope, slots));
      const action = attrs['bind:press'];
      const data = Object.entries(attrs).filter(([key]) => key.startsWith('data-')).map(([key, text]) => `${key}="${escape(text)}"`).join(' ');
      return `<div class="component ${tag}" ${action ? `data-action="${escape(action)}"` : ''} ${data}>${inner}</div>`;
    }
    const htmlTag = ({ view: 'div', text: 'span', image: 'img' })[tag] || tag;
    if(tag==='checkbox')return `<input type="checkbox" ${attrs.checked?'checked':''} ${attrs.disabled?'disabled':''} aria-label="${escape(attrs.value||'选择字段')}" style="width:20px;height:20px;accent-color:#1b1e20">`;
    const htmlAttrs = Object.entries(attrs).filter(([key]) => !key.startsWith('wx:') && !key.startsWith('bind') && key !== 'loading' && key !== 'hover-class')
      .map(([key, text]) => key === 'disabled' ? (text ? 'disabled' : '') : `${key}="${escape(text)}"`).join(' ');
    return htmlTag === 'img' ? `<img ${htmlAttrs}>` : `<${htmlTag} ${htmlAttrs}>${render(node[tag], scope, slots)}</${htmlTag}>`;
  }).join('');
}

function styles(route) {
  const files = ['styles/tokens.wxss', 'app.wxss', `${route}.wxss`, ...Object.values(app.usingComponents).map(p => `${p.slice(1)}.wxss`)];
  return files.map(file => {
    const component = file.startsWith('components/') ? file.split('/')[1] : null;
    let css = fs.readFileSync(path.join(base, file), 'utf8').replace(/@import[^;]+;/g, '').replace(/(-?[\d.]+)rpx/g, 'calc($1 * var(--rpx))').replace(/(^|\n)page\s*{/g, '$1.native-page {');
    if (component) css = css.replace(/(^|})\s*([^{}]+){/g, (_, before, selectors) => `${before} ${selectors.split(',').map(selector => `.${component} ${selector.trim()}`).join(',')} {`);
    return css;
  }).join('\n');
}

function document(route, previewData = null) {
  let definition;
  const filename = path.join(base, `${route}.js`);
  const { createRequire } = require('node:module');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { Page: page => { definition = page; }, require: createRequire(filename) });
  const body = (previewData ? '<div class="preview-note">合成测试状态 · 不代表业务已接通</div>' : '') + render(parser.parse(fs.readFileSync(path.join(base, `${route}.wxml`), 'utf8')), { ...definition.data, ...previewData });
  const config = JSON.parse(fs.readFileSync(path.join(base, `${route}.json`), 'utf8'));
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(config.navigationBarTitleText)}</title><style>
  *{box-sizing:border-box} body{margin:0;background:#eee;font-family:-apple-system,'Microsoft YaHei',sans-serif}.native-page{max-width:430px;margin:auto;min-height:100vh;--rpx:calc(min(100vw,430px) / 750)}button{font-family:inherit;cursor:pointer}button:disabled{cursor:default}button:focus-visible,a:focus-visible{outline:2px solid #005a9c;outline-offset:3px}::selection{background:#d8f4e3;color:#1b1e20}.native-nav{height:48px;display:flex;align-items:center;justify-content:center;background:#fff;position:relative;font-size:16px;font-weight:600}.back{position:absolute;left:16px;top:12px;border:0;background:transparent;color:#1b1e20;text-decoration:none;font-size:14px}.preview-note{font-size:12px;text-align:center;padding:8px;background:#dfedff;color:#005a9c}.component{display:contents} .ui-icon{display:block;flex-shrink:0} ${styles(route)}</style>
  <body><main class="native-page"><div class="preview-note">本地界面预览 · 非微信运行环境</div><nav class="native-nav">${route !== app.pages[0] ? '<a class="back" href="/?page=pages/home/index">返回</a>' : ''}${escape(config.navigationBarTitleText)}</nav>${body}</main><script>
  document.addEventListener('click',e=>{const control=e.target.closest('[data-action]');if(!control||e.target.disabled)return;const action=control.dataset.action;if(action==='openTool')location.href='/?page=tools/roster/pages/upload/index';if(action==='openConnection')location.href='/?page=pages/connection/index';if(action==='selectFiles')alert('文件选择需要在微信开发者工具或微信小程序中使用。此浏览器预览不会上传文件。');});</script></body></html>`;
}

function createPreviewServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const icon = /^\/assets\/icons\/(file|roster|team|arrow)\.svg$/.exec(url.pathname);
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
    if (icon) { res.setHeader('Content-Type', 'image/svg+xml'); return res.end(fs.readFileSync(path.join(base, url.pathname))); }
    const route = url.searchParams.get('page') || app.pages[0];
    if (url.pathname !== '/' || !app.pages.includes(route)) { res.writeHead(404); return res.end('Not found'); }
    try { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(document(route)); }
    catch (error) { res.writeHead(500); res.end('Preview rendering failed'); console.error(error.message); }
  });
}
if (require.main === module) createPreviewServer().listen(4173, '127.0.0.1', () => console.log('本地原生源码视觉预览：http://127.0.0.1:4173'));
module.exports = { createPreviewServer, document };
