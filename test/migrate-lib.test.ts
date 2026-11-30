import { describe, expect, it } from "vitest";
import { checksum, loadMigrations, parseFilename, planMigrations } from "../src/migrate-lib";

const sql1 = "CREATE TABLE a (id int);";
const sql2 = "ALTER TABLE a ADD COLUMN note text;";

describe("parseFilename", () => {
  it("reads the number and the name from 001_create_bookings.sql", () => {
    expect(parseFilename("001_create_bookings.sql")).toEqual({ version: "001", name: "create_bookings" });
  });
  it("refuses names that don't follow the pattern", () => {
    for (const bad of ["create_bookings.sql", "1_x.sql", "001-x.sql", "001_x.txt", "001_.sql", "001_Bad Name.sql"]) {
      expect(parseFilename(bad)).toBeNull();
    }
  });
});

describe("checksum", () => {
  it("is the same for the same text and different when one character changes", () => {
    expect(checksum(sql1)).toBe(checksum(sql1));
    expect(checksum(sql1)).not.toBe(checksum(sql1 + " "));
  });
});

describe("loadMigrations", () => {
  it("sorts by number, whatever order the folder lists them", () => {
    const r = loadMigrations([
      { filename: "010_c.sql", sql: "c" },
      { filename: "002_b.sql", sql: sql2 },
      { filename: "001_a.sql", sql: sql1 },
    ]);
    expect(r.errors).toEqual([]);
    expect(r.files.map((f) => f.version)).toEqual(["001", "002", "010"]);
  });
  it("refuses two files with the same number", () => {
    const r = loadMigrations([
      { filename: "002_b.sql", sql: sql1 },
      { filename: "002_c.sql", sql: sql2 },
    ]);
    expect(r.errors.join(" ")).toMatch(/002/);
  });
  it("refuses a .sql file with a badly formed name instead of skipping it quietly", () => {
    const r = loadMigrations([{ filename: "oops.sql", sql: sql1 }]);
    expect(r.errors.join(" ")).toMatch(/oops\.sql/);
  });
  it("ignores files that aren't .sql (a README, say)", () => {
    const r = loadMigrations([{ filename: "README.md", sql: "x" }, { filename: "001_a.sql", sql: sql1 }]);
    expect(r.errors).toEqual([]);
    expect(r.files).toHaveLength(1);
  });
  it("refuses an empty migration", () => {
    const r = loadMigrations([{ filename: "001_a.sql", sql: "  \n " }]);
    expect(r.errors.join(" ")).toMatch(/empty/i);
  });
});

describe("planMigrations", () => {
  const { files } = loadMigrations([
    { filename: "001_a.sql", sql: sql1 },
    { filename: "002_b.sql", sql: sql2 },
  ]);

  it("on a new database, everything is pending, in order", () => {
    const p = planMigrations(files, []);
    expect(p.errors).toEqual([]);
    expect(p.pending.map((f) => f.version)).toEqual(["001", "002"]);
  });
  it("skips what has already run", () => {
    const p = planMigrations(files, [{ version: "001", checksum: checksum(sql1) }]);
    expect(p.pending.map((f) => f.version)).toEqual(["002"]);
  });
  it("has nothing to do when everything has run (safe to repeat)", () => {
    const p = planMigrations(files, [
      { version: "001", checksum: checksum(sql1) },
      { version: "002", checksum: checksum(sql2) },
    ]);
    expect(p.errors).toEqual([]);
    expect(p.pending).toEqual([]);
  });
  it("stops if a file was edited after it ran", () => {
    const p = planMigrations(files, [{ version: "001", checksum: checksum("something else") }]);
    expect(p.errors.join(" ")).toMatch(/001.*changed/i);
    expect(p.pending).toEqual([]);
  });
  it("stops if the database has run a migration that is not in the folder", () => {
    const p = planMigrations(files, [{ version: "007", checksum: "x" }]);
    expect(p.errors.join(" ")).toMatch(/007/);
    expect(p.pending).toEqual([]);
  });
  it("stops if a new file is numbered lower than one that already ran", () => {
    const p = planMigrations(files, [{ version: "002", checksum: checksum(sql2) }]);
    expect(p.errors.join(" ")).toMatch(/001.*(before|lower|order)/i);
    expect(p.pending).toEqual([]);
  });
});
