const assert = require('node:assert/strict');
const test = require('node:test');
const { once } = require('node:events');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const app = require('../index');
const { getDeploymentOrigin } = require('../vercel-origin');

test('uses the public production hostname for internal service calls', () => {
  assert.equal(
    getDeploymentOrigin({
      VERCEL_ENV: 'production',
      VERCEL_URL: 'deployment-hash.vercel.app',
      VERCEL_PROJECT_PRODUCTION_URL: 'india-ai-project-vert.vercel.app',
    }),
    'https://india-ai-project-vert.vercel.app'
  );

  assert.equal(
    getDeploymentOrigin({
      VERCEL_ENV: 'preview',
      VERCEL_URL: 'preview-hash.vercel.app',
      VERCEL_PROJECT_PRODUCTION_URL: 'india-ai-project-vert.vercel.app',
    }),
    'https://preview-hash.vercel.app'
  );
});

test('unified Express entrypoint serves Genie assets, APIs, and stateless MCP', async t => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const client = new Client({ name: 'twiggy-vercel-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(
    new URL(`${origin}/mcp`),
    { requestInit: { headers: { Authorization: 'Bearer smoke-test-token' } } }
  );

  t.after(async () => {
    await client.close();
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  });

  const [page, health, stylesheet, favicon] = await Promise.all([
    fetch(origin),
    fetch(`${origin}/api/health`),
    fetch(`${origin}/styles.css`),
    fetch(`${origin}/favicon.ico`),
  ]);
  assert.equal(page.status, 200);
  assert.equal(new URL(page.url).pathname, '/index.html');
  assert.equal(health.status, 200);
  assert.equal(stylesheet.status, 200);
  assert.equal(favicon.status, 200);
  assert.equal(new URL(favicon.url).pathname, '/favicon.svg');

  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 10);

  const missing = await fetch(`${origin}/missing`);
  assert.equal(missing.status, 404);
});
