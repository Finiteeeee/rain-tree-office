function validTeamId(value) { return /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value || ''); }
function formatTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const two = number => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}
function confirm(wxApi, title, content) {
  return new Promise(resolve => wxApi.showModal({ title, content, confirmText: '确认操作', success: result => resolve(result.confirm === true), fail: () => resolve(false) }));
}
module.exports = { validTeamId, formatTime, confirm };
