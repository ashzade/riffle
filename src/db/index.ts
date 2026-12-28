import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import * as schema from './schema.ts';

// Load .env HERE, not only in server.ts: ESM evaluates all imports before the
// importing module's body, so server.ts's dotenv.config() runs AFTER this
// module — and the SQL_HOST check below would see an empty env and silently
// disable the whole database layer in local development.
// (Idempotent if server.ts loads it again; override matches server.ts.)
dotenv.config({ override: true, quiet: true });

declare global {
  var _postgresPool: Pool | undefined;
}

/**
 * No-op stand-in for the drizzle `db` handle, used when no database is
 * configured (see below). Every chained call (`db.insert(x).values(...)...`)
 * returns the proxy itself, and `await`-ing it resolves to an empty result
 * set (`[]`), so all persistence code paths run harmlessly.
 */
function createNoopDb(): any {
  const noop: any = new Proxy(function noopQuery() {}, {
    get(_target, prop) {
      if (prop === 'then') {
        // `await <query chain>` resolves to an empty result set
        return (resolve: (v: unknown) => void) => resolve([]);
      }
      if (prop === Symbol.toPrimitive) return () => '';
      return noop;
    },
    apply() {
      return noop;
    },
    construct() {
      return noop;
    },
  });
  return noop;
}

/**
 * Connection budget for the whole process.
 *
 * Supabase's Supavisor pooler runs in *session* mode for this project, which
 * hard-caps clients at `pool_size` (15) — and a Render blue-green deploy
 * overlaps the old and the new instance, so the two processes compete for the
 * same 15 slots. With `max: 10` per process the second instance got
 * `EMAXCONNSESSION: max clients reached in session mode` on its very first
 * query and crashed before binding a port (failed deploy dep-dc0rafuc6qcc73bseld0).
 * A handful of connections is plenty for this app (single free instance,
 * mostly in-memory reads), so keep the default small and tunable.
 */
const SQL_POOL_MAX = Math.max(1, Number(process.env.SQL_POOL_MAX) || 4);

function parseTimeoutMs(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1000 ? n : fallback;
}

/**
 * Resolve Postgres timeout settings from env (defaults tuned for Render →
 * Supabase Supavisor session mode: long enough to survive cold TLS handshakes
 * and avoid dropping warm connections between quiet requests, short enough to
 * release pooler slots promptly on rolling deploys).
 */
export function readPoolTimeouts(env: NodeJS.ProcessEnv = process.env): {
  queryTimeoutMs: number;
  connectionTimeoutMs: number;
  idleTimeoutMs: number;
} {
  return {
    queryTimeoutMs: parseTimeoutMs(env.SQL_QUERY_TIMEOUT_MS, 30_000),
    connectionTimeoutMs: parseTimeoutMs(env.SQL_CONNECTION_TIMEOUT_MS, 20_000),
    idleTimeoutMs: parseTimeoutMs(env.SQL_IDLE_TIMEOUT_MS, 30_000),
  };
}

/** Per-query ceiling so a wedged pooler can never hang boot forever. */
const {
  queryTimeoutMs: SQL_QUERY_TIMEOUT_MS,
  connectionTimeoutMs: SQL_CONNECTION_TIMEOUT_MS,
  idleTimeoutMs: SQL_IDLE_TIMEOUT_MS,
} = readPoolTimeouts();

/** certs/supabase-ca-certificate.crt at the repo root, resolved from this module. */
function bundledSslCaPath(): string | undefined {
  try {
    const p = fileURLToPath(new URL('../../certs/supabase-ca-certificate.crt', import.meta.url));
    return fs.existsSync(p) ? p : undefined;
  } catch {
    return undefined;
  }
}

export const createPool = () => {
  if (!global._postgresPool) {
    // Supabase (and most managed Postgres) requires TLS for remote
    // connections. Auto-enabled for Supabase hosts; SQL_SSL=true/false
    // overrides.
    //
    // GA: verify the server certificate instead of disabling validation.
    // When SQL_SSL_CA is set (path to the Supabase root CA bundle), use it;
    // otherwise fall back to Node's default trust store.
    const isSupabase = /supabase\.com/.test(process.env.SQL_HOST || '');
    const sslEnabled = process.env.SQL_SSL
      ? process.env.SQL_SSL === 'true'
      : isSupabase;
    let ssl: { rejectUnauthorized: boolean; ca?: string | string[] } | undefined;
    if (sslEnabled) {
      // Explicit SQL_SSL_CA wins. Without it, prefer the CA bundle shipped in
      // certs/ — Supabase's chain is not in every system trust store, and the
      // pooler has been observed to serve chains whose intermediate differs by
      // edge. So the bundle is MERGED with the system roots, not substituted:
      // trusting only the bundle reintroduces SELF_SIGNED_CERT_IN_CHAIN
      // intermittently.
      const caPath = process.env.SQL_SSL_CA || bundledSslCaPath();
      if (caPath) {
        try {
          ssl = { rejectUnauthorized: true, ca: [...tls.rootCertificates, fs.readFileSync(caPath, 'utf8')] };
        } catch (err) {
          if (process.env.SQL_SSL_CA) throw err; // operator asked for this CA: fail loudly
          console.error(`[DB] bundled CA unreadable (${caPath}); falling back to system trust store`);
          ssl = { rejectUnauthorized: true };
        }
      } else {
        ssl = { rejectUnauthorized: true };
      }
    }

    global._postgresPool = new Pool({
      host: process.env.SQL_HOST,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      ssl,
      max: SQL_POOL_MAX,
      keepAlive: true,
      connectionTimeoutMillis: SQL_CONNECTION_TIMEOUT_MS,
      // Reap idle clients well before Supavisor's multi-minute idle cutoff so
      // we don't hand a query a dead socket and rolling deploys still free
      // session slots promptly, while keeping sockets warm across bursts.
      idleTimeoutMillis: SQL_IDLE_TIMEOUT_MS,
      allowExitOnIdle: true,
      query_timeout: SQL_QUERY_TIMEOUT_MS,
      statement_timeout: SQL_QUERY_TIMEOUT_MS,
    });

    global._postgresPool.on('error', (err) => {
      const code = (err as { code?: string })?.code;
      const msg = err?.message || String(err);
      const isTransientIdleDrop =
        code === 'ECONNRESET' ||
        code === '57P01' ||
        /connection terminated unexpectedly|server closed the connection unexpectedly/i.test(msg);
      if (isTransientIdleDrop) {
        console.warn(`[DB] Idle SQL pool client closed (${code ? `${code}: ` : ''}${msg}); pool will reconnect on next query.`);
      } else {
        console.error(`[DB] Unexpected error on idle SQL pool client (${code ? `${code}: ` : ''}${msg})`);
      }
    });
  }
  return global._postgresPool;
};

// When SQL_HOST is not configured (local development without Cloud SQL or a
// local postgres), disable the entire database layer: no pg Pool is created,
// so there are no ECONNREFUSED storms, no 15s connection hangs, and no
// unhandled pg rejections to crash `npm run dev`. Bookmarks and telemetry
// persistence simply no-op; everything else (content pool, feed, media)
// works unchanged.
const dbEnabled = Boolean(process.env.SQL_HOST);

if (!dbEnabled) {
  console.warn(
    '[DB] SQL_HOST not set — PostgreSQL layer disabled (in-memory mode). ' +
      'Bookmark/telemetry persistence is off; the app runs fully on the JSON content pool.'
  );
}

const pool = dbEnabled ? createPool() : undefined;

export const db: NodePgDatabase<typeof schema> = dbEnabled
  ? drizzle(pool!, { schema })
  : (createNoopDb() as NodePgDatabase<typeof schema>);

export { pool };

/**
 * Closes the Postgres pool during graceful shutdown. No-op when the DB layer
 * is disabled (no SQL_HOST). Safe to call more than once.
 */
export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    global._postgresPool = undefined;
  }
}
