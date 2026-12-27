# Despliegue en Vercel — Ávalon Online

Este documento describe el estado del despliegue serverless **Vercel + Supabase** de la API completa de Ávalon Online.

## Estado actual (Opción A implementada)

La Opción A (todo en Vercel + Supabase) está implementada en código:

1. **Salas fuera de memoria (`PostgresRoomStore`):** `app_private.room_snapshots` guarda el snapshot completo de cada sala/partida. Cada escritura usa una transacción con `FOR UPDATE` y `version = version + 1`, por lo que instancias serverless concurrentes quedan serializadas.
2. **Tiempo real por *polling*:** en Vercel `api/index.js` arranca con `realtimeMode: 'polling'`. `GET /api/health` expone `realtime: "polling"`; el frontend (`public/js/api.js`) lo detecta y sincroniza el tablero cada 2 s (o al volver a la pestaña) en lugar de abrir SSE. `GET /api/rooms/:id/events` devuelve `501 SSE_DISABLED` en este modo.
3. **Presencia serverless:** al no haber *sweeper* en segundo plano, la expiración de *leases* se aplica de forma perezosa al hidratar la sala desde PostgreSQL (lecturas y escrituras), de modo que los jugadores abandonados pasan a desconectados y se puede reclamar anfitrión/administración.
4. **Autenticación, historial y estadísticas:** `PostgresAuthRepository` sobre las migraciones `001`–`006`.
5. **Rate limiting:** sigue siendo en memoria por instancia. Para un límite global en producción usar Upstash Redis, Vercel WAF o similar.

Entrypoint serverless: `api/index.js` (Vercel Function) + `vercel.json` con *rewrites* de `/api/:path*` y del SPA estático en `public/`.

## Variables de entorno requeridas en producción (Vercel)

```env
NODE_ENV=production
SESSION_COOKIE_SECURE=true
DATABASE_URL=postgresql://<usuario>:<password>@<host>:5432/postgres
DATABASE_SSL=true
DATABASE_POOL_MAX=3
CORS_ORIGIN=
```

- Usa la cadena de **Session/Transaction Pooler** de Supabase (por ejemplo, Transaction pooler en el puerto `6543`).
- `DATABASE_POOL_MAX` debe ser **≥ 2**: un comando de partida retiene una conexión con `FOR UPDATE` mientras el registro de historial/estadísticas puede usar una segunda conexión. En serverless se recomienda `3`–`5`. El código aplica un mínimo efectivo de `2`.
- La verificación TLS permanece activa (`rejectUnauthorized: true`). Para hosts de Supabase se confía automáticamente en `Supabase Root 2021 CA`; si usas otro proveedor o un CA distinto, configura `DATABASE_SSL_CA` (PEM) o `DATABASE_SSL_CA_BASE64`.

## Pasos de despliegue

1. Crear proyecto en Supabase y aplicar las migraciones `supabase/migrations/20261226000100…20261226000600_*.sql` (`supabase db push` o SQL Editor). Verificar con `supabase test db` (3 archivos pgTAP).
2. En Vercel, configurar las variables de entorno anteriores y desplegar el repositorio (`npm run build` compila TypeScript a `.test-dist/`, que consume `api/index.js`).
3. Comprobar `GET /api/health`: debe devolver `persistence: "postgres"` y `realtime: "polling"`.
4. Programar `db/maintenance_cleanup.sql` (cron de Supabase/pg_cron o job externo) para purgar recibos, sesiones y tokens caducados.
5. Configurar un proveedor de correo real para `onPasswordResetToken` si se usa recuperación de contraseña en producción.

## Opción B — Frontend en Vercel + Backend Node/SSE persistente

Si prefieres SSE nativo y *rate limiting* en un único proceso:

1. Desplegar `src/server/index.ts` en Railway, Render o Fly.io con `DATABASE_URL` apuntando a Supabase.
2. En Vercel, desplegar solo `public/` y configurar *rewrites* de `/api/:path*` hacia la URL del backend Node (o `CORS_ORIGIN` y cookies `SameSite`/`Secure` si hay dominios distintos).

## Validación real realizada

- **Producción:** `https://avalon-online-livid.vercel.app` (GitHub `main` conectado a Vercel; cada push a `main` despliega automáticamente).
- **Base de datos:** proyecto Supabase online `avalon-online` (región `eu-west-1`), migraciones `001`–`006` aplicadas y verificadas: 19 tablas en `app_private`, 19 con RLS forzado y 0 políticas. Conexión de la app mediante Transaction pooler (`6543`) con TLS verificado contra `Supabase Root 2021 CA`.
- **Smoke test HTTPS real:** `GET /api/health` devuelve `persistence: "postgres"` y `realtime: "polling"`; registro de usuario, cookie de sesión segura, creación de sala, lectura del tablero persistido, SSE deshabilitado (`501 SSE_DISABLED`) y listado de salas.
- **Pendiente opcional:** ejecutar `supabase test db` (pgTAP) con Docker/Supabase CLI local en un entorno que lo permita; la base online ya está validada mediante el smoke test anterior.
