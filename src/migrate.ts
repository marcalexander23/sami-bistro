import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { AppliedRow, MigrationFile, loadMigrations, planMigrations } from "./migrate-lib";

// The migration runner. Run it with:   npm run migrate -- [--apply] [--baseline 001]
//
//   (no flags)       show what WOULD run. Changes nothing.
//   --apply          run the pending migrations, one at a time, and record each.
//   --baseline 001   record 001 as already done, WITHOUT running it. For a database
//                    where someone made that change by hand. Needs --apply too.
//
// The database comes from the MIGRATE_DATABASE_URL setting (or DATABASE_URL).

const LOCK_ID = 80_002; // stops two runners working at once

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function describeTarget(url: string): string {
  // Print where we are pointing, but never the password.
  try {
    const u = new URL(url);
    return `host ${u.hostname}, database ${u.pathname.replace("/", "")}, user ${decodeURIComponent(u.username)}`;
  } catch {
    return "(could not read the connection string)";
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const baselineAt = args.indexOf("--baseline");
  const baseline = baselineAt >= 0 ? args[baselineAt + 1] : undefined;
  if (baselineAt >= 0 && !baseline) fail("--baseline needs a number, for example --baseline 001");
  if (baseline && !apply) fail("--baseline changes the database, so it needs --apply as well");

  const url = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) fail("Set MIGRATE_DATABASE_URL (or DATABASE_URL) to the database to migrate.");

  const dir = process.env.MIGRATIONS_DIR ?? join(process.cwd(), "migrations");
  const entries = readdirSync(dir).map((filename) => ({
    filename,
    sql: readFileSync(join(dir, filename), "utf8"),
  }));
  const loaded = loadMigrations(entries);
  if (loaded.errors.length > 0) fail("Problem with the migration files:\n - " + loaded.errors.join("\n - "));

  const client = new Client({ connectionString: url, connectionTimeoutMillis: 10000 });
  await client.connect();
  console.log(`Target: ${describeTarget(url)}`);

  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);

    // The notebook: which migrations has this database had?
    const exists = await client.query("SELECT to_regclass('public.schema_migrations') AS t");
    let applied: AppliedRow[] = [];
    if (exists.rows[0].t) {
      const r = await client.query("SELECT version, checksum FROM schema_migrations ORDER BY version");
      applied = r.rows;
    }

    const plan = planMigrations(loaded.files, applied);
    if (plan.errors.length > 0) fail("Stopped. The database and the folder disagree:\n - " + plan.errors.join("\n - "));

    console.log(`Already run: ${applied.length === 0 ? "none" : applied.map((a) => a.version).join(", ")}`);
    console.log(`Pending:     ${plan.pending.length === 0 ? "none" : plan.pending.map((f) => f.filename).join(", ")}`);

    let toRun: MigrationFile[] = plan.pending;
    if (baseline) {
      const target = plan.pending.find((f) => f.version === baseline);
      if (!target) fail(`Cannot baseline ${baseline}: it is not a pending migration.`);
      toRun = [target];
    }

    if (!apply) {
      console.log("\nDry run: nothing was changed. Add --apply to run the pending migrations.");
      return;
    }
    if (toRun.length === 0) {
      console.log("\nNothing to do.");
      return;
    }

    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version    text PRIMARY KEY,
      name       text NOT NULL,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);

    for (const file of toRun) {
      // Each file runs inside one transaction: it all happens, or none of it does.
      // (A few statements, such as CREATE INDEX CONCURRENTLY, can't run in a transaction.)
      await client.query("BEGIN");
      try {
        if (baseline) {
          console.log(`Recording ${file.filename} as already done (not running it)...`);
        } else {
          console.log(`Running ${file.filename}...`);
          await client.query(file.sql);
        }
        await client.query(
          "INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)",
          [file.version, file.name, file.checksum],
        );
        await client.query("COMMIT");
        console.log("  done");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        fail(`  FAILED and was rolled back: ${err instanceof Error ? err.message : "unknown error"}`);
      }
    }
  } finally {
    await client.end().catch(() => undefined);
  }
}

main().catch((err) => fail(`Migration failed: ${err instanceof Error ? err.message : "unknown error"}`));
