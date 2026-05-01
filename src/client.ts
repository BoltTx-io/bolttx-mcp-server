// Thin HTTP client for the BoltTx REST API, used by every tool handler.
//
// Design notes:
// - Pure fetch, no extra dependency. Node 18+ ships `fetch` globally.
// - Auth is always via Authorization header (not URL query) because these
//   calls originate server-side from the user's own machine; header is
//   slightly safer (won't land in referrer logs if the agent forwards a URL).
// - Errors are normalized to a fixed catalog before reaching the LLM. We do
//   NOT forward raw backend bodies, because they can carry SQL fragments,
//   internal field names, host names, or schema details that end up in the
//   agent transcript (and from there in third-party logs / training data).
//   Full backend detail is logged to stderr for the operator instead.

import { BASE_URL } from "./constants.js";

// Stable, user-safe messages keyed by HTTP status. Anything not in this map
// degrades to a generic message — by design. The goal is "agent always sees
// the same set of strings", so we never leak fresh internal vocabulary.
const SAFE_MESSAGES: Record<number, string> = {
  400: "Invalid request.",
  401: "Invalid or expired API key.",
  402: "Tip is below the minimum required for your plan.",
  403: "Operation not allowed on your plan.",
  404: "Resource not found.",
  408: "Request timed out. Please retry.",
  409: "Conflict. The request could not be completed in the current state.",
  413: "Payload too large.",
  422: "Request rejected by validation.",
  429: "Rate limit exceeded. Please retry later.",
  500: "BoltTx service temporarily unavailable.",
  502: "BoltTx service temporarily unavailable.",
  503: "Service unavailable. Please retry later.",
  504: "Request timed out. Please retry.",
};

export class BoltTxClient {
  private readonly apiKey: string;

  constructor(apiKey: string) {
    if (!apiKey) {
      throw new Error(
        "BoltTx MCP server requires BOLTTX_API_KEY. Set it in your MCP config:\n" +
          '  "env": { "BOLTTX_API_KEY": "btx_live_xxx" }'
      );
    }
    this.apiKey = apiKey;
  }

  /**
   * POST /v1/send — submit a single base64-encoded signed transaction.
   * Returns the raw response body (already includes `success`, `signature`, `error`).
   */
  async sendTransaction(
    transactionBase64: string,
    options?: { skip_preflight?: boolean; max_retries?: number; anti_mev?: boolean },
  ): Promise<unknown> {
    return this.post("/v1/send", {
      transaction: transactionBase64,
      options: options ?? {},
    });
  }

  /** POST /v1/send/batch — up to 100 txs per call. */
  async sendBatch(transactionsBase64: string[]): Promise<unknown> {
    if (transactionsBase64.length === 0) {
      throw new Error("Batch must contain at least 1 transaction.");
    }
    if (transactionsBase64.length > 100) {
      throw new Error("Batch size capped at 100 per request.");
    }
    return this.post("/v1/send/batch", { transactions: transactionsBase64 });
  }

  /** GET /v1/status/:signature — BoltTx delivery telemetry for a tx you submitted. */
  async getStatus(signature: string): Promise<unknown> {
    return this.get(`/v1/status/${encodeURIComponent(signature)}`);
  }

  /**
   * GET /v1/account — introspect the current API key's account
   * (plan, cumulative tip, TPS budget, etc.). This endpoint authenticates
   * via the Bearer API key (not the dashboard JWT), which is exactly what
   * we have in the MCP server context.
   */
  async getMyAccount(): Promise<unknown> {
    return this.get("/v1/account");
  }

  // ────────────────────────────────────────────────────────────────────
  // Internals
  // ────────────────────────────────────────────────────────────────────

  private async post(path: string, body: unknown): Promise<unknown> {
    const res = await fetch(`${BASE_URL}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    return parseResponse(res, path);
  }

  private async get(path: string): Promise<unknown> {
    const res = await fetch(`${BASE_URL}${path}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${this.apiKey}` },
    });
    return parseResponse(res, path);
  }
}

/**
 * Parse a fetch Response. On error, throw a sanitized message from the
 * SAFE_MESSAGES catalog — never the raw backend body. The full body
 * (which may include SQL fragments, internal field names, etc.) is logged
 * to stderr for the operator but never reaches the agent transcript.
 */
async function parseResponse(res: Response, path: string): Promise<unknown> {
  const text = await res.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    // Operator-side log: full detail for debugging, stays on this machine.
    // stderr (not stdout) — MCP uses stdout for the JSON-RPC channel.
    const bodyStr =
      typeof body === "string" ? body : JSON.stringify(body);
    console.error(
      `[bolttx-mcp] ${res.status} ${path}: ${bodyStr.slice(0, 500)}`,
    );
    // Agent-side message: safe, stable, no internal vocabulary.
    const safe = SAFE_MESSAGES[res.status] ?? "Request failed.";
    throw new Error(`BoltTx ${res.status}: ${safe}`);
  }
  return body;
}
