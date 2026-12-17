const { getApi } = require('../../platform/api');
const { validTeamId, formatTime, confirm } = require('../../platform/page-utils');
const roles = { creator: '创建者', admin: '管理员', member: '普通成员' };
Page({
  openFiles(){if(this.data.loaded&&this.data.isAdmin&&!this.data.busy)wx.navigateTo({url:'/pages/files/index?teamId='+this.data.teamId});},
  openMerges(){if(this.data.loaded&&!this.data.busy)wx.navigateTo({url:'/pages/merge/index?teamId='+this.data.teamId});},
  openAudit(){if(this.data.loaded&&!this.data.busy)wx.navigateTo({url:'/pages/audit/index?teamId='+this.data.teamId});},
  data: { retentionDue:null,retentionError:'',teamId: '', teamName: '', version: 0, role: '', roleLabel: '', members: [], busy: false, loaded: false, isAdmin: false, isCreator: false, message: '', inviteMessage: '', memberMessage: '', inviteError: false, memberError: false, hours: '24', maxUses: '1', displayName: '', invitations: [], currentInvite: null, qrPath: '' },
  onLoad(options) {
    this.disposed = false;
    if (validTeamId(options && options.teamId)) this.setData({ teamId: options.teamId });
    else this.setData({ message: '请从我的团队入口打开' });
  },
  onShow() { if (this.data.teamId) return this.refresh(); },
  onUnload() { this.disposed = true; this.clearQr(); this.data.currentInvite = null; },
  clearQr() {
    if (this.qrFile) { wx.getFileSystemManager().unlink({ filePath: this.qrFile, fail() {} }); this.qrFile = ''; }
    if (!this.disposed) this.setData({ qrPath: '' });
  },
  async perform(action, area = 'message') {
    if (this.data.busy || !this.data.teamId) return;
    this.setData({ busy: true, [area]: '', inviteError: false, memberError: false });
    try { await action(); }
    catch (error) {
      if (this.disposed) return;
      this.setData({ [area]: error.message || '操作失败，请重试', inviteError: area === 'inviteMessage', memberError: area === 'memberMessage' });
      if (['UNAUTHORIZED', 'SESSION_EXPIRED', 'TEAM_ACCESS_DENIED'].includes(error.code)) {
        this.clearQr(); this.setData({ loaded: false, members: [], invitations: [], currentInvite: null, isAdmin: false, isCreator: false, message: error.message });
      }
    } finally {
      if (!this.disposed) this.setData({ busy: false });
      if (!this.disposed && area === 'memberMessage' && this.data.memberMessage && this.data.loaded && wx.pageScrollTo) wx.pageScrollTo({ selector: '#member-feedback', duration: 200 });
    }
  },
  async loadTeam() {
    const team = await getApi(wx).team(this.data.teamId); const creator = team.role === 'creator'; const admin = creator || team.role === 'admin';
    const members = team.members.map(member => ({ ...member,
      label: member.displayName || (member.role === 'creator' ? '团队创建者' : '未填写称呼'), roleLabel: roles[member.role],
      canAppoint: creator && member.role !== 'creator', canTransfer: creator && !member.isSelf,
      canRemove: admin && !member.isSelf && member.role !== 'creator' && (creator || member.role === 'member')
    }));
    this.setData({ teamName: team.name, version: team.version, role: team.role, roleLabel: roles[team.role], isCreator: creator, isAdmin: admin, members, loaded: true, displayName: (team.members.find(member => member.isSelf) || {}).displayName || '' });
    this.setData({retentionDue:null,retentionError:''});
    if (!admin) { this.clearQr(); this.setData({ invitations: [], currentInvite: null }); return; }
    const response = await getApi(wx).invitations(this.data.teamId);
    this.setData({ invitations: response.invitations.map(invitation => ({ ...invitation, expiresLabel: formatTime(invitation.expiresAt), state: invitation.revokedAt ? '已撤销' : Date.parse(invitation.expiresAt) <= Date.now() ? '已过期' : invitation.usedCount >= invitation.maxUses ? '次数已满' : '可使用', canRevoke: !invitation.revokedAt && Date.parse(invitation.expiresAt) > Date.now() })) });
    try{const r=await getApi(wx).fileRetention(this.data.teamId);if(!this.disposed)this.setData({retentionDue:r.dueCount});}catch(e){if(['TEAM_ACCESS_DENIED','SESSION_EXPIRED','UNAUTHORIZED'].includes(e.code))throw e;if(!this.disposed)this.setData({retentionError:'暂未能检查文件到期情况，可进入原始文件页重试'});}
  },
  refresh() { return this.perform(() => this.loadTeam()); },
  changeField(event) { const key = event.currentTarget.dataset.field; if (['hours', 'maxUses', 'displayName'].includes(key)) this.setData({ [key]: event.detail.value }); },
  saveName() { return this.perform(async () => { await getApi(wx).setDisplayName(this.data.teamId, this.data.displayName); await this.loadTeam(); this.setData({ memberMessage: '团队称呼已保存' }); }, 'memberMessage'); },
  createInvite() {
    return this.perform(async () => {
      const invitation = await getApi(wx).createInvite(this.data.teamId, Number(this.data.hours), Number(this.data.maxUses));
      this.clearQr(); this.setData({ currentInvite: { ...invitation, expiresLabel: formatTime(invitation.expiresAt) }, inviteMessage: '邀请已生成，可分享给微信好友。只有确认加入后才会扣减次数。' });
      try { await this.loadTeam(); } catch { this.setData({ inviteMessage: '邀请已生成，但列表刷新失败，请先保留当前邀请。' }); }
    }, 'inviteMessage');
  },
  onShareAppMessage() {
    return this.data.isAdmin && this.data.currentInvite ? { title: `邀请你加入${this.data.teamName}`, path: this.data.currentInvite.path } : { title: '雨树办公助手', path: '/pages/home/index' };
  },
  copyInvite() {
    if (!this.data.isAdmin || !this.data.currentInvite || this.data.busy) return;
    wx.setClipboardData({ data: this.data.currentInvite.inviteToken,
      success: () => this.setData({ inviteError: false, inviteMessage: '邀请口令已复制。对方打开小程序，在“连接说明”输入口令后确认加入。请只发送给准备加入团队的人。' }),
      fail: () => this.setData({ inviteError: true, inviteMessage: '未能复制邀请口令，请重试。' }) });
  },
  generateCode() {
    return this.perform(async () => {
      const invitation = this.data.currentInvite; if (!invitation) throw new Error('请先生成邀请');
      this.clearQr(); const result = await getApi(wx).inviteCode(this.data.teamId, invitation.id, invitation.inviteToken);
      if (this.disposed) return;
      if (!['png', 'jpg'].includes(result.extension) || !/^[A-Za-z0-9+/]+=*$/.test(result.base64 || '')) throw new Error('小程序码响应不正确，请重试');
      const filename = `${wx.env.USER_DATA_PATH}/rain-tree-invite-${Date.now()}-${Math.random().toString(36).slice(2)}.${result.extension}`;
      await new Promise((resolve, reject) => wx.getFileSystemManager().writeFile({ filePath: filename, data: result.base64, encoding: 'base64', success: resolve, fail: () => reject(new Error('未能保存临时小程序码，请检查设备空间')) }));
      if (this.disposed) { wx.getFileSystemManager().unlink({ filePath: filename, fail() {} }); return; }
      this.qrFile = filename; this.setData({ qrPath: filename, inviteMessage: '邀请小程序码已生成。对方还需被添加为体验成员，才能访问体验版。' });
    }, 'inviteMessage');
  },
  revokeInvite(event) {
    const invitation = this.data.invitations.find(item => item.id === event.currentTarget.dataset.id);
    if (!invitation || this.data.busy) return;
    return this.perform(async () => {
      if (!await confirm(wx, '撤销邀请', '撤销后该邀请卡片和小程序码都不能再用于新成员加入。')) return;
      await getApi(wx).revokeInvite(this.data.teamId, invitation.id);
      if (this.data.currentInvite && this.data.currentInvite.id === invitation.id) { this.clearQr(); this.setData({ currentInvite: null }); }
      await this.loadTeam(); this.setData({ inviteMessage: '邀请已撤销' });
    }, 'inviteMessage');
  },
  memberAction(event) {
    const member = this.data.members.find(item => item.userId === event.currentTarget.dataset.id); const action = event.currentTarget.dataset.action;
    if (!member || this.data.busy || !['role', 'remove', 'transfer'].includes(action)) return;
    return this.perform(async () => {
      const role = member.role === 'admin' ? 'member' : 'admin';
      const title = action === 'role' ? `设为${roles[role]}` : action === 'remove' ? '移除成员' : '转让创建者';
      const content = action === 'transfer' ? `转让给${member.label}后，你将成为管理员，任免管理员的权限随之转移。` : action === 'remove' ? `${member.label}将立即失去团队访问权限，其创建的客户和团期仍会保留。` : `确认将${member.label}设为${roles[role]}？`;
      if (!await confirm(wx, title, content)) return;
      const api = getApi(wx);
      if (action === 'role') await api.changeRole(this.data.teamId, member.userId, role, this.data.version);
      else if (action === 'remove') await api.removeMember(this.data.teamId, member.userId, this.data.version);
      else await api.transferCreator(this.data.teamId, member.userId, this.data.version);
      await this.loadTeam(); this.setData({ memberMessage: '成员权限已更新' });
    }, 'memberMessage');
  },
  leave() {
    return this.perform(async () => {
      if (!await confirm(wx, '退出团队', '退出后无法访问该团队资料。已有客户和团期保留，重新加入需要管理员生成新邀请。')) return;
      await getApi(wx).leaveTeam(this.data.teamId, this.data.version);
      this.clearQr(); this.setData({ loaded: false, members: [], invitations: [], currentInvite: null, isAdmin: false, isCreator: false, message: '你已退出团队，原有业务数据已保留。' });
    });
  },
  openCustomers() { wx.navigateTo({ url: `/pages/customers/index?teamId=${encodeURIComponent(this.data.teamId)}` }); },
  openTrips() { wx.navigateTo({ url: `/pages/trips/index?teamId=${encodeURIComponent(this.data.teamId)}` }); }
});
