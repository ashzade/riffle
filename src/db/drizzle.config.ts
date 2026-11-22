import { defineConfig } from "drizzle-kit";
import * as dotenv from "dotenv";
import * as fs from "fs";

dotenv.config();

const sqlHost = process.env.SQL_HOST;
const sqlDbName = process.env.SQL_DB_NAME;
// drizzle-kit migrate connects as an admin role. Historically this was a
// separate SQL_ADMIN_USER; for Supabase the `postgres` role is both the app
// and the admin, so fall back to the app credentials.
const user = process.env.SQL_ADMIN_USER || process.env.SQL_USER;
const password = process.env.SQL_ADMIN_PASSWORD || process.env.SQL_PASSWORD;

// Don't hard-throw when credentials are missing: `drizzle-kit generate`
// doesn't need a live database, and a missing-credential error is clearer
// coming from pg at migrate time than from here.
if (!sqlHost || !sqlDbName || !user || !password) {
  console.warn(
    "[drizzle] SQL_HOST / SQL_DB_NAME / SQL_USER / SQL_PASSWORD are not fully set — " +
      "generate will work, but migrate/push will fail until they are."
  );
}

// Supabase requires TLS. Direct connections (db.<ref>.supabase.co:5432) are
// what drizzle-kit migrate needs — the pgbouncer pooler endpoints are for the
// app's runtime pool, not for migrations. SQL_SSL=true/false overrides the
// default (auto-enabled for Supabase hosts, off for local postgres).
//
// GA: certificate verification is enabled. Set SQL_SSL_CA to the path of the
// Supabase root CA bundle if Node's default trust store doesn't cover it.
const isSupabase = /supabase\.com/.test(sqlHost || '');
const sslEnabled = process.env.SQL_SSL
  ? process.env.SQL_SSL === 'true'
  : isSupabase;
let ssl: { rejectUnauthorized: boolean; ca?: string } | false = false;
if (sslEnabled) {
  const caPath = process.env.SQL_SSL_CA;
  ssl = caPath
    ? { rejectUnauthorized: true, ca: fs.readFileSync(caPath, 'utf8') }
    : { rejectUnauthorized: true };
}

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  schemaFilter: ["public"],
  dbCredentials: {
    host: sqlHost || "",
    user: user || "",
    password: password || "",
    database: sqlDbName || "",
    ssl,
  },
  verbose: process.env.NODE_ENV === 'production' ? false : true,
});
