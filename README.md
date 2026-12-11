# ShotAI MCP (`@seeknetic/shotai-mcp`)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/Node.js-%3E%3D18-339933.svg)](package.json)
[![MCP Compatible](https://img.shields.io/badge/MCP-stdio%20%E2%86%92%20SSE-6366f1.svg)](https://www.shotai.io/en/docs/mcp)

A zero-dependency `stdio`-to-SSE **Model Context Protocol (MCP)** bridge for [ShotAI](https://www.shotai.io/en) — the desktop video asset management and semantic footage search app for macOS (Apple Silicon) and Windows (x64).

Connect **Claude Desktop**, **Cursor**, **Claude Code**, **Windsurf**, **Cline**, or any `stdio`-based MCP client to your locally running ShotAI desktop app to list collections, inspect library statistics, and run project-scoped semantic video searches across your footage library.

- **Product Homepage:** [shotai.io](https://www.shotai.io/en)
- **Official MCP Setup Guide:** [shotai.io/en/docs/mcp](https://www.shotai.io/en/docs/mcp)
- **Semantic Video Search Overview:** [shotai.io/en/features/semantic-video-search](https://www.shotai.io/en/features/semantic-video-search)
- **Privacy & Connectivity Boundary:** [shotai.io/en/docs/privacy](https://www.shotai.io/en/docs/privacy)

---

## Why This Bridge Exists

ShotAI Desktop exposes a built-in local MCP Server over **SSE** (`http://127.0.0.1:23817/sse`) authenticated with a Bearer token. Several MCP clients (including Claude Desktop) require `stdio` servers or do not reliably pass custom `Authorization` headers to local SSE endpoints.

`@seeknetic/shotai-mcp` bridges `stdin`/`stdout` JSON-RPC directly to ShotAI's local SSE endpoint with **zero external runtime dependencies** and **no access to internal app databases**—it only uses the explicit endpoint and Auth Token you configure.

```text
MCP Client (Claude Desktop / Cursor / Claude Code)
   │  stdio (JSON-RPC)
   ▼
@seeknetic/shotai-mcp (Node.js >= 18, zero deps)
   │  GET /sse + POST /message?sessionId=...
   │  Authorization: Bearer <SHOTAI_MCP_TOKEN>
   ▼
ShotAI Desktop Local MCP Server (http://127.0.0.1:23817/sse)
```

---

## Prerequisites

1. Install [ShotAI Desktop](https://www.shotai.io/en) (macOS Apple Silicon or Windows x64) and finish shot detection + AI understanding on at least one collection.
2. In ShotAI, open **Settings → About → External Agents** and turn on **MCP Server**.
3. Copy your local **Auth Token** (keep it private—never commit it into git or screenshots).
4. **Node.js 18+** installed locally.

> **Note (ShotAI v1.2.0):** Keep ShotAI open while connected. One active SSE client at a time is supported—close another connected client before reconnecting.

---

## Quick Verification

Test your connection and Bearer token before wiring up an AI client:

```bash
SHOTAI_MCP_TOKEN="YOUR_SHOTAI_AUTH_TOKEN" npx -y @seeknetic/shotai-mcp --check
```

Or from a cloned repository:

```bash
git clone https://github.com/Seeknetic/shotai-mcp.git
cd shotai-mcp
SHOTAI_MCP_TOKEN="YOUR_SHOTAI_AUTH_TOKEN" node ./bin/shotai-mcp.mjs --check
```

---

## Client Configuration

### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "shotai": {
      "command": "npx",
      "args": ["-y", "@seeknetic/shotai-mcp"],
      "env": {
        "SHOTAI_MCP_URL": "http://127.0.0.1:23817/sse",
        "SHOTAI_MCP_TOKEN": "YOUR_SHOTAI_AUTH_TOKEN"
      }
    }
  }
}
```

### Cursor / Windsurf / Cline

You can use either the `stdio` bridge above (`examples/claude_desktop_config.json`) or connect directly via SSE (`examples/cursor_mcp.json`) if your client natively supports SSE + custom `Authorization` headers:

```json
{
  "mcpServers": {
    "shotai": {
      "url": "http://127.0.0.1:23817/sse",
      "transport": "sse",
      "headers": {
        "Authorization": "Bearer YOUR_SHOTAI_AUTH_TOKEN"
      }
    }
  }
}
```

---

## Safe First Prompt (Read-Only)

Start by verifying read-only access inside a single named collection:

> *"List my ShotAI collections and library statistics. Then search only the collection named 'Autumn campaign' for someone writing in a notebook and return up to 3 candidates with source video and start/end times. Do not modify or export media."*

Always inspect returned candidates against the original footage in ShotAI before editing—a semantic relevance score is a retrieval signal, not editorial confirmation.

---

## Privacy & Processing Boundary

- This bridge communicates **only** with the local `SHOTAI_MCP_URL` you specify (default `127.0.0.1:23817`) and never sends telemetry.
- In ShotAI Desktop (v1.2.0), **original video files remain on your local storage**, while AI understanding of derived visual/audio data and semantic query encoding use cloud services. Review [ShotAI Privacy and Connectivity](https://www.shotai.io/en/docs/privacy) before indexing sensitive or NDA footage.

---

## Development & Tests

```bash
npm test
```

Runs an end-to-end automated test suite against a local mock SSE MCP server verifying Bearer authentication, `--check`, and `initialize` / `tools/list` / `tools/call` stdio-to-SSE bridging.

## License

[MIT](LICENSE) © 2026 [Seeknetic](https://www.seeknetic.com)
