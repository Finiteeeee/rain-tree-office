const { randomBytes, randomUUID, createHash } = require('node:crypto');
const { canAct } = require('../platform/authorization');
const { fail } = require('../platform/errors');
const { normalizeDocumentNumber, customerEligibility } = require('../../miniprogram/shared/domain/identity');
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const hashToken = token => createHash('sha256').update(token).digest('hex');
function text(value, maximum, required = false) {
  if (value == null && !required) return '';
  if (typeof value !== 'string' || value.trim().length > maximum || (required && !value.trim())) fail(400, 'INVALID_INPUT', '请检查必填内容及文字长度');
  return value.trim();
}
function profileInput(body) {
  const profile = { name: text(body.name, 100, true), phone: text(body.phone, 40), gender: text(body.gender, 20), birthDate: text(body.birthDate, 10), nationalityRegion: text(body.nationalityRegion, 80), notes: text(body.notes, 2000) };
  if (profile.birthDate && (!/^\d{4}-\d{2}-\d{2}$/.test(profile.birthDate) || Number.isNaN(Date.parse(profile.birthDate)) || new Date(profile.birthDate).toISOString().slice(0, 10) !== profile.birthDate)) fail(400, 'INVALID_BIRTH_DATE', '出生日期应为有效的年月日');
  return profile;
}
function customerInput(body) {
  const profile=profileInput(body);
  if (!Array.isArray(body.documents) || !body.documents.length || body.documents.length > 20) fail(400, 'DOCUMENT_REQUIRED', '至少填写一种主要证件');
  const documents = body.documents.map(document => {
    if (!document || typeof document !== 'object') fail(400, 'INVALID_DOCUMENT', '证件格式不正确');
    const typeCode = text(document.typeCode, 100, true);
    // Category + ISO 3166-1 alpha-2 issuing region. Extensible, not an ID-only enum.
    if (!/^[a-z][a-z0-9_]{1,40}:[A-Z]{2}$/.test(typeCode)) fail(400, 'INVALID_DOCUMENT_TYPE', '请填写证件类型与签发国家或地区');
    if (typeof document.number !== 'string') fail(400, 'INVALID_DOCUMENT', '证件号码须按文本填写');
    const number = normalizeDocumentNumber(document.number);
    if (!number || number.length > 128 || /[\x00-\x1f\x7f]/.test(number)) fail(400, 'INVALID_DOCUMENT', '证件号码不能为空或包含控制字符');
    return { typeCode, number, isPrimary: document.isPrimary === true, status: 'valid' };
  });
  const keys = new Set(); const primaryTypes = new Set();
  for (const document of documents) {
    const identity = JSON.stringify([document.typeCode, document.number]);
    if (keys.has(identity) || (document.isPrimary && primaryTypes.has(document.typeCode))) fail(400, 'DUPLICATE_DOCUMENT', '同一证件不可重复填写，每种类型只能有一本主要证件');
    keys.add(identity); if (document.isPrimary) primaryTypes.add(document.typeCode);
  }
  if (!customerEligibility({ source: 'manual', name: profile.name, documents }).ok) fail(400, 'PRIMARY_DOCUMENT_REQUIRED', '至少指定一种有效主要证件');
  return { profile, documents };
}
function createFoundation({ store, encryption, exchangeWechat }) {
  async function session(db, token) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) fail(401, 'UNAUTHORIZED', '请先使用微信登录');
    const result = await db.query('SELECT user_id FROM rain_tree.sessions WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>now() FOR SHARE', [hashToken(token)]);
    if (!result.rows.length) fail(401, 'SESSION_EXPIRED', '登录已过期，请重新登录');
    return result.rows[0].user_id;
  }
  async function member(db, token, teamId, action) {
    if (!UUID.test(teamId)) fail(404, 'TEAM_NOT_FOUND', '团队不存在或无权访问');
    const userId = await session(db, token);
    const result = await db.query('SELECT role,status FROM rain_tree.memberships WHERE team_id=$1 AND user_id=$2 FOR SHARE', [teamId, userId]);
    if (!canAct({ ...result.rows[0], teamId }, teamId, action)) fail(403, 'TEAM_ACCESS_DENIED', '团队权限不足或成员资格已失效');
    return userId;
  }
  async function audit(db, teamId, actorId, action, targetId, detail) {
    const id = randomUUID();
    await db.query('INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, teamId, actorId, action, targetId, encryption.encrypt(detail, `audit:${teamId}:${id}`), randomUUID()]);
  }
  return {
    async login(code) {
      const identity = await exchangeWechat(code);
      const token = randomBytes(32).toString('base64url');
      return store.transaction(async db => {
        const user = await db.query('INSERT INTO rain_tree.users(id,app_id,openid) VALUES($1,$2,$3) ON CONFLICT(app_id,openid) DO UPDATE SET app_id=EXCLUDED.app_id RETURNING id', [randomUUID(), identity.appId, identity.openid]);
        const result = await db.query("INSERT INTO rain_tree.sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '7 days') RETURNING expires_at", [hashToken(token), user.rows[0].id]);
        return { token, userId: user.rows[0].id, expiresAt: result.rows[0].expires_at };
      });
    },
    me: token => store.transaction(async db => ({ userId: await session(db, token) })),
    logout: token => store.transaction(async db => { await session(db, token); await db.query('UPDATE rain_tree.sessions SET revoked_at=now() WHERE token_hash=$1', [hashToken(token)]); return { loggedOut: true }; }),
    listTeams: token => store.transaction(async db => {
      const userId = await session(db, token);
      return { teams: (await db.query("SELECT t.id,t.name,m.role FROM rain_tree.teams t JOIN rain_tree.memberships m ON m.team_id=t.id WHERE m.user_id=$1 AND m.status='active' ORDER BY t.created_at,t.id", [userId])).rows };
    }),
    createTeam: (token, body) => store.transaction(async db => {
      const userId = await session(db, token); const name = text(body.name, 60, true);
      const creationKey = text(body.creationKey, 80, true);
      if (!/^[A-Za-z0-9_-]{12,80}$/.test(creationKey)) fail(400, 'INVALID_CREATION_KEY', '请重试创建团队');
      // Serializes replay of the same request; no duplicate team after a lost response.
      const result = await db.query('INSERT INTO rain_tree.teams(id,name,creator_user_id,creation_key) VALUES($1,$2,$3,$4) ON CONFLICT(creator_user_id,creation_key) DO NOTHING RETURNING id,name', [randomUUID(), name, userId, creationKey]);
      if (!result.rows.length) {
        const previous = await db.query('SELECT id,name FROM rain_tree.teams WHERE creator_user_id=$1 AND creation_key=$2', [userId, creationKey]);
        if (previous.rows[0].name !== name) fail(409, 'IDEMPOTENCY_CONFLICT', '同一次创建请求的团队名称不能更改，请刷新后重试');
        return { ...previous.rows[0], role: 'creator' };
      }
      const team = result.rows[0];
      await db.query("INSERT INTO rain_tree.memberships(team_id,user_id,role) VALUES($1,$2,'creator')", [team.id, userId]);
      await audit(db, team.id, userId, 'team:create', team.id, { name });
      return { ...team, role: 'creator' };
    }),
    createCustomer: (token, teamId, body) => store.transaction(async db => {
      const userId = await member(db, token, teamId, 'customer:write');
      const { profile, documents } = customerInput(body); const id = randomUUID();
      await db.query('INSERT INTO rain_tree.customers(id,team_id,profile_enc,created_by) VALUES($1,$2,$3,$4)', [id, teamId, encryption.encrypt(profile, `customer:${teamId}:${id}`), userId]);
      try {
        for (const document of documents) {
          const documentId = randomUUID();
          await db.query('INSERT INTO rain_tree.documents(id,team_id,customer_id,type_code,number_enc,number_hmac,is_primary) VALUES($1,$2,$3,$4,$5,$6,$7)', [documentId, teamId, id, document.typeCode, encryption.encrypt(document.number, `document:${teamId}:${documentId}`), encryption.documentHash(teamId, document.typeCode, document.number), document.isPrimary]);
        }
      } catch (error) {
        if (error.code === '23505') fail(409, 'DOCUMENT_EXISTS', '该有效证件已属于团队客户，请查询原档案，不能重复建档');
        throw error;
      }
      await audit(db, teamId, userId, 'customer:create', id, { after: { ...profile, documents } });
      return { id, name: profile.name, version: 1 };
    }),
    listCustomers: (token, teamId, { offset = 0 } = {}) => store.transaction(async db => {
      await member(db, token, teamId, 'customer:read');
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) fail(400, 'INVALID_PAGE', '分页参数不正确');
      const result = await db.query("SELECT id,profile_enc,created_at,version FROM rain_tree.customers WHERE team_id=$1 AND status='active' ORDER BY created_at DESC,id DESC LIMIT 51 OFFSET $2", [teamId, offset]);
      return { customers: result.rows.slice(0, 50).map(row => ({ id: row.id, name: encryption.decrypt(row.profile_enc, `customer:${teamId}:${row.id}`).name, version: row.version, createdAt: row.created_at })), nextOffset: result.rows.length > 50 ? offset + 50 : null };
    }),
    getCustomer: (token, teamId, id) => store.transaction(async db => {
      const userId = await member(db, token, teamId, 'document:read');
      if (!UUID.test(id)) fail(404, 'CUSTOMER_NOT_FOUND', '客户不存在');
      const result = await db.query('SELECT profile_enc,version FROM rain_tree.customers WHERE team_id=$1 AND id=$2', [teamId, id]);
      if (!result.rows.length) fail(404, 'CUSTOMER_NOT_FOUND', '客户不存在');
      const documents = await db.query('SELECT id,type_code,number_enc,is_primary,status FROM rain_tree.documents WHERE team_id=$1 AND customer_id=$2 ORDER BY created_at,id', [teamId, id]);
      const profile = encryption.decrypt(result.rows[0].profile_enc, `customer:${teamId}:${id}`);
      const output = { id, ...profile, version: result.rows[0].version, documents: documents.rows.map(row => ({ id: row.id, typeCode: row.type_code, number: encryption.decrypt(row.number_enc, `document:${teamId}:${row.id}`), isPrimary: row.is_primary, status: row.status })) };
      await audit(db, teamId, userId, 'document:read', id, { documentIds: documents.rows.map(row => row.id) });
      return output;
    })
  };
}
module.exports = { createFoundation, customerInput, profileInput, hashToken, text };
