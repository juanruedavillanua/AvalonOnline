# Ávalon Online

Plataforma web multijugador basada en *The Resistance: Ávalon*, con motor de reglas autoritativo en servidor, autenticación segura, salas privadas, comunicación en tiempo real mediante **SSE (Server-Sent Events)**, persistencia preparada para **PostgreSQL/Supabase** e interfaz medieval fantástica artúrica *responsive*.

> **Estado actual:** `v1.0.0-rc.1` desplegado en producción en **Vercel + Supabase online** (`https://avalon-online-livid.vercel.app`), con persistencia PostgreSQL real, sincronización por *polling* y despliegue automático desde `main` en GitHub. También funciona en local con memoria o PostgreSQL/Supabase.

---

## Características principales

- **Motor de reglas oficial (5 a 10 jugadores):** tamaños de misión oficiales, excepción de 2 fracasos en la 4.ª misión con 7+ jugadores, 5 rechazos consecutivos, revelación secuencial anónima y fase del Asesino.
- **Personajes especiales:** Merlín, Asesino, Percival, Morgana, Mordred, Oberón, Leal de Arturo y Esbirro de Mordred. Reparto y líder inicial con aleatoriedad criptográfica (`crypto.randomInt`).
- **Información secreta protegida:** `PublicGameDTO` nunca expone roles, votos individuales ni cartas pendientes de revelación. Percival recibe el orden de mesa para no filtrar quién es Merlín y quién Morgana.
- **Votación de equipos configurable (`teamVoteMode`):**
  - `ONLINE`: cada jugador vota Aprobar/Rechazar en secreto; se resuelve por mayoría estricta al votar todos (empate = rechazo).
  - `ADMIN`: la votación individual está deshabilitada y el anfitrión/administrador registra el resultado de la mesa.
- **Usuarios y perfiles:** registro, inicio/cierre de sesión, recuperación de contraseña anti-enumeración de un solo uso, cambio de contraseña, avatares, preferencias, historial de partidas y estadísticas.
- **Salas privadas y tiempo real (SSE):** códigos únicos de 6 caracteres sin caracteres ambiguos, *heartbeat*, expiración de presencia, conteo de pestañas multi-sesión, transferencia/reclamación de anfitrión ante desconexión y reconexión automática nativa con `EventSource`.
- **Interfaz artúrica responsive:** ambientación cinematográfica de Camelot, Mesa Redonda circular, diferenciación visual entre el Bien (zafiro/oro) y el Mal (carmesí/bronce), cartas de misión con giro 3D, carta secreta ocultable y soporte de `prefers-reduced-motion`.

---

## Arquitectura

```text
src/
  game/
    rules.ts                  # Motor puro de reglas de Ávalon
    server-contracts.ts       # Frontera de autorización, DTOs y revisiones
    role-dealer.ts            # Presets 5-10, reparto CSPRNG, códigos de sala y metadata ES
    canonical-json.ts         # Serialización canónica determinista para SHA-256
  auth/
    password.ts               # scrypt + salt aleatorio + timingSafeEqual + tokens SHA-256
    types.ts                  # Perfiles, preferencias, estadísticas y errores
    auth-repository.ts        # Interfaz + InMemoryAuthRepository + PostgresAuthRepository
    auth-service.ts           # Registro, login, sesiones, recuperación y estadísticas
  rooms/
    types.ts                  # DTOs de sala, eventos y errores
    room-service.ts           # Ciclo de vida de salas, presencia, comandos e historial
    postgres-room-store.ts    # Snapshots de sala bloqueados con FOR UPDATE (serverless)
  persistence/
    postgres-game-command-adapter.ts  # Transacción FOR UPDATE + recibos idempotentes
    postgres-game-initializer.ts      # Inicialización atómica de partida
    postgres-command-service.ts       # Composición SHA-256 + CSPRNG + PublicGameDTO
    create-pg-pool.ts                 # Helper seguro para configurar pg.Pool desde entorno
  server/
    rate-limiter.ts           # Ventana deslizante anti-fuerza bruta
    http-utils.ts             # Cookies HttpOnly, CSP, parsing seguro y errores HTTP
    room-event-hub.ts         # Hub SSE con conteo multi-pestaña por usuario
    create-app-server.ts      # API REST + SSE + archivos estáticos seguros
    index.ts                  # Entrypoint HTTP
public/                       # Frontend SPA modular (HTML/CSS/JS sin innerHTML) + assets
api/index.js                  # Entrypoint serverless Vercel (PostgreSQL + polling)
db/                           # Migraciones SQL 001..006 + mantenimiento
supabase/                     # config.toml, migraciones espejo y tests pgTAP
test/                         # Suite automatizada con node:test
```

---

## Instalación y desarrollo local

Requisitos: **Node.js >= 18** (probado con `v24.19.0`).

```bash
npm install
npm run typecheck
npm test
npm start
```

El servidor se levanta por defecto en `http://127.0.0.1:3000`.

### Scripts disponibles

| Script | Descripción |
|---|---|
| `npm run typecheck` | Verificación estricta de TypeScript sin emitir archivos |
| `npm run build` | Compila `src/` a `.test-dist/` |
| `npm test` | Compila y ejecuta toda la suite `test/*.test.cjs` |
| `npm run test:sql-contract` | Comprobaciones estáticas de contratos SQL y migraciones |
| `npm start` | Compila e inicia el servidor HTTP/SSE local |
| `npm run db:start` / `db:reset` / `db:test` / `db:stop` | Comandos para stack local de Supabase (requiere Docker y Supabase CLI) |

---

## Variables de entorno

Copia `.env.example` a `.env.local` y ajusta según tu entorno. **Nunca subas archivos `.env` ni credenciales al repositorio.**

- `NODE_ENV`: `development` o `production`
- `HOST`: dirección de escucha (por defecto `127.0.0.1`)
- `PORT`: puerto HTTP (por defecto `3000`)
- `SESSION_COOKIE_SECURE`: `true` en producción bajo HTTPS
- `CORS_ORIGIN`: origen permitido si frontend y API se alojan en dominios distintos
- `DATABASE_URL` / `DATABASE_SSL` / `DATABASE_POOL_MAX`: conexión a PostgreSQL/Supabase (mínimo efectivo `2` conexiones por instancia; se recomienda `3`–`5` en serverless). Con hosts de Supabase se confía automáticamente en `Supabase Root 2021 CA` manteniendo la verificación TLS activa; se puede sobreescribir con `DATABASE_SSL_CA` o `DATABASE_SSL_CA_BASE64`

---

## Base de datos y Supabase

Las migraciones `001` a `006` alojan todas las tablas en el esquema privado `app_private`, **excluido de PostgREST** y con **RLS activado y forzado sin políticas para clientes**.

- `001_initial_schema.sql`: salas, jugadores, presencia, estado, secretos, propuestas, misiones, votos, revelación y recibos.
- `002_hardening.sql`: permisos explícitos para `service_role` y *constraints* adicionales.
- `003_command_snapshot.sql`: columna `state_payload jsonb` privada para snapshots transaccionales.
- `004_users_profiles_stats.sql`: perfiles, credenciales aisladas, sesiones *hashed*, tokens de recuperación e historial de partidas.
- `005_room_snapshots.sql`: snapshots transaccionales de salas para ejecución serverless (bloqueo `FOR UPDATE`).
- `006_standalone_user_profiles.sql`: permite autenticación propia (scrypt) sin depender de `auth.users` ni de `app_private.rooms`.
- `db/maintenance_cleanup.sql`: limpieza periódica de recibos y tokens caducados.

> **Aviso de validación:** Docker, Supabase CLI y PostgreSQL no estaban disponibles en el entorno de desarrollo. Por tanto, las pruebas actuales validan la lógica, contratos, adaptadores con *mocks* y API HTTP/SSE/polling con almacenes en memoria compartidos, pero **no** sustituyen ejecutar `supabase db reset --local` y `supabase test db` contra una instancia PostgreSQL real. Tras aplicar las migraciones `001`–`006`, `app_private` contiene **19 tablas** (comprobado por `supabase/tests/001_security_contract.sql` y `003_room_snapshots_contract.sql`).

---

## Seguridad

- Contraseñas con `scrypt` (`N=16384, r=8, p=1, keylen=64`) + salt aleatorio y comparación en tiempo constante.
- Tokens de sesión opacos de 256 bits en cookies `HttpOnly; SameSite=Lax` (`Secure` en producción); en base de datos solo se guarda su hash SHA-256.
- Recuperación de contraseña anti-enumeración, de un solo uso y con revocación de sesiones previas.
- Identidad del actor resuelta exclusivamente en servidor desde la sesión; el cliente nunca decide `playerId`, rol ni permisos.
- Idempotencia por `(room_id, actor_player_id, command_id)` con hash canónico SHA-256 y control de revisión (`expectedRevision`).
- Cabeceras de seguridad (`CSP`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`), límite de cuerpo JSON (64 KB), protección contra *path traversal* y *rate limiting*.
- Frontend libre de `innerHTML` para prevenir XSS.

---

## Despliegue (checklist antes de producción)

1. Provisionar PostgreSQL/Supabase y aplicar migraciones `001`–`006` en una base de datos de staging primero.
2. Ejecutar `supabase test db` (3 archivos pgTAP: contratos de seguridad, auth/historial y room_snapshots).
3. Configurar `DATABASE_URL` (pooler de sesión/transacción de Supabase) y `DATABASE_POOL_MAX` ≥ 2; en Vercel la API (`api/index.js`) usa `PostgresAuthRepository` + `PostgresRoomStore` y sincronización por *polling* (`realtimeMode: 'polling'`), mientras que `src/server/index.ts` usa SSE en un proceso Node persistente. Ver `VERCEL_DEPLOYMENT.md`.
4. Configurar HTTPS obligatorio, `NODE_ENV=production`, `SESSION_COOKIE_SECURE=true` y `DATABASE_URL` con rol de privilegios mínimos.
5. Programar la ejecución periódica de `db/maintenance_cleanup.sql`.
6. Configurar un proveedor real de correo electrónico para `onPasswordResetToken`.
7. Para partidas en serverless: usar *polling* (ya automático según `/api/health`) o migrar a Supabase Realtime; el *rate limiting* en memoria es por instancia (usar Upstash/Vercel WAF si se necesita global).
