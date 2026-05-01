// MCP smoke test — drives the bolttx MCP server over stdio with real
// JSON-RPC and a real BoltTx API key, and reports pass/fail per tool.
//
// Run:
//   BOLTTX_API_KEY=btx_live_xxx node test/smoke.mjs
//
// Read-only by design: no transactions are actually sent on-chain. The
// send_transaction / send_batch tools are exercised with deliberately-invalid
// payloads so we verify the error path without polluting production tx_logs.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = join(__dirname, "..", "dist", "index.js");

const API_KEY = process.env.BOLTTX_API_KEY;
if (!API_KEY) {
  console.error("✗ BOLTTX_API_KEY env var is required");
  process.exit(1);
}

// ── Driver ────────────────────────────────────────────────────────────
// Spawn the MCP server, talk JSON-RPC over stdio, return parsed responses
// keyed by id. We run all requests in one session so we exercise the real
// long-lived process behavior, not a fresh start per tool.

function runSession(requests) {
  return new Promise((resolve, reject) => {
    const proc = spawn("node", [SERVER_PATH], {
      env: { ...process.env, BOLTTX_API_KEY: API_KEY },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const responses = new Map();
    let stderr = "";
    let stdoutBuf = "";

    proc.stdout.on("data", (chunk) => {
      stdoutBuf += chunk.toString();
      // JSON-RPC over stdio is line-delimited.
      let idx;
      while ((idx = stdoutBuf.indexOf("\n")) !== -1) {
        const line = stdoutBuf.slice(0, idx).trim();
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id !== undefined) responses.set(msg.id, msg);
        } catch {
          // ignore non-JSON lines
        }
      }
    });

    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    proc.on("error", reject);
    proc.on("close", () => resolve({ responses, stderr }));

    // Send all requests, then close stdin so the process exits.
    for (const req of requests) {
      proc.stdin.write(JSON.stringify(req) + "\n");
    }
    // Give the server a moment to process before closing stdin.
    setTimeout(() => proc.stdin.end(), 3000);
    // Hard timeout in case something hangs.
    setTimeout(() => {
      try {
        proc.kill();
      } catch {}
    }, 15000);
  });
}

// ── Test cases ────────────────────────────────────────────────────────
// id 1   = initialize handshake (required by MCP)
// id 2+  = tools/call
// We also send the post-init notification (no id) per MCP spec.

const requests = [
  {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "smoke-test", version: "0" },
    },
  },
  { jsonrpc: "2.0", method: "notifications/initialized", params: {} },
  {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
    params: {},
  },
  {
    jsonrpc: "2.0",
    id: 10,
    method: "tools/call",
    params: { name: "bolttx_get_my_account", arguments: {} },
  },
  {
    jsonrpc: "2.0",
    id: 11,
    method: "tools/call",
    params: { name: "bolttx_list_tip_addresses", arguments: {} },
  },
  {
    jsonrpc: "2.0",
    id: 12,
    method: "tools/call",
    params: { name: "bolttx_get_tip_amount", arguments: { plan: "starter" } },
  },
  {
    jsonrpc: "2.0",
    id: 13,
    method: "tools/call",
    params: { name: "bolttx_get_tip_amount", arguments: { plan: "whale" } },
  },
  {
    // Unknown plan — should produce a tool error from MCP, not crash.
    jsonrpc: "2.0",
    id: 14,
    method: "tools/call",
    params: {
      name: "bolttx_get_tip_amount",
      arguments: { plan: "nonexistent" },
    },
  },
  {
    // Made-up signature: backend should respond 404 → SAFE_MESSAGES catalog
    // produces a clean "Resource not found." error to the agent.
    jsonrpc: "2.0",
    id: 15,
    method: "tools/call",
    params: {
      name: "bolttx_get_status",
      arguments: {
        signature:
          "1111111111111111111111111111111111111111111111111111111111111111111111111111111111111111",
      },
    },
  },
  {
    // Invalid base64 → backend returns 400 → SAFE_MESSAGES catalog wraps it.
    // Crucially: NO real transaction is sent on-chain.
    jsonrpc: "2.0",
    id: 16,
    method: "tools/call",
    params: {
      name: "bolttx_send_transaction",
      arguments: { transaction_base64: "!!!not-base64!!!" },
    },
  },
  {
    // New endpoints tool — should return 6 regional URLs, including la/nj/fr/jp/sg.
    jsonrpc: "2.0",
    id: 17,
    method: "tools/call",
    params: { name: "bolttx_list_endpoints", arguments: {} },
  },
  {
    // New endpoints resource — same data, readable via resources/read.
    jsonrpc: "2.0",
    id: 18,
    method: "resources/read",
    params: { uri: "bolttx://endpoints" },
  },
];

// ── Assertions ────────────────────────────────────────────────────────

function pickText(resp) {
  const c = resp?.result?.content?.[0]?.text;
  return c ?? "";
}

function isToolError(resp) {
  return resp?.result?.isError === true || !!resp?.error;
}

const checks = [];
function assert(name, cond, detail = "") {
  checks.push({ name, pass: !!cond, detail });
}

// ── Run ───────────────────────────────────────────────────────────────

console.error(`▶ Spawning MCP server at ${SERVER_PATH}`);
console.error(`▶ Using API key: ${API_KEY.slice(0, 12)}…\n`);

const { responses, stderr } = await runSession(requests);

// id 1: initialize
{
  const r = responses.get(1);
  assert(
    "01 initialize handshake",
    r?.result?.protocolVersion === "2024-11-05",
    JSON.stringify(r?.result ?? r),
  );
}

// id 2: tools/list
{
  const r = responses.get(2);
  const tools = r?.result?.tools ?? [];
  assert(
    "02 tools/list returns 7 tools",
    tools.length === 7,
    `got ${tools.length}: ${tools.map((t) => t.name).join(", ")}`,
  );
  assert(
    "02 tools/list includes bolttx_list_endpoints",
    tools.some((t) => t.name === "bolttx_list_endpoints"),
    tools.map((t) => t.name).join(", "),
  );
}

// id 10: bolttx_get_my_account (real backend call)
{
  const r = responses.get(10);
  const text = pickText(r);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  assert(
    "10 get_my_account returns plan",
    parsed && typeof parsed.plan === "string",
    text.slice(0, 200),
  );
}

// id 11: bolttx_list_tip_addresses (static)
{
  const r = responses.get(11);
  const text = pickText(r);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  assert(
    "11 list_tip_addresses returns 9+ addresses",
    parsed && Array.isArray(parsed.addresses) && parsed.addresses.length >= 9,
    `addresses count: ${parsed?.addresses?.length}`,
  );
  assert(
    "11 list_tip_addresses includes recommended",
    parsed && typeof parsed.recommended === "string",
    `recommended: ${parsed?.recommended}`,
  );
}

// id 12: bolttx_get_tip_amount (starter)
{
  const r = responses.get(12);
  const text = pickText(r);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  assert(
    "12 get_tip_amount(starter) min=800000 lamports",
    parsed?.min_tip_lamports === 800000,
    `min_tip_lamports: ${parsed?.min_tip_lamports}`,
  );
}

// id 13: bolttx_get_tip_amount (whale)
{
  const r = responses.get(13);
  const text = pickText(r);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  assert(
    "13 get_tip_amount(whale) min=100000 lamports",
    parsed?.min_tip_lamports === 100000,
    `min_tip_lamports: ${parsed?.min_tip_lamports}`,
  );
}

// id 14: bolttx_get_tip_amount with bad plan → tool error
{
  const r = responses.get(14);
  assert(
    "14 get_tip_amount(nonexistent) errors cleanly",
    isToolError(r),
    pickText(r) || JSON.stringify(r),
  );
}

// id 15: bolttx_get_status with fake signature → 404 / safe message
{
  const r = responses.get(15);
  const text = pickText(r);
  // Two possible outcomes:
  //  - signature is invalid base58 length → backend 400 → "Invalid request."
  //  - signature parses but no row → backend 404 → "Resource not found."
  // Either way: must be a tool error AND must NOT contain raw SQL/internal text.
  const looksSafe =
    !text.toLowerCase().includes("select") &&
    !text.toLowerCase().includes("postgres") &&
    !text.toLowerCase().includes("sqlx");
  assert(
    "15 get_status(fake sig) returns sanitized error",
    isToolError(r) && looksSafe,
    text.slice(0, 200),
  );
}

// id 16: bolttx_send_transaction with garbage base64 → 400 / safe message
{
  const r = responses.get(16);
  const text = pickText(r);
  const looksSafe =
    !text.toLowerCase().includes("bincode") &&
    !text.toLowerCase().includes("postgres") &&
    !text.toLowerCase().includes("rust");
  assert(
    "16 send_transaction(garbage) returns sanitized error (no real tx sent)",
    isToolError(r) && looksSafe,
    text.slice(0, 200),
  );
}

// id 17: bolttx_list_endpoints
{
  const r = responses.get(17);
  const text = pickText(r);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  const regionIds = (parsed?.endpoints ?? []).map((e) => e.id);
  assert(
    "17 list_endpoints returns 6 regions incl la/nj/fr/jp/sg",
    regionIds.length === 6 &&
      ["global", "la", "nj", "fr", "jp", "sg"].every((id) =>
        regionIds.includes(id),
      ),
    `regions: ${regionIds.join(",")}`,
  );
  assert(
    "17 list_endpoints URLs use https://*.bolttx.io",
    (parsed?.endpoints ?? []).every((e) =>
      /^https:\/\/(?:[a-z]+\.)?bolttx\.io$/.test(e.url),
    ),
    JSON.stringify((parsed?.endpoints ?? []).map((e) => e.url)),
  );
}

// id 18: resources/read bolttx://endpoints
{
  const r = responses.get(18);
  const c = r?.result?.contents?.[0];
  let parsed;
  try {
    parsed = JSON.parse(c?.text ?? "");
  } catch {
    parsed = null;
  }
  assert(
    "18 resources/read bolttx://endpoints returns 6 entries",
    (parsed?.endpoints ?? []).length === 6,
    `got ${(parsed?.endpoints ?? []).length}`,
  );
}

// stderr sanity: server should log startup banner and any upstream errors
{
  assert(
    "ST stderr contains startup banner",
    stderr.includes("[bolttx-mcp]") && stderr.includes("ready"),
    stderr.split("\n").slice(0, 3).join(" | "),
  );
  assert(
    "ST stderr contains upstream error log (operator-side)",
    /upstream \d{3}/.test(stderr),
    stderr
      .split("\n")
      .filter((l) => l.includes("upstream"))
      .slice(0, 2)
      .join(" | "),
  );
}

// ── Report ────────────────────────────────────────────────────────────

let passCount = 0;
for (const c of checks) {
  const mark = c.pass ? "✓" : "✗";
  const line = `${mark} ${c.name}`;
  console.log(c.pass ? line : `${line}\n    detail: ${c.detail}`);
  if (c.pass) passCount++;
}

console.log(
  `\n${passCount}/${checks.length} checks passed${
    passCount === checks.length ? " 🎉" : ""
  }`,
);

console.log("\n─── stderr (operator-side, full) ───");
console.log(stderr.trim() || "(empty)");

process.exit(passCount === checks.length ? 0 : 1);
