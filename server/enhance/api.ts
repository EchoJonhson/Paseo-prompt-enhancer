import { endpointUrl, type ApiConnection } from "../../shared/connection";
import { oauthFetch } from "../mcp-oauth-network";

// Only local hints and numeric status codes can leave this adapter. Even the
// HTTP status text and network errors may contain a URL or reflected key.
function statusHint(status: number, models: boolean) {
  if (status === 401) return "Check the API key and authentication header.";
  if (status === 403) return "Check the key's permissions for this endpoint and model.";
  if (status === 402) return "Check the provider's billing and available credits.";
  if (status === 408 || status === 504) return "The API timed out. Retry later.";
  if (status === 429) return "Rate limit or quota reached. Wait before retrying or check your quota.";
  if (status >= 500) return "The API service is unavailable. Retry later.";
  if (models) return "Check the model list endpoint or enter the model manually.";
  if (status === 413) return "Shorten the prompt and retry.";
  return "Check the API base URL, protocol and model ID.";
}

function networkHint(error: unknown) {
  const code = (error as NodeJS.ErrnoException)?.code ?? "";
  const message = error instanceof Error ? error.message : "";
  if (code === "ETIMEDOUT" || message.includes("timed out")) return "API request timed out. Check connectivity and retry.";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "API DNS lookup failed. Check the hostname and daemon network.";
  if (code === "ECONNREFUSED") return "API connection refused. Check the port and whether the service is running.";
  if (/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) return "API TLS verification failed. Check the hostname and certificate chain.";
  if (message.includes("redirect")) return "API redirects are not allowed. Enter the final endpoint directly.";
  if (message.includes("size limit")) return "API response is too large. Try a smaller response.";
  if (message.includes("private or reserved")) return "Private API destinations are blocked. Use public HTTPS or explicit loopback.";
  return "Cannot reach the API. Check the endpoint and daemon network.";
}

async function request(c: ApiConnection, key: string, signal: AbortSignal, body?: object) {
  if (!/^[!-~]{1,8192}$/.test(key)) throw new Error("Provide a valid API key.");
  const url = endpointUrl(c, !body);
  // URL normalization may replace a complete suffix. Never send credentials
  // outside the path entered by the caller, even on the same origin.
  const base = new URL(c.baseUrl).pathname.replace(/\/+$/, "");
  const target = new URL(url).pathname;
  if (target !== base && !target.startsWith(base + "/")) {
    throw new Error(body ? "Check the protocol for this endpoint." : "This endpoint is restricted. Enter the model manually.");
  }
  // OAuth exempts its configured server from the LAN ban. Never grant that
  // exemption to user input. Only a literal loopback authority gets local access.
  const local = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(c.baseUrl.trim());
  const send = oauthFetch(local ? "http://127.0.0.1" : "https://0.0.0.0", {
    timeoutMs: body ? 30_000 : 10_000, maxResponseBytes: 512 * 1024,
  });
  const headers: Record<string, string> = { accept: "application/json" };
  if (c.auth === "x-api-key") headers["x-api-key"] = key;
  else headers.authorization = "Bearer " + key;
  if (c.protocol === "messages") headers["anthropic-version"] = "2023-06-01";
  if (body) headers["content-type"] = "application/json";

  let response;
  try {
    response = await send(url, { method: body ? "POST" : "GET", headers, body: JSON.stringify(body), signal, redirect: "error" });
  } catch (error) {
    if (signal.aborted) throw new Error("API request cancelled.");
    throw new Error(networkHint(error));
  }
  if (!response.ok) throw new Error(`API request failed (HTTP ${response.status}). ${statusHint(response.status, !body)}`);
  // Parse errors can contain excerpts of the server body, including reflected credentials.
  try { return await response.json() as Record<string, unknown> | null; }
  catch { throw new Error("The API returned invalid JSON. Check the endpoint and protocol."); }
}

function textParts(parts: unknown, type: string): string {
  return Array.isArray(parts) ? parts.filter((p) => p?.type === type && typeof p.text === "string").map((p) => p.text).join("") : "";
}

export async function generateApi(c: ApiConnection, key: string, stdin: string, signal: AbortSignal): Promise<string> {
  const { protocol, model } = c;
  if (!model.trim()) throw new Error("Choose an API model.");
  const messages = [{ role: "user", content: stdin }];
  const body = protocol === "responses" ? { model, input: stdin, store: false }
    : protocol === "messages" ? { model, messages, max_tokens: 8192 } : { model, messages };
  const data = await request(c, key, signal, body);
  let text: unknown;
  if (protocol === "responses") {
    text = data?.output_text;
    if (!text && Array.isArray(data?.output)) {
      text = data.output.map((item) => textParts(item?.content, "output_text")).join("");
    }
  } else if (protocol === "chat") {
    const content = Array.isArray(data?.choices) ? data.choices[0]?.message?.content : null;
    text = typeof content === "string" ? content : textParts(content, "text");
  } else {
    text = textParts(data?.content, "text");
  }
  const result = typeof text === "string" ? text.trim().replace(/^```(?:json)?([\s\S]*)```$/i, "$1").trim() : "";
  if (data?.error || !result || result.includes(key)) {
    throw new Error("The API returned no usable text. Check the protocol and model.");
  }
  return result;
}

export async function listModels(c: ApiConnection, key: string, signal: AbortSignal): Promise<string[]> {
  const data = await request(c, key, signal);
  if (data?.error || !Array.isArray(data?.data)) throw new Error("Model listing is unavailable. Enter a model manually.");
  const ids = new Set<string>();
  for (const entry of data.data) {
    const id = typeof entry?.id === "string" ? entry.id.trim() : "";
    if (id && id.length <= 256 && !/[\0\r\n]/.test(id) && !/^sk-/i.test(id) && !id.includes(key)) ids.add(id);
    if (ids.size === 500) break;
  }
  return [...ids];
}
