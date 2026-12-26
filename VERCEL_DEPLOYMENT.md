# Plan de despliegue en Vercel — Ávalon Online

Este documento describe qué está listo hoy para producción y qué **debe adaptarse antes** de desplegar la API completa en **Vercel**.

## Diagnóstico rápido

En Vercel, las funciones son **serverless (sin estado persistente en memoria y con tiempo máximo de ejecución)**. Por eso, desplegar hoy directamente `src/server/index.ts` en Vercel **no funcionaría correctamente** para partidas multijugador por tres motivos concretos:

1. **Salas activas en memoria (`RoomService`):** cada invocación serverless puede ejecutarse en una instancia distinta o reiniciarse (*cold start*), haciendo desaparecer salas o desincronizando turnos.
2. **SSE en memoria (`RoomEventHub`):** `GET /api/rooms/:roomId/events` mantiene conexiones abiertas en un único proceso. Un comando recibido en la instancia A no se difunde a un cliente SSE conectado a la instancia B.
3. **Rate limiter en memoria (`RateLimiter`):** no se comparte entre instancias serverless.

---

## Qué ya está preparado

- Frontend estático desacoplado en `public/` listo para servir desde CDN de Vercel.
- Handler HTTP exportado sin acoplar a `listen()` en `AvalonApp.handler` (`src/server/create-app-server.ts`).
- `src/server/index.ts` conecta automáticamente `PostgresAuthRepository` con `createPgPoolFromEnv()` cuando `DATABASE_URL` está definido (`persistenceMode: 'postgres-auth-memory-rooms'`).
- `PostgresCommandService` y `PostgresGameCommandAdapter` listos para ejecutar comandos de partida con `FOR UPDATE` y recibos idempotentes SHA-256 sobre PostgreSQL.
- Migraciones `001`–`004` y pruebas pgTAP actualizadas (18 tablas en `app_private` con RLS forzado).

---

## Dos caminos de despliegue

### Opción A — Todo en Vercel + Supabase (recomendado si quieres solo Vercel)
1. **Base de datos:** crear proyecto en Supabase y aplicar migraciones `001`–`004` (`supabase db push` o SQL editor).
2. **Persistencia completa de salas:** implementar `PostgresRoomRepository` / `RoomService` asíncrono sobre las tablas `app_private.rooms`, `players`, `player_secrets`, `player_presence`, `game_states` y `command_receipts` usando `PostgresCommandService`.
3. **Tiempo real serverless:** sustituir `RoomEventHub` SSE en memoria por **Supabase Realtime** (canal privado autenticado que solo emite «cambió `revision`») o *polling* ligero por `revision`.
4. **Rate limiting distribuido:** usar Upstash Redis o Vercel Firewall/WAF.
5. **Entrypoint Vercel:** exponer `AvalonApp.handler` en una Vercel Function (`api/[...path].ts`) y servir `public/` como estáticos.

### Opción B — Frontend en Vercel + Backend Node/SSE persistente (camino más rápido)
1. **Backend (`src/server/index.ts`):** desplegar en un servicio Node persistente (Railway, Render o Fly.io) donde `RoomService` y el hub SSE `RoomEventHub` viven en un solo proceso, con `DATABASE_URL` apuntando a Supabase para usuarios, sesiones e historial.
2. **Frontend (`public/`):** desplegar en Vercel y configurar *rewrites* en `vercel.json` de `/api/:path*` hacia la URL del backend Node (o configurar `CORS_ORIGIN` y `SameSite`/`Secure` si se usan dominios distintos).

---

## Variables de entorno requeridas en producción

```env
NODE_ENV=production
SESSION_COOKIE_SECURE=true
DATABASE_URL=postgresql://<usuario>:<password>@<host>:5432/postgres
DATABASE_SSL=true
DATABASE_POOL_MAX=10
CORS_ORIGIN=
```

> **Importante:** en Vercel/Supabase con conexiones serverless, usa la cadena de **Session/Transaction Pooler** de Supabase y un `DATABASE_POOL_MAX` bajo (p. ej. `1`–`5` por función) para no agotar conexiones.
