const http = require('node:http');
const { randomUUID } = require('node:crypto');
const release=require('./release');
const { AppError, fail } = require('./platform/errors');

async function readBody(request,maxBytes=32768) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) fail(415, 'JSON_REQUIRED', '请使用JSON提交');
  let size = 0; const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) fail(413, 'BODY_TOO_LARGE', '提交内容超过限制');
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { fail(400, 'INVALID_JSON', '提交内容格式不正确'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'INVALID_JSON', '提交内容须为对象');
  return body;
}
function createServer({ foundation, apiPrefix = '' } = {}) {
  const server = http.createServer(async (request, response) => {
    const requestId = randomUUID();
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Request-Id', requestId);
    const reply = (status, data) => { response.writeHead(status); response.end(JSON.stringify(data)); };
    try {
      const url = new URL(request.url, 'http://localhost');
      const route = apiPrefix && url.pathname.startsWith(`${apiPrefix}/`) ? url.pathname.slice(apiPrefix.length) : url.pathname;
      if (request.method === 'GET' && route === '/health') return reply(200, { status: 'ok', phase: foundation ? 'foundation-api' : 'foundation', businessReady: false,release });
      if (!route.startsWith('/v1/')) return reply(404, { code: 'NOT_FOUND' });
      if (!foundation) fail(503, 'AUTH_NOT_CONFIGURED', '微信会话与团队服务尚未配置，业务访问未开放');
      const bearer = /^Bearer ([A-Za-z0-9_-]+)$/.exec(request.headers.authorization || '');
      const token = bearer ? bearer[1] : '';
      const method = request.method;
      const identitySuggestions=/^\/v1\/teams\/([^/]+)\/uploads\/([^/]+)\/identity-suggestions$/.exec(route);
      if(identitySuggestions&&method==='GET')return reply(200,await foundation.checkIdentitySuggestions(token,identitySuggestions[1],identitySuggestions[2],{reportId:url.searchParams.get('reportId')||undefined,groupId:url.searchParams.get('groupId'),offset:Number(url.searchParams.get('offset')||0)}));
      const retention=/^\/v1\/teams\/([^/]+)\/files\/retention$/.exec(route);
      if(retention&&method==='GET')return reply(200,await foundation.fileRetention(token,retention[1],{offset:Number(url.searchParams.get('offset')||0),all:url.searchParams.get('all')==='true',beforeTime:url.searchParams.get('beforeTime')||undefined}));
      const original=/^\/v1\/teams\/([^/]+)\/uploads\/([^/]+)\/files\/([^/]+)\/original$/.exec(route);
      if(original&&method==='GET')return reply(200,await foundation.originalFileChunk(token,original[1],original[2],original[3],Number(url.searchParams.get('index')??NaN)));
      const mergeAction=/^\/v1\/teams\/([^/]+)\/merges(?:\/([^/]+)\/undo)?$/.exec(route);
      if(mergeAction&&method==='POST')return reply(200,mergeAction[2]?await foundation.undoCustomerMerge(token,mergeAction[1],mergeAction[2]):await foundation.mergeCustomers(token,mergeAction[1],await readBody(request)));
      if(mergeAction&&!mergeAction[2]&&method==='GET')return reply(200,await foundation.listCustomerMerges(token,mergeAction[1],Number(url.searchParams.get('offset')||0)));
      const auditLog=/^\/v1\/teams\/([^/]+)\/audit$/.exec(route);
      if(auditLog&&method==='GET')return reply(200,await foundation.listAudit(token,auditLog[1],Number(url.searchParams.get('offset')||0),url.searchParams.get('beforeTime')||undefined));
      const documentAction=/^\/v1\/teams\/([^/]+)\/customers\/([^/]+)\/documents$/.exec(route);
      if(documentAction&&method==='POST')return reply(200,await foundation.manageDocument(token,documentAction[1],documentAction[2],await readBody(request)));
      const reportExport=/^\/v1\/teams\/([^/]+)\/uploads\/([^/]+)\/export$/.exec(route);
      if(reportExport&&method==='POST')return reply(200,await foundation.exportCheck(token,reportExport[1],reportExport[2],await readBody(request)));
      const dataExport=/^\/v1\/teams\/([^/]+)\/exports$/.exec(route);
      if(dataExport&&method==='POST')return reply(200,await foundation.exportData(token,dataExport[1],await readBody(request)));
      const tripRoster=/^\/v1\/teams\/([^/]+)\/trips\/([^/]+)\/roster$/.exec(route);
      if(tripRoster&&method==='GET')return reply(200,await foundation.tripRoster(token,tripRoster[1],tripRoster[2],Number(url.searchParams.get('offset')||0)));
      if(tripRoster&&method==='POST')return reply(200,await foundation.linkTrip(token,tripRoster[1],tripRoster[2],await readBody(request)));
      const customerHistory=/^\/v1\/teams\/([^/]+)\/customers\/([^/]+)\/history$/.exec(route);
      if(customerHistory&&method==='GET')return reply(200,await foundation.customerHistory(token,customerHistory[1],customerHistory[2],Number(url.searchParams.get('offset')||0)));
      const check=/^\/v1\/teams\/([^/]+)\/uploads\/([^/]+)\/(check|report|archive)$/.exec(route);
      if(check){
        if(method==='POST'&&check[3]==='check')return reply(200,await foundation.analyzeUpload(token,check[1],check[2],await readBody(request,200000)));
        if(method==='POST'&&check[3]==='archive')return reply(200,await foundation.archiveCheck(token,check[1],check[2],await readBody(request)));
        if(method==='GET'&&check[3]==='report')return reply(200,await foundation.getCheckReport(token,check[1],check[2],{kind:url.searchParams.get('kind')||'auto',offset:Number(url.searchParams.get('offset')||0),groupId:url.searchParams.get('groupId')||undefined,reportId:url.searchParams.get('reportId')||undefined}));
      }
      const upload=/^\/v1\/teams\/([^/]+)\/uploads(?:\/([^/]+))?(?:\/files\/([^/]+)\/(chunk|parse))?(?:\/(draft|confirm))?$/.exec(route);
      if(upload){
        const [,teamId,taskId,fileId,action,save]=upload;
        if(!taskId&&method==='GET')return reply(200,await foundation.listUploads(token,teamId,Number(url.searchParams.get('offset')||0)));
        if(!taskId&&method==='POST')return reply(201,await foundation.createUpload(token,teamId,await readBody(request)));
        if(taskId&&!fileId&&!save&&method==='GET')return reply(200,await foundation.getUpload(token,teamId,taskId));
        if(fileId&&method==='POST')return reply(200,action==='chunk'?await foundation.uploadChunk(token,teamId,taskId,fileId,await readBody(request,720000)):await foundation.parseUpload(token,teamId,taskId,fileId));
        if(save&&method==='POST')return reply(200,await foundation.saveUpload(token,teamId,taskId,await readBody(request,100000),save==='confirm'));
      }
      if (route === '/v1/auth/wechat' && method === 'POST') return reply(200, await foundation.login((await readBody(request)).code));
      if (route === '/v1/me' && method === 'GET') return reply(200, await foundation.me(token));
      if (route === '/v1/auth/logout' && method === 'POST') return reply(200, await foundation.logout(token));
      if (route === '/v1/teams') {
        if (method === 'GET') return reply(200, await foundation.listTeams(token));
        if (method === 'POST') return reply(201, await foundation.createTeam(token, await readBody(request)));
      }
      if (route === '/v1/invitations/inspect' && method === 'POST') return reply(200, await foundation.invitationInfo(token, (await readBody(request)).inviteToken));
      if (route === '/v1/invitations/join' && method === 'POST') return reply(200, await foundation.joinTeam(token, await readBody(request)));
      const team = /^\/v1\/teams\/([^/]+)$/.exec(route);
      if (team && method === 'GET') return reply(200, await foundation.getTeam(token, team[1]));
      const teamAction = /^\/v1\/teams\/([^/]+)\/(display-name|leave|transfer)$/.exec(route);
      if (teamAction && method === 'POST') {
        const action = { 'display-name': 'setDisplayName', leave: 'leaveTeam', transfer: 'transferCreator' }[teamAction[2]];
        return reply(200, await foundation[action](token, teamAction[1], await readBody(request)));
      }
      const memberAction = /^\/v1\/teams\/([^/]+)\/members\/([^/]+)\/(role|remove)$/.exec(route);
      if (memberAction && method === 'POST') return reply(200, await foundation[memberAction[3] === 'role' ? 'changeRole' : 'removeMember'](token, memberAction[1], { ...await readBody(request), userId: memberAction[2] }));
      const invitation = /^\/v1\/teams\/([^/]+)\/invitations(?:\/([^/]+)\/(revoke|code))?$/.exec(route);
      if (invitation) {
        if (invitation[2] && method === 'POST') return reply(200, invitation[3] === 'code' ? await foundation.inviteCode(token, invitation[1], invitation[2], await readBody(request)) : await foundation.revokeInvite(token, invitation[1], invitation[2]));
        if (!invitation[2] && method === 'GET') return reply(200, await foundation.listInvites(token, invitation[1]));
        if (!invitation[2] && method === 'POST') return reply(201, await foundation.createInvite(token, invitation[1], await readBody(request)));
      }
      const trip = /^\/v1\/teams\/([^/]+)\/trips(?:\/([^/]+))?$/.exec(route);
      if (trip) {
        if (trip[2] && method === 'GET') return reply(200, await foundation.getTrip(token, trip[1], trip[2]));
        if (!trip[2] && method === 'GET') return reply(200, await foundation.listTrips(token, trip[1], Number(url.searchParams.get('offset') || 0)));
        if (!trip[2] && method === 'POST') return reply(201, await foundation.createTrip(token, trip[1], await readBody(request)));
        if (trip[2] && method === 'PATCH') return reply(200, await foundation.updateTrip(token, trip[1], trip[2], await readBody(request)));
      }
      const customerSearch=/^\/v1\/teams\/([^/]+)\/customers\/search$/.exec(route);
      if(customerSearch&&method==='POST')return reply(200,await foundation.searchCustomers(token,customerSearch[1],await readBody(request)));
      const customer = /^\/v1\/teams\/([^/]+)\/customers(?:\/([^/]+))?$/.exec(route);
      if (customer) {
        if(method==='PATCH'&&customer[2])return reply(200,await foundation.updateCustomer(token,customer[1],customer[2],await readBody(request)));
        if (method === 'GET' && customer[2]) return reply(200, await foundation.getCustomer(token, customer[1], customer[2]));
        if (method === 'GET') return reply(200, await foundation.listCustomers(token, customer[1], { offset: Number(url.searchParams.get('offset') || 0) }));
        if (method === 'POST' && !customer[2]) return reply(201, await foundation.createCustomer(token, customer[1], await readBody(request)));
      }
      reply(404, { code: 'NOT_FOUND' });
    } catch (error) {
      // Never return raw SQL, document numbers or upstream URLs containing secrets.
      const known = error instanceof AppError;
      reply(known ? error.status : 503, { code: known ? error.code : 'SERVICE_UNAVAILABLE', message: known ? error.message : '服务暂时不可用，请稍后重试', requestId });
    }
  });
  server.requestTimeout = 60000; server.headersTimeout = 10000;
  return server;
}

function configuredFoundation(env = process.env) {
  require('./platform/test-isolation').validateIsolation(env);
  const required = ['WX_APP_ID', 'WX_APP_SECRET', 'DATA_ENCRYPTION_KEY', 'DOCUMENT_INDEX_KEY', ...(env.CLOUDBASE_ENV_ID ? [] : ['PGHOST', 'PGDATABASE', 'PGUSER', 'PGPASSWORD'])];
  if (required.some(name => !env[name])) return null;
  const { createPostgres } = require('./platform/postgres');
  const { createEncryption } = require('./platform/encryption');
  const { createWechatExchange } = require('./platform/wechat');
  const { createInvitationCode } = require('./platform/wechat-code');
  const { createCloudFoundation } = require('./services/cloud-foundation');
  const encryption = createEncryption(env.DATA_ENCRYPTION_KEY, env.DOCUMENT_INDEX_KEY);
  const exchangeWechat = createWechatExchange({ appId: env.WX_APP_ID, appSecret: env.WX_APP_SECRET });
  const invitationCode = createInvitationCode({ appId: env.WX_APP_ID, appSecret: env.WX_APP_SECRET, version: env.WECHAT_CODE_ENV || 'trial' });
  if (env.CLOUDBASE_ENV_ID) {
    const { createCloudSql } = require('./platform/cloud-sql');
    const {createObjectStorage}=require('./platform/object-storage');
    return { foundation: createCloudFoundation({ sql: createCloudSql(env), encryption, exchangeWechat, invitationCode,storage:createObjectStorage(env) }), store: { close: async () => {} } };
  }
  const store = createPostgres(env);
  const { dispatchSql } = require('./platform/cloud-sql');
  const sql = { call: (operation, payload) => store.transaction(async db => (await db.query(dispatchSql(operation, { requestId: randomUUID(), ...payload }))).rows[0].result) };
  return { foundation: createCloudFoundation({ sql, encryption, exchangeWechat, invitationCode }), store };
}
if (require.main === module) {
  let configured;
  try { configured = configuredFoundation(); }
  catch { console.error('服务端配置无效，请检查私有环境变量。'); process.exit(1); }
  const port = Number(process.env.PORT || 3000);
  const server = createServer({ foundation: configured?.foundation, apiPrefix: process.env.API_PREFIX || '' });
  server.listen(port, process.env.HOST || '127.0.0.1', () => console.log(`服务启动于端口${port}，基础业务${configured ? '已加载（数据库及微信仍需实测）' : '未配置'}`));
  const stop = () => server.close(async () => { await configured?.store.close(); process.exit(0); });
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
module.exports = { createServer, configuredFoundation };
