import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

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

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env.SQL_HOST,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      max: 10,
      connectionTimeoutMillis: 15000,
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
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
