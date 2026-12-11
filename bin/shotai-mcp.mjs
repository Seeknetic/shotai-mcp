#!/usr/bin/env node
/**
 * @seeknetic/shotai-mcp
 * Zero-dependency stdio-to-SSE MCP bridge for ShotAI's local MCP Server.
 * Docs: https://www.shotai.io/en/docs/mcp
 */

import http from 'node:http';
import https from 'node:https';
import readline from 'node:readline';
import { URL } from 'node:url';

const VERSION = '1.0.0';
const DEFAULT_SSE_URL = 'http://127.0.0.1:23817/sse';

function parseArgs(argv) {
  const opts = {
    url: process.env.SHOTAI_MCP_URL || DEFAULT_SSE_URL,
    token: process.env.SHOTAI_MCP_TOKEN || process.env.SHOTAI_TOKEN || '',
    check: false,
    help: false,
    version: false,
    timeoutMs: Number(process.env.SHOTAI_MCP_TIMEOUT_MS || 15000),
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--version' || arg === '-v') opts.version = true;
    else if (arg === '--check') opts.check = true;
    else if (arg === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (arg === '--token' && argv[i + 1]) opts.token = argv[++i];
    else if (arg === '--timeout' && argv[i + 1]) opts.timeoutMs = Number(argv[++i]);
  }
  return opts;
}

function printHelp() {
  process.stderr.write(
    [
      `shotai-mcp v${VERSION} — stdio-to-SSE MCP bridge for ShotAI Desktop`,
      '',
      'Usage:',
      '  shotai-mcp [--url <sse-url>] [--token <auth-token>] [--check]',
      '',
      'Environment variables:',
      `  SHOTAI_MCP_URL    Local ShotAI SSE URL (default: ${DEFAULT_SSE_URL})`,
      '  SHOTAI_MCP_TOKEN  Auth Token from ShotAI -> Settings -> About -> External Agents',
      '',
      'Options:',
      '  --check           Verify SSE connection and Bearer authentication, then exit',
      '  --url <url>       Override SHOTAI_MCP_URL',
      '  --token <token>   Override SHOTAI_MCP_TOKEN',
      '  -v, --version     Show version',
      '  -h, --help        Show this help message',
      '',
      'Docs: https://www.shotai.io/en/docs/mcp',
      '',
    ].join('\n')
  );
}

function authHeaders(token, extra = {}) {
  const headers = { ...extra };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function postJsonRpc(targetUrl, token, payload) {
  return new Promise((resolve, reject) => {
    const transport = targetUrl.protocol === 'https:' ? https : http;
    const body = Buffer.from(payload, 'utf8');
    const req = transport.request(
      {
        hostname: targetUrl.hostname,
        port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: 'POST',
        headers: authHeaders(token, {
          'Content-Type': 'application/json',
          'Content-Length': body.length,
        }),
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (!res.statusCode || res.statusCode >= 400) {
            reject(new Error(`POST ${targetUrl.pathname} failed with HTTP ${res.statusCode}: ${text.slice(0, 200)}`));
            return;
          }
          resolve(text);
        });
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function parseSseStream(res, onEvent) {
  let buffer = '';
  let eventName = 'message';
  let dataLines = [];

  const flush = () => {
    if (dataLines.length > 0) {
      onEvent(eventName || 'message', dataLines.join('\n'));
    }
    eventName = 'message';
    dataLines = [];
  };

  res.setEncoding('utf8');
  res.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line === '') {
        flush();
      } else if (line.startsWith(':')) {
        continue;
      } else if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
  });
  res.on('end', flush);
}

function openSse(sseUrl, token, onEvent, onReadyError) {
  const transport = sseUrl.protocol === 'https:' ? https : http;
  const req = transport.get(
    {
      hostname: sseUrl.hostname,
      port: sseUrl.port || (sseUrl.protocol === 'https:' ? 443 : 80),
      path: `${sseUrl.pathname}${sseUrl.search}`,
      headers: authHeaders(token, {
        Accept: 'text/event-stream',
        'Cache-Control': 'no-cache',
      }),
    },
    (res) => {
      if (!res.statusCode || res.statusCode >= 400) {
        onReadyError(new Error(`ShotAI MCP SSE connection failed with HTTP ${res.statusCode ?? 'unknown'}. Check that ShotAI is open, MCP Server is enabled, and SHOTAI_MCP_TOKEN is valid.`));
        res.resume();
        return;
      }
      parseSseStream(res, onEvent);
      res.on('error', onReadyError);
      res.on('close', () => {
        if (!req.destroyed) {
          process.stderr.write('[shotai-mcp] SSE stream closed by ShotAI.\n');
          process.exit(0);
        }
      });
    }
  );
  req.on('error', onReadyError);
  return req;
}

async function runCheck(sseUrl, token, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      req.destroy();
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for ShotAI SSE endpoint event at ${sseUrl.href}.`));
    }, timeoutMs);

    const req = openSse(
      sseUrl,
      token,
      (event, data) => {
        if (settled) return;
        if (event === 'endpoint' || data.startsWith('/message')) {
          settled = true;
          clearTimeout(timer);
          const resolved = new URL(data, sseUrl);
          req.destroy();
          resolve(resolved.href);
        }
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function writeJsonRpcError(id, code, message) {
  if (id === undefined || id === null) return;
  process.stdout.write(
    `${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`
  );
}

function runBridge(sseUrl, token) {
  let messageUrl = null;
  const pendingQueue = [];
  let postChain = Promise.resolve();

  const sendLine = (rawLine) => {
    postChain = postChain.then(async () => {
      try {
        await postJsonRpc(messageUrl, token, rawLine);
      } catch (err) {
        process.stderr.write(`[shotai-mcp] ${err.message}\n`);
        try {
          const parsed = JSON.parse(rawLine);
          writeJsonRpcError(parsed.id, -32000, err.message);
        } catch {
          // ignore malformed JSON
        }
      }
    });
  };

  const sseReq = openSse(
    sseUrl,
    token,
    (event, data) => {
      if (event === 'endpoint' || (!messageUrl && data.startsWith('/message'))) {
        messageUrl = new URL(data, sseUrl);
        while (pendingQueue.length > 0) {
          sendLine(pendingQueue.shift());
        }
        return;
      }
      if (event === 'message' && data) {
        process.stdout.write(`${data}\n`);
      }
    },
    (err) => {
      process.stderr.write(`[shotai-mcp] ${err.message}\n`);
      process.exit(1);
    }
  );

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (!messageUrl) {
      pendingQueue.push(trimmed);
      return;
    }
    sendLine(trimmed);
  });

  rl.on('close', () => {
    sseReq.destroy();
    process.exit(0);
  });

  const shutdown = () => {
    sseReq.destroy();
    rl.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  printHelp();
  process.exit(0);
}
if (opts.version) {
  process.stdout.write(`${VERSION}\n`);
  process.exit(0);
}

let sseUrl;
try {
  sseUrl = new URL(opts.url);
} catch {
  process.stderr.write(`[shotai-mcp] Invalid SHOTAI_MCP_URL: ${opts.url}\n`);
  process.exit(1);
}

if (opts.check) {
  runCheck(sseUrl, opts.token, opts.timeoutMs)
    .then((endpoint) => {
      process.stdout.write(`OK: Connected to ShotAI MCP SSE at ${sseUrl.href} (session endpoint: ${endpoint})\n`);
      process.exit(0);
    })
    .catch((err) => {
      process.stderr.write(`FAIL: ${err.message}\n`);
      process.exit(1);
    });
} else {
  runBridge(sseUrl, opts.token);
}
