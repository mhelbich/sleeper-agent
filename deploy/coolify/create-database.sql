-- One-time setup on the shared Coolify Postgres 16, run as the `postgres` superuser.
-- Creates the bot's own role and database (docs/adr/0001); no superuser rights for the bot.
--
--   PW=$(openssl rand -hex 24); echo "$PW"   # hex: no characters that need URL-encoding
--   psql -U postgres -v ON_ERROR_STOP=1 -v pw="$PW" -f deploy/coolify/create-database.sql
--
-- Through the Coolify Postgres container instead of a local psql:
--   docker exec -i <postgres-container> psql -U postgres -v ON_ERROR_STOP=1 -v pw="$PW" \
--     < deploy/coolify/create-database.sql
--
-- Then, in Coolify:
--   DATABASE_URL=postgres://sleeper_agent:<PW>@<postgres-host>:5432/sleeper_agent
--   (<postgres-host>: the Postgres resource's UUID, as in its "Postgres URL (internal)")

\if :{?pw}
\else
  \echo 'Missing the password. Run with: psql -v pw=... -f deploy/coolify/create-database.sql'
  \quit
\endif

-- Connection limit: the bot's pool (5) plus the one-shot migrate job, with headroom. The
-- instance is shared with other projects, so this also caps what a runaway bot can take.
CREATE ROLE sleeper_agent LOGIN PASSWORD :'pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION
  CONNECTION LIMIT 10;

-- Owning the database is enough for migrations: they create the `drizzle` schema and the
-- tables in `public` (owned by pg_database_owner on Postgres 15+).
CREATE DATABASE sleeper_agent OWNER sleeper_agent;
REVOKE ALL ON DATABASE sleeper_agent FROM PUBLIC;

\echo 'Created role and database sleeper_agent.'
