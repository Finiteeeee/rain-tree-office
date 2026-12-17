const { fail, AppError } = require('./errors');
function createInvitationCode({ appId, appSecret, version = 'trial', fetchImpl = fetch }) {
  if (!['release', 'trial', 'develop'].includes(version)) throw new Error('小程序码版本无效');
  let token = ''; let expiresAt = 0; let refreshing;
  async function accessToken() {
    if (token && expiresAt > Date.now()) return token;
    if (!refreshing) refreshing = (async () => {
      const response = await fetchImpl('https://api.weixin.qq.com/cgi-bin/stable_token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'client_credential', appid: appId, secret: appSecret, force_refresh: false }), signal: AbortSignal.timeout(8000), redirect: 'error' });
      const value = await response.json();
      if (!response.ok || !value.access_token || !Number.isFinite(value.expires_in)) throw new Error('Token unavailable');
      token = value.access_token; expiresAt = Date.now() + Math.max(0, value.expires_in - 120) * 1000; return token;
    })().finally(() => { refreshing = null; });
    return refreshing;
  }
  return async inviteToken => {
    if (!/^[a-f0-9]{32}$/.test(inviteToken)) fail(400, 'INVITE_INVALID', '邀请参数无效');
    try {
      const credential = await accessToken();
      const response = await fetchImpl(`https://api.weixin.qq.com/wxa/getwxacodeunlimit?access_token=${encodeURIComponent(credential)}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scene: inviteToken, page: 'pages/join/index', check_path: false, env_version: version, width: 430 }),
        signal: AbortSignal.timeout(8000), redirect: 'error'
      });
      const content = Buffer.from(await response.arrayBuffer());
      const png = content.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      const jpeg = content[0] === 255 && content[1] === 216 && content[2] === 255;
      if (!response.ok || content.length > 1048576 || (!png && !jpeg)) {
        token = ''; let diagnostic;
        try { diagnostic = JSON.parse(content.toString('utf8')); } catch {}
        if (diagnostic && diagnostic.errcode === 85412) fail(409, 'WECHAT_PERSONAL_NOT_VERIFIED', '微信提示个人主体尚未验证，暂不能生成官方小程序码。可先复制邀请口令，或按微信平台要求验证主体。');
        throw new Error('Code unavailable');
      }
      return { base64: content.toString('base64'), extension: png ? 'png' : 'jpg', version };
    } catch (error) {
      if (error instanceof AppError) throw error;
      fail(502, 'WECHAT_CODE_UNAVAILABLE', '微信小程序码暂未生成。请确认已上传包含邀请页的体验版，也可复制邀请口令或分享邀请卡片。');
    }
  };
}
module.exports = { createInvitationCode };
