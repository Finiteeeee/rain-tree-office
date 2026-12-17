const config = require('./cloud-config');
const STORAGE_KEY = 'rain-tree-session-v1';
function createApi(wxApi, settings = config) {
  let session;
  function clear() { session = null; try { wxApi.removeStorageSync(STORAGE_KEY); } catch {} }
  function current() {
    if (session === undefined) {
      try { session = wxApi.getStorageSync(STORAGE_KEY) || null; } catch { session = null; }
    }
    if (session && (!/^[A-Za-z0-9_-]{43}$/.test(session.token || '') || !Number.isFinite(Date.parse(session.expiresAt)) || Date.parse(session.expiresAt) <= Date.now())) clear();
    return session;
  }
  function request(route, method = 'GET', data, authenticated = true, timeout = 12000) {
    const base = settings.apiBaseUrl;
    if (!/^https:\/\/[a-z0-9.-]+(?::443)?(?:\/[A-Za-z0-9_-]+)*$/i.test(base || '')) return Promise.reject(Object.assign(new Error('团队服务尚未部署配置，连接检测仍可使用。'), { code: 'API_NOT_CONFIGURED' }));
    const login = current();
    if (authenticated && !login) return Promise.reject(Object.assign(new Error('请先使用微信登录'), { code: 'UNAUTHORIZED' }));
    return new Promise((resolve, reject) => wxApi.request({
      url: `${base}${route}`, method, data, timeout,
      header: { 'content-type': 'application/json', ...(authenticated ? { authorization: `Bearer ${login.token}` } : {}) },
      success(response) {
        if (response.statusCode === 401 && authenticated) clear();
        if (response.statusCode >= 200 && response.statusCode < 300 && response.data && typeof response.data === 'object') return resolve(response.data);
        const payload = response.data || {};
        reject(Object.assign(new Error(typeof payload.message === 'string' ? payload.message : '服务请求失败，请稍后重试'), { code: payload.code || 'REQUEST_FAILED' }));
      },
      fail() { reject(Object.assign(new Error('网络连接失败，请检查网络后重试'), { code: 'NETWORK_ERROR' })); }
    }));
  }
  return {
    identitySuggestions:(teamId,taskId,reportId,groupId,offset=0)=>request(`/v1/teams/${encodeURIComponent(teamId)}/uploads/${encodeURIComponent(taskId)}/identity-suggestions?reportId=${encodeURIComponent(reportId)}&groupId=${encodeURIComponent(groupId)}&offset=${offset}`,'GET',undefined,true,60000),
    fileRetention:(teamId,offset=0,all=false,beforeTime)=>request(`/v1/teams/${encodeURIComponent(teamId)}/files/retention?offset=${offset}&all=${all}${beforeTime?'&beforeTime='+encodeURIComponent(beforeTime):''}`),
    originalFileChunk:(teamId,taskId,fileId,index)=>request(`/v1/teams/${encodeURIComponent(teamId)}/uploads/${encodeURIComponent(taskId)}/files/${encodeURIComponent(fileId)}/original?index=${index}`,'GET',undefined,true,30000),
    hasSession: () => !!current(),
    mergeCustomers:(teamId,body)=>request(`/v1/teams/${teamId}/merges`,'POST',body),
    customerMerges:(teamId,offset=0)=>request(`/v1/teams/${teamId}/merges?offset=${offset}`),
    undoCustomerMerge:(teamId,id)=>request(`/v1/teams/${teamId}/merges/${id}/undo`,'POST',{}),
    updateCustomer:(teamId,id,body)=>request(`/v1/teams/${teamId}/customers/${id}`,'PATCH',body),
    manageDocument:(teamId,id,body)=>request(`/v1/teams/${teamId}/customers/${id}/documents`,'POST',body),
    audit:(teamId,offset=0,beforeTime)=>request(`/v1/teams/${teamId}/audit?offset=${offset}${beforeTime?'&beforeTime='+encodeURIComponent(beforeTime):''}`),
    exportCheck:(teamId,taskId,body)=>request(`/v1/teams/${encodeURIComponent(teamId)}/uploads/${encodeURIComponent(taskId)}/export`,'POST',body,true,60000),
    exportData:(teamId,body)=>request(`/v1/teams/${encodeURIComponent(teamId)}/exports`,'POST',body,true,60000),
    tripRoster:(teamId,tripId,offset=0)=>request(`/v1/teams/${encodeURIComponent(teamId)}/trips/${encodeURIComponent(tripId)}/roster?offset=${offset}`,'GET',undefined,true,60000),
    linkTrip:(teamId,tripId,body)=>request(`/v1/teams/${encodeURIComponent(teamId)}/trips/${encodeURIComponent(tripId)}/roster`,'POST',body,true,60000),
    customerHistory:(teamId,customerId,offset=0)=>request(`/v1/teams/${encodeURIComponent(teamId)}/customers/${encodeURIComponent(customerId)}/history?offset=${offset}`),
    async login() {
      // Configuration is checked before invoking wx.login.
      if (!settings.apiBaseUrl) throw Object.assign(new Error('团队服务尚未部署配置，连接检测仍可使用。'), { code: 'API_NOT_CONFIGURED' });
      const code = await new Promise((resolve, reject) => wxApi.login({ timeout: 10000, success: value => value.code ? resolve(value.code) : reject(new Error('未获取微信登录凭证，请重试')), fail: () => reject(new Error('微信登录失败，请稍后重试')) }));
      const value = await request('/v1/auth/wechat', 'POST', { code }, false);
      if (!/^[A-Za-z0-9_-]{43}$/.test(value.token || '') || !value.userId || !Number.isFinite(Date.parse(value.expiresAt)) || Date.parse(value.expiresAt) <= Date.now()) throw new Error('登录响应无效，请稍后重试');
      session = { token: value.token, expiresAt: value.expiresAt };
      try { wxApi.setStorageSync(STORAGE_KEY, session); } catch { /* A valid in-memory session can still be used. */ }
      return { userId: value.userId };
    },
    me: () => request('/v1/me'),
    async logout() { await request('/v1/auth/logout', 'POST', {}); clear(); },
    teams: () => request('/v1/teams'),
    createTeam: (name, creationKey) => request('/v1/teams', 'POST', { name, creationKey }),
    uploads:(teamId,offset=0)=>request(`/v1/teams/${encodeURIComponent(teamId)}/uploads?offset=${offset}`),
    analyzeUpload:(teamId,taskId,sheets)=>request(`/v1/teams/${encodeURIComponent(teamId)}/uploads/${encodeURIComponent(taskId)}/check`,'POST',sheets?{sheets}:{},true,60000),
    archiveCheck:(teamId,taskId,reportId,options={})=>request(`/v1/teams/${encodeURIComponent(teamId)}/uploads/${encodeURIComponent(taskId)}/archive`,'POST',{reportId,...options},true,60000),
    checkReport:(teamId,taskId,{kind='auto',offset=0,groupId,reportId}={})=>request(`/v1/teams/${encodeURIComponent(teamId)}/uploads/${encodeURIComponent(taskId)}/report?kind=${encodeURIComponent(kind)}&offset=${offset}${groupId?'&groupId='+encodeURIComponent(groupId):''}${reportId?'&reportId='+encodeURIComponent(reportId):''}`,'GET',undefined,true,60000),
    upload:(teamId,id)=>request(`/v1/teams/${encodeURIComponent(teamId)}/uploads/${encodeURIComponent(id)}`),
    createUpload:(teamId,files,creationKey)=>request(`/v1/teams/${encodeURIComponent(teamId)}/uploads`,'POST',{files,creationKey}),
    uploadChunk:(teamId,taskId,fileId,index,base64)=>request(`/v1/teams/${encodeURIComponent(teamId)}/uploads/${encodeURIComponent(taskId)}/files/${encodeURIComponent(fileId)}/chunk`,'POST',{index,base64},true,60000),
    parseUpload:(teamId,taskId,fileId)=>request(`/v1/teams/${encodeURIComponent(teamId)}/uploads/${encodeURIComponent(taskId)}/files/${encodeURIComponent(fileId)}/parse`,'POST',{},true,60000),
    saveUpload:(teamId,taskId,expectedVersion,sheets,confirm=false)=>request(`/v1/teams/${encodeURIComponent(teamId)}/uploads/${encodeURIComponent(taskId)}/${confirm?'confirm':'draft'}`,'POST',{expectedVersion,sheets},true,60000),
    team: teamId => request(`/v1/teams/${encodeURIComponent(teamId)}`),
    setDisplayName: (teamId, displayName) => request(`/v1/teams/${encodeURIComponent(teamId)}/display-name`, 'POST', { displayName }),
    invitations: teamId => request(`/v1/teams/${encodeURIComponent(teamId)}/invitations`),
    createInvite: (teamId, hours, maxUses) => request(`/v1/teams/${encodeURIComponent(teamId)}/invitations`, 'POST', { hours, maxUses }),
    revokeInvite: (teamId, id) => request(`/v1/teams/${encodeURIComponent(teamId)}/invitations/${encodeURIComponent(id)}/revoke`, 'POST', {}),
    inviteCode: (teamId, id, inviteToken) => request(`/v1/teams/${encodeURIComponent(teamId)}/invitations/${encodeURIComponent(id)}/code`, 'POST', { inviteToken }, true, 30000),
    inspectInvite: inviteToken => request('/v1/invitations/inspect', 'POST', { inviteToken }),
    joinTeam: (inviteToken, displayName) => request('/v1/invitations/join', 'POST', { inviteToken, displayName }),
    changeRole: (teamId, userId, role, expectedVersion) => request(`/v1/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}/role`, 'POST', { role, expectedVersion }),
    removeMember: (teamId, userId, expectedVersion) => request(`/v1/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}/remove`, 'POST', { expectedVersion }),
    leaveTeam: (teamId, expectedVersion) => request(`/v1/teams/${encodeURIComponent(teamId)}/leave`, 'POST', { expectedVersion }),
    transferCreator: (teamId, userId, expectedVersion) => request(`/v1/teams/${encodeURIComponent(teamId)}/transfer`, 'POST', { userId, expectedVersion }),
    trips: (teamId, offset = 0) => request(`/v1/teams/${encodeURIComponent(teamId)}/trips?offset=${offset}`),
    trip: (teamId, id) => request(`/v1/teams/${encodeURIComponent(teamId)}/trips/${encodeURIComponent(id)}`),
    createTrip: (teamId, name, departureDate) => request(`/v1/teams/${encodeURIComponent(teamId)}/trips`, 'POST', { name, departureDate }),
    updateTrip: (teamId, id, name, departureDate, expectedVersion) => request(`/v1/teams/${encodeURIComponent(teamId)}/trips/${encodeURIComponent(id)}`, 'PATCH', { name, departureDate, expectedVersion }),
    customers: (teamId, offset = 0) => request(`/v1/teams/${encodeURIComponent(teamId)}/customers?offset=${offset}`),
    searchCustomers:(teamId,kind,query,cursor=null)=>request(`/v1/teams/${encodeURIComponent(teamId)}/customers/search`,'POST',{kind,query,cursor},true,60000),
    createCustomer: (teamId, value) => request(`/v1/teams/${encodeURIComponent(teamId)}/customers`, 'POST', value),
    customer: (teamId, id) => request(`/v1/teams/${encodeURIComponent(teamId)}/customers/${encodeURIComponent(id)}`)
  };
}
let client;
function getApi(wxApi) { if (!client) client = createApi(wxApi); return client; }
module.exports = { createApi, getApi };
