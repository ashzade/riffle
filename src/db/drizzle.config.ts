import { defineConfig } from "drizzle-kit";
import * as dotenv from "dotenv";
import * as fs from "fs";

dotenv.config();

const sqlHost = process.env.SQL_HOST;
const sqlDbName = process.env.SQL_DB_NAME;
const user = process.env.SQL_ADMIN_USER || process.env.SQL_USER;
const password = process.env.SQL_ADMIN_PASSWORD || process.env.SQL_PASSWORD;

if (!sqlHost || !sqlDbName || !user || !password) {
  console.warn(
    "[drizzle] SQL_HOST / SQL_DB_NAME / SQL_USER / SQL_PASSWORD are not fully set — " +
      "generate will work, but migrate/push will fail until they are."
  );
}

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