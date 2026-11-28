import { createHash } from "node:crypto";

// The decision-making part of the migration runner. Pure functions only:
// no database, no files, no clock. The runner (migrate.ts) feeds them data.

export interface MigrationFile {
  version: string; // "001"
  name: string; // "create_bookings"
  filename: string;
  sql: string;
  checksum: string; // fingerprint of the SQL text
}

export interface AppliedRow {
  version: string;
  checksum: string;
}

// File names look like 001_create_bookings.sql: three digits, an underscore,
// then lowercase words joined with underscores.
const NAME_PATTERN = /^(\d{3})_([a-z0-9_]+)\.sql$/;

export function parseFilename(filename: string): { version: string; name: string } | null {
  const m = NAME_PATTERN.exec(filename);
  return m ? { version: m[1], name: m[2] } : null;
}

// A fingerprint of the SQL. If someone edits a file after it has run, the
// fingerprint no longer matches the one the database recorded.
export function checksum(sql: string): string {
  return createHash("sha256").update(sql).digest("hex");
}

export function loadMigrations(entries: { filename: string; sql: string }[]): {
  files: MigrationFile[];
  errors: string[];
} {
  const errors: string[] = [];
  const files: MigrationFile[] = [];
  const seen = new Map<string, string>();

  for (const e of entries) {
    if (!e.filename.endsWith(".sql")) continue; // a README or similar
    const parsed = parseFilename(e.filename);
    if (!parsed) {
      errors.push(`${e.filename}: name must look like 001_describe_the_change.sql`);
      continue;
    }
    if (e.sql.trim() === "") {
      errors.push(`${e.filename}: the file is empty`);
      continue;
    }
    const clash = seen.get(parsed.version);
    if (clash) {
      errors.push(`Two files share the number ${parsed.version}: ${clash} and ${e.filename}`);
      continue;
    }
    seen.set(parsed.version, e.filename);
    files.push({ ...parsed, filename: e.filename, sql: e.sql, checksum: checksum(e.sql) });
  }

  files.sort((a, b) => a.version.localeCompare(b.version));
  return { files, errors };
}

// Works out what still has to run. Any sign that the database and the folder
// disagree is an error, and nothing is returned as pending: stop and look.
export function planMigrations(
  files: MigrationFile[],
  applied: AppliedRow[],
): { pending: MigrationFile[]; errors: string[] } {
  const errors: string[] = [];
  const byVersion = new Map(files.map((f) => [f.version, f]));
  const appliedVersions = new Set(applied.map((a) => a.version));

  for (const a of applied) {
    const file = byVersion.get(a.version);
    if (!file) {
      errors.push(`The database has run migration ${a.version}, but there is no such file in the folder`);
    } else if (file.checksum !== a.checksum) {
      errors.push(`${file.filename} has changed since it was run. Never edit a migration that has run: add a new file instead`);
    }
  }

  const pending = files.filter((f) => !appliedVersions.has(f.version));
  const highestApplied = applied.map((a) => a.version).sort().pop();
  if (highestApplied) {
    for (const f of pending) {
      if (f.version < highestApplied) {
        errors.push(`${f.filename} is new but numbered before ${highestApplied}, which has already run (wrong order)`);
      }
    }
  }

  return errors.length > 0 ? { pending: [], errors } : { pending, errors };
}
