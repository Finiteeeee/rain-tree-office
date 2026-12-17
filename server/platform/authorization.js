const BUSINESS_ACTIONS = new Set(['customer:read', 'customer:write', 'document:read', 'trip:write', 'roster:write', 'export:create', 'audit:read']);
const ADMIN_ACTIONS = new Set(['member:remove', 'invite:manage']);
const CREATOR_ACTIONS = new Set(['admin:appoint', 'admin:remove', 'creator:transfer']);

// Takes trusted server-side membership only, never roles copied from request JSON or headers.
function canAct(membership, teamId, action) {
  if (!membership || membership.status !== 'active' || membership.teamId !== teamId) return false;
  if (!['creator', 'admin', 'member'].includes(membership.role)) return false;
  if (BUSINESS_ACTIONS.has(action)) return true;
  if (ADMIN_ACTIONS.has(action)) return ['creator', 'admin'].includes(membership.role);
  if (CREATOR_ACTIONS.has(action)) return membership.role === 'creator';
  return false;
}

module.exports = { canAct };
