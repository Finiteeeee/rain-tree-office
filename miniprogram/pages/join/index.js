const { getApi } = require('../../platform/api');
Page({
  data: { inviteToken: '', busy: false, signedIn: false, info: null, displayName: '', message: '', joined: false },
  onLoad(options) {
    let token = options && options.invite;
    if (!token && options && options.scene) { try { token = decodeURIComponent(options.scene); } catch {} }
    if (/^[a-f0-9]{32}$/.test(token || '')) this.setData({ inviteToken: token });
    else this.setData({ message: '邀请不完整，请从管理员分享的邀请卡片或小程序码进入。' });
  },
  onShow() {
    if (!this.data.inviteToken) return;
    if (getApi(wx).hasSession()) return this.perform(() => this.loadInfo());
    this.setData({ signedIn: false, info: null });
  },
  async perform(action) {
    if (this.data.busy || !this.data.inviteToken) return;
    this.setData({ busy: true, message: '' });
    try { await action(); }
    catch (error) {
      this.setData({ message: error.message || '加入失败，请重试' });
      if (['UNAUTHORIZED', 'SESSION_EXPIRED'].includes(error.code)) this.setData({ signedIn: false, info: null });
      if (['INVITE_INVALID', 'INVITE_UNAVAILABLE', 'NEW_INVITE_REQUIRED'].includes(error.code)) this.setData({ info: null });
    } finally { this.setData({ busy: false }); }
  },
  async loadInfo() {
    const info = await getApi(wx).inspectInvite(this.data.inviteToken);
    this.setData({ signedIn: true, info, joined: info.alreadyJoined });
  },
  login() { return this.perform(async () => { await getApi(wx).login(); await this.loadInfo(); }); },
  retry() { return this.perform(() => this.loadInfo()); },
  changeName(event) { this.setData({ displayName: event.detail.value }); },
  join() {
    return this.perform(async () => {
      if (!this.data.displayName.trim()) throw new Error('请填写方便团队成员识别的称呼');
      const result = await getApi(wx).joinTeam(this.data.inviteToken, this.data.displayName);
      this.setData({ info: result, joined: true, message: '已加入团队，可以访问团队共享的客户资料。' });
    });
  },
  enterTeam() {
    if (this.data.joined && this.data.info) wx.redirectTo({ url: `/pages/team/index?teamId=${encodeURIComponent(this.data.info.teamId)}` });
  }
});
