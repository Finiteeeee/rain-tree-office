const crypto = require('node:crypto');
function key(value, label) {
  if (!/^[a-f0-9]{64}$/i.test(value || '')) throw new Error(`${label}必须是32字节十六进制密钥`);
  return Buffer.from(value, 'hex');
}
function createEncryption(encryptionKey, indexKey) {
  const secret = key(encryptionKey, 'DATA_ENCRYPTION_KEY');
  const lookup = key(indexKey, 'DOCUMENT_INDEX_KEY');
  if (secret.equals(lookup)) throw new Error('加密密钥与索引密钥必须独立');
  return {
    encrypt(value, scope) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', secret, iv);
      cipher.setAAD(Buffer.from(scope));
      const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
      return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), encrypted.toString('base64')].join('.');
    },
    decrypt(value, scope) {
      const [version, iv, tag, encrypted] = value.split('.');
      if (version !== 'v1') throw new Error('未知数据密钥版本');
      const cipher = crypto.createDecipheriv('aes-256-gcm', secret, Buffer.from(iv, 'base64'));
      cipher.setAAD(Buffer.from(scope)); cipher.setAuthTag(Buffer.from(tag, 'base64'));
      return JSON.parse(Buffer.concat([cipher.update(Buffer.from(encrypted, 'base64')), cipher.final()]).toString('utf8'));
    },
    documentHash(teamId, typeCode, number) {
      return crypto.createHmac('sha256', lookup).update(JSON.stringify([teamId, typeCode, number])).digest('hex');
    }
  };
}
module.exports = { createEncryption };
