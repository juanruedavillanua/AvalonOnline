import { Pool, PoolConfig } from 'pg';

export interface PgPoolEnvConfig {
  connectionString: string;
  ssl?: boolean;
  max?: number;
  idleTimeoutMs?: number;
  connectionTimeoutMs?: number;
}

/**
 * Builds a hardened server-side node-postgres Pool configuration.
 * Must NEVER be called from browser code or given untrusted input.
 */
export function createPgPoolFromConfig(config: PgPoolEnvConfig): Pool {
  if (!config.connectionString || !config.connectionString.trim()) {
    throw new Error('DATABASE_URL es obligatorio para crear el pool de PostgreSQL.');
  }
  // Minimum 2 connections: room commands hold a FOR UPDATE lock on one client
  // while match history persistence may need a second connection.
  const max = config.max ?? 10;
  const poolConfig: PoolConfig = {
    connectionString: config.connectionString,
    max: Number.isInteger(max) ? Math.min(50, Math.max(2, max)) : 10,
    idleTimeoutMillis: config.idleTimeoutMs ?? 30_000,
    connectionTimeoutMillis: config.connectionTimeoutMs ?? 5_000,
    ssl: config.ssl ? { rejectUnauthorized: true } : undefined,
  };
  return new Pool(poolConfig);
}

export function createPgPoolFromEnv(env: NodeJS.ProcessEnv = process.env): Pool {
  const connectionString = env.DATABASE_URL ?? '';
  const ssl = env.DATABASE_SSL === 'true' || env.NODE_ENV === 'production';
  const max = env.DATABASE_POOL_MAX ? Number(env.DATABASE_POOL_MAX) : 10;
  return createPgPoolFromConfig({
    connectionString,
    ssl,
    max: Number.isInteger(max) ? max : 10,
  });
}
