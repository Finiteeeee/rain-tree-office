const { randomUUID, randomBytes } = require('node:crypto');
const { text, hashToken } = require('./foundation');
const { fail } = require('../platform/errors');
const { normalizeTripName, validateTrip } = require('../../miniprogram/shared/domain/trip');
function id(value) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value || '')) fail(400, 'INVALID_INPUT', '操作对象不正确，请刷新后重试');
  return value;
}
function invite(value) {
  if (!/^[a-f0-9]{32}$/.test(value || '')) fail(400, 'INVITE_INVALID', '邀请无效，请向管理员索取新邀请');
  return value;
}
function version(value) {
  if (!Number.isSafeInteger(value) || value < 1) fail(400, 'INVALID_VERSION', '请刷新后重试');
  return value;
}
function tripInput(body) {
  const name = text(body.name, 160, true); const departureDate = text(body.departureDate, 10, true);
  if (!validateTrip({ name, departureDate }).ok) fail(400, 'INVALID_TRIP', '请填写团期名称和有效出发日期');
  return { name, departureDate, normalizedName: normalizeTripName(name) };
}
function createTeamService({ call, audit, invitationCode }) {
  async function snapshot(token, teamId, expectedVersion) {
    const team = await call('getTeam', token, { teamId });
    if (team.version !== version(expectedVersion)) fail(409, 'VERSION_CONFLICT', '团队资料已更新，请刷新后重试');
    return team;
  }
  async function manage(operation, token, teamId, body) {
    const team = await snapshot(token, teamId, body.expectedVersion);
    const target = operation === 'leaveTeam' ? team.members.find(member => member.isSelf) : team.members.find(member => member.userId === id(body.userId));
    if (!target) fail(404, 'MEMBER_NOT_FOUND', '成员不存在或已离开团队');
    if (operation === 'changeRole' && !['admin', 'member'].includes(body.role)) fail(400, 'INVALID_ROLE', '成员角色不正确');
    return call(operation, token, { teamId, userId: target.userId, expectedVersion: body.expectedVersion, ...(operation === 'changeRole' ? { role: body.role } : {}),
      ...audit(teamId, { before: { userId: target.userId, role: target.role, status: 'active', teamVersion: team.version }, after: operation === 'transferCreator' ? { creatorUserId: target.userId, previousCreatorRole: 'admin' } : operation === 'changeRole' ? { role: body.role } : { status: operation === 'leaveTeam' ? 'left' : 'removed' } }) });
  }
  return {
    getTeam: (token, teamId) => call('getTeam', token, { teamId }),
    listInvites: (token, teamId) => call('listInvites', token, { teamId }),
    async createInvite(token, teamId, body) {
      if (!Number.isSafeInteger(body.hours) || body.hours < 1 || body.hours > 8760 || !Number.isSafeInteger(body.maxUses) || body.maxUses < 1 || body.maxUses > 10000) fail(400, 'INVALID_INVITE_LIMIT', '邀请有效期应为1至8760小时，使用次数应为1至10000次');
      const inviteToken = randomBytes(16).toString('hex'); const invitationId = randomUUID();
      const result = await call('createInvite', token, { teamId, id: invitationId, inviteHash: hashToken(inviteToken), hours: body.hours, maxUses: body.maxUses, ...audit(teamId, { after: { invitationId, hours: body.hours, maxUses: body.maxUses } }) });
      return { ...result, inviteToken, path: `/pages/join/index?invite=${inviteToken}` };
    },
    revokeInvite: (token, teamId, invitationId) => call('revokeInvite', token, { teamId, id: id(invitationId), ...audit(teamId, { after: { invitationId, revoked: true } }) }),
    invitationInfo: (token, inviteToken) => call('invitationInfo', token, { inviteHash: hashToken(invite(inviteToken)) }),
    async joinTeam(token, body) {
      const inviteHash = hashToken(invite(body.inviteToken)); const displayName = text(body.displayName, 40, true);
      const info = await call('invitationInfo', token, { inviteHash });
      if (info.alreadyJoined) return info;
      return call('joinTeam', token, { inviteHash, displayName, ...audit(info.teamId, { after: { role: 'member', displayName } }) });
    },
    async inviteCode(token, teamId, invitationId, body) {
      const inviteToken = invite(body.inviteToken);
      await call('verifyInviteCode', token, { teamId, id: id(invitationId), inviteHash: hashToken(inviteToken) });
      if (!invitationCode) fail(503, 'INVITE_CODE_UNAVAILABLE', '小程序码服务尚未配置，可先使用微信邀请卡片');
      return invitationCode(inviteToken);
    },
    async setDisplayName(token, teamId, body) {
      const displayName = text(body.displayName, 40, true);
      const team = await call('getTeam', token, { teamId });
      return call('setDisplayName', token, { teamId, displayName, expectedVersion: team.version, ...audit(teamId, { before: { displayName: team.members.find(member => member.isSelf)?.displayName || '' }, after: { displayName } }) });
    },
    changeRole: (token, teamId, body) => manage('changeRole', token, teamId, body),
    removeMember: (token, teamId, body) => manage('removeMember', token, teamId, body),
    leaveTeam: (token, teamId, body) => manage('leaveTeam', token, teamId, body),
    transferCreator: (token, teamId, body) => manage('transferCreator', token, teamId, body),
    async listTrips(token, teamId, offset = 0) {
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) fail(400, 'INVALID_PAGE', '分页参数不正确');
      const value = await call('listTrips', token, { teamId, offset });
      return { trips: value.records.slice(0, 50), nextOffset: value.records.length > 50 ? offset + 50 : null };
    },
    getTrip: (token, teamId, tripId) => call('getTrip', token, { teamId, id: id(tripId) }),
    async createTrip(token, teamId, body) {
      const fields = tripInput(body); const tripId = randomUUID();
      return call('createTrip', token, { teamId, id: tripId, ...fields, ...audit(teamId, { after: fields }) });
    },
    async updateTrip(token, teamId, tripId, body) {
      const fields = tripInput(body); const expectedVersion = version(body.expectedVersion);
      const before = await call('getTrip', token, { teamId, id: id(tripId) });
      if (before.version !== expectedVersion) fail(409, 'VERSION_CONFLICT', '团期资料已更新，请刷新后重试');
      return call('updateTrip', token, { teamId, id: tripId, ...fields, expectedVersion, ...audit(teamId, { before, after: fields }) });
    }
  };
}
module.exports = { createTeamService, tripInput };
