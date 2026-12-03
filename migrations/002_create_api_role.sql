-- Migration 002: a limited database role for the booking API.
--
-- "bistro_api" is a group role: it cannot log in itself. It holds the
-- permissions the booking API needs, and nothing more. Each environment's
-- managed identity (for example id-booking-api-staging) is made a member of
-- it by hand, once, by the Entra admin. See infra/README.md.
--
-- The API may read and add bookings and change their status.
-- It may NOT delete rows, change the table's structure, or touch the
-- migration history table.

-- Roles belong to the whole server, not one database, so staging and prod
-- share the name. Create it only if it is not there yet.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bistro_api') THEN
    CREATE ROLE bistro_api NOLOGIN;
  END IF;
END
$$;

-- Grants belong to one database, so each database gets its own.
GRANT USAGE ON SCHEMA public TO bistro_api;
GRANT SELECT, INSERT, UPDATE ON bookings TO bistro_api;
