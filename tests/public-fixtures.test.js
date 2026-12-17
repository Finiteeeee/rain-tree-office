const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const path = require('node:path');
test('公开版名单样本与合成数据清单一致', () => {
  const root = path.resolve(__dirname, '../docs/acceptance-handoff/fixtures');
  const manifest = require(path.join(root, 'manifest.json'));
  assert.equal(manifest.syntheticOnly, true);
  for (const entry of manifest.files) {
    const bytes = fs.readFileSync(path.join(root, entry.file));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256, entry.file);
  }
});
