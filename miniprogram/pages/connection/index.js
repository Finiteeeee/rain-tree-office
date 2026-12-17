const { probeConnection } = require('../../platform/connectivity');
const { getApi } = require('../../platform/api');
Page({
  data: { checking: false, checkState: 'idle', checkMessage: '', checkedAt: '', busy: false, signedIn: false, teams: [], teamName: '', message: '', inviteCode: '', inviteMessage: '' },
  changeInviteCode(event) { this.setData({ inviteCode: event.detail.value }); },
  openInvite() {
    const value = this.data.inviteCode.trim();
    if (!/^[a-f0-9]{32}$/.test(value)) { this.setData({ inviteMessage: '请输入管理员发来的完整32位邀请口令' }); return; }
    this.setData({ inviteCode: '', inviteMessage: '' }); wx.navigateTo({ url: `/pages/join/index?invite=${value}` });
  },
  async onShow() {
    const api = getApi(wx);
    if (!api.hasSession()) { this.setData({ signedIn: false, teams: [] }); return; }
    await this.perform(async () => { await api.me(); await this.loadTeams(); });
  },
  async perform(action) {
    if (this.data.busy) return;
    this.setData({ busy: true, message: '' });
    try { await action(); }
    catch (error) {
      this.setData({ message: error.message || '操作失败，请重试' });
      if (!getApi(wx).hasSession()) this.setData({ signedIn: false, teams: [] });
    } finally { this.setData({ busy: false }); }
  },
  async loadTeams() {
    const result = await getApi(wx).teams();
    this.setData({ signedIn: true, teams: result.teams.map(team => ({ ...team, roleLabel: { creator: '创建者', admin: '管理员', member: '成员' }[team.role] || '成员' })) });
  },
  login() { return this.perform(async () => { await getApi(wx).login(); await this.loadTeams(); }); },
  logout() { return this.perform(async () => { await getApi(wx).logout(); this.setData({ signedIn: false, teams: [] }); }); },
  changeTeamName(event) {
    this.setData({ teamName: event.detail.value });
    this.creationKey = '';
  },
  createTeam() {
    return this.perform(async () => {
      const name = this.data.teamName.trim();
      if (!name) throw new Error('请填写团队名称');
      if (!this.creationKey) this.creationKey = `team-${Date.now()}-${Math.random().toString(36).slice(2, 14)}`;
      await getApi(wx).createTeam(name, this.creationKey);
      this.creationKey = ''; this.setData({ teamName: '' }); await this.loadTeams();
    });
  },
  openCustomers(event) {
    const team = this.data.teams.find(item => item.id === event.currentTarget.dataset.id);
    if (team) wx.navigateTo({ url: `/pages/customers/index?teamId=${encodeURIComponent(team.id)}` });
  },
  openTeam(event) {
    const team = this.data.teams.find(item => item.id === event.currentTarget.dataset.id);
    if (team) wx.navigateTo({ url: `/pages/team/index?teamId=${encodeURIComponent(team.id)}` });
  },
  async checkConnection() {
    if (this.data.checking) return;
    this.setData({ checking: true, checkState: 'checking', checkMessage: '', checkedAt: '' });
    try {
      const result = await probeConnection(wx);
      this.setData({ checkState: 'reachable', checkMessage: '测试服务已响应。微信登录、数据库和团队业务仍待验证。', checkedAt: result.checkedAt.replace('T', ' ').replace(/\.\d+Z$/, ' UTC') });
    } catch (error) {
      this.setData({ checkState: 'failed', checkMessage: error.message || '连接检测失败，请稍后重试。' });
    } finally { this.setData({ checking: false }); }
  }
});
