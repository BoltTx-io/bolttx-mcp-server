// Canonical plan / tip / address values — mirror of src/config/mod.rs in
// the BoltTx backend. If these diverge, the backend is authoritative.
//
// Kept as a plain module (not fetched at runtime) so the MCP server starts
// with zero network I/O and tools like `list_tip_addresses` are instant
// regardless of backend reachability.

export const BASE_URL = process.env.BOLTTX_BASE_URL ?? "https://bolttx.io";

// BoltTx exposes a single endpoint at https://bolttx.io. Every request is
// internally routed to the fastest landing path — no region selection
// needed.
export interface RegionEndpoint {
  /** Short key. Currently always "global". */
  readonly id: string;
  /** Human-readable label. */
  readonly label: string;
  /** Full HTTPS base URL (no trailing slash). */
  readonly url: string;
  /** True for the default entry point. */
  readonly isDefault: boolean;
}

export const REGIONS: readonly RegionEndpoint[] = [
  { id: "global", label: "BoltTx (auto-routed)", url: BASE_URL, isDefault: true },
] as const;

/**
 * Resolve a region id to its base URL. Always returns the single endpoint.
 * Kept as a function (rather than removing it) so existing v0.1.x callers
 * keep working without code changes.
 */
export function endpointForRegion(_id: string): string {
  return BASE_URL;
}

// BoltTx also exposes a Solana JSON-RPC compatible endpoint so it can be
// used as a drop-in sendTransaction RPC in any Solana SDK (@solana/web3.js,
// solders, etc.). Only the sendTransaction method is supported — use a
// regular RPC for reads (getAccountInfo, getLatestBlockhash, …). Auth is
// via the `api-key` query parameter so the URL itself is fully self-
// contained and works with libraries that don't let you set headers.
//
// The endpoint is the bare root path — `https://bolttx.io/?api-key=xxx`.
// This is what https://bolttx.io/docs/api/rpc documents, and it is what
// @solana/web3.js expects when you pass the URL to `new Connection(url)`.
export function rpcUrl(apiKey: string, _region: string = "global"): string {
  return `${BASE_URL}/?api-key=${encodeURIComponent(apiKey)}`;
}

export interface PlanInfo {
  name: string;
  sendTps: number;
  queryTps: number;
  minTipLamports: number;
  minTipSol: number;
  upgradeAtSol: number | null; // null for top tier
}

export const PLANS: Record<string, PlanInfo> = {
  starter: {
    name: "Starter",
    sendTps: 8,
    queryTps: 16,
    minTipLamports: 800_000,
    minTipSol: 0.0008,
    upgradeAtSol: 8.0,
  },
  growth: {
    name: "Growth",
    sendTps: 30,
    queryTps: 60,
    minTipLamports: 500_000,
    minTipSol: 0.0005,
    upgradeAtSol: 80.0,
  },
  pro: {
    name: "Pro",
    sendTps: 80,
    queryTps: 160,
    minTipLamports: 300_000,
    minTipSol: 0.0003,
    upgradeAtSol: 800.0,
  },
  whale: {
    name: "Whale",
    sendTps: 150,
    queryTps: 300,
    minTipLamports: 100_000,
    minTipSol: 0.0001,
    upgradeAtSol: null,
  },
};

// 9 production BoLt1-9 vanity tip addresses. A valid tx must include a
// SystemProgram transfer to ONE of these addresses meeting the user's
// plan minimum. Agents should pick one (round-robin or random) — all are
// equivalent from a delivery standpoint.
export const TIP_ADDRESSES: readonly string[] = [
  "BoLt1A77XnXgmLPTWFXztQ9oZRrTPuQHV7cChFCt35g6",
  "BoLt2zHYz1VoNbw2hoKZGaJcEXe2aNGP8EweZx1Z48wr",
  "BoLt3D1LXn3ne9t569Csq373xoau1fFbFpU6SSc6QaH2",
  "BoLt4MWGU9mQHkUzEvbfmaiDFv4DGHA4aaz3WLAAyf8G",
  "BoLt5YM7HtjWvNTe7yZYArbFLc4ZvrJBMGra4axNCwoH",
  "BoLt6TxL6NsFkYPBzRgZwbxui9WUYGRZM4NynbhBXY4n",
  "BoLt7AZCGzHGSkq5Q97vyb8nxg3nZJCUQ4Mx2tkgdYg2",
  "BoLt8TNYGrqdxMZTeg5yRdMnoWn1PghKyga8D5XxVFQ8",
  "BoLt9VAW1CprYRL13HZCWi7UYgZwVmQJZ35jFYem44Fq",
] as const;

/**
 * Pick a tip address for a new transaction. Round-robin across the 9
 * production addresses using a simple module-level counter. Random would
 * also work, but round-robin gives more predictable load distribution
 * when an agent is sending a burst of transactions in sequence.
 */
let _tipCounter = Math.floor(Math.random() * TIP_ADDRESSES.length);
export function pickTipAddress(): string {
  const addr = TIP_ADDRESSES[_tipCounter % TIP_ADDRESSES.length]!;
  _tipCounter += 1;
  return addr;
}
