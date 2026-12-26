import { join } from 'node:path';
import { PostgresAuthRepository } from '../auth/auth-repository';
import { createPgPoolFromEnv } from '../persistence/create-pg-pool';
import { PostgresRoomStore } from '../rooms/postgres-room-store';
import { createAvalonServer } from './create-app-server';

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';
const isProd = process.env.NODE_ENV === 'production';
const cookieSecure = process.env.SESSION_COOKIE_SECURE === 'true' || isProd;
const corsOrigin = process.env.CORS_ORIGIN || undefined;
const publicDir = join(process.cwd(), 'public');

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim());
const pgPool = hasDatabaseUrl ? createPgPoolFromEnv(process.env) : null;
const authRepository = pgPool ? new PostgresAuthRepository(pgPool) : undefined;
const roomStore = pgPool ? new PostgresRoomStore(pgPool) : undefined;
const persistenceMode = pgPool ? 'postgres' : 'memory';

const app = createAvalonServer({
  authRepository,
  roomStore,
  cookieSecure,
  corsOrigin,
  publicDir,
  persistenceMode,
  onError: (err, req) => {
    console.error('[avalon-server]', req.method, req.url, err instanceof Error ? err.message : 'Unknown error');
  },
});

if (pgPool) {
  console.log('[avalon-server] DATABASE_URL detectado: autenticación, perfiles, historial y salas conectados a PostgreSQL.');
} else {
  console.warn('[avalon-server] DATABASE_URL no configurado: ejecutando con almacenamiento en memoria (solo desarrollo local).');
}

app.server.listen(port, host, () => {
  console.log(`[avalon-server] Escuchando en http://${host}:${port}`);
});

const shutdown = () => {
  console.log('[avalon-server] Cerrando servidor...');
  void app.close().then(async () => {
    if (pgPool) {
      await pgPool.end();
    }
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
