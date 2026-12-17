// Public connection metadata only. Verified HTTPS endpoint; no credentials in the client.
module.exports = Object.freeze({
  envId: 'example-cloud-env',
  // Verified API deployment and database session lookup; contains no credentials.
  apiBaseUrl: 'https://example.invalid/rain-tree-api',
  serviceBaseUrl: 'https://example.invalid/rain-tree-probe'
});
