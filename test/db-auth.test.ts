import { describe, expect, it } from "vitest";
import { createTokenProvider, entraPoolConfig } from "../src/db-auth";

const SETTINGS = { endpoint: "http://localhost:42356/msi/token", header: "hdr-secret", clientId: "client-1" };

function fakeFetch(responses: Array<{ ok?: boolean; status?: number; body: unknown }>) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const fn = async (url: string, init: { headers: Record<string, string> }) => {
    calls.push({ url, headers: init.headers });
    const r = responses[Math.min(calls.length - 1, responses.length - 1)];
    return { ok: r.ok ?? true, status: r.status ?? 200, json: async () => r.body };
  };
  return { fn, calls };
}

const inAnHour = (nowMs: number) => String(Math.floor(nowMs / 1000) + 3600);

describe("createTokenProvider", () => {
  it("asks for the right resource, identity and header", async () => {
    const f = fakeFetch([{ body: { access_token: "tok-1", expires_on: inAnHour(0) } }]);
    const get = createTokenProvider(SETTINGS, f.fn, () => 0);
    expect(await get()).toBe("tok-1");
    expect(f.calls[0].url).toContain("resource=https%3A%2F%2Fossrdbms-aad.database.windows.net");
    expect(f.calls[0].url).toContain("client_id=client-1");
    expect(f.calls[0].headers["X-IDENTITY-HEADER"]).toBe("hdr-secret");
  });

  it("reuses a token that is still fresh", async () => {
    const f = fakeFetch([{ body: { access_token: "tok-1", expires_on: inAnHour(0) } }]);
    const get = createTokenProvider(SETTINGS, f.fn, () => 0);
    await get();
    await get();
    expect(f.calls).toHaveLength(1);
  });

  it("fetches a new token once the old one is within 5 minutes of expiring", async () => {
    let now = 0;
    const f = fakeFetch([
      { body: { access_token: "tok-1", expires_on: inAnHour(0) } },
      { body: { access_token: "tok-2", expires_on: inAnHour(3_500_000) } },
    ]);
    const get = createTokenProvider(SETTINGS, f.fn, () => now);
    expect(await get()).toBe("tok-1");
    now = 3_500_000; // 100 seconds before the first token expires
    expect(await get()).toBe("tok-2");
    expect(f.calls).toHaveLength(2);
  });

  it("shares one fetch between simultaneous requests", async () => {
    const f = fakeFetch([{ body: { access_token: "tok-1", expires_on: inAnHour(0) } }]);
    const get = createTokenProvider(SETTINGS, f.fn, () => 0);
    await Promise.all([get(), get(), get()]);
    expect(f.calls).toHaveLength(1);
  });

  it("fails on an error response, without leaking the body", async () => {
    const f = fakeFetch([{ ok: false, status: 400, body: { access_token: "leaky" } }]);
    const get = createTokenProvider(SETTINGS, f.fn, () => 0);
    const err = await get().catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("HTTP 400");
    expect((err as Error).message).not.toContain("leaky");
  });

  it("fails on a malformed response", async () => {
    const f = fakeFetch([{ body: { nothing: true } }]);
    const get = createTokenProvider(SETTINGS, f.fn, () => 0);
    await expect(get()).rejects.toThrow("expected form");
  });

  it("tries again after a failure", async () => {
    const f = fakeFetch([
      { ok: false, status: 500, body: {} },
      { body: { access_token: "tok-1", expires_on: inAnHour(0) } },
    ]);
    const get = createTokenProvider(SETTINGS, f.fn, () => 0);
    await expect(get()).rejects.toThrow();
    expect(await get()).toBe("tok-1");
  });
});

describe("entraPoolConfig", () => {
  const FULL = {
    PGHOST: "psql.example.com",
    PGDATABASE: "bistro_staging",
    PGUSER: "id-booking-api-staging",
    AZURE_CLIENT_ID: "client-1",
    IDENTITY_ENDPOINT: "http://localhost/msi",
    IDENTITY_HEADER: "hdr",
  };

  it("builds a config with TLS on and a password function", () => {
    const r = entraPoolConfig(FULL);
    expect("config" in r).toBe(true);
    if (!("config" in r)) return;
    expect(r.config.host).toBe("psql.example.com");
    expect(r.config.database).toBe("bistro_staging");
    expect(r.config.user).toBe("id-booking-api-staging");
    expect(r.config.ssl).toBe(true);
    expect(typeof r.config.password).toBe("function");
  });

  it("names every missing setting and gives no config (fails closed)", () => {
    const { PGHOST, AZURE_CLIENT_ID, ...rest } = FULL;
    void PGHOST;
    void AZURE_CLIENT_ID;
    const r = entraPoolConfig(rest);
    expect("missing" in r).toBe(true);
    if ("missing" in r) expect(r.missing).toEqual(["PGHOST", "AZURE_CLIENT_ID"]);
  });

  it("treats an empty value as missing", () => {
    const r = entraPoolConfig({ ...FULL, PGUSER: "" });
    expect("missing" in r && r.missing).toEqual(["PGUSER"]);
  });
});
