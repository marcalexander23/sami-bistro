// Create a Postgres login for a managed identity, and make it a member of bistro_api.
//
// Run once per environment, by the Entra admin of the Postgres server:
//   $env:PGHOST = "psql-sami-bistro-k4q.postgres.database.azure.com"
//   $env:PGUSER = "marc@bashai.io"
//   node scripts/db-login.mjs id-booking-api-staging
//
// It signs in with a short-lived Entra token from `az` (no password), and
// connects to the "postgres" database, because logins belong to the whole server.
// It never prints the token.

import { execSync } from "node:child_process";
import pg from "pg";

const name = process.argv[2];
const host = process.env.PGHOST;
const user = process.env.PGUSER;

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!name || !/^[a-z][a-z0-9-]{2,62}$/.test(name)) {
  fail("Give the identity name, for example: node scripts/db-login.mjs id-booking-api-staging");
}
if (!host || !user) fail("Set PGHOST (the server address) and PGUSER (your Entra admin name) first.");

// The command is fixed text, so nothing typed by a user reaches the shell.
// (shell: true is needed on Windows, where az is az.cmd.)
let token;
try {
  token = execSync("az account get-access-token --resource-type oss-rdbms --query accessToken -o tsv", {
    encoding: "utf8",
    shell: true,
  }).trim();
} catch {
  fail("Could not get a token from az. Run `az login` and try again.");
}
if (!token) fail("az returned an empty token.");

const client = new pg.Client({
  host,
  user,
  password: token,
  database: "postgres",
  port: 5432,
  ssl: true,
  connectionTimeoutMillis: 10000,
});

try {
  await client.connect();
  console.log(`Connected to ${host} as ${user}`);

  const exists = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [name]);
  if (exists.rowCount > 0) {
    console.log(`Login "${name}" already exists. Skipping creation.`);
  } else {
    await client.query("SELECT * FROM pgaadauth_create_principal($1, false, false)", [name]);
    console.log(`Created login "${name}".`);
  }

  // The name was checked against a strict pattern above, so quoting it here is safe.
  await client.query(`GRANT bistro_api TO "${name}"`);
  console.log(`Granted bistro_api to "${name}".`);

  const check = await client.query("SELECT pg_has_role($1, 'bistro_api', 'member') AS member", [name]);
  console.log(`Member of bistro_api: ${check.rows[0].member}`);
} catch (err) {
  fail(`Failed: ${err instanceof Error ? err.message : "unknown error"}`);
} finally {
  await client.end().catch(() => undefined);
}
