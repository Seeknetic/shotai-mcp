import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, '../bin/shotai-mcp.mjs');
const EXPECTED_TOKEN = 'test-shotai-secret-token';

function startMockShotAIServer() {
  return new Promise((resolve) => {
    let sseRes = null;
    const receivedAuthHeaders = [];

    const server = http.createServer((req, res) => {
      const auth = req.headers.authorization || '';
      receivedAuthHeaders.push(auth);
      if (auth !== `Bearer ${EXPECTED_TOKEN}`) {
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        res.end('Unauthorized');
        return;
      }

      if (req.method === 'GET' && req.url === '/sse') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        sseRes = res;
        res.write('event: endpoint\ndata: /message?sessionId=mock-123\n\n');
        return;
      }

      if (req.method === 'POST' && req.url === '/message?sessionId=mock-123') {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const msg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          res.writeHead(202, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ accepted: true }));

          if (msg.method === 'initialize') {
            sseRes.write(
              `event: message\ndata: ${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  protocolVersion: '2024-11-05',
                  capabilities: { tools: {} },
                  serverInfo: { name: 'shotai-mock', version: '1.2.0' },
                },
              })}\n\n`
            );
          } else if (msg.method === 'tools/list') {
            sseRes.write(
              `event: message\ndata: ${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  tools: [{ name: 'list_collections', description: 'List ShotAI project collections' }],
                },
              })}\n\n`
            );
          } else if (msg.method === 'tools/call') {
            sseRes.write(
              `event: message\ndata: ${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  content: [{ type: 'text', text: JSON.stringify({ collections: [{ id: 'c1', name: 'Autumn campaign' }] }) }],
                },
              })}\n\n`
            );
          }
        });
        return;
      }

      res.writeHead(404);
      res.end('Not Found');
    });

    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}/sse`,
        receivedAuthHeaders,
        close: () =>
          new Promise((done) => {
            if (sseRes) sseRes.end();
            server.close(done);
          }),
      });
    });
  });
}

test('shotai-mcp --check validates Bearer auth and SSE endpoint handshake', async () => {
  const mock = await startMockShotAIServer();
  try {
    const okResult = await new Promise((resolve) => {
      const child = spawn(process.execPath, [BIN_PATH, '--check', '--url', mock.url, '--token', EXPECTED_TOKEN]);
      let stdout = '';
      child.stdout.on('data', (d) => (stdout += d.toString()));
      child.on('close', (code) => resolve({ code, stdout }));
    });
    assert.equal(okResult.code, 0);
    assert.match(okResult.stdout, /OK: Connected to ShotAI MCP SSE/);

    const failResult = await new Promise((resolve) => {
      const child = spawn(process.execPath, [BIN_PATH, '--check', '--url', mock.url, '--token', 'wrong-token']);
      let stderr = '';
      child.stderr.on('data', (d) => (stderr += d.toString()));
      child.on('close', (code) => resolve({ code, stderr }));
    });
    assert.equal(failResult.code, 1);
    assert.match(failResult.stderr, /HTTP 401/);
  } finally {
    await mock.close();
  }
});

test('shotai-mcp bridges stdio JSON-RPC initialize, tools/list, and tools/call over SSE', async () => {
  const mock = await startMockShotAIServer();
  try {
    const child = spawn(process.execPath, [BIN_PATH], {
      env: {
        ...process.env,
        SHOTAI_MCP_URL: mock.url,
        SHOTAI_MCP_TOKEN: EXPECTED_TOKEN,
      },
    });

    const responses = [];
    const done = new Promise((resolve, reject) => {
      let buf = '';
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString();
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          responses.push(JSON.parse(line));
          if (responses.length === 3) resolve();
        }
      });
      child.on('error', reject);
      setTimeout(() => reject(new Error('Timed out waiting for 3 JSON-RPC responses')), 5000);
    });

    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_collections', arguments: {} } })}\n`);

    await done;
    child.stdin.end();

    assert.equal(responses[0].id, 1);
    assert.equal(responses[0].result.serverInfo.name, 'shotai-mock');
    assert.equal(responses[1].id, 2);
    assert.equal(responses[1].result.tools[0].name, 'list_collections');
    assert.equal(responses[2].id, 3);
    assert.match(responses[2].result.content[0].text, /Autumn campaign/);
  } finally {
    await mock.close();
  }
});
