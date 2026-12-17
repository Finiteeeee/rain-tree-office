const { randomUUID, randomBytes } = require('node:crypto');
const { customerInput, hashToken, text } = require('./foundation');
const { fail } = require('../platform/errors');
const { createTeamService } = require('./team');
const {createRosterService}=require('./roster');
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const errors = {
  SESSION_EXPIRED: [401, '登录已过期，请重新登录'], TEAM_ACCESS_DENIED: [403, '团队权限不足或成员资格已失效'],
  CUSTOMER_NOT_FOUND: [404, '客户不存在'], DOCUMENT_EXISTS: [409, '该有效证件已属于团队客户，请查询原档案，不能重复建档'],
  IDEMPOTENCY_CONFLICT: [409, '同一次创建请求的团队名称不能更改，请刷新后重试'],
  ADMIN_REQUIRED: [403, '此操作需要管理员权限'], CREATOR_REQUIRED: [403, '只有团队创建者可以执行此操作'],
  CREATOR_PROTECTED: [409, '创建者须先转让身份，才能退出团队或被移除'], VERSION_CONFLICT: [409, '资料已更新，请刷新后重试'],
  MEMBER_NOT_FOUND: [404, '成员不存在或已离开团队'], INVITE_INVALID: [404, '邀请不存在或无效'],
  INVITE_UNAVAILABLE: [409, '邀请已过期、被撤销或使用次数已满，请索取新邀请'],
  NEW_INVITE_REQUIRED: [403, '离队后需要管理员重新生成邀请，旧邀请不可使用'],
  USE_LEAVE: [400, '退出团队请使用退出操作'], INVALID_TARGET: [400, '请选择其他有效成员'],
  TRIP_NOT_FOUND: [404, '团期不存在'], TRIP_EXISTS: [409, '相同名称和出发日期的团期已存在'],
  UPLOAD_NOT_FOUND:[404,'上传任务或文件不存在'],UPLOAD_CONFIRMED:[409,'任务已经确认，不能覆盖'],
  INVALID_CHUNK:[400,'文件片段无效'],CHUNK_CONFLICT:[409,'文件内容与原任务不同，请新建任务'],UPLOAD_INCOMPLETE:[409,'请先上传并解析全部文件']
  ,REPORT_NOT_FOUND:[404,'还没有查重结果，请先完成上传并查重'],REPORT_INCOMPLETE:[409,'查重记录尚未保存完整，请重试']
};
function createCloudFoundation({ sql, encryption, exchangeWechat, invitationCode,storage,parseFile }) {
  async function call(operation, token, payload = {}) {
    if (operation !== 'login' && (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token))) fail(401, 'UNAUTHORIZED', '请先使用微信登录');
    if ('teamId' in payload && !uuid.test(payload.teamId)) fail(404, 'TEAM_NOT_FOUND', '团队不存在或无权访问');
    const value = await sql.call(operation, { ...payload, ...(operation === 'login' ? {} : { tokenHash: hashToken(token) }) });
    if (value.error) {
      const known = errors[value.error];
      if (known) fail(known[0], value.error, known[1]);
      throw new Error('Database operation failed');
    }
    return value;
  }
  function audit(teamId, detail) {
    const auditId = randomUUID();
    return { auditId, auditEnc: encryption.encrypt(detail, `audit:${teamId}:${auditId}`) };
  }
  const roster=createRosterService({call,audit,encryption,storage,parseFile});
  const api = {
    ...createTeamService({ call, audit, invitationCode }),
    ...roster,
    ...require('./file-retention').createFileRetention({call,audit,encryption,storage}),
    ...require('./workbench').createWorkbench({call,encryption,storage}),
    ...require('./delivery').createDelivery({call,audit,encryption,prepareTrip:roster.prepareTrip}),
    async login(code) {
      const identity = await exchangeWechat(code); const token = randomBytes(32).toString('base64url');
      const value = await call('login', null, { appId: identity.appId, openid: identity.openid, userId: randomUUID(), tokenHash: hashToken(token) });
      return { ...value, token };
    },
    me: token => call('me', token), logout: token => call('logout', token), listTeams: token => call('listTeams', token),
    async createTeam(token, body) {
      const name = text(body.name, 60, true); const creationKey = text(body.creationKey, 80, true);
      if (!/^[A-Za-z0-9_-]{12,80}$/.test(creationKey)) fail(400, 'INVALID_CREATION_KEY', '请重试创建团队');
      const id = randomUUID(); return call('createTeam', token, { id, name, creationKey, ...audit(id, { name }) });
    },
    async createCustomer(token, teamId, body) {
      const { profile, documents } = customerInput(body); const id = randomUUID();
      const value = await call('createCustomer', token, { teamId, id,
        profileEnc: encryption.encrypt(profile, `customer:${teamId}:${id}`),
        documents: documents.map(document => {
          const documentId = randomUUID();
          return { id: documentId, typeCode: document.typeCode, numberEnc: encryption.encrypt(document.number, `document:${teamId}:${documentId}`), numberHash: encryption.documentHash(teamId, document.typeCode, document.number), isPrimary: document.isPrimary };
        }), ...audit(teamId, { after: { ...profile, documents } })
      });
      return { ...value, name: profile.name };
    },
    async listCustomers(token, teamId, { offset = 0 } = {}) {
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) fail(400, 'INVALID_PAGE', '分页参数不正确');
      const { records } = await call('listCustomers', token, { teamId, offset });
      return { customers: records.slice(0, 50).map(row => ({ id: row.id, name: encryption.decrypt(row.profile_enc, `customer:${teamId}:${row.id}`).name, version: row.version, createdAt: row.created_at })), nextOffset: records.length > 50 ? offset + 50 : null };
    },
    async getCustomer(token, teamId, id) {
      if (!uuid.test(id)) fail(404, 'CUSTOMER_NOT_FOUND', '客户不存在');
      const value = await call('getCustomer', token, { teamId, id, ...audit(teamId, { targetId: id }) });
      const resolved=await call('customerMerge',token,{teamId,mode:'resolve',sourceId:id});
      return { id,mergedInto:resolved.mergedInto, ...encryption.decrypt(value.profileEnc, `customer:${teamId}:${id}`), version: value.version,
        documents: value.documents.map(row => ({ id: row.id, typeCode: row.type_code, number: encryption.decrypt(row.number_enc, `document:${teamId}:${row.id}`), isPrimary: row.is_primary, status: row.status })) };
    }
  };
  Object.assign(api,require('./customer-management').createCustomerManagement({call,audit,encryption,getCustomer:api.getCustomer}));
  Object.assign(api,require('./customer-merge').createCustomerMerge({call,audit,encryption,getCustomer:api.getCustomer}));
  return api;
}
module.exports = { createCloudFoundation };
