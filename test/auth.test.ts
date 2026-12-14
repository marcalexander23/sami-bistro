import { describe, expect, it } from "vitest";
import request from "supertest";
import { createSign, generateKeyPairSync } from "node:crypto";
import { createHandler, PROTECTED_ROUTES, PUBLIC_ROUTES } from "../src/app";
import { Jwk, KeyLookup, createKeyLookup, verifyToken } from "../src/auth";
import { BookingStore } from "../src/bookings";

const TENANT = "11111111-1111-1111-1111-111111111111";
const AUD = "api://sami-bistro-test";
const NOW = new Date("2026-12-01T09:00:00Z");
const NOW_S = Math.floor(NOW.getTime() / 1000);

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk: Jwk = { ...(pair.publicKey.export({ format: "jwk" }) as object), kid: "k1" } as Jwk;
const lookup: KeyLookup = async (kid) => (kid === "k1" ? jwk : null);
const settings = { tenantId: TENANT, audience: AUD };

function sign(claims: Record<string, unknown>, opts: { key?: typeof pair.privateKey; kid?: string; alg?: string } = {}): string {
  const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = enc({ alg: opts.alg ?? "RS256", kid: opts.kid ?? "k1", typ: "JWT" });
  const body = enc({
    iss: `https://login.microsoftonline.com/${TENANT}/v2.0`, aud: AUD, exp: NOW_S + 3600, nbf: NOW_S - 10,
    oid: "user-1", roles: [], ...claims,
  });
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(opts.key ?? pair.privateKey).toString("base64url");
  return `${head}.${body}.${sig}`;
}

describe("verifyToken", () => {
  const check = (t: string) => verifyToken(t, settings, lookup, NOW_S);
  it("accepts a good token and returns its known roles", async () => {
    const c = await check(sign({ roles: ["Manager", "Wizard"] }));
    expect(c).toEqual({ subject: "user-1", roles: ["Manager"] });
  });
  it("accepts a v1-style issuer for our tenant", async () => {
    expect(await check(sign({ iss: `https://sts.windows.net/${TENANT}/` }))).not.toBeNull();
  });
  it("refuses a token signed with a different key", async () => {
    expect(await check(sign({}, { key: other.privateKey }))).toBeNull();
  });
  it("refuses a tampered payload", async () => {
    const [h, , s] = sign({ roles: [] }).split(".");
    const forged = Buffer.from(JSON.stringify({ iss: `https://login.microsoftonline.com/${TENANT}/v2.0`, aud: AUD, exp: NOW_S + 3600, oid: "x", roles: ["Manager"] })).toString("base64url");
    expect(await check(`${h}.${forged}.${s}`)).toBeNull();
  });
  it("refuses the wrong audience", async () => {
    expect(await check(sign({ aud: "api://something-else" }))).toBeNull();
  });
  it("refuses the wrong tenant", async () => {
    expect(await check(sign({ iss: "https://login.microsoftonline.com/22222222-2222-2222-2222-222222222222/v2.0" }))).toBeNull();
  });
  it("refuses an expired token, but allows a few seconds of clock drift", async () => {
    expect(await check(sign({ exp: NOW_S - 120 }))).toBeNull();
    expect(await check(sign({ exp: NOW_S - 10 }))).not.toBeNull();
  });
  it("refuses a token that is not valid yet", async () => {
    expect(await check(sign({ nbf: NOW_S + 600 }))).toBeNull();
  });
  it("refuses alg none and other algorithms", async () => {
    expect(await check(sign({}, { alg: "none" }))).toBeNull();
    expect(await check(sign({}, { alg: "HS256" }))).toBeNull();
  });
  it("refuses an unknown key id and malformed tokens", async () => {
    expect(await check(sign({}, { kid: "nope" }))).toBeNull();
    expect(await check("not-a-token")).toBeNull();
    expect(await check("a.b.c")).toBeNull();
  });
  it("refuses a token with no subject", async () => {
    expect(await check(sign({ oid: undefined, sub: undefined }))).toBeNull();
  });
});

describe("createKeyLookup", () => {
  it("fetches keys once and caches them", async () => {
    let calls = 0;
    const l = createKeyLookup(TENANT, async () => { calls++; return { ok: true, json: async () => ({ keys: [jwk] }) }; }, () => 1_000_000);
    expect(await l("k1")).toEqual(jwk);
    expect(await l("k1")).toEqual(jwk);
    expect(calls).toBe(1);
  });
  it("returns null for an unknown key id", async () => {
    const l = createKeyLookup(TENANT, async () => ({ ok: true, json: async () => ({ keys: [jwk] }) }), () => 1_000_000);
    expect(await l("zzz")).toBeNull();
  });
});

// A store with plenty of room, and one that is full at 19:30.
const openStore: BookingStore = { insert: async () => {}, seatsTaken: async () => 0 };
const app = (auth: boolean, store: BookingStore | null = openStore) =>
  createHandler({
    getStore: () => store, now: () => NOW,
    auth: auth ? { settings, lookupKey: lookup } : { settings: null, lookupKey: async () => null },
  });
const QUERY = "/api/availability?date=2026-12-04&time=19:30&party_size=4";
const as = (roles: string[]) => `Bearer ${sign({ roles })}`;

describe("permission table for GET /api/availability", () => {
  const cases: [string, string | null, number][] = [
    ["logged out", null, 401],
    ["garbage token", "Bearer abc.def.ghi", 401],
    ["Customer", as(["Customer"]), 403],
    ["Waiter", as(["Waiter"]), 403],
    ["Manager", as(["Manager"]), 403],
    ["no roles", as([]), 403],
    ["BookingAgent", as(["BookingAgent"]), 200],
  ];
  for (const [who, header, status] of cases) {
    it(`${who} gets ${status}`, async () => {
      const r = request(app(true)).get(QUERY);
      if (header) r.set("Authorization", header);
      expect((await r).status).toBe(status);
    });
  }
  it("refuses everyone (503) when sign-in settings are missing", async () => {
    const res = await request(app(false)).get(QUERY).set("Authorization", as(["BookingAgent"]));
    expect(res.status).toBe(503);
  });
});

describe("route lists", () => {
  it("public pages still work with no sign-in", async () => {
    expect((await request(app(true)).get("/health")).status).toBe(200);
    expect((await request(app(true)).get("/menu")).status).toBe(200);
    expect((await request(app(true)).get("/book")).status).toBe(200);
  });
  it("no route is in both lists", () => {
    for (const k of Object.keys(PROTECTED_ROUTES)) expect(PUBLIC_ROUTES).not.toContain(k);
  });
  it("an unlisted path is 404, not served", async () => {
    expect((await request(app(true)).get("/api/secret")).status).toBe(404);
  });
});

describe("availability answers", () => {
  const agent = { Authorization: as(["BookingAgent"]) };
  it("says yes when there is room", async () => {
    const res = await request(app(true)).get(QUERY).set(agent);
    expect(res.body).toEqual({ available: true, alternatives: [] });
  });
  it("says no and offers up to 3 nearby times when full at 19:30", async () => {
    const full: BookingStore = {
      insert: async () => {},
      seatsTaken: async (startsAt) => (startsAt.toISOString() === "2026-12-04T18:30:00.000Z" ? 40 : 0),
    };
    const res = await request(app(true, full)).get(QUERY).set(agent);
    expect(res.body.available).toBe(false);
    expect(res.body.alternatives).toEqual(["19:00", "20:00", "18:30"]);
  });
  it("refuses a party over 6 even though the booking page allows 12", async () => {
    const res = await request(app(true)).get("/api/availability?date=2026-12-04&time=19:30&party_size=8").set(agent);
    expect(res.status).toBe(400);
  });
  it("refuses a past date and a bad shape with 400", async () => {
    expect((await request(app(true)).get("/api/availability?date=2026-11-01&time=19:30&party_size=2").set(agent)).status).toBe(400);
    expect((await request(app(true)).get("/api/availability?date=x&time=y&party_size=z").set(agent)).status).toBe(400);
  });
  it("returns no customer details", async () => {
    const res = await request(app(true)).get(QUERY).set(agent);
    expect(Object.keys(res.body).sort()).toEqual(["alternatives", "available"]);
  });
});
