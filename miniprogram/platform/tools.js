// Independent tool entries. Future tools register here, without duplicating customer services.
const tools = Object.freeze([
  Object.freeze({ id: 'roster', name: '名单智能查重', description: '核对多份客人名单，整理重复与待确认记录。', icon: 'roster', path: '/tools/roster/pages/upload/index' })
]);
module.exports = { tools };
