// Tool definitions & handlers for the BoltTx MCP server.
//
// Each tool is (a) a JSON-schema description the agent reads to know
// when/how to call it, and (b) a handler that executes the call and
// returns a JSON response.
//
// Design principle: each tool does ONE thing. Composition is up to the
// agent. We give the agent enough building blocks that a sentence like
// "send 0.1 SOL to <addr> with minimum tip" decomposes into:
//   1. bolttx_get_my_account    → learn current plan
//   2. bolttx_list_tip_addresses → pick a tip address
// (the agent then builds + signs the tx locally, because MCP servers
// MUST NEVER handle private keys)
//   3. bolttx_send_transaction   → submit base64 signed tx
//   4. bolttx_get_status          → confirm landing

import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { BoltTxClient } from "./client.js";
import { BASE_URL, PLANS, TIP_ADDRESSES, pickTipAddress } from "./constants.js";

// ──────────────────────────────────────────────────────────────────────
// Tool schemas
//
// These are the JSON schemas the MCP client sees
// in `tools/list`. Keep `description` informative but concise — the agent
// uses this text to decide *when* to call the tool. Be specific about what
// this tool does NOT do (e.g. "does NOT sign; client must sign locally").
// ──────────────────────────────────────────────────────────────────────

export const TOOLS: Tool[] = [
  {
    name: "bolttx_get_my_account",
    description:
      "Get the current account's plan, cumulative tip, TPS budget, and upgrade progress. Call this first in a new conversation so you know which tip minimum to use when building a transaction.",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "bolttx_list_tip_addresses",
    description:
      "Return the 9 canonical BoltTx tip addresses (BoLt1-9 vanity). Every transaction submitted through BoltTx MUST include a SystemProgram transfer to ONE of these addresses with an amount >= the plan's minimum tip. Caller picks any one — all are functionally equivalent. For convenience, a `recommended` field names a single address via round-robin.",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "bolttx_get_tip_amount",
    description:
      "Return the minimum tip amount (in lamports AND SOL) for a given plan. Use this right before building a transaction to pick the correct tip size. Prefer calling bolttx_get_my_account first to learn your plan, then pass that plan name here.",
    inputSchema: {
      type: "object",
      properties: {
        plan: {
          type: "string",
          enum: ["starter", "growth", "pro", "whale"],
          description: "Plan name. Case-insensitive.",
        },
      },
      required: ["plan"],
    },
  },
  {
    name: "bolttx_send_transaction",
    description:
      "Submit a single fully-signed transaction to BoltTx for on-chain delivery. The transaction MUST already be signed by the client (this tool does NOT sign — it never sees private keys) AND MUST include a SystemProgram transfer to one of the BoltTx tip addresses meeting the plan minimum. Returns `{success, signature, slot}` on 200.",
    inputSchema: {
      type: "object",
      properties: {
        transaction_base64: {
          type: "string",
          description:
            "Base64-encoded serialized VersionedTransaction (or legacy Transaction) bytes. Must be signed locally before calling this tool.",
        },
        skip_preflight: {
          type: "boolean",
          description:
            "Skip Solana's preflight simulation. Default true (recommended for speed; if you want safety re-enable).",
        },
        max_retries: {
          type: "integer",
          minimum: 0,
          maximum: 10,
          description:
            "Max retry count if on-chain delivery fails. Default 3.",
        },
      },
      required: ["transaction_base64"],
    },
  },
  {
    name: "bolttx_send_batch",
    description:
      "Submit up to 100 pre-signed transactions concurrently. Each transaction must be independently valid (correct tip, correct signature). Returns per-tx status. Use this when you have many transactions ready at once — one batch call is both faster and cheaper in TPS budget than 100 sequential sends.",
    inputSchema: {
      type: "object",
      properties: {
        transactions_base64: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          maxItems: 100,
          description:
            "Array of base64-encoded signed transaction bytes. 1..100 items.",
        },
      },
      required: ["transactions_base64"],
    },
  },
  {
    name: "bolttx_get_status",
    description:
      "Look up BoltTx delivery telemetry for a transaction signature. Returns `{signature, status, submitted_at, confirmed_at, latency_ms, slot, api_key_name}`. `api_key_name` is the user-chosen alias of the API key that submitted the tx (NOT the key itself) — useful for telling the user which of their keys sent this. Only returns transactions submitted through YOUR account's API keys — returns 404 for signatures sent via other services or other BoltTx users. This is NOT a general on-chain status query; use your own Solana RPC for commitment level / error details.",
    inputSchema: {
      type: "object",
      properties: {
        signature: {
          type: "string",
          description: "Base58-encoded Solana transaction signature.",
        },
      },
      required: ["signature"],
    },
  },
];

// ──────────────────────────────────────────────────────────────────────
// Tool dispatcher
//
// A single function that routes `tools/call` requests to the right
// handler. Returning `{content: [{type:"text", text: JSON}]}` is the MCP
// convention — agents unwrap this and render it however they want.
// ──────────────────────────────────────────────────────────────────────

export async function dispatchTool(
  name: string,
  args: Record<string, unknown>,
  client: BoltTxClient,
): Promise<string> {
  switch (name) {
    case "bolttx_get_my_account": {
      const acct = await client.getMyAccount();
      return JSON.stringify(acct, null, 2);
    }

    case "bolttx_list_tip_addresses": {
      return JSON.stringify(
        {
          addresses: TIP_ADDRESSES,
          recommended: pickTipAddress(),
          note: "Include a SystemProgram transfer to ONE of these addresses in your transaction. Any of the 9 works — 'recommended' just round-robins for load distribution.",
        },
        null,
        2,
      );
    }

    case "bolttx_get_tip_amount": {
      const planName = String(args.plan ?? "").toLowerCase();
      const plan = PLANS[planName];
      if (!plan) {
        throw new Error(
          `Unknown plan '${args.plan}'. Valid: starter, growth, pro, whale.`,
        );
      }
      return JSON.stringify(
        {
          plan: plan.name,
          min_tip_lamports: plan.minTipLamports,
          min_tip_sol: plan.minTipSol,
          send_tps: plan.sendTps,
          query_tps: plan.queryTps,
          upgrade_at_cumulative_sol: plan.upgradeAtSol,
        },
        null,
        2,
      );
    }

    case "bolttx_send_transaction": {
      const tx = String(args.transaction_base64 ?? "");
      if (!tx) throw new Error("transaction_base64 is required.");
      const options: Record<string, unknown> = {};
      if (typeof args.skip_preflight === "boolean")
        options.skip_preflight = args.skip_preflight;
      if (typeof args.max_retries === "number")
        options.max_retries = args.max_retries;
      const out = await client.sendTransaction(tx, options);
      return JSON.stringify(out, null, 2);
    }

    case "bolttx_send_batch": {
      const txs = args.transactions_base64;
      if (!Array.isArray(txs) || txs.length === 0) {
        throw new Error("transactions_base64 must be a non-empty array.");
      }
      const out = await client.sendBatch(txs as string[]);
      return JSON.stringify(out, null, 2);
    }

    case "bolttx_get_status": {
      const sig = String(args.signature ?? "");
      if (!sig) throw new Error("signature is required.");
      const out = await client.getStatus(sig);
      // We forward `api_key_name` (the user-chosen alias) through to the
      // agent so multi-key users can tell which key sent each tx. The
      // alias is NOT the key itself — it carries no auth power. Users who
      // dislike exposing alias text to LLM transcripts can simply rename
      // their keys to neutral labels ("k1", "main") in the dashboard.
      return JSON.stringify(out, null, 2);
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
