import type { PoolConfig } from "pg";

// Signing in to Postgres with the app's managed identity instead of a password.
//
// Azure Container Apps gives the program two settings, IDENTITY_ENDPOINT and
// IDENTITY_HEADER. Asking that local address for a token returns a short-lived
// one (about an hour) that Postgres accepts as the password. No secret is stored.

const RESOURCE = "https://ossrdbms-aad.database.windows.net";
const REFRESH_BEFORE_MS = 5 * 60 * 1000; // fetch a new token 5 minutes before it expires

export interface TokenSettings {
  endpoint: string;
  header: string;
  clientId: string; // the app carries two identities, so we say which one to use
}

type FetchLike = (url: string, init: { headers: Record<string, string> }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export function createTokenProvider(
  settings: TokenSettings,
  fetchFn: FetchLike = fetch as unknown as FetchLike,
  now: () => number = () => Date.now(),
): () => Promise<string> {
  let cached: { token: string; expiresAt: number } | null = null;
  let inFlight: Promise<string> | null = null;

  async function refresh(): Promise<string> {
    const url =
      `${settings.endpoint}?resource=${encodeURIComponent(RESOURCE)}` +
      `&api-version=2019-08-01&client_id=${encodeURIComponent(settings.clientId)}`;
    const res = await fetchFn(url, { headers: { "X-IDENTITY-HEADER": settings.header } });
    // Never put the response body in an error: it could contain the token.
    if (!res.ok) throw new Error(`Could not get a database token (HTTP ${res.status})`);
    const body = (await res.json()) as { access_token?: unknown; expires_on?: unknown };
    const token = body.access_token;
    const expiresOn = Number(body.expires_on); // seconds since 1970
    if (typeof token !== "string" || token === "" || !Number.isFinite(expiresOn)) {
      throw new Error("The token response was not in the expected form");
    }
    cached = { token, expiresAt: expiresOn * 1000 };
    return token;
  }

  return async () => {
    if (cached && now() < cached.expiresAt - REFRESH_BEFORE_MS) return cached.token;
    // Two requests at once share one fetch.
    inFlight ??= refresh().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
}

// Builds the connection settings from the environment, or returns null (and the
// caller refuses to serve) if anything needed is missing. Fails closed.
//
//   DB_AUTH=entra                 turns this mode on. Anything else uses DATABASE_URL.
//   PGHOST, PGDATABASE            where to connect
//   PGUSER                        the identity's name, e.g. id-booking-api-staging
//   AZURE_CLIENT_ID               that identity's client id
//   IDENTITY_ENDPOINT/_HEADER     set by Azure itself
export function entraPoolConfig(
  env: Record<string, string | undefined>,
  fetchFn?: FetchLike,
): { config: PoolConfig } | { missing: string[] } {
  const needed = ["PGHOST", "PGDATABASE", "PGUSER", "AZURE_CLIENT_ID", "IDENTITY_ENDPOINT", "IDENTITY_HEADER"];
  const missing = needed.filter((k) => !env[k]);
  if (missing.length > 0) return { missing };
  return {
    config: {
      host: env.PGHOST,
      database: env.PGDATABASE,
      user: env.PGUSER,
      port: 5432,
      ssl: true,
      // pg calls this for each new connection, so expired tokens are never reused.
      password: createTokenProvider(
        { endpoint: env.IDENTITY_ENDPOINT!, header: env.IDENTITY_HEADER!, clientId: env.AZURE_CLIENT_ID! },
        fetchFn,
      ),
    },
  };
}
