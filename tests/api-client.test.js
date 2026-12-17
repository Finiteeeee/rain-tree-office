const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { createApi } = require('../miniprogram/platform/api');
const future = () => new Date(Date.now() + 60000).toISOString();
test('客户检索使用POST正文，证件号码不进入请求URL',async()=>{
 const wx=fakeWx(o=>o.success({statusCode:200,data:{customers:[],nextOffset:null}}),{token:'a'.repeat(43),expiresAt:future()});
 const api=createApi(wx,{apiBaseUrl:'https://example.com'});await api.searchCustomers('team','document','SENSITIVE-TEST-NUMBER');
 assert.equal(wx.calls[0].method,'POST');assert.ok(!wx.calls[0].url.includes('SENSITIVE'));assert.equal(wx.calls[0].data.query,'SENSITIVE-TEST-NUMBER');
});
const token = 'a'.repeat(43);
function fakeWx(handler, initial) {
  let storage = initial; const calls = []; let loginCalls = 0;
  return { calls, get loginCalls() { return loginCalls; }, get storage() { return storage; },
    getStorageSync: () => storage, setStorageSync: (key, value) => { storage = value; }, removeStorageSync: () => { storage = undefined; },
    login(options) { loginCalls++; options.success({ code: 'test-login-code' }); },
    request(options) { calls.push(options); handler(options); }
  };
}
test('未配置业务地址不发起微信登录；真实登录态只存随机会话且401清理', async () => {
  const missingWx = fakeWx(() => assert.fail('must not request'));
  const missing = createApi(missingWx, { apiBaseUrl: '' });
  await assert.rejects(missing.login(), { code: 'API_NOT_CONFIGURED' }); assert.equal(missingWx.loginCalls, 0);
  const wx = fakeWx(options => {
    if (options.url.endsWith('/auth/wechat')) return options.success({ statusCode: 200, data: { token, userId: 'test-user', expiresAt: future(), session_key: 'ignored-upstream-field' } });
    assert.equal(options.header.authorization, `Bearer ${token}`);
    options.success({ statusCode: 401, data: { code: 'SESSION_EXPIRED', message: '登录已过期' } });
  });
  const api = createApi(wx, { apiBaseUrl: 'https://example.com/rain-tree-api' });
  assert.equal((await api.login()).userId, 'test-user');
  assert.deepEqual(Object.keys(wx.storage).sort(), ['expiresAt', 'token']);
  assert.equal(api.hasSession(), true); assert.ok(!wx.calls[0].header.authorization);
  await assert.rejects(api.me(), { code: 'SESSION_EXPIRED' });
  assert.equal(api.hasSession(), false); assert.equal(wx.storage, undefined);
});
test('过期本地会话拒绝，网络失败不假退出或假成功，登出成功才清除', async () => {
  const expiredWx = fakeWx(() => assert.fail('must not request'), { token, expiresAt: '2020-01-01T00:00:00Z' });
  const expired = createApi(expiredWx, { apiBaseUrl: 'https://example.com' });
  await assert.rejects(expired.me(), { code: 'UNAUTHORIZED' }); assert.equal(expiredWx.storage, undefined);
  let success = false;
  const wx = fakeWx(options => success ? options.success({ statusCode: 200, data: { loggedOut: true } }) : options.fail({ errMsg: 'raw internal secret' }), { token, expiresAt: future() });
  const api = createApi(wx, { apiBaseUrl: 'https://example.com' });
  await assert.rejects(api.logout(), error => error.code === 'NETWORK_ERROR' && !error.message.includes('secret'));
  assert.equal(api.hasSession(), true); success = true; await api.logout(); assert.equal(api.hasSession(), false);
});
test('无效响应不能形成登录会话、非法协议不会发送请求', async () => {
  for (const payload of [{ token: 'bad', userId: 'u', expiresAt: future() }, { token, userId: 'u', expiresAt: 'invalid' }]) {
    const wx = fakeWx(options => options.success({ statusCode: 200, data: payload }));
    const api = createApi(wx, { apiBaseUrl: 'https://example.com' });
    await assert.rejects(api.login()); assert.equal(api.hasSession(), false);
  }
  const wx = fakeWx(() => assert.fail('must not request'), { token, expiresAt: future() });
  await assert.rejects(createApi(wx, { apiBaseUrl: 'http://example.com' }).me(), { code: 'API_NOT_CONFIGURED' });
});
function loadPage(route, api, wxApi = {}) {
  const filename = path.resolve(__dirname, `../miniprogram/${route}.js`); let definition;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    Page(value) { definition = value; }, wx: wxApi,
    require(specifier) { return specifier.endsWith('/platform/api') ? { getApi: () => api } : createRequire(filename)(specifier); }
  });
  return { ...definition, data: structuredClone(definition.data), setData(value) { Object.assign(this.data, value); } };
}

test('团期交付从表格带入，换表重算但不覆盖手填，确认后复用并打开真实名单',async()=>{
 const team='11111111-1111-4111-8111-111111111111',task='22222222-2222-4222-8222-222222222222',report='33333333-3333-4333-8333-333333333333';let writes=0,opened;
 const api={trips:async()=>({trips:[],nextOffset:null}),checkReport:async()=>({settings:[{key:'a',selected:true,fileName:'虚构名单',name:'表1',suggestions:{tripName:'台北团',departureDate:'2027/1/2'}}]}),createTrip:async(t,name,date)=>{writes++;assert.equal(name,'台北团');assert.equal(date,'2027-01-02');return {id:'existing',existing:true};},tripRoster:async(t,id)=>{opened=id;return {trip:{id},customers:[],total:0};}};
 const p=loadPage('pages/trips/index',api,{pageScrollTo(){}});p.onLoad({teamId:team,taskId:task,reportId:report});await p.onShow();assert.equal(p.data.name,'台北团');assert.equal(writes,0);await p.save();assert.equal(writes,1);assert.equal(opened,'existing');
 p.changeName({detail:{value:'人工确认的团名'}});p.selectDeliverySheets({detail:{value:[]}});assert.equal(p.data.name,'人工确认的团名');
 api.checkReport=async()=>({settings:[{key:'file:1',selected:true,fileName:'旧任务',name:'名单'}]});api.upload=async()=>({files:[{id:'file',sheets:[{id:'1',suggestions:{tripName:'旧任务团名',departureDate:'2027-02-01'}}]}]});const legacy=loadPage('pages/trips/index',api);legacy.onLoad({teamId:team,taskId:task,reportId:report});await legacy.onShow();assert.equal(legacy.data.name,'旧任务团名');assert.equal(legacy.data.departureDate,'2027-02-01');assert.equal(writes,1,'读取旧任务元信息不创建团期');
});

test('报告姓名候选按需读取，不调用保存；直达合并先加载双方资料，尚未确认不写入',async()=>{
 const team='11111111-1111-4111-8111-111111111111',master='22222222-2222-4222-8222-222222222222',source='33333333-3333-4333-8333-333333333333';let requested=0,url,merges=0;
 const api={hasSession:()=>true,teams:async()=>({teams:[{id:team,name:'虚构团队'}]}),checkReport:async(t,id,o)=>o.groupId?{group:{id:o.groupId,name:'张伟',sources:[]}}:{reportId:'report',groups:[],settings:[],mappingIssues:[],summary:{},kind:'new',nextOffset:null},identitySuggestions:async()=>{requested++;return {candidates:[{id:master,name:'張偉',reason:'简繁对应',score:95}],savedCustomerId:source,nextOffset:null};}};
 let scroll;const page=loadPage('tools/roster/pages/upload/index',api,{navigateTo:o=>{url=o.url;},pageScrollTo:o=>{scroll=o.scrollTop;}});page.setData({teamId:team,task:{id:'task'},report:{reportId:'report'},detailGroup:{id:'g1',name:'张伟'}});assert.equal(requested,0);await page.identityHints();assert.equal(requested,1);assert.equal(page.data.detailGroup.suggestions.candidates.length,1);page.onPageScroll({scrollTop:1050});page.mergeSuggested({currentTarget:{dataset:{id:master}}});assert.ok(url.includes('masterId='+master));assert.ok(url.includes('sourceId='+source));await page.onShow();assert.equal(page.data.detailGroup.id,'g1');assert.equal(scroll,1050);assert.equal(requested,1);
 const merge=loadPage('pages/merge/index',{customer:async(t,id)=>({id,name:id===master?'張偉':'张伟',documents:[],version:1}),customerMerges:async()=>({merges:[],nextOffset:null}),mergeCustomers:async()=>{merges++;}},{showModal:o=>o.success({confirm:false})});merge.onLoad({teamId:team,masterId:master,sourceId:source});await merge.onShow();assert.equal(merge.data.master.id,master);assert.equal(merge.data.source.id,source);assert.equal(merges,0);await merge.merge();assert.equal(merges,0);
 let complete;api.identitySuggestions=()=>new Promise(resolve=>{complete=resolve;});const pending=page.identityHints();page.onUnload();complete({candidates:[{id:master}],nextOffset:null});await pending;assert.equal(page.data.detailGroup.suggestions,undefined,'离页后的候选响应不写回界面');
});
test('客户合并取消确认不提交；旧版本错误不自动换版本覆盖',async()=>{
 let submitted=0;const base={mergeCustomers:async()=>{submitted++;throw Object.assign(Error('changed'),{code:'VERSION_CONFLICT'});}};
 const page=loadPage('pages/merge/index',base,{showModal:o=>o.success({confirm:false})});page.setData({teamId:'team',master:{id:'a',name:'甲',version:1},source:{id:'b',name:'乙',version:2}});await page.merge();assert.equal(submitted,0);
 const conflict=loadPage('pages/merge/index',base,{showModal:o=>o.success({confirm:true})});conflict.setData({teamId:'team',master:{id:'a',name:'甲',version:1},source:{id:'b',name:'乙',version:2}});await conflict.merge();assert.equal(submitted,1);assert.equal(conflict.data.master.version,1);assert.match(conflict.data.message,/重新选择/);
});
test('客户编辑固定草稿版本，写入成功但刷新失败不重复写入，收起清理资料',async()=>{
 let sent;const page=loadPage('pages/customers/index',{updateCustomer:async(t,id,b)=>{sent=b;},customer:async()=>{throw Error('network');}});
 page.setData({teamId:'00000000-0000-4000-8000-000000000000',detail:{id:'customer',name:'合成客人',version:1}});page.startEdit();page.editField({currentTarget:{dataset:{key:'phone'}},detail:{value:'000-EDIT'}});page.setData({detail:{id:'customer',name:'合成客人',version:2}});await page.saveProfile();assert.equal(sent.expectedVersion,1);assert.equal(page.data.detail,null);assert.match(page.data.message,/已保存/);assert.equal(page.data.editingProfile,false);
 page.setData({profileDraft:{phone:'sensitive'},newDocNumber:'sensitive'});page.hideDetail();assert.equal(page.data.newDocNumber,'');assert.deepEqual(Object.keys(page.data.profileDraft),[]);
});
test('批次二导出：选择字段、防重按、真实文件写入及打开失败不报成功',async()=>{
 const teamId='00000000-0000-4000-8000-000000000000';let exports=0,writes=0,opens=0,unlinks=0,release;
 const page=loadPage('pages/export/index',{exportData:()=>{exports++;return new Promise(r=>{release=r;});}},{env:{USER_DATA_PATH:'/private'},getFileSystemManager:()=>({writeFile:o=>{writes++;assert.equal(o.encoding,'base64');o.success();},unlink:o=>{unlinks++;assert.equal(o.filePath,'/private/rain-tree-export.xlsx');}}),openDocument:o=>{opens++;o.success();}});
 page.onLoad({teamId});page.changeFields({detail:{value:['name']}});const job=page.generate();await page.generate();assert.equal(exports,1);release({base64:'VGVzdA==',rowCount:3});await job;assert.equal(writes,1);assert.equal(opens,1);assert.match(page.data.message,/3 行/);
 page.changeFields({detail:{value:[]}});await page.generate();assert.match(page.data.error,/至少/);assert.equal(exports,1);page.onUnload();assert.equal(unlinks,1);
 const failure=loadPage('pages/export/index',{exportData:async()=>({base64:'VGVzdA==',rowCount:1})},{env:{USER_DATA_PATH:'/private'},getFileSystemManager:()=>({writeFile:o=>o.success()}),openDocument:o=>o.fail()});failure.onLoad({teamId});await failure.generate();assert.match(failure.data.error,/未能打开/);assert.equal(failure.data.message,'');
});
test('批次二团期：取消完整更新不请求，版本冲突清空旧名单；报告交付不触发查重',async()=>{
 const teamId='00000000-0000-4000-8000-000000000000',tripId='00000000-0000-4000-8000-000000000001';let writes=0;
 const page=loadPage('pages/trips/index',{linkTrip:async()=>{writes++;throw Object.assign(Error('版本变化'),{code:'VERSION_CONFLICT'});}},{showModal:o=>o.success({confirm:false})});page.onLoad({teamId,taskId:teamId,reportId:teamId});page.setData({roster:{trip:{id:tripId,rosterVersion:1},customers:[]}});await page.linkRoster({currentTarget:{dataset:{strategy:'replace'}}});assert.equal(writes,0);
 const conflict=loadPage('pages/trips/index',{linkTrip:async()=>{throw Object.assign(Error('版本变化'),{code:'VERSION_CONFLICT'});}},{showModal:o=>o.success({confirm:true})});conflict.onLoad({teamId,taskId:teamId,reportId:teamId});conflict.setData({roster:{trip:{id:tripId,rosterVersion:1},customers:[]}});await conflict.linkRoster({currentTarget:{dataset:{strategy:'replace'}}});assert.equal(conflict.data.roster,null);
 const routes=[];const upload=loadPage('tools/roster/pages/upload/index',{}, {navigateTo:o=>routes.push(o.url)});upload.setData({teamId,task:{id:teamId},report:{reportId:teamId}});upload.exportReport();upload.deliverTrip();assert.equal(routes.length,2);assert.match(routes[0],/pages\/export/);assert.match(routes[1],/pages\/trips/);upload.setData({settingsDirty:true});upload.deliverTrip();assert.equal(routes.length,2);
});
test('离开导出页后迟到的响应不会打开Excel或写入残留文件',async()=>{
 let release;const page=loadPage('pages/export/index',{exportData:()=>new Promise(r=>release=r)},{getFileSystemManager:()=>assert.fail('must not write after unload'),openDocument:()=>assert.fail('must not open after unload')});
 page.onLoad({teamId:'00000000-0000-4000-8000-000000000000'});const job=page.generate();page.onUnload();release({base64:'VGVzdA==',rowCount:1});await job;assert.equal(page.data.message,'');
});
test('团队创建防重按、响应丢失后保留幂等键；未验证不显示登录成功', async () => {
  let attempts = 0; const keys = []; let release;
  const api = { hasSession: () => true, createTeam(name, key) { attempts++; keys.push(key); if (attempts === 1) return new Promise(resolve => { release = resolve; }); return Promise.resolve({ id: 'test' }); }, teams: async () => ({ teams: [] }) };
  const page = loadPage('pages/connection/index', api);
  page.setData({ teamName: '测试团队' }); const first = page.createTeam(); await page.createTeam();
  assert.equal(attempts, 1); release({ id: 'test' }); await first;
  assert.equal(page.data.busy, false); assert.equal(page.data.signedIn, true);
  const failure = loadPage('pages/connection/index', { hasSession: () => false, login: async () => { throw new Error('配置尚未接通'); } });
  await failure.login(); assert.equal(failure.data.signedIn, false); assert.match(failure.data.message, /尚未接通/);
  const retryKeys = []; const retry = loadPage('pages/connection/index', { hasSession: () => true, createTeam: async (name, key) => { retryKeys.push(key); throw new Error('network'); } });
  retry.setData({ teamName: '测试团队' }); await retry.createTeam(); await retry.createTeam(); assert.equal(retryKeys[0], retryKeys[1]);
});
test('客户写入成功但刷新失败时明确告知已保存、清理证件输入；离开页面收起详情', async () => {
  const page = loadPage('pages/customers/index', { hasSession: () => true, createCustomer: async () => ({ id: 'saved', name: '测试客户' }), customers: async () => { throw new Error('network'); } });
  page.onLoad({ teamId: '00000000-0000-4000-8000-000000000000' });
  page.setData({ name: '测试客户', number: 'TEST123', phone: 'TEST', notes: 'TEST', detail: { number: 'TEST' } });
  await page.save(); assert.equal(page.data.number, ''); assert.equal(page.data.phone, '');
  assert.match(page.data.formMessage, /已保存.*不要重复提交/); assert.equal(page.data.detail, null);
  page.setData({ detail: { number: 'TEST' } }); page.onHide(); assert.equal(page.data.detail, null);
});

test('邀请页面从scene恢复凭据，登录只核验邀请，不自动加入；失效邀请清理旧信息', async () => {
  let joins = 0; let inspections = 0;
  const api = { hasSession: () => true, login: async () => {}, inspectInvite: async () => { inspections++; return { teamId: 'test-team', teamName: '测试团队', alreadyJoined: false }; }, joinTeam: async () => { joins++; return { teamId: 'test-team', teamName: '测试团队' }; } };
  const page = loadPage('pages/join/index', api);
  page.onLoad({ scene: 'a'.repeat(32) }); await page.login();
  assert.equal(inspections, 1); assert.equal(joins, 0); assert.equal(page.data.signedIn, true);
  await page.join(); assert.equal(joins, 0); assert.match(page.data.message, /填写/);
  page.changeName({ detail: { value: '测试成员' } }); await page.join(); assert.equal(joins, 1); assert.equal(page.data.joined, true);
  const invalid = loadPage('pages/join/index', { hasSession: () => true, inspectInvite: async () => { throw Object.assign(new Error('邀请过期'), { code: 'INVITE_UNAVAILABLE' }); } });
  invalid.onLoad({ invite: 'a'.repeat(32) }); await invalid.onShow(); assert.equal(invalid.data.info, null); assert.match(invalid.data.message, /过期/);
});

test('邀请口令入口只接受完整凭据，不自动加入，复制口令必须仍有管理员状态', () => {
  const navigations = []; const copies = [];
  const connection = loadPage('pages/connection/index', {}, { navigateTo: value => navigations.push(value) });
  connection.changeInviteCode({ detail: { value: 'bad' } }); connection.openInvite(); assert.equal(navigations.length, 0);
  connection.changeInviteCode({ detail: { value: 'a'.repeat(32) } }); connection.openInvite();
  assert.equal(navigations[0].url, '/pages/join/index?invite=' + 'a'.repeat(32)); assert.equal(connection.data.inviteCode, '');
  const team = loadPage('pages/team/index', {}, { setClipboardData: options => { copies.push(options.data); options.success(); } });
  team.setData({ isAdmin: false, currentInvite: { inviteToken: 'a'.repeat(32) } }); team.copyInvite(); assert.equal(copies.length, 0);
  team.setData({ isAdmin: true }); team.copyInvite(); assert.equal(copies[0], 'a'.repeat(32)); assert.match(team.data.inviteMessage, /已复制/);
});

test('团队页使用服务端角色决定控件，取消移除不请求，权限失效清理邀请和成员', async () => {
  let removals = 0; const scrolls = [];
  const team = { name: '测试团队', version: 3, role: 'creator', members: [{ userId: 'self', role: 'creator', isSelf: true, displayName: '创建者' }, { userId: 'other', role: 'member', isSelf: false, displayName: '成员' }] };
  const api = { team: async () => team, invitations: async () => ({ invitations: [] }), removeMember: async () => { removals++; } };
  const wxApi = { showModal: options => options.success({ confirm: false }), pageScrollTo: options => scrolls.push(options) };
  const page = loadPage('pages/team/index', api, wxApi);
  page.onLoad({ teamId: '00000000-0000-4000-8000-000000000000' }); await page.refresh();
  assert.equal(page.data.members[1].canAppoint, true);
  await page.memberAction({ currentTarget: { dataset: { id: 'other', action: 'remove' } } }); assert.equal(removals, 0);
  team.role = 'member'; await page.refresh(); assert.equal(page.data.isAdmin, false); assert.equal(page.data.members[1].canAppoint, false);
  page.setData({ currentInvite: { path: '/private-invitation' } }); assert.equal(page.onShareAppMessage().path, '/pages/home/index');
  api.team = async () => { throw Object.assign(new Error('成员资格已失效'), { code: 'TEAM_ACCESS_DENIED' }); };
  await page.refresh(); assert.equal(page.data.currentInvite, null); assert.equal(page.data.members.length, 0); assert.match(page.data.message, /失效/);
});

test('新邀请生成成功但刷新失败时保留本次邀请；成员操作反馈滚动到结果', async () => {
  const scrolls = []; let snapshots = 0;
  const api = { createInvite: async () => ({ id: 'test', inviteToken: 'a'.repeat(32), path: '/pages/join/index?invite=' + 'a'.repeat(32), expiresAt: future(), maxUses: 1 }), team: async () => { snapshots++; throw new Error('refresh failed'); } };
  const page = loadPage('pages/team/index', api, { pageScrollTo: value => scrolls.push(value) });
  page.onLoad({ teamId: '00000000-0000-4000-8000-000000000000' }); page.setData({ loaded: true, isAdmin: true });
  await page.createInvite(); assert.equal(snapshots, 1); assert.equal(page.data.currentInvite.id, 'test'); assert.match(page.data.inviteMessage, /已生成.*刷新失败/);
  await page.perform(async () => { throw new Error('版本冲突，请刷新'); }, 'memberMessage');
  assert.equal(page.data.memberError, true); assert.equal(scrolls.at(-1).selector, '#member-feedback');
});

test('小程序码请求返回前关闭页面，不写入残留邀请图片', async () => {
  let release; let writes = 0;
  const api = { inviteCode: () => new Promise(resolve => { release = resolve; }) };
  const page = loadPage('pages/team/index', api, { getFileSystemManager: () => ({ writeFile() { writes++; }, unlink() {} }) });
  page.onLoad({ teamId: '00000000-0000-4000-8000-000000000000' }); page.setData({ currentInvite: { id: 'test', inviteToken: 'a'.repeat(32) } });
  const pending = page.generateCode(); page.onUnload(); release({ extension: 'png', base64: 'iVBORw0KGgo=' }); await pending;
  assert.equal(writes, 0); assert.equal(page.data.currentInvite, null);
});

test('团期写入后刷新失败明确已保存；版本冲突保留编辑内容，不伪报成功', async () => {
  const api = { createTrip: async () => ({ id: 'test', existing: false }), trips: async () => { throw new Error('network'); }, updateTrip: async () => { throw Object.assign(new Error('团期资料已更新'), { code: 'VERSION_CONFLICT' }); } };
  const page = loadPage('pages/trips/index', api);
  page.onLoad({ teamId: '00000000-0000-4000-8000-000000000000' }); page.setData({ name: '测试团期', departureDate: '2027-01-01' });
  await page.save(); assert.equal(page.data.name, ''); assert.match(page.data.formMessage, /已保存.*不要重复提交/);
  page.setData({ name: '修改中的团期', departureDate: '2027-01-02', editingId: 'test', editingVersion: 1 }); await page.save();
  assert.equal(page.data.name, '修改中的团期'); assert.equal(page.data.formError, true); assert.match(page.data.formMessage, /已更新/);
});

test('团期冲突显式载入最新内容后才能保存，不把旧草稿配新版本覆盖', async () => {
  const updates = []; let confirmReload = false;
  const api = { updateTrip: async (team, id, name, date, version) => {
    updates.push({ name, version });
    if (version === 1) throw Object.assign(new Error('版本冲突'), { code: 'VERSION_CONFLICT' });
    return { id };
  }, trip: async () => ({ id: 'test', name: '其他成员的最新修改', departureDate: '2027-02-02', version: 2 }), trips: async () => ({ trips: [], nextOffset: null }) };
  const page = loadPage('pages/trips/index', api, { showModal: options => options.success({ confirm: confirmReload }) });
  page.onLoad({ teamId: '00000000-0000-4000-8000-000000000000' });
  page.setData({ editingId: 'test', editingVersion: 1, name: '本地旧草稿', departureDate: '2027-02-01' });
  await page.save(); assert.equal(page.data.hasConflict, true);
  await page.save(); assert.equal(updates.length, 1);
  await page.reloadEditing(); assert.equal(page.data.name, '本地旧草稿'); assert.equal(page.data.editingVersion, 1);
  confirmReload = true; await page.reloadEditing();
  assert.equal(page.data.name, '其他成员的最新修改'); assert.equal(page.data.editingVersion, 2); assert.equal(page.data.hasConflict, false); assert.equal(updates.length, 1);
  page.changeName({ detail: { value: '核对最新内容后的修改' } }); await page.save();
  assert.equal(updates[1].version, 2); assert.equal(updates[1].name, '核对最新内容后的修改');
});

test('上传页真实分片调用顺序、防重按与中断后停止解析；不伪报上传完成', async () => {
  const route='tools/roster/pages/upload/index';let release;const calls=[];
  const task={id:'synthetic-task',status:'draft',version:1,fields:[],regions:[],files:[{id:'synthetic-file',name:'test.csv',size:5,chunkCount:1,uploaded:[],parsed:false,sheets:[]}]};
  const api={createUpload:async()=>structuredClone(task),uploadChunk:async(...args)=>{calls.push(args);await new Promise(resolve=>{release=resolve;});},parseUpload:async()=>{assert.fail('离开页面后不可继续解析');},uploads:async()=>({tasks:[]})};
  const wx={getFileSystemManager:()=>({readFile:options=>options.success({data:Buffer.from('hello').toString('base64')})})};
  const page=loadPage(route,api,wx);page.onLoad({});page.setData({teamId:'synthetic-team',files:[{name:'test.csv',size:5,path:'test-only'}]});
  const running=page.startUpload();await new Promise(resolve=>setImmediate(resolve));await page.startUpload();assert.equal(calls.length,1);assert.equal(calls[0][3],0);assert.equal(calls[0][4],'aGVsbG8=');
  page.onUnload();release();await running;assert.notEqual(page.data.message,'文件已保存并解析');
});

test('字段页保留取消选择及默认签发地区，冲突不覆盖草稿，取消确认不提交', async()=>{
  let saves=0;const api={saveUpload:async()=>{saves++;throw Object.assign(new Error('任务已更新，请重新载入'),{code:'VERSION_CONFLICT'});}};
  const page=loadPage('tools/roster/pages/upload/index',api,{showModal:o=>o.success({confirm:false}),pageScrollTo:()=>{}});
  page.showTask({id:'synthetic-task',status:'draft',version:1,fields:[{key:'documentNumber',label:'证件号码'}],regions:[{code:'CN',label:'中国'},{code:'TW',label:'台湾'}],config:{sheets:[{fileId:'f',sheetId:'0',selected:false,mapping:{documentNumber:0},fixedType:'',tripName:'未保存团期'}]},files:[{id:'f',name:'synthetic.csv',sheets:[{id:'0',name:'合成表',headers:[{column:0,label:'证件号码'}],mapping:{documentNumber:0},recognized:true,rowCount:1}]}]});
  assert.equal(page.data.sheets[0].selected,false);assert.equal(page.data.sheets[0].fixedType,'national_id:TW');page.defaultTypeChange({currentTarget:{dataset:{field:'region'}},detail:{value:'2'}});page.defaultTypeChange({currentTarget:{dataset:{field:'kind'}},detail:{value:'1'}});assert.equal(page.data.sheets[0].fixedType,'national_id:TW');
  await page.confirmMapping();assert.equal(saves,0);await page.saveDraft();assert.equal(saves,1);assert.equal(page.data.sheets[0].tripName,'未保存团期');assert.match(page.data.error,/重新载入/);assert.equal(page.data.busy,false);
  const copy={id:'other-file',name:'other.csv',sheets:[{id:'0',name:'另一工作表',headers:[{column:0,label:'证件号码'}],mapping:{documentNumber:0},recognized:true,rowCount:1}]};
  page.showTask({...page.data.task,files:[...page.data.task.files,copy]});assert.equal(new Set(page.data.sheets.map(s=>s.key)).size,2);
  const savedTask={...page.data.task,status:'confirmed',config:{sheets:[{fileId:'f',sheetId:'0',selected:true,mapping:{documentNumber:0},fixedType:'national_id:CN'}]}};
  page.showTask(savedTask);assert.equal(page.data.sheets[0].fixedType,'national_id:CN');savedTask.config.sheets[0].fixedType='';page.showTask(savedTask);assert.equal(page.data.sheets[0].fixedType,'');
  await page.run(async()=>{throw Object.assign(new Error('成员已移除'),{code:'TEAM_ACCESS_DENIED'});});assert.equal(page.data.task,null);assert.equal(page.data.activeSheet,null);assert.equal(page.data.sheets.length,0);
});

test('分次添加两份文件不会自动查重，点击开始后统一上传；同名文件按指纹匹配',async()=>{
  const bytes={a:Buffer.from('hello'),b:Buffer.from('world')};const hash=b=>require('node:crypto').createHash('sha1').update(b).digest('hex');let chosen,finish;const done=new Promise(r=>{finish=r;});const uploaded=[];let created=0;
  let task={id:'test-task',status:'draft',version:1,fields:[],regions:[],files:[]};
  const report={reportId:'test-report',kind:'duplicates',groups:[],nextOffset:null,summary:{totalRows:2,checkedRows:2,duplicateGroups:0},settings:[],mappingIssues:[]};
  const api={hasSession:()=>assert.fail('文件选择器返回时不应争抢busy状态刷新会话'),createUpload:async(team,files)=>{created++;assert.equal(files.length,2);assert.equal(files[0].name,files[1].name);task.files=files.map((f,i)=>({id:String(i),name:f.name,size:f.size,sourceIndex:i,sourceDigest:f.digest,chunkCount:1,uploaded:[],parsed:false,sheets:[]}));return structuredClone(task);},uploadChunk:async(team,taskId,fileId,index,base64)=>{uploaded.push([fileId,base64]);},parseUpload:async(team,id,fileId)=>{task.files.find(f=>f.id===fileId).parsed=true;task.version++;return structuredClone(task);},analyzeUpload:async(team,id,sheets)=>{assert.equal(sheets,undefined);finish();return report;}};
  const wx={chooseMessageFile:o=>{chosen=o;},getFileSystemManager:()=>({getFileInfo:o=>o.success({digest:hash(bytes[o.filePath]),size:5}),readFile:o=>o.success({data:bytes[o.filePath].toString('base64')})})};
  const page=loadPage('tools/roster/pages/upload/index',api,wx);page.onLoad({});page.setData({teamId:'test-team'});page.chooseAndCheck();await page.onShow();assert.equal(page.data.busy,false);chosen.success({tempFiles:[{name:'同名.csv',size:5,path:'a'}]});chosen.complete();assert.equal(created,0);assert.equal(page.data.files.length,1);
  page.chooseAndCheck();await page.onShow();chosen.success({tempFiles:[{name:'同名.csv',size:5,path:'b'}]});chosen.complete();assert.equal(created,0);assert.equal(page.data.files.length,2);
  const running=page.startUpload();await done;await running;
  assert.equal(created,1);assert.equal(uploaded.length,2);assert.notEqual(uploaded[0][1],uploaded[1][1]);assert.equal(page.data.report.reportId,'test-report');assert.equal(page.data.showSettings,false);assert.equal(page.data.busy,false);
});

test('自动登录并记住团队；一键保存客户后刷新真实保存数量',async()=>{
  let signed=false,logins=0,saves=0;const result={reportId:'report',kind:'duplicates',groups:[],nextOffset:null,summary:{totalRows:2},settings:[],mappingIssues:[],saveState:{customers:1}};
  const api={hasSession:()=>signed,login:async()=>{signed=true;logins++;},teams:async()=>({teams:[{id:'other',name:'其他团队'},{id:'remembered',name:'已选团队'}]}),archiveCheck:async()=>{saves++;return {created:1,matched:0,already:0,pendingRows:0,conflicts:0,issues:[]};},checkReport:async()=>result};
  const page=loadPage('tools/roster/pages/upload/index',api,{getStorageSync:()=> 'remembered'});await page.onShow();assert.equal(logins,1);assert.equal(page.data.teamId,'remembered');await page.onShow();assert.equal(logins,1);
  page.setData({task:{id:'task',fields:[]},report:result});await page.saveCustomers();assert.equal(saves,1);assert.match(page.data.message,/已新增 1 位/);assert.equal(page.data.report.saveState.customers,1);
  api.teams=async()=>({teams:[]});await page.onShow();assert.equal(page.data.report,null);assert.equal(page.data.resultGroups.length,0);assert.equal(page.data.task,null);
});

test('调整字段及工作表后保留草稿，筛选/刷新/返回前台不可绕过重新查重保存',async()=>{
 let saves=0;
 const setting={key:'f:0',fileId:'f',sheetId:'0',selected:true,mapping:{name:0,documentNumber:1},fixedType:'national_id:TW',headers:[{column:0,label:'姓名'},{column:1,label:'号码'},{column:2,label:'新号码'}]};
 const result={reportId:'r1',kind:'duplicates',groups:[],nextOffset:null,summary:{archivableRows:1},settings:[setting],mappingIssues:[]};
 const api={hasSession:()=>true,teams:async()=>({teams:[{id:'team',name:'团队'}]}),checkReport:async()=>structuredClone(result),archiveCheck:async()=>{saves++;return {created:1,matched:0,already:0,pendingRows:0,issues:[]};},analyzeUpload:async(team,task,sheets)=>{assert.equal(sheets[0].selected,false);assert.equal(sheets[0].mapping.documentNumber,2);return {...structuredClone(result),reportId:'r2',settings:sheets};}};
 const page=loadPage('tools/roster/pages/upload/index',api);page.setData({teamId:'team',task:{id:'task',fields:[],regions:[]}});page.applyReport(structuredClone(result));
 page.mappingChange({currentTarget:{dataset:{field:'documentNumber'}},detail:{value:'3'}});page.toggleSheet({currentTarget:{dataset:{index:0}}});
 await page.filterResults({currentTarget:{dataset:{kind:'history'}}});await page.refreshResults();await page.onShow();
 assert.equal(page.data.sheets[0].selected,false);assert.equal(page.data.sheets[0].mapping.documentNumber,2);assert.equal(page.data.settingsDirty,true);
 await page.saveCustomers();assert.equal(saves,0);assert.match(page.data.message,/重新查重/);
 await page.rerunCheck();assert.equal(page.data.settingsDirty,false);await page.saveCustomers();assert.equal(saves,1);
});

test('历史任务尚无报告时自动查重；原件未传完时提示恢复，不把404当成功',async()=>{
 let checks=0;
 const task={id:'task',status:'draft',version:1,fields:[],regions:[],files:[{id:'file',name:'名单.xlsx',parsed:true,sheets:[]}]};
 const api={upload:async()=>structuredClone(task),checkReport:async()=>{throw Object.assign(new Error('查重报告不存在'),{code:'REPORT_NOT_FOUND'});},analyzeUpload:async()=>{checks++;return {reportId:'new-report',kind:'duplicates',groups:[],nextOffset:null,settings:[],mappingIssues:[],summary:{totalRows:1}};}};
 const page=loadPage('tools/roster/pages/upload/index',api);page.setData({teamId:'team'});
 await page.openTask({currentTarget:{dataset:{id:'task'}}});assert.equal(checks,1);assert.equal(page.data.report.reportId,'new-report');assert.equal(page.data.error,'');
 task.files[0].parsed=false;await page.openTask({currentTarget:{dataset:{id:'task'}}});assert.equal(checks,1);assert.equal(page.data.report,null);assert.match(page.data.message,/尚未传完.*重新选择/);
 api.checkReport=async()=>{throw Object.assign(new Error('任务无权访问'),{code:'TEAM_ACCESS_DENIED'});};await page.openTask({currentTarget:{dataset:{id:'task'}}});assert.equal(checks,1);assert.equal(page.data.task,null);assert.match(page.data.error,/无权访问/);
});

test('仍然入库逐客人提交人工选择，未应用字段调整时禁止保存',async()=>{
 let calls=0;const api={checkReport:async()=>({summary:{pendingRows:1},saveState:{}}),archiveCheck:async(team,task,report,options)=>{calls++;assert.equal(options.manual,true);assert.equal(options.groupId,'g1');return {status:'saved',message:'已手动入库'};}};
 const page=loadPage('tools/roster/pages/upload/index',api);page.setData({teamId:'team',task:{id:'task'},report:{reportId:'report'},settingsDirty:true,resultGroups:[{id:'g1'},{id:'g2'}],archiveResult:{issues:[{groupId:'g1'},{groupId:'g2'}]}});
 await page.manualSave({currentTarget:{dataset:{id:'g1'}}});assert.equal(calls,0);page.setData({settingsDirty:false});await page.manualSave({currentTarget:{dataset:{id:'g1'}}});assert.equal(calls,1);assert.equal(page.data.message,'已手动入库');assert.equal(page.data.resultGroups[0].saved,true);assert.equal(page.data.archiveResult.issues[0].saved,true);
 api.archiveCheck=async()=>({status:'already'});await page.manualSave({currentTarget:{dataset:{id:'g1'}}});assert.match(page.data.message,/已经保存过/);
 api.archiveCheck=async()=>{throw new Error('网络失败');};await page.manualSave({currentTarget:{dataset:{id:'g2'}}});assert.equal(page.data.resultGroups[1].saved,undefined);assert.equal(page.data.archiveResult.issues[1].saved,undefined);
});

test('报告跨页直达客户后返回，保留筛选、已加载结果及审核滚动位置',async()=>{
 const team='11111111-1111-4111-8111-111111111111',customer='22222222-2222-4222-8222-222222222222';let url,position;
 const report=offset=>({reportId:'r1',kind:'history',groups:Array.from({length:offset?5:20},(_,i)=>({id:'g'+(i+offset),historical:[{kind:'customer',customerId:customer}]})),nextOffset:offset?null:20,settings:[],mappingIssues:[],summary:{}});
 const api={hasSession:()=>true,teams:async()=>({teams:[{id:team,name:'合成团队'}]}),checkReport:async(t,id,opts)=>report(opts.offset||0)};
 const page=loadPage('tools/roster/pages/upload/index',api,{navigateTo:o=>{url=o.url;},pageScrollTo:o=>{position=o.scrollTop;},nextTick:fn=>fn()});
 page.onLoad({teamId:team});page.setData({task:{id:'task',fields:[]}});page.applyReport(report(0));page.applyReport(report(20),true);page.onPageScroll({scrollTop:1820});
 page.openCustomer({currentTarget:{dataset:{id:customer}}});assert.ok(url.includes('customerId='+customer));
 await page.onShow();assert.equal(page.data.resultKind,'history');assert.equal(page.data.resultGroups.length,25);assert.equal(position,1820);
});

test('客户详情直达不依赖列表当前页，搜索改类型未提交时不混合旧结果',async()=>{
 const team='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222';let requests=[];
 const page=loadPage('pages/customers/index',{customer:async()=>({id,name:'合成直达',documents:[]}),searchCustomers:async(t,kind,query,cursor)=>{requests.push({kind,query,cursor});return {customers:[{id,name:'合成直达'}],nextOffset:'cursor'};}});
 page.onLoad({teamId:team,customerId:id});await page.onShow();assert.equal(page.data.detail.id,id);assert.equal(page.data.customers.length,0);
 page.searchInput({detail:{value:'合成'}});await page.search();page.searchType({detail:{value:'1'}});await page.more();assert.equal(requests[1].kind,'name');assert.equal(requests[1].query,'合成');
});

test('历史任务字段变更后使用最新映射重算，不展示旧报告为完成',async()=>{
 let checks=0;const task={id:'task',files:[],fields:[],regions:[]};
 const api={upload:async()=>task,checkReport:async()=>({stale:true}),analyzeUpload:async()=>{checks++;return {reportId:'fresh',kind:'pending',groups:[],nextOffset:null,settings:[],mappingIssues:[],summary:{}};}};
 const page=loadPage('tools/roster/pages/upload/index',api);page.setData({teamId:'team'});await page.openTask({currentTarget:{dataset:{id:'task',kind:'pending'}}});assert.equal(checks,1);assert.equal(page.data.report.reportId,'fresh');
});
