const defaultConfig = require('./cloud-config');

function connectionError(code, message) {
  const error = new Error(message); error.code = code; return error;
}

function probeConnection(wxApi, config = defaultConfig, { now = Date.now, random = Math.random } = {}) {
  const base = config.serviceBaseUrl;
  // The app ships only operator-configured HTTPS endpoints; users cannot supply arbitrary URLs.
  if (typeof base !== 'string' || !/^https:\/\/[a-zA-Z0-9][a-zA-Z0-9.-]*(?:\/[a-zA-Z0-9_/-]*)?$/.test(base)) {
    return Promise.reject(connectionError('ENDPOINT_NOT_CONFIGURED', '测试服务尚未部署完成，请等待接入。'));
  }
  if (!wxApi || typeof wxApi.request !== 'function') return Promise.reject(connectionError('WX_UNAVAILABLE', '请在微信小程序中检测连接。'));
  const startedAt = now();
  // Freshness marker only; it is not an authentication token or secret.
  const challenge = `probe-${startedAt.toString(36)}-${random().toString(36).slice(2, 14)}`;
  return new Promise((resolve, reject) => {
    wxApi.request({
      url: `${base.replace(/\/$/, '')}/health?challenge=${encodeURIComponent(challenge)}`,
      method: 'GET', timeout: 8000, enableCache: false,
      header: { Accept: 'application/json' },
      success(response) {
        if (response.statusCode !== 200) {
          const message = response.statusCode === 404 ? '未找到测试接口，请检查部署地址。'
            : [401, 403].includes(response.statusCode) ? '服务拒绝此次检测，请检查云端访问配置。' : '测试服务暂时不可用，请稍后重试。';
          return reject(connectionError('HTTP_ERROR', message));
        }
        let data = response.data;
        try { if (typeof data === 'string') data = JSON.parse(data); }
        catch { return reject(connectionError('INVALID_RESPONSE', '测试服务返回的内容无法识别。')); }
        if (!data || data.service !== 'rain-tree-office-probe' || data.protocol !== 1 || data.status !== 'ok' || data.envId !== config.envId
          || data.challenge !== challenge || data.businessReady !== false || data.checks?.runtime !== 'ok'
          || data.checks.database !== 'not-tested' || data.checks.wechatLogin !== 'not-tested'
          || typeof data.checkedAt !== 'string' || !Number.isFinite(Date.parse(data.checkedAt))
          || typeof data.requestId !== 'string' || !data.requestId) {
          return reject(connectionError('INVALID_RESPONSE', '检测响应与当前环境不一致，尚不能确认连接成功。'));
        }
        resolve({ checkedAt: data.checkedAt, requestId: data.requestId, elapsedMs: Math.max(0, now() - startedAt), envId: data.envId });
      },
      fail(error) {
        const reason = error?.errMsg || '';
        if (/domain|合法域名/i.test(reason)) return reject(connectionError('DOMAIN_NOT_ALLOWED', '微信尚未允许访问该服务域名，请在小程序后台配置 request 合法域名。'));
        if (/timeout/i.test(reason)) return reject(connectionError('TIMEOUT', '连接超时，请检查网络后重试。'));
        return reject(connectionError('NETWORK_ERROR', '暂时无法连接，请检查网络或服务状态后重试。'));
      }
    });
  });
}
module.exports = { probeConnection };
