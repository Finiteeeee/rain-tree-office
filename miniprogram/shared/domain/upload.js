const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_RECORDS = 5000;
const EXTENSIONS = Object.freeze(['xlsx', 'xls', 'csv']);

function validateFiles(files) {
  if (!Array.isArray(files) || files.length === 0) return { ok: false, errors: ['请先选择名单文件'] };
  const errors = [];
  for (const file of files) {
    const name = file && typeof file.name === 'string' ? file.name : '';
    const extension = name.split('.').pop().toLowerCase();
    if (!name || !EXTENSIONS.includes(extension)) errors.push(`${name || '文件'}：仅支持 XLSX、XLS、CSV`);
    if (!Number.isSafeInteger(file && file.size) || file.size <= 0) errors.push(`${name || '文件'}：文件为空或大小无效`);
    else if (file.size > MAX_FILE_BYTES) errors.push(`${name}：超过单文件 20MB 限制`);
  }
  return { ok: errors.length === 0, errors };
}

function validateRecordCount(count) {
  return Number.isSafeInteger(count) && count > 0 && count <= MAX_RECORDS;
}

function formatSize(size) {
  return size >= 1024 * 1024 ? `${(size / (1024 * 1024)).toFixed(1)} MB` : `${Math.ceil(size / 1024)} KB`;
}

module.exports = { MAX_FILE_BYTES, MAX_RECORDS, EXTENSIONS, validateFiles, validateRecordCount, formatSize };
