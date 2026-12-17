const HYPHENS_AND_SPACE = /[\s\u002d\u2010-\u2015\u2212\ufe63\uff0d]/gu;

function normalizeDocumentNumber(value) {
  if (typeof value !== 'string') throw new TypeError('证件号码必须为文本，避免数字精度丢失');
  return value.replace(HYPHENS_AND_SPACE, '').toUpperCase();
}

function identityKey(document) {
  if (!document || document.status !== 'valid' || typeof document.typeCode !== 'string' || !document.typeCode.trim()) return null;
  const number = normalizeDocumentNumber(document.number);
  return number ? JSON.stringify([document.typeCode, number]) : null;
}

// A key is only an in-process comparison helper, never a persisted plaintext lookup index.
function sameIdentity(a, b) {
  const key = identityKey(a);
  return key !== null && key === identityKey(b);
}

function customerEligibility({ source, name, documents }) {
  if (!['excel', 'manual'].includes(source)) throw new TypeError('未知客户入口');
  const valid = (documents || []).filter(d => identityKey(d));
  if (source === 'manual') {
    if (!name || !name.trim()) return { ok: false, reason: 'NAME_REQUIRED' };
    if (!valid.some(d => d.isPrimary === true)) return { ok: false, reason: 'PRIMARY_DOCUMENT_REQUIRED' };
  } else if (!valid.some(d => /^national_id:[A-Z]{2}$/.test(d.typeCode))) {
    return { ok: false, reason: 'NATIONAL_ID_REQUIRED', disposition: 'pending' };
  }
  return { ok: true };
}

module.exports = { normalizeDocumentNumber, identityKey, sameIdentity, customerEligibility };
