const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeDocumentNumber, sameIdentity, customerEligibility } = require('../miniprogram/shared/domain/identity');
const { validateFiles, validateRecordCount, MAX_FILE_BYTES } = require('../miniprogram/shared/domain/upload');
const { normalizeTripName, validateTrip } = require('../miniprogram/shared/domain/trip');
const doc = (typeCode, number = 'AB-12 34', extra = {}) => ({ typeCode, number, status: 'valid', isPrimary: true, ...extra });

test('证件去空白和横杠、统一大写，保留前导零，拒绝数值精度损失', () => {
  assert.equal(normalizeDocumentNumber(' 00ab-12\u300034–x '), '00AB1234X');
  assert.throws(() => normalizeDocumentNumber(1234), TypeError);
  assert.equal(normalizeDocumentNumber('a/b'), 'A/B');
});
test('同类同号包括旧证件匹配，作废和不同类型及不同签发地均不匹配', () => {
  const a = doc('passport:CN');
  assert.equal(sameIdentity(a, doc('passport:CN', 'ab1234', { isPrimary: false })), true);
  assert.equal(sameIdentity(a, doc('national_id:CN')), false);
  assert.equal(sameIdentity(a, doc('passport:TW')), false);
  assert.equal(sameIdentity(a, doc('passport:CN', 'AB1234', { status: 'invalid' })), false);
  assert.equal(sameIdentity(doc('passport:CN', ' -- '), doc('passport:CN', ' -- ')), false);
});
test('导入接受境外身份证，护照单独导入隔离，手动可用主要护照建档', () => {
  assert.equal(customerEligibility({ source: 'excel', documents: [doc('national_id:TW')] }).ok, true);
  assert.equal(customerEligibility({ source: 'excel', documents: [doc('passport:CN')] }).reason, 'NATIONAL_ID_REQUIRED');
  assert.equal(customerEligibility({ source: 'excel', documents: [] }).disposition, 'pending');
  assert.equal(customerEligibility({ source: 'excel', documents: [doc('national_id:')] }).ok, false);
  assert.equal(customerEligibility({ source: 'manual', name: '合成测试客人', documents: [doc('passport:CN')] }).ok, true);
  assert.equal(customerEligibility({ source: 'manual', name: ' ', documents: [doc('passport:CN')] }).reason, 'NAME_REQUIRED');
  assert.equal(customerEligibility({ source: 'manual', name: '测试', documents: [doc('passport:CN', '12', { isPrimary: false })] }).ok, false);
  assert.throws(() => customerEligibility({ source: 'unknown' }), TypeError);
});
test('单文件20MiB含边界，多文件不能掩盖超限，空文件及不支持格式拒绝', () => {
  assert.equal(validateFiles([{ name: 'TEST.XLSX', size: MAX_FILE_BYTES }, { name: 'a.csv', size: 1 }]).ok, true);
  assert.equal(validateFiles([{ name: 'a.xls', size: MAX_FILE_BYTES + 1 }]).ok, false);
  assert.equal(validateFiles([{ name: 'a.csv', size: 0 }]).ok, false);
  assert.equal(validateFiles([{ name: 'a.exe', size: 1 }]).ok, false);
  assert.equal(validateFiles([{ name: 'a.xls', size: 1 }, { name: 'bad.zip', size: 1 }]).ok, false);
  assert.equal(validateFiles([]).ok, false);
  assert.equal(validateFiles([null]).ok, false);
});
test('行数合计上限5000，不接受零、负数或小数', () => {
  for (const count of [1, 4999, 5000]) assert.equal(validateRecordCount(count), true);
  for (const count of [0, -1, 5001, 1.1, '10', NaN]) assert.equal(validateRecordCount(count), false);
});
test('团期规范名称不擅自去标点，年月日必须有效，不猜测年份', () => {
  assert.equal(normalizeTripName(' 台北　Ａ团 '), '台北 A团');
  assert.equal(validateTrip({ name: 'a', departureDate: '2028-02-29' }).ok, true);
  assert.equal(validateTrip({ name: 'a', departureDate: '2026-02-29' }).ok, false);
  assert.equal(validateTrip({ name: 'a', departureDate: '0802' }).ok, false);
  assert.equal(validateTrip({ name: ' ', departureDate: '2026-08-02' }).ok, false);
  assert.notEqual(validateTrip({ name: 'A-B', departureDate: '2026-08-02' }).key, validateTrip({ name: 'AB', departureDate: '2026-08-02' }).key);
});
