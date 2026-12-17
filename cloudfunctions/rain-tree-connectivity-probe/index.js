const http = require('node:http');
const { randomUUID } = require('node:crypto');

function createProbeServer({ envId = process.env.RAIN_TREE_ENV_ID || '', now = () => new Date() } = {}) {
  return http.createServer((request, response) => {
    const requestId = randomUUID();
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store, max-age=0');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const send = (status, body) => { response.writeHead(status); response.end(JSON.stringify(body)); };
    let url;
    try { url = new URL(request.url, 'http://localhost'); }
    catch { return send(400, { code: 'INVALID_REQUEST', requestId }); }
    if (!['/health', '/rain-tree-probe/health'].includes(url.pathname)) return send(404, { code: 'NOT_FOUND', requestId });
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      return send(405, { code: 'METHOD_NOT_ALLOWED', requestId });
    }
    const challenge = url.searchParams.get('challenge') || '';
    if (url.searchParams.getAll('challenge').length !== 1 || !/^[a-zA-Z0-9-]{12,64}$/.test(challenge)) {
      return send(400, { code: 'INVALID_CHALLENGE', requestId });
    }
    if (!envId) return send(503, { code: 'ENV_NOT_CONFIGURED', requestId });
    // No customer data, credentials, database calls, account creation or uploads.
    return send(200, {
      service: 'rain-tree-office-probe', protocol: 1, status: 'ok', envId,
      challenge, checkedAt: now().toISOString(), requestId,
      checks: { runtime: 'ok', database: 'not-tested', wechatLogin: 'not-tested' },
      businessReady: false
    });
  });
}

if (require.main === module) {
  createProbeServer().listen(Number(process.env.PORT || 9000), '0.0.0.0');
}
module.exports = { createProbeServer };
