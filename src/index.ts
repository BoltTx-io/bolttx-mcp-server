#!/usr/bin/env node
// @bolttx/mcp-server — stdio-transport MCP server for BoltTx.
//
// Run via `npx @bolttx/mcp-server`. Reads BOLTTX_API_KEY from env.
//
// This is the binary entry point. MCP-compatible agents spawn this process
// when they start, speak JSON-RPC over
// stdin/stdout, and receive the tool/resource registry on startup.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

import { BoltTxClient } from "./client.js";
import { TOOLS, dispatchTool } from "./tools.js";
import { RESOURCES, readResource } from "./resources.js";

const SERVER_NAME = "@bolttx/mcp-server";
const SERVER_VERSION = "0.1.0";

async function main() {
  const apiKey = process.env.BOLTTX_API_KEY ?? "";
  // Instantiate eagerly so misconfiguration surfaces immediately at
  // startup — not deferred to the first tool call (where the error would
  // look like a transient bug instead of a setup problem).
  const client = new BoltTxClient(apiKey);

  const server = new Server(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    },
  );

  // ── Tools ──────────────────────────────────────────────────────────
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args } = req.params;
    try {
      const text = await dispatchTool(name, (args ?? {}) as Record<string, unknown>, client);
      return {
        content: [{ type: "text", text }],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        isError: true,
        content: [{ type: "text", text: msg }],
      };
    }
  });

  // ── Resources ──────────────────────────────────────────────────────
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: RESOURCES,
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
    const { uri } = req.params;
    const { mimeType, text } = await readResource(uri);
    return {
      contents: [{ uri, mimeType, text }],
    };
  });

  // ── Transport ──────────────────────────────────────────────────────
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // Intentionally no console.log — stdio IS the MCP transport, logging to
  // stdout would corrupt the protocol. Agents expect pure JSON-RPC on
  // stdout. Debug output goes to stderr only.
  console.error(
    `[bolttx-mcp] ${SERVER_NAME}@${SERVER_VERSION} ready — tools: ${TOOLS.length}, resources: ${RESOURCES.length}`,
  );
}

main().catch((err) => {
  console.error("[bolttx-mcp] fatal:", err);
  process.exit(1);
});
