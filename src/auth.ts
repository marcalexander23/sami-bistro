import { createPublicKey, createVerify } from "node:crypto";
import type { IncomingMessage } from "node:http";

// Checking who is calling the API. A caller sends "Authorization: Bearer <token>",
// where the token is a signed JWT issued by Entra. We check four things, and any
// failure means "not logged in":
//   1. the signature matches one of Entra's published public keys (RS256 only)
//   2. the issuer is our tenant
//   3. the audience is this API
//   4. the token has not expired (and is not from the future)
// Then the roles inside the token say what the caller may do.

export const ROLES = ["Customer", "BookingAgent", "Manager", "Waiter"] as const;
export type Role = (typeof ROLES)[number];

export interface AuthSettings {
  tenantId: string;
  audience: string; // e.g. "api://<app id>" or the app's client id
}

export interface Caller {
  subject: string; // the token's "oid" (object id), else "sub"
  roles: Role[];
}

export interface Jwk {
  kty: string;
  kid?: string;
  n?: string;
  e?: string;
}

// Returns the public key for a key id, or null if unknown. Injected so tests
// need no network.
export type KeyLookup = (kid: string) => Promise<Jwk | null>;

const CLOCK_SKEW_SECONDS = 60;

// Reads the settings, or returns null if either is missing (callers then refuse
// every protected request: fail closed).
export function authSettingsFromEnv(env: NodeJS.ProcessEnv): AuthSettings | null {
  const tenantId = env.AUTH_TENANT_ID?.trim();
  const audience = env.AUTH_AUDIENCE?.trim();
  if (!tenantId || !audience) return null;
  return { tenantId, audience };
}

function decodePart(part: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// Returns the caller, or null for anything wrong with the token. The reason is
// deliberately not returned: the response never explains why.
export async function verifyToken(
  token: string,
  settings: AuthSettings,
  lookupKey: KeyLookup,
  nowSeconds: number,
): Promise<Caller | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const header = decodePart(parts[0]);
  const claims = decodePart(parts[1]);
  if (!header || !claims) return null;

  // Only RS256. This refuses "alg: none" and the key-confusion tricks.
  if (header.alg !== "RS256" || typeof header.kid !== "string") return null;

  let jwk: Jwk | null;
  try {
    jwk = await lookupKey(header.kid);
  } catch {
    return null;
  }
  if (!jwk || jwk.kty !== "RSA") return null;

  try {
    const key = createPublicKey({ key: jwk as never, format: "jwk" });
    const ok = createVerify("RSA-SHA256")
      .update(`${parts[0]}.${parts[1]}`)
      .verify(key, Buffer.from(parts[2], "base64url"));
    if (!ok) return null;
  } catch {
    return null;
  }

  // Entra issues v2 tokens (login.microsoftonline.com) or v1 tokens (sts.windows.net).
  const issuers = [
    `https://login.microsoftonline.com/${settings.tenantId}/v2.0`,
    `https://sts.windows.net/${settings.tenantId}/`,
  ];
  if (typeof claims.iss !== "string" || !issuers.includes(claims.iss)) return null;
  const aud = claims.aud;
  if (aud !== settings.audience) return null;

  const exp = claims.exp;
  if (typeof exp !== "number" || nowSeconds > exp + CLOCK_SKEW_SECONDS) return null;
  const nbf = claims.nbf;
  if (typeof nbf === "number" && nowSeconds < nbf - CLOCK_SKEW_SECONDS) return null;

  const subject = typeof claims.oid === "string" ? claims.oid : typeof claims.sub === "string" ? claims.sub : null;
  if (!subject) return null;

  // Unknown role names are ignored, never trusted.
  const rawRoles = Array.isArray(claims.roles) ? claims.roles : [];
  const roles = rawRoles.filter((r): r is Role => (ROLES as readonly string[]).includes(r as string));
  return { subject, roles };
}

// Fetches Entra's public keys for the tenant, cached for an hour.
export function createKeyLookup(
  tenantId: string,
  fetchFn: (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }> = fetch as never,
  now: () => number = () => Date.now(),
): KeyLookup {
  let keys: Jwk[] = [];
  let fetchedAt = 0;
  const url = `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/discovery/v2.0/keys`;

  async function load(): Promise<void> {
    const res = await fetchFn(url);
    if (!res.ok) throw new Error("Could not fetch signing keys");
    const body = (await res.json()) as { keys?: Jwk[] };
    keys = Array.isArray(body.keys) ? body.keys : [];
    fetchedAt = now();
  }

  return async (kid) => {
    const fresh = now() - fetchedAt < 3_600_000;
    let found = fresh ? keys.find((k) => k.kid === kid) : undefined;
    // Unknown key id: refresh at most once a minute, in case Entra rotated keys.
    if (!found && now() - fetchedAt > 60_000) {
      await load();
      found = keys.find((k) => k.kid === kid);
    }
    return found ?? null;
  };
}

export function bearerToken(req: IncomingMessage): string | null {
  const h = req.headers.authorization;
  if (typeof h !== "string") return null;
  const m = /^Bearer ([A-Za-z0-9._~+/-]+)$/.exec(h);
  return m ? m[1] : null;
}
