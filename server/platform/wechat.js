const { fail } = require('./errors');
function createWechatExchange({ appId, appSecret, fetchImpl = fetch }) {
  if (!/^wx[a-f0-9]{16}$/.test(appId || '') || !/^[a-f0-9]{32}$/i.test(appSecret || '')) {
    throw new Error('需要在服务端配置有效WX_APP_ID和WX_APP_SECRET');
  }
  return async code => {
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(code)) fail(400, 'INVALID_CODE', '微信登录凭证无效，请重新登录');
    const url = new URL('https://api.weixin.qq.com/sns/jscode2session');
    url.search = new URLSearchParams({ appid: appId, secret: appSecret, js_code: code, grant_type: 'authorization_code' }).toString();
    let data;
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(8000), redirect: 'error' });
      if (!response.ok) throw new Error('upstream unavailable');
      data = await response.json();
    } catch { fail(502, 'WECHAT_UNAVAILABLE', '微信登录服务暂时不可用，请稍后重试'); }
    if (data.errcode && data.errcode !== 0) {
      const invalidCode = [40029, 40163].includes(data.errcode);
      fail(invalidCode ? 401 : 502, invalidCode ? 'WECHAT_CODE_EXPIRED' : 'WECHAT_LOGIN_FAILED', invalidCode ? '登录凭证已失效，请重新登录' : '微信登录校验失败，请管理员检查服务端配置');
    }
    if (typeof data.openid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(data.openid) || typeof data.session_key !== 'string' || !data.session_key) {
      fail(502, 'WECHAT_INVALID_RESPONSE', '微信登录响应不完整，请稍后重试');
    }
    // session_key never leaves this adapter or enters our database/logs.
    return { appId, openid: data.openid };
  };
}
module.exports = { createWechatExchange };
