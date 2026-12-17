import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateApi, listModels } from "../server/enhance/api";
import type { ApiConnection } from "../shared/connection";

const { lookup, https } = vi.hoisted(() => ({ lookup: vi.fn(), https: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup }));
vi.mock("node:https", () => ({ request: https }));

const key = "fixture-only-credential";
const signal = new AbortController().signal;
const stdin = "示例输入";
const answer = '{"type":"ready","prompt":"你好"}';
const received = vi.fn();
let reply: (response: ServerResponse) => void;
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  received(req.method, req.url, req.headers, body);
  reply(res);
});
const api: ApiConnection = {
  type: "api", baseUrl: "", model: "example", protocol: "responses", credential: "session", auth: "bearer",
};
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture port");
  api.baseUrl = "http://127.0.0.1:" + address.port;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
beforeEach(() => {
  vi.resetAllMocks();
  https.mockImplementation(() => { throw new Error("No external requests"); });
  reply = (res) => res.end(JSON.stringify({ output_text: answer }));
});

describe("enhancer API", () => {
  it("posts Responses input, extracting only output text across blocks", async () => {
    reply = (res) => res.end(JSON.stringify({ output: [
      { type: "reasoning" }, { type: "message", content: [
        { type: "refusal", text: "ignored" }, { type: "output_text", text: answer.slice(0, 5) },
        { type: "output_text", text: answer.slice(5) },
      ] },
    ] }));
    await expect(generateApi(api, key, stdin, signal)).resolves.toBe(answer);
    const [method, path, headers, body] = received.mock.calls[0];
    expect([method, path]).toEqual(["POST", "/v1/responses"]);
    expect(headers.authorization).toBe("Bearer " + key);
    expect(headers["x-api-key"]).toBeUndefined();
    expect(JSON.parse(body)).toEqual({ model: api.model, input: stdin, store: false });
  });

  it("preserves a chat gateway prefix and unwraps a JSON code fence", async () => {
    const c = { ...api, protocol: "chat" as const, baseUrl: api.baseUrl + "/tenant/chat/completions" };
    reply = (res) => res.end(JSON.stringify({ choices: [{ message: { content: "```json\n" + answer + "\n```" } }] }));
    await expect(generateApi(c, key, stdin, signal)).resolves.toBe(answer);
    const [, path, , body] = received.mock.calls[0];
    expect(path).toBe("/tenant/chat/completions");
    expect(JSON.parse(body)).toEqual({ model: api.model, messages: [{ role: "user", content: stdin }] });
  });

  it("uses Messages headers for both generation and optional model discovery without a model", async () => {
    const c: ApiConnection = { ...api, protocol: "messages", auth: "x-api-key", baseUrl: api.baseUrl + "/v1" };
    reply = (res) => res.end(JSON.stringify({ content: [{ type: "thinking", text: "ignored" }, { type: "text", text: answer }] }));
    await expect(generateApi(c, key, stdin, signal)).resolves.toBe(answer);
    reply = (res) => res.end(JSON.stringify({ data: [null, {}, { id: "a" }, { id: "a" }, { id: key }, { id: "b" }] }));
    await expect(listModels({ ...c, model: "" }, key, signal)).resolves.toEqual(["a", "b"]);
    for (const [, , headers] of received.mock.calls) {
      expect(headers.authorization).toBeUndefined();
      expect(headers["x-api-key"]).toBe(key);
      expect(headers["anthropic-version"]).toBe("2023-06-01");
    }
    expect(received.mock.calls[0][1]).toBe("/v1/messages");
    expect(JSON.parse(received.mock.calls[0][3])).toEqual({
      model: api.model, messages: [{ role: "user", content: stdin }], max_tokens: expect.any(Number),
    });
    expect(received.mock.calls[1]).toEqual(["GET", "/v1/models", expect.any(Object), ""]);
  });

  it("keeps a complete endpoint credential off sibling routes at the HTTP boundary", async () => {
    const c = { ...api, baseUrl: api.baseUrl + "/v1/responses/" };
    await expect(listModels(c, key, signal)).rejects.toThrow(/manually/);
    await expect(generateApi({ ...c, protocol: "chat" }, key, stdin, signal)).rejects.toThrow(/protocol/);
    expect(received).not.toHaveBeenCalled();
    await expect(generateApi(c, key, stdin, signal)).resolves.toBe(answer);
    expect(received).toHaveBeenCalledTimes(1);
    expect(received.mock.calls[0][1]).toBe("/v1/responses");
  });

  it("rejects missing inputs before sending and keeps optional listing errors separate", async () => {
    await expect(generateApi({ ...api, model: "" }, key, stdin, signal)).rejects.toThrow(/model/i);
    await expect(listModels(api, "", signal)).rejects.toThrow(/key/i);
    expect(received).not.toHaveBeenCalled();
    await expect(listModels(api, key, signal)).rejects.toThrow(/manually/);
    await expect(generateApi(api, key, stdin, signal)).resolves.toBe(answer);
  });

  it("never follows redirects, exposes upstream diagnostics or returns a reflected key", async () => {
    reply = (res) => res.writeHead(302, { Location: "/other" }).end(key);
    await expect(generateApi(api, key, stdin, signal)).rejects.toThrow(/redirect/);
    expect(received).toHaveBeenCalledTimes(1);
    for (const body of [key, JSON.stringify({ error: key }), JSON.stringify({ output_text: key })]) {
      reply = (res) => res.end(body);
      const pending = generateApi(api, key, stdin, signal);
      await expect(pending).rejects.toThrow(/^The API returned (invalid JSON|no usable text)/);
      await expect(pending).rejects.not.toThrow(key);
    }
  });

  it.each([
    [400, /protocol.*model/i], [401, /key.*authentication/i], [402, /billing/i], [403, /permissions/i],
    [404, /base URL/i], [413, /shorten/i], [429, /rate limit/i], [503, /retry/i], [504, /timed out/i],
  ] as const)("gives a safe actionable hint for HTTP %i", async (status, hint) => {
    reply = (res) => res.writeHead(status, key).end("private upstream text " + key);
    const pending = generateApi(api, key, stdin, signal);
    await expect(pending).rejects.toThrow("HTTP " + status);
    await expect(pending).rejects.toThrow(hint);
    await expect(pending).rejects.not.toThrow(/private upstream|fixture-only-credential/);
  });

  it("suggests manual entry when the gateway lacks model discovery", async () => {
    reply = (res) => res.writeHead(404, key).end(key);
    await expect(listModels(api, key, signal)).rejects.toThrow(/HTTP 404.*manually/);
  });

  it("caps streamed data and cancels open responses", async () => {
    reply = (res) => { res.write("x"); res.end("x".repeat(1024 * 1024)); };
    await expect(listModels(api, key, signal)).rejects.toThrow(/too large/);
    const active = new AbortController();
    reply = (res) => res.write("partial");
    const pending = generateApi(api, key, stdin, active.signal);
    await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(2));
    active.abort();
    await expect(pending).rejects.toThrow(/cancelled/);
    await expect(listModels(api, key, active.signal)).rejects.toThrow(/cancelled/);
    expect(received).toHaveBeenCalledTimes(2);
  });
});

describe("enhancer network boundaries", () => {
  it.each([
    ["ENOTFOUND", /DNS.*hostname/], ["ETIMEDOUT", /timed out/], ["ECONNREFUSED", /refused.*port/],
    ["ERR_TLS_CERT_ALTNAME_INVALID", /TLS.*certificate/], ["UNKNOWN", /daemon network/],
  ] as const)("classifies %s without exposing network diagnostics", async (code, hint) => {
    lookup.mockRejectedValueOnce(Object.assign(new Error("private network text " + key), { code }));
    const pending = listModels({ ...api, baseUrl: "https://api.example" }, key, signal);
    await expect(pending).rejects.toThrow(hint);
    await expect(pending).rejects.not.toThrow(/private network|fixture-only-credential/);
    expect(https).not.toHaveBeenCalled();
  });

  it.each([
    "http://public.example", "http://2130706433", "https://[::ffff:127.0.0.1]", "https://169.254.169.254",
    "https://100.100.100.200", "https://10.0.0.1", "https://192.168.1.1", "https://[fd00:ec2::254]",
    "https://[fe80::1]", "https://[::ffff:10.0.0.1]", "https://example.invalid?token=unused",
  ])("refuses %s", async (baseUrl) => {
    await expect(listModels({ ...api, baseUrl }, key, signal)).rejects.toThrow();
    expect(https).not.toHaveBeenCalled();
    expect(received).not.toHaveBeenCalled();
  });

  it("rejects mixed answers, and pins a single approved DNS lookup while retaining the host", async () => {
    const remote = { ...api, baseUrl: "https://api.example" };
    lookup.mockResolvedValueOnce([{ address: "8.8.8.8", family: 4 }, { address: "172.16.0.1", family: 4 }]);
    await expect(listModels(remote, key, signal)).rejects.toThrow();
    expect(https).not.toHaveBeenCalled();
    lookup.mockReset().mockResolvedValueOnce([{ address: "127.0.0.1", family: 4 }])
      .mockResolvedValue([{ address: "10.0.0.1", family: 4 }]);
    const baseUrl = api.baseUrl.replace("127.0.0.1", "localhost");
    await expect(generateApi({ ...api, baseUrl }, key, stdin, signal)).resolves.toBe(answer);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(received.mock.calls[0][2].host).toBe(new URL(baseUrl).host);
  });

  it("keeps the HTTPS hostname and uses only the approved IP when the socket resolves it", async () => {
    const approved = { address: "8.8.8.8", family: 4 };
    lookup.mockResolvedValueOnce([approved]).mockResolvedValue([{ address: "169.254.169.254", family: 4 }]);
    https.mockImplementation(() => { throw new Error(key); });
    await expect(listModels({ ...api, baseUrl: "https://api.example" }, key, signal)).rejects.toThrow(/^Cannot reach the API/);
    const [url, options] = https.mock.calls[0];
    expect(url.hostname).toBe("api.example");
    expect(options.agent).toBe(false);
    const resolved = vi.fn();
    options.lookup(url.hostname, { all: true }, resolved);
    expect(resolved).toHaveBeenCalledWith(null, [approved]);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("bounds stalled DNS and honors cancellation during lookup", async () => {
    lookup.mockImplementation(() => new Promise(() => {}));
    const remote = { ...api, baseUrl: "https://api.example" };
    const active = new AbortController();
    const pending = listModels(remote, key, active.signal);
    active.abort();
    await expect(pending).rejects.toThrow(/cancelled/);
    vi.useFakeTimers();
    try {
      const deadline = expect(listModels(remote, key, signal)).rejects.toThrow(/timed out/);
      await vi.advanceTimersByTimeAsync(10_000);
      await deadline;
      expect(https).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
});
