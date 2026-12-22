import "dotenv/config";

import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";

import {
    createResilientSocket,
    normalizeDatabaseUrl,
} from "../net/dnsResilience.ts";
import * as schema from "./schema.ts";

// Ensure the database connection string exists.
if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not defined");
}

const connectionString = normalizeDatabaseUrl(process.env.DATABASE_URL);

// Create a bounded PostgreSQL connection pool tuned for Neon serverless scale-to-zero
// with portable resilient DNS lookup and explicit sslmode=verify-full.
export const pool = new Pool({
    connectionString,
    stream: () => createResilientSocket(),
    max: 5,
    idleTimeoutMillis: 60_000,
    connectionTimeoutMillis: 15_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
});

pool.on("error", (err) => {
    const pgErr = err as Error & { code?: string };
    console.error("Unexpected PostgreSQL pool error:", {
        name: pgErr.name,
        code: pgErr.code ?? null,
        message: pgErr.message,
    });
});

// Initialize Drizzle with our application schema.
export const db = drizzle(pool, { schema });