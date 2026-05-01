// Static resources the MCP server exposes for the agent to read.
//
// Resources differ from tools: they're PULL-based (agent reads them when it
// decides they're relevant to the conversation), not PUSH-based action
// verbs. Perfect for "what are my options?" style questions the agent
// might otherwise try to answer from stale training data.

import type { Resource } from "@modelcontextprotocol/sdk/types.js";
import { BASE_URL, PLANS, TIP_ADDRESSES } from "./constants.js";

export const RESOURCES: Resource[] = [
  {
    uri: "bolttx://plans",
    name: "BoltTx plans",
    description:
      "All 4 BoltTx plans with their TPS budgets, minimum tips, and auto-upgrade thresholds. Read this to answer any question about pricing or rate limits.",
    mimeType: "application/json",
  },
  {
    uri: "bolttx://tip-addresses",
    name: "BoltTx tip addresses",
    description:
      "The 9 canonical BoLt1-9 vanity tip addresses. Every transaction must include a SystemProgram transfer to one of these.",
    mimeType: "application/json",
  },
  {
    uri: "bolttx://quickstart",
    name: "BoltTx quickstart",
    description:
      "Step-by-step guide for building and submitting a minimum viable BoltTx transaction from scratch. Covers the mandatory tip instruction pattern.",
    mimeType: "text/markdown",
  },
  {
    uri: "bolttx://rpc",
    name: "BoltTx as a Solana RPC endpoint",
    description:
      "How to use BoltTx as a drop-in Solana RPC URL for sendTransaction, so any existing web3.js / solders / solana-py code can route transactions through BoltTx by swapping one URL. Includes the endpoint URL shape and code snippets.",
    mimeType: "text/markdown",
  },
];

/**
 * Return the content for a requested resource URI. MCP agents call
 * `resources/read` with a URI; we look up the fixed content here.
 */
export async function readResource(uri: string): Promise<{
  uri: string;
  mimeType: string;
  text: string;
}> {
  switch (uri) {
    case "bolttx://plans":
      return {
        uri,
        mimeType: "application/json",
        text: JSON.stringify(PLANS, null, 2),
      };

    case "bolttx://tip-addresses":
      return {
        uri,
        mimeType: "application/json",
        text: JSON.stringify(
          {
            addresses: TIP_ADDRESSES,
            notes: [
              "All 9 addresses are functionally equivalent — pick any one for your transaction.",
              "A transaction MUST include a SystemProgram transfer to one of these for the tip, or it is rejected with HTTP 402.",
              "Tip amount must meet or exceed your plan's minimum (see bolttx://plans).",
            ],
          },
          null,
          2,
        ),
      };

    case "bolttx://quickstart":
      return {
        uri,
        mimeType: "text/markdown",
        text: QUICKSTART,
      };

    case "bolttx://rpc":
      return {
        uri,
        mimeType: "text/markdown",
        text: RPC_GUIDE,
      };

    default:
      throw new Error(`Unknown resource URI: ${uri}`);
  }
}

// Inline quickstart — mirrors the /docs/quickstart page but in a form
// an agent can use directly as reasoning context. Deliberately terse:
// patterns over prose.
const QUICKSTART = `# BoltTx quickstart for AI agents

## What BoltTx does
Accepts signed Solana transactions via HTTPS → delivers them through an optimized on-chain submission path → returns confirmation telemetry. No mempool exposure (anti-MEV by default), no custody, no private-key access.

## Mandatory transaction shape

Every transaction submitted to BoltTx MUST include a SystemProgram transfer
to one of the 9 BoltTx tip addresses, with amount >= the current plan's
minimum. Recommended position: LAST instruction in the transaction.

\`\`\`
tx = [
  ComputeBudgetInstruction.setComputeUnitPrice(priority_fee),  // optional
  <your actual instructions>,
  SystemProgram.transfer(from=payer, to=BOLT_TIP_ADDR, lamports=MIN_TIP),  // required
]
\`\`\`

## Standard agent workflow

1. Call \`bolttx_get_my_account\` → learn the user's current plan.
2. Call \`bolttx_get_tip_amount(plan)\` → learn the minimum tip lamports.
3. Call \`bolttx_list_tip_addresses\` → get a tip address (use the \`recommended\` field).
4. **Client builds and signs the tx locally** (MCP server NEVER signs).
5. Call \`bolttx_send_transaction(transaction_base64)\` → submit.
6. (Optional) Poll \`bolttx_get_status(signature)\` every few seconds until status=confirmed.

## Constraints
- Private keys NEVER leave the client. The MCP server only accepts already-signed base64 bytes.
- 10 API keys max per account; all keys share the same TPS and query budget.
- Hard caps: 100 txs per batch. Max signature length: 128 base58 chars.
- Status lookups are account-scoped: you cannot look up transactions that other users submitted.

## Endpoint
A single auto-routed endpoint at \`${BASE_URL}\`. BoltTx picks the fastest
landing path internally — no region selection needed.
`;

// RPC guide — shown on `resources/read bolttx://rpc`. We intentionally avoid
// putting the API key into this string (the agent may spill it into the
// transcript); we show the URL shape with a placeholder and let the client
// fill it in from its own env. For agents that DO have access to the key
// (running in the same process as this server), `rpcUrl(apiKey)` helper in
// constants.ts can produce the concrete URL.
const RPC_GUIDE = `# Using BoltTx as a Solana RPC endpoint

In addition to the MCP tools, BoltTx exposes a **Solana JSON-RPC compatible
endpoint** so any existing Solana SDK code can route \`sendTransaction\`
through BoltTx by just swapping the RPC URL — no refactor, no special
client, no signing changes.

## Endpoint URL

\`\`\`
${BASE_URL}/?api-key=<YOUR_API_KEY>
\`\`\`

Note the trailing slash and the \`api-key\` query parameter — this is the
exact shape every major Solana SDK expects when constructing an RPC
\`Connection\` / \`Client\`.

BoltTx auto-routes every request to the fastest landing path — there is no
need to pick a region.

- Auth is via the \`api-key\` query string (so it works in SDKs that don't
  expose header configuration, like @solana/web3.js's \`Connection\`).
- Supported method: **\`sendTransaction\` only**. Everything else
  (\`getAccountInfo\`, \`getLatestBlockhash\`, \`getBalance\`, …) must still go
  to a regular Solana RPC.
- Default encoding is \`base58\`. Pass \`{ "encoding": "base64" }\` in the
  second element of \`params\` to send base64-encoded bytes instead.

## curl

\`\`\`bash
curl -X POST '${BASE_URL}/?api-key=YOUR_API_KEY' \\
  -H "Content-Type: application/json" \\
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "sendTransaction",
    "params": [
      "<base64_encoded_signed_tx>",
      { "encoding": "base64" }
    ]
  }'
\`\`\`

## @solana/web3.js

\`\`\`ts
import { Connection, Transaction, SystemProgram, PublicKey } from "@solana/web3.js";

// Reads: your regular Solana RPC.
const readRpc = new Connection("https://api.mainnet-beta.solana.com");

// Sends: BoltTx. Drop-in replacement — same Connection interface.
const sendRpc = new Connection(
  "${BASE_URL}/?api-key=" + process.env.BOLTTX_API_KEY,
  "confirmed",
);

const tx = new Transaction().add(
  // ... your instructions ...
  // MANDATORY tip instruction — otherwise BoltTx rejects with 402.
  SystemProgram.transfer({
    fromPubkey: payer.publicKey,
    toPubkey: new PublicKey("BoLt1A77XnXgmLPTWFXztQ9oZRrTPuQHV7cChFCt35g6"),
    lamports: 800_000, // >= your plan's minimum (see bolttx://plans)
  }),
);
tx.recentBlockhash = (await readRpc.getLatestBlockhash()).blockhash;
tx.sign(payer);

const sig = await sendRpc.sendRawTransaction(
  tx.serialize(),
  { skipPreflight: true },
);
\`\`\`

## solana-py

\`\`\`py
from solana.rpc.api import Client
from solana.rpc.types import TxOpts

client = Client("${BASE_URL}/?api-key=" + BOLTTX_API_KEY)

# Build + sign tx exactly as before, including the mandatory tip transfer.
response = client.send_raw_transaction(
    signed_tx.serialize(),
    opts=TxOpts(skip_preflight=True),
)
print(f"Signature: {response.value}")
\`\`\`

## Rust (solana-client)

\`\`\`rust
use solana_client::nonblocking::rpc_client::RpcClient;
use solana_sdk::commitment_config::CommitmentConfig;

let rpc = RpcClient::new_with_commitment(
    "${BASE_URL}/?api-key=YOUR_API_KEY".to_string(),
    CommitmentConfig::confirmed(),
);

let signature = rpc.send_transaction(&signed_tx).await?;
\`\`\`

## Rule of thumb

- Use the **MCP tools** (\`bolttx_send_transaction\` etc.) when the agent is
  in charge end-to-end and you want it to reason about status/retry.
- Use the **RPC endpoint** when you already have Solana SDK code and just
  want BoltTx delivery without touching application code.

## Error codes

| code   | meaning |
|--------|---------|
| 401    | Missing API key |
| 402    | Tip missing or below plan minimum |
| 403    | Invalid API key, or method other than sendTransaction |
| 429    | Per-plan TPS rate limit exceeded |
| -32602 | Malformed params or un-decodable transaction |
| -32603 | Internal send failure |

## Tip requirement applies BOTH ways

The RPC path does NOT bypass the tip rule. A transaction with no
BoltTx tip transfer gets rejected with HTTP 402 regardless of whether you
used the MCP tool or the RPC endpoint.
`;
