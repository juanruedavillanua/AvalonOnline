# Auditoría de diseño de persistencia — v0.5.0

**Base revisada:** contratos de servidor v0.4.0 y motor v0.3.0 incluido en el paquete v0.4.0.  
**Alcance:** propuesta de esquema PostgreSQL, clasificación de datos y protocolo transaccional.  
**No realizado:** ejecución SQL, integración Supabase, pruebas RLS, RPC, concurrencia o reconexión.

## Resultado

Se ha preparado `db/001_initial_schema.sql` con tablas separadas para salas, jugadores, presencia, estado, secretos, propuestas, misiones, miembros, votos, cartas anónimas y recibos idempotentes. Las tablas se alojan en `app_private`, con RLS habilitado/forzado y sin políticas para clientes.

## Hallazgos importantes de la revisión v0.4.0

1. `GameCommandStore` es solo una interfaz; no implementa atomicidad ni idempotencia.
2. `applyAuthorizedCommand` comprueba la revisión en memoria, pero no bloquea ni compara atómicamente contra la base de datos. El adaptador debe hacerlo dentro de una transacción.
3. El `commandId` se valida como texto no vacío, pero el motor no almacena recibos ni detecta reutilización de una clave con otro payload.
4. El takeover temporal depende de `Player.connected`; esa señal debe proceder de presencia controlada por servidor y necesita lease/expiración para evitar estados atascados.
5. `toPublicGameDTO` es una proyección útil, pero el backend debe publicar exclusivamente ese DTO y nunca serializar `GameState` completo.
6. La respuesta idempotente puede contener datos privados. Los recibos se deben consultar solo en servidor y estar vinculados al actor autenticado; no se debe devolver a otro jugador una respuesta privada almacenada.

## Riesgos abiertos del esquema candidato

- El SQL no impone todavía todas las invariantes del dominio (reparto exacto de roles, número de miembros por misión, fase coherente con filas auxiliares). Deben reforzarse con funciones transaccionales y validaciones de servidor.
- Los tipos `CREATE TYPE` están pensados para una migración inicial ejecutada una sola vez; falta integrarlos en el sistema de migraciones y definir estrategia de upgrades.
- `room_code` usa un alfabeto sin caracteres ambiguos, pero la generación, unicidad/reintento y limitación de intentos de entrada deben implementarse en servidor.
- `auth.users` referencia sesiones anónimas de Supabase; si el usuario pierde el almacenamiento local, no existe recuperación automática sin un mecanismo adicional.
- La tabla `player_presence` usa leases; heartbeat, caducidad y takeover aún no están implementados.
- La retención y limpieza de recibos debe equilibrar idempotencia frente a almacenamiento. No se debe borrar un recibo mientras una petición legítima aún pueda reintentarse.

## Veredicto

**Diseño inicial preparado para revisión, no validado en base de datos.** No autoriza conectar la aplicación ni desplegar. Próximo paso: revisar el SQL, levantar Supabase local/desarrollo y ejecutar migración + pruebas negativas de permisos antes de escribir las RPC.
