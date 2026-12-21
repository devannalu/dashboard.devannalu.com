// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const ctx = { params: Promise.resolve({ path: ["workspaces", "w", "files"] }) };
const MINUTE = 60_000;

/** `fetch` que nunca responde: só termina quando o proxy desiste. */
const hanging = () =>
  vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("abortado")))));

describe("proxy /api: limites de tempo", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("API sem resposta em 15 s vira 502", async () => {
    vi.stubGlobal("fetch", hanging());
    const pending = GET(new Request("http://localhost/api/x"), ctx);
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await pending).status).toBe(502);
  });

  it("download em andamento não é cortado depois de 15 s", async () => {
    const fetchFn = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() => Promise.resolve(new Response("arquivo")));
    vi.stubGlobal("fetch", fetchFn);
    const res = await GET(new Request("http://localhost/api/x"), ctx);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(fetchFn.mock.calls[0]![1].signal!.aborted).toBe(false);
    expect(await res.text()).toBe("arquivo");
  });

  it("envio de arquivo tem até 5 minutos", async () => {
    const fetchFn = hanging();
    vi.stubGlobal("fetch", fetchFn);
    const form = new FormData();
    form.append("file", new Blob(["x"]), "x.zip");
    const pending = POST(new Request("http://localhost/api/x", { method: "POST", body: form }), ctx);
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    expect(fetchFn.mock.calls[0]![1].signal!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1 * MINUTE);
    expect((await pending).status).toBe(502);
  });

  it("quem cancela o download cancela também a busca na API", async () => {
    const fetchFn = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() => Promise.resolve(new Response("arquivo")));
    vi.stubGlobal("fetch", fetchFn);
    const client = new AbortController();
    await GET(new Request("http://localhost/api/x", { signal: client.signal }), ctx);
    client.abort();
    expect(fetchFn.mock.calls[0]![1].signal!.aborted).toBe(true);
  });
});
