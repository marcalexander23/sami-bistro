import { Pool, PoolConfig } from "pg";
import { entraPoolConfig } from "./db-auth";
import { BookingStore, DuplicateReferenceError, NewBookingRow, SlotFullError, fitsCapacity } from "./bookings";

let pool: Pool | null = null;

// An arbitrary fixed number that names the "bookings" lock.
const LOCK_ID = 80_001;

// Two ways to connect, chosen by the DB_AUTH setting:
//   (not set)       the DATABASE_URL secret, which has the password inside it.
//   DB_AUTH=entra   the app's managed identity, with no password (see db-auth.ts).
// If what the chosen way needs is missing we return null, and the caller
// refuses the request (fails closed).
export function getBookingStore(): BookingStore | null {
  if (!pool) {
    let config: PoolConfig;
    if (process.env.DB_AUTH === "entra") {
      const result = entraPoolConfig(process.env);
      if ("missing" in result) {
        console.error(`Database login by identity is not configured. Missing: ${result.missing.join(", ")}`);
        return null;
      }
      config = result.config;
    } else {
      const url = process.env.DATABASE_URL;
      if (!url) return null;
      config = { connectionString: url };
    }
    pool = new Pool({ ...config, max: 5, connectionTimeoutMillis: 10000 });
    // An idle connection dropping must not crash the whole app.
    pool.on("error", (err) => console.error("Database pool error:", err.message));
  }
  const p = pool;
  return {
    async seatsTaken(startsAt: Date, endsAt: Date): Promise<number> {
      const r = await p.query(
        `SELECT COALESCE(SUM(party_size), 0)::int AS seats
           FROM bookings
          WHERE status <> 'cancelled' AND starts_at < $2 AND ends_at > $1`,
        [startsAt, endsAt],
      );
      return r.rows[0].seats;
    },
    async insert(row: NewBookingRow, capacity: number): Promise<void> {
      const client = await p.connect();
      try {
        await client.query("BEGIN");
        // One restaurant, one lock: two people booking at the same moment take
        // turns, so both can't see "36 seats taken" and both squeeze in.
        // The lock is released automatically at COMMIT or ROLLBACK.
        await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_ID]);
        // Seats already held by any non-cancelled booking whose sitting overlaps this one.
        const taken = await client.query(
          `SELECT COALESCE(SUM(party_size), 0)::int AS seats
             FROM bookings
            WHERE status <> 'cancelled' AND starts_at < $2 AND ends_at > $1`,
          [row.startsAt, row.endsAt],
        );
        if (!fitsCapacity(taken.rows[0].seats, row.partySize, capacity)) {
          throw new SlotFullError();
        }
        // Values go in as $1, $2... parameters, never glued into the SQL text.
        await client.query(
          `INSERT INTO bookings (reference, token_hash, name, phone, party_size, starts_at, ends_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [row.reference, row.tokenHash, row.name, row.phone, row.partySize, row.startsAt, row.endsAt],
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        // 23505 is Postgres's code for "unique rule broken".
        if ((err as { code?: string }).code === "23505") throw new DuplicateReferenceError();
        throw err;
      } finally {
        client.release();
      }
    },
  };
}
