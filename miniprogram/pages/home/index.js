const { tools } = require('../../platform/tools');
const { getApi } = require('../../platform/api');
Page({
  data: { tools, loginLabel: '未登录' },
  async onShow() {
    const api = getApi(wx);
    this.setData({ loginLabel: '未登录' });
    if (!api.hasSession()) return;
    try { await api.me(); this.setData({ loginLabel: '已登录' }); }
    catch { this.setData({ loginLabel: '待重新验证' }); }
  },
  openTool(event) {
    const tool = tools.find(item => item.id === event.currentTarget.dataset.id);
    if (tool) wx.navigateTo({ url: tool.path });
  },
  openConnection() { wx.navigateTo({ url: '/pages/connection/index' }); }
});
