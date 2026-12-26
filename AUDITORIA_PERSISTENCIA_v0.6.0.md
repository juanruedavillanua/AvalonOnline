# Auditoría técnica — Ávalon Online v0.6.0

**Base:** paquete v0.5.0 recibido y revisado, incluyendo `db/001_initial_schema.sql`,
`src/game/server-contracts.ts`, `PERSISTENCE_DESIGN.md` y auditoría v0.5.0.

## Cambios de esta versión

- Añadida migración candidata `db/002_hardening.sql`.
- Permisos explícitos de `service_role` sobre `app_private` (sin concederlos a
  `anon`, `authenticated` o `public`).
- Privilegios por defecto para tablas/secuencias futuras creadas por el
  propietario de migraciones.
- Constraints para hash SHA-256, respuesta JSON objeto, clave normalizada de
  apodo, coherencia de resolución de propuestas/misiones y ganador/fase.
- Pruebas estáticas de contrato SQL.

## Hallazgos importantes

1. La migración v0.5.0 revocaba `PUBLIC`, `anon` y `authenticated`, pero no
   concedía `USAGE` ni privilegios de tabla a `service_role`. Si se accede al
   esquema con ese rol mediante PostgREST, faltaban permisos explícitos.
2. El esquema privado debe seguir fuera de los esquemas expuestos por PostgREST.
   Conceder permisos al rol backend no significa exponerlo al navegador.
3. `service_role` omite RLS. Las comprobaciones de actor deben estar en la
   capa servidor y, para operaciones críticas, dentro de las funciones SQL
   transaccionales.
4. `GameCommandStore` continúa siendo una interfaz. No hay adaptador que
   demuestre atomicidad ni idempotencia persistente.
5. `applyAuthorizedCommand` sigue siendo una transición en memoria. No hace
   `SELECT FOR UPDATE`, compare-and-swap SQL ni escritura de recibos.
6. La migración inicial es de instalación única (`CREATE TYPE` no idempotente).
   La 002 requiere la 001 y ambas deben ejecutarse en una base desechable antes
   de considerar un entorno real.
7. La restricción de fase/ganador propuesta presupone que todo estado
   `FINISHED` tiene ganador GOOD/EVIL. Si se introduce finalización sin ganador,
   habrá que revisar ese contrato antes de aplicar la migración.
8. Las comprobaciones incluidas son estáticas; no validan sintaxis PostgreSQL,
   permisos efectivos, RLS ni comportamiento concurrente.

## Validación ejecutada

- Suite TypeScript heredada: 46/46 superadas.
- TypeScript estricto: pendiente de reejecutar tras el empaquetado.
- Contrato SQL estático: 4 pruebas previstas en `npm run test:sql-contract`.
- PostgreSQL/Supabase local: no disponible (`psql`, `postgres`, `docker` y
  `supabase` CLI no están instalados en este entorno); no se ejecutó SQL.

## No completado

- RPC transaccionales de comandos.
- Adaptador PostgreSQL real.
- Idempotencia persistente probada ante concurrencia.
- Pruebas RLS con JWT de distintas identidades.
- Pruebas de reconexión/leases y takeover.
- Realtime privado.

## Veredicto

**v0.6.0 es una revisión de esquema y un endurecimiento preliminar, no una
persistencia implementada ni validada.** El siguiente paso responsable es
levantar PostgreSQL/Supabase local y ejecutar las migraciones en una base
desechable. Solo después de validar permisos y constraints se deben escribir
las RPC transaccionales concretas para los comandos del dominio.
