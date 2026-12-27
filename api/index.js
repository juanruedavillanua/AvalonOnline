// Vercel Serverless Function entrypoint for Ávalon Online API.
// Uses PostgreSQL (Supabase) for auth, profiles, history, rooms and game state.
const { join } = require('node:path');
const { PostgresAuthRepository } = require('../.test-dist/auth/auth-repository.js');
const { createPgPoolFromEnv } = require('../.test-dist/persistence/create-pg-pool.js');
const { PostgresRoomStore } = require('../.test-dist/rooms/postgres-room-store.js');
const { createAvalonServer } = require('../.test-dist/server/create-app-server.js');

let cachedApp = null;

function getApp() {
  if (cachedApp) return cachedApp;

  const hasDatabaseUrl = Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim());
  if (!hasDatabaseUrl) {
    throw new Error('DATABASE_URL es obligatorio en producción (Vercel). Configúralo en las variables de entorno del proyecto.');
  }

  // At least 2 connections are required: a room command holds its FOR UPDATE
  // transaction client while match history/statistics may write through the pool.
  const configuredPoolMax = Number(process.env.DATABASE_POOL_MAX || '3');
  const poolMax = Number.isInteger(configuredPoolMax) ? Math.min(50, Math.max(2, configuredPoolMax)) : 3;

  const pgPool = createPgPoolFromEnv({
    ...process.env,
    DATABASE_POOL_MAX: String(poolMax),
    DATABASE_SSL: process.env.DATABASE_SSL || 'true',
  });

  cachedApp = createAvalonServer({
    authRepository: new PostgresAuthRepository(pgPool),
    roomStore: new PostgresRoomStore(pgPool),
    persistenceMode: 'postgres',
    realtimeMode: 'polling',
    cookieSecure: true,
    corsOrigin: process.env.CORS_ORIGIN || undefined,
    publicDir: join(process.cwd(), 'public'),
    enablePresenceSweeper: false,
    onError: (err, req) => {
      console.error('[avalon-vercel]', req.method, req.url, err instanceof Error ? err.message : 'Unknown error');
    },
  });

  return cachedApp;
}

module.exports = async function handler(req, res) {
  try {
    const app = getApp();
    await app.handler(req, res);
  } catch (err) {
    console.error('[avalon-vercel-init]', err instanceof Error ? err.message : 'Unknown error');
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: { code: 'SERVER_MISCONFIGURED', message: 'Error de configuración del servidor.' } }));
    }
  }
};
