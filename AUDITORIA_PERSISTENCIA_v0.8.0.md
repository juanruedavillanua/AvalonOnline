# Auditoría de persistencia — v0.8.0

## Resultado de la entrega

Se implementa `PostgresGameCommandAdapter`, una primera frontera transaccional que recibe un actor autenticado por el servidor, un envelope, un SHA-256 hexadecimal calculado por el caller y una función de transición del dominio.

Dentro de una única transacción SQL realiza:

1. `BEGIN` y bloqueo de la fila `rooms` con `FOR UPDATE`.
2. Búsqueda del recibo por sala, actor y commandId.
3. Reproducción de la respuesta si el hash coincide; rechazo si el ID se reutilizó con otro contenido.
4. Comparación de `expectedRevision`.
5. Carga del snapshot privado y comprobación de consistencia de revisión/admin.
6. Ejecución de la transición de dominio suministrada por el servidor.
7. Escritura del snapshot, metadatos de `game_states`, revisión/admin de `rooms` y recibo idempotente.
8. `COMMIT`; ante error, `ROLLBACK`.

## Cambio de esquema

La migración 003 añade `game_states.state_payload jsonb`. Se mantiene nullable para no fabricar snapshots para filas preexistentes. El adaptador rechaza salas sin snapshot inicializado.

## Verificaciones ejecutadas

- `npm test`: 54/54 pruebas superadas (46 heredadas y 8 checks de contrato SQL/estructura).
- `npm run typecheck`: correcto con TypeScript estricto para motor, contratos y adaptador.
- `npm run test:sql-contract`: 8/8 checks superados.

## Lo que NO se ha probado

No hay `docker`, `supabase` CLI ni `psql` en este entorno. No se ejecutó la migración 003 en PostgreSQL, ni se probó `FOR UPDATE`, RLS, permisos, rollback, concurrencia o reintentos reales. Los checks estáticos no prueban comportamiento de base de datos.

## Riesgos / trabajo pendiente antes de producción

1. **Inicialización:** implementar creación de partida que escriba de forma atómica filas normalizadas y `state_payload` inicial.
2. **Hash canónico:** fijar y probar una canonicalización JSON única antes de calcular SHA-256; el adaptador recibe el hash y no verifica que el caller haya canonicalizado correctamente.
3. **Driver y conexión:** integrar `pg` en el servidor, TLS/SSL según entorno, pool, timeouts, límites y secretos exclusivamente server-side.
4. **Identidad:** verificar la sesión y resolver actor desde `auth_user_id` en una consulta confiable antes de ejecutar el adaptador.
5. **Autorización:** `transition` debe usar `applyAuthorizedCommand`; el adaptador no valida reglas ni permisos por sí solo.
6. **DTO:** guardar solo una respuesta pública segura en el recibo. Nunca persistir el `VersionedGame` completo como `response_payload`.
7. **Normalización:** en esta fase el snapshot es fuente de verdad para el motor; las tablas relacionales de propuestas, miembros, misiones y votos todavía no se sincronizan con cada transición. No habilitar lecturas desde esas tablas como si fueran proyección completa.
8. **Concurrencia:** pruebas reales para doble envío simultáneo, mismo commandId/hash, mismo commandId/hash distinto, dos comandos con la misma revisión y rollback tras fallo entre escrituras.
9. **Tamaño/retención:** definir límites de `response_payload` y política de limpieza de recibos sin romper reintentos válidos.

**Estado:** adaptador inicial implementado; compilación y tests de código/contrato ejecutados correctamente. Sin validación PostgreSQL real, sin despliegue y sin conexión remota.
