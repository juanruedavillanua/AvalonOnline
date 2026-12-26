# Auditoría de persistencia — v0.9.0

## Entrega

Se incorpora `PostgresGameInitializer`, responsable de crear el primer estado de
una partida en una única transacción PostgreSQL. Inserta:

1. `app_private.rooms` con código, estado ACTIVE, administrador, configuración y revisión 0.
2. `app_private.players` con `auth_user_id`, apodo y estado preparado.
3. `app_private.game_states` con fase inicial y `state_payload` privado completo.
4. `app_private.player_secrets` con el personaje asignado a cada jugador.
5. `app_private.player_presence` con una lease inicial de 90 segundos.

El administrador y el líder inicial se validan contra los jugadores suministrados.
El conjunto de roles se valida con `validateRoleSetup` y `createGameState` antes
 de abrir la conexión. La escritura usa BEGIN/COMMIT; cualquier error posterior a
BEGIN intenta ROLLBACK y siempre libera el cliente.

## Driver

Se declara `pg` como dependencia de ejecución. Las clases de persistencia siguen
recibiendo una interfaz estructural compatible con `node-postgres`, manteniendo el
motor de reglas independiente del driver. El servidor debe crear y configurar el
`Pool`, mantener `DATABASE_URL` exclusivamente en el servidor y cerrarlo durante
el apagado ordenado de la aplicación.

## Verificaciones ejecutadas

- `npm test`: 59/59.
- `npm run typecheck`: correcto.
- `npm run test:sql-contract`: 9/9.
- Las 4 pruebas nuevas usan un cliente simulado para comprobar el orden de escrituras,
  la persistencia de los cinco secretos/presencias, el snapshot inicial y el rollback.

## Límites y riesgos pendientes

1. **No es una prueba de integración real.** No se dispone aquí de Docker, Supabase
   CLI ni PostgreSQL; no se ejecutaron migraciones ni consultas contra un servidor.
2. **Identidad:** el llamador debe verificar cada sesión y que los `authUserId`
   existan en `auth.users`. El inicializador no autentica ni autoriza la creación.
3. **Reparto:** roles y líder deben generarse en backend con aleatoriedad criptográfica.
   No se implementa todavía un generador de reparto ni una política de configuración.
4. **Driver:** se ha declarado `pg` y se ha documentado su composición; el proceso
   servidor HTTP/WebSocket, el pool real, TLS y el apagado ordenado aún no existen.
5. **Transiciones:** las tablas relacionales de propuestas, misiones y votos no se
   actualizan aún con cada comando; el snapshot sigue siendo fuente de verdad.
6. **Presencia:** la lease inicial es un valor temporal de 90 segundos; aún no existe
   heartbeat, renovación, expiración ni recuperación de sesión implementados.
7. **Seguridad:** `app_private` no debe exponerse por PostgREST. Usar conexión directa
   desde backend con rol dedicado de privilegios mínimos; nunca incluir secretos en
   código cliente ni en el repositorio.
8. **Concurrencia:** faltan pruebas reales de dos inicializaciones simultáneas con
   el mismo código, restricciones únicas, rollback SQL y comandos concurrentes.

## Estado

Inicializador transaccional implementado y probado con mocks. No certificado para
producción. Sin conexión remota, sin despliegue y sin validación PostgreSQL real.
