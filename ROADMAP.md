# ROADMAP — Ávalon Online

**Última actualización:** 2026-12-27  
**Rama de desarrollo:** `dev/avalon-completion` (a partir de `main` en `b4d40e1`)  
**Versión base auditada:** `v0.9.0`

## Estado real verificado en la auditoría inicial

### Herramientas del entorno
- **Node.js:** `v24.19.0`
- **npm:** `11.17.0`
- **Docker / Supabase CLI / `psql` / `postgres`:** No disponibles en el entorno actual.
- **Implicación:** Ninguna migración SQL ni prueba pgTAP ha sido ejecutada contra PostgreSQL real. Las pruebas de persistencia actuales usan simuladores (mocks) y validaciones estáticas.

### Resultado de la línea base (`v0.9.0`)
- `npm install`: 15 paquetes instalados, 0 vulnerabilidades.
- `npm run typecheck` y `npm run build:test`: **FALLAN** por falta de `tsconfig.json` / `skipLibCheck` (TypeScript 5.9.3 resuelve un `../../node_modules/@types/node/globals.d.ts` externo al repositorio y falla con `TS2320`).
- `node --test test/*.test.cjs` (sobre `.test-dist` generado): **59/59 pruebas superadas, 0 fallidas.**

### Componentes existentes
- `src/game/rules.ts`: motor puro de reglas v0.3.0 (5–10 jugadores, equipos oficiales, umbral misión 4 con 7+, revelación secuencial anónima, conocimiento inicial, Asesino).
- `src/game/server-contracts.ts`: frontera de autorización, DTO público/privado, control de revisión y transferencia temporal de administrador.
- `src/persistence/postgres-game-command-adapter.ts`: adaptador transaccional con `FOR UPDATE`, recibos idempotentes, validación de revisión y snapshot `state_payload`.
- `src/persistence/postgres-game-initializer.ts`: inicializador transaccional de sala, jugadores, secretos, presencia y snapshot inicial.
- `db/001..003_*.sql` y `supabase/migrations/20261226000100..300_*.sql`: esquema privado `app_private` con RLS forzado y permisos `service_role`.
- `supabase/config.toml` y `supabase/tests/001_security_contract.sql`: configuración local y suite pgTAP.
- `test/*.test.cjs`: 4 archivos de pruebas (59 pruebas).

### Hallazgos y riesgos detectados en la auditoría
1. **Compilación TS rota sin `tsconfig.json`:** `tsc` recoge `@types/node` de un directorio padre.
2. **Filtración potencial de orden para Percival:** `getInitialKnowledge` devuelve `sees` en el orden de `state.roles`. Si el reparto no mezcla o `sees` no se ordena de forma independiente al rol, `sees[0]` podría revelar quién es Merlín vs Morgana.
3. **Contradicción de votación de equipos (física vs online):** `resolveTeamVote` / `RECORD_TEAM_VOTE` asume que el administrador registra el resultado de una votación física. Para juego online multijugador se necesita votación individual simultánea y secreta (`SUBMIT_TEAM_VOTE`) con resolución automática y registro público del resultado (conservando `RECORD_TEAM_VOTE` por compatibilidad).
4. **Faltan datos en DTO público:** No se expone `assassinationTargetId` / `assassinationCorrect` al finalizar, ni progreso de quién ha votado en la misión (solo booleano/IDs sin valor del voto).
5. **Validación runtime incompleta:** `createGameState`, `validateRoleSetup` y `applyAuthorizedCommand` no validan todos los tipos en tiempo de ejecución ante payloads malformados.
6. **`PostgresGameCommandAdapter` sin pruebas unitarias ni sincronización de `rooms.status`:** al pasar a `FINISHED` o `CANCELLED`, `app_private.rooms.status` permanecía en `ACTIVE`. Tampoco validaba que `response_payload` sea un objeto JSON ni incluía helper de hash canónico SHA-256.
7. **Ausencia de capas de aplicación:** no existen todavía servidor HTTP/WebSocket, autenticación real, perfiles/estadísticas, sistema de salas/lobby, generador criptográfico de reparto/código de sala, presencia con heartbeat, ni interfaz frontend.
8. **Diferencia de normalización de apodos:** JS usa `toLocaleLowerCase('es')` y PostgreSQL `lower(btrim(nickname))`.
9. **Sin validación PostgreSQL real:** pendiente de ejecutar en entorno con Docker/Supabase/PostgreSQL.

---

## Plan por etapas

### ETAPA 1 — Auditoría completa
- [x] Inspeccionar todos los archivos del repositorio
- [x] Leer documentación y auditorías existentes (`v0.1`–`v0.9.0`)
- [x] Comprobar estado de Git y crear rama independiente `dev/avalon-completion`
- [x] Comprobar herramientas disponibles (`node`, `npm`, `docker`, `supabase`, `psql`)
- [x] Ejecutar `npm install`, `npm run typecheck` y pruebas existentes
- [x] Identificar defectos, contradicciones, riesgos de seguridad y brechas
- [x] Crear `ROADMAP.md`

### ETAPA 2 — Consolidación del motor de reglas y contratos
- [x] Añadir `tsconfig.json` estricto y corregir scripts de compilación/pruebas para que `npm test` y `npm run typecheck` salgan con código 0
- [x] Corregir orden de `getInitialKnowledge` (evitar filtración de Merlín/Morgana a Percival por orden de array)
- [x] Endurecer validación en tiempo de ejecución en `rules.ts` y `server-contracts.ts`
- [x] Añadir soporte de votación de equipo online simultánea (`SUBMIT_TEAM_VOTE`) y registro público del último resultado (`lastTeamVote`), manteniendo compatibilidad con `RECORD_TEAM_VOTE`
- [x] Ampliar `PublicGameDTO` de forma segura (resultado de asesinato solo en `FINISHED`, progreso de votos sin revelar valores, progreso de votación de equipo online)
- [x] Crear `src/game/role-dealer.ts` (presets 5–10 jugadores, reparto CSPRNG, elección de líder CSPRNG, generación de códigos de sala sin caracteres ambiguos)
- [x] Crear `src/game/canonical-json.ts` (serialización JSON canónica determinista para SHA-256 de recibos idempotentes)
- [x] Corregir `PostgresGameCommandAdapter` (`rooms.status` en `FINISHED`/`CANCELLED`, validación de `response_payload` como objeto plano y de administrador en el nuevo estado)
- [x] Añadir pruebas para `PostgresGameCommandAdapter`, `role-dealer`, `canonical-json`, fugas de privacidad y votación online (80/80 superadas)

### ETAPA 3 — Autenticación y usuarios
- [x] Diseñar nueva migración SQL (`004_users_profiles_stats.sql`, sin tocar `001..003`) para perfiles, credenciales aisladas, sesiones hashed, recuperación de un solo uso, historial y estadísticas
- [x] Implementar servicio de autenticación segura (sesiones verificadas en servidor, hash de contraseñas `scrypt` con salt, tokens opacos solo guardados como SHA-256, flujo de recuperación anti-enumeración y revocación de sesiones)
- [x] Adaptador de auth desacoplado (`AuthRepository` con `InMemoryAuthRepository` y `PostgresAuthRepository`)
- [x] Perfil de usuario (nombre visible, avatar, preferencias, idioma inicial `es`)
- [x] Historial de partidas y estadísticas (partidas jugadas, victorias/derrotas por bando y personaje)
- [x] Soporte configurable `teamVoteMode: 'ONLINE' | 'ADMIN'` para habilitar o deshabilitar el voto individual de equipos
- [x] Pruebas de autenticación, sesiones, autorización, recuperación de contraseña, estadísticas y migración 004 (89/89 superadas)

### ETAPA 4 — Salas y gestión de jugadores
- [x] Crear sala privada con código único y código de invitación (`generateRoomCode` CSPRNG)
- [x] Unirse por código de sala, ver conectados, ver preparados, salir y volver a entrar
- [x] Control de anfitrión: configurar jugadores (5–10), personajes/presets, modo de votación (`teamVoteMode: 'ONLINE' | 'ADMIN'`) e iniciar partida
- [x] Transferencia manual y reclamación de anfitrión en sala ante desconexión
- [x] Protección de salas privadas contra usuarios no autorizados (`403 Forbidden`)
- [x] Pruebas de ciclo de vida de salas, permisos, desconexión y partida completa (5 jugadores)

### ETAPA 5 — Backend de partidas
- [x] Servidor HTTP/API (`node:http`, TypeScript estricto) con validación estricta de entradas, cabeceras de seguridad, CORS opcional, manejo centralizado de errores y rate limiting por ventana deslizante
- [x] Endpoints REST: health, metadata de roles, auth (register/login/logout/reset), perfil/historial/estadísticas, salas, `/rooms/:roomId/board`, `/rooms/:roomId/me`, `/rooms/:roomId/commands`, `/rooms/:roomId/heartbeat`
- [x] Composición lista de `PostgresCommandService` (SHA-256 canónico + CSPRNG + `PostgresGameCommandAdapter` + `PublicGameDTO`) y almacenamiento en memoria transaccional para desarrollo local sin Docker
- [x] Registro de acontecimientos públicos de la partida (sin filtrar secretos ni votos pendientes)
- [x] Pruebas de integración HTTP, cookies `HttpOnly`, anti-spoofing de `playerId`, rate limiting y flujos completos (94/94 superadas)

### ETAPA 6 — Comunicación en tiempo real (SSE)
- [x] Endpoint SSE autenticado (`GET /api/rooms/:roomId/events`) con `RoomEventHub`, `HttpOnly` cookie y autorización estricta de sala privada (`401`/`403`)
- [x] Reconexión automática nativa en cliente (`EventSource`) y resincronización por `snapshot` / `revision` (más recarga al volver a la pestaña)
- [x] Sistema de presencia con *heartbeat* (`25s`), caducidad de *lease* en servidor y conteo de pestañas multi-sesión (`onFirstConnect` / `onLastDisconnect`)
- [x] Prevención de eventos duplicados/obsoletos por `revision` y keepalive `: ping`
- [x] Transferencia temporal de administración/anfitrión ante desconexión
- [x] Pruebas de tiempo real SSE, multi-pestaña, reconexión y no-filtración de secretos (`test/sse-realtime.test.cjs`, 95/95 superadas)

### ETAPA 7 — Interfaz completa (estética medieval fantástica artúrica)
- [x] Arquitectura frontend web modular en `public/` (`index.html`, `styles.css`, `js/i18n.js`, `js/api.js`, `js/app.js`) con DOM seguro sin `innerHTML`, CSP estricta e i18n preparada (`es`)
- [x] 4 ilustraciones artúricas cinematográficas hiperrealistas en `public/assets/` (`hero-camelot.jpg`, `table-round.jpg`, `card-good.jpg`, `card-evil.jpg`)
- [x] Pantalla de inicio (logotipo Ávalon Online, jugar, login, registro, guía rápida de reglas y tarjetas Bien/Mal)
- [x] Menú principal (crear sala con modo de votación configurable, unirse por código, salas activas, estadísticas)
- [x] Perfil y preferencias (nombre visible, 8 avatares medievales, sonido, animaciones, reducir movimiento, historial reciente)
- [x] Sala de espera (código copiable, jugadores, avatares, conexión, preparado, config de roles + votación Online/Admin, reclamar anfitrión, iniciar partida)
- [x] Pantalla de partida (mesa redonda circular responsive, líder/admin, marcador 5 misiones con `2×✕`, barra de rechazos `0/5`, votación online/admin, revelación secuencial con giro 3D, fase del Asesino, registro público)
- [x] Carta secreta de personaje con ocultar/mostrar para evitar miradas indiscretas (Bien zafiro/oro vs Mal carmesí/bronce)
- [x] Pantalla final (banner de victoria, resultado del Asesino, revelación de roles, resumen y vuelta al menú)

### ETAPA 8 — Integración frontend/backend
- [x] Todas las pantallas conectadas a la API REST real y flujo SSE (`/api/rooms/:roomId/events`)
- [x] Gestión de sesión (`HttpOnly` cookie), reconexión automática, recuperación de sala activa (`sessionStorage` solo `roomId`), manejo de `409 REVISION_CONFLICT` y reintento automático idempotente (`commandId`)
- [x] Flujo completo E2E verificado en pruebas automatizadas (5 y 10 jugadores, Asesino, historial y estadísticas)

### ETAPA 9 — Persistencia y recuperación de partidas
- [x] Sincronización automática de historial y estadísticas al finalizar partida (`RoomService` → `AuthService`)
- [x] Recuperación de estado tras recarga del navegador en cliente y helper `create-pg-pool.ts` para conexión segura a PostgreSQL
- [x] Conectar `PostgresAuthRepository` con `pg.Pool` en `src/server/index.ts` cuando `DATABASE_URL` está definido (`persistenceMode: 'postgres-auth-memory-rooms'`)
- [x] Actualizar `supabase/tests/001_security_contract.sql` de 12 a 18 tablas (migraciones `001`–`004`)
- [x] Exponer `AvalonApp.handler` y documentar estrategia de despliegue serverless en `VERCEL_DEPLOYMENT.md`
- [x] Política de retención y limpieza de recibos/sesiones/tokens caducados (`db/maintenance_cleanup.sql`)
- [x] Guía reproducible en `README.md` para levantar Supabase/PostgreSQL local y ejecutar `supabase test db`
- [x] **Vercel Opción A:** salas persistidas en PostgreSQL (`PostgresRoomStore` sobre `app_private.room_snapshots` con `FOR UPDATE`), sincronización por *polling* (`realtimeMode: 'polling'` en `api/index.js`, detección automática en frontend), expiración perezosa de presencia en lecturas/escrituras hidratadas, mutex local por sala para evitar carreras de hidratación, pool mínimo efectivo de 2 conexiones y entrypoint `api/index.js`
- [x] Pruebas de integración serverless con dos instancias compartiendo almacén (partida completa 5 jugadores con historial/estadísticas, polling/SSE deshabilitado, listado de salas y reclamación de anfitrión tras expiración de presencia): `test/serverless-polling.test.cjs` (104/104 superadas)
- [x] Pruebas pgTAP adicionales (`003_room_snapshots_contract.sql`) y contrato SQL para migración `006`
- [x] **Validación real en Supabase online y Vercel:** proyecto Supabase `avalon-online` con migraciones `001`–`006` aplicadas (19 tablas, 19 con RLS forzado, 0 políticas), TLS verificado con `Supabase Root 2021 CA`, despliegue de producción en Vercel conectado a GitHub y smoke test HTTPS real (registro, creación de sala, persistencia y `/api/health` con `persistence: "postgres"` y `realtime: "polling"`). La ejecución de pgTAP con Docker/Supabase CLI local sigue opcional en entornos que lo permitan.

### ETAPA 10 — Seguridad y pruebas completas
- [x] Auditoría de seguridad aplicada: autorización por operación, anti-IDOR, anti-spoofing de `playerId`, anti-replay, *rate limiting*, cabeceras de seguridad, CORS, CSP, cookies `HttpOnly; SameSite=Lax`, límite JSON 64 KB, protección contra *path traversal* y frontend sin `innerHTML`
- [x] Pruebas específicas de no-filtración de secretos en DTOs, HTTP y SSE en todas las fases (`test/security-concurrency.test.cjs`)
- [x] Pruebas de concurrencia (carreras de revisión y `CLAIM_TEMPORARY_ADMIN` simultáneos)
- [x] Partida completa de 10 jugadores con todos los personajes especiales y regla de 2 fracasos en Misión 4

### ETAPA 11 — Optimización móvil y rendimiento
- [x] Layouts responsive para móvil, tablet y escritorio (`styles.css`, breakpoints `980px` y `680px`)
- [x] Accesibilidad (contraste, teclado, cierre de modales con `Escape`, `aria-label`/`aria-pressed`, asientos `<button>`, `prefers-reduced-motion`)
- [x] Animaciones discretas (giro 3D en revelación de cartas) con opción de desactivar en preferencias

### ETAPA 12 — Preparación para producción
- [x] `README.md` completo (instalación, config, desarrollo, arquitectura, pruebas, env, despliegue, seguridad)
- [x] `.gitignore` actualizado y `.env.example` creado sin secretos
- [x] Scripts de build/start reproducibles (`npm run build`, `npm start`) y health check (`/api/health`)
- [x] Versión `1.0.0-rc.1` y checklist de despliegue documentado (sin ejecutar despliegue ni push remoto sin autorización)
