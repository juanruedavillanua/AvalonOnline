# Contratos de servidor y autorización — Ávalon Online v0.4.0

## Alcance

Esta versión añade una frontera de comandos TypeScript (`src/game/server-contracts.ts`) entre la API y el motor de reglas v0.3.0. No integra Supabase, no autentica sesiones reales y no implementa un repositorio transaccional. Es una capa de dominio pura que debe invocarse exclusivamente desde código de servidor.

## Identidad y permisos

La API debe construir `AuthenticatedActor` a partir de la sesión verificada por el servidor. Nunca debe aceptar `playerId`, rol, `adminPlayerId` ni permisos enviados en el cuerpo JSON del cliente.

| Operación | Permiso exigido |
|---|---|
| `PROPOSE_TEAM` | Líder actual |
| `RECORD_TEAM_VOTE` | Administrador actual |
| `SUBMIT_MISSION_VOTE` | Jugador de la misión; el motor valida pertenencia, duplicado y bando |
| `BEGIN_MISSION_REVEAL` | Administrador actual |
| `REVEAL_NEXT_MISSION_CARD` | Administrador actual |
| `RESOLVE_REVEALED_MISSION` | Administrador actual |
| `ASSASSINATE` | Personaje Asesino |
| `CANCEL_GAME` | Administrador actual, partida activa |
| `CLAIM_TEMPORARY_ADMIN` | Jugador conectado, solo si el administrador actual está desconectado y la partida está activa |

La reclamación de administración temporal es competitiva: dos jugadores pueden intentarla a la vez, pero la actualización de revisión en la persistencia debe permitir que solo una gane. No se permite transferencia en LOBBY/READY porque no se acordó esa función antes de iniciar la partida.

## DTOs

### Público: `toPublicGameDTO`

Incluye tablero, participantes, líder y administrador actuales, propuestas, resultados agregados y revisión. Durante `MISSION_REVEAL` solo incluye `revealedCards` y `remainingCards`; nunca incluye `pendingVotes`.

Los personajes solo aparecen en `finalRoles` cuando la fase es `FINISHED`. No se exponen `privateMissionVotes`, `roles` ni `missionReveal` interno.

### Privado: `toPrivatePlayerDTO`

Devuelve únicamente el personaje, bando y conocimiento inicial del jugador identificado por la sesión autenticada. Rechaza identidades que no pertenezcan a la partida.

La API no debe serializar ni devolver el `GameState` completo. Debe construir las respuestas con estos DTOs y tratar la persistencia privada como inaccesible a consultas directas del cliente.

## Versionado e idempotencia

Cada comando mutador lleva:
- `commandId`: identificador único generado por el cliente para esa intención y reutilizado en reintentos.
- `expectedRevision`: versión del estado que el cliente cree estar modificando.
- `command`: operación y argumentos.

`applyAuthorizedCommand` comprueba la revisión y devuelve el nuevo estado con `revision + 1`. Esto no es por sí solo una transacción ni implementa almacenamiento de idempotencia.

### Requisito obligatorio para el adaptador de persistencia

Cada ejecución debe realizarse en una única transacción de base de datos:

1. Verificar la sesión y resolver `actor.playerId` en el servidor.
2. Buscar un recibo por `(room_id, actor_player_id, command_id)`.
3. Si existe y el hash del comando coincide, devolver exactamente la respuesta almacenada. Si el mismo ID se reutiliza con otro contenido, rechazarlo.
4. Bloquear la fila de partida o aplicar una actualización condicional por `revision = expectedRevision`.
5. Cargar el estado privado y el administrador desde almacenamiento confiable.
6. Ejecutar `applyAuthorizedCommand`.
7. Guardar el nuevo estado y la nueva revisión.
8. Guardar el recibo idempotente y la respuesta DTO correspondiente.
9. Confirmar la transacción.

La restricción única del recibo y la escritura condicional de revisión deben estar en la base de datos. No basta con un `if` en memoria ni con una comprobación previa fuera de la transacción. Si la actualización de revisión afecta cero filas, devolver conflicto y pedir al cliente que recargue el tablero.

El `GameCommandStore` de este paquete documenta la interfaz conceptual; aún hace falta una implementación PostgreSQL/Supabase y pruebas de concurrencia.

## Transporte HTTP recomendado

- `POST /rooms/:roomId/commands`: recibe `CommandEnvelope`; actor desde cookie/token de sesión, no desde el body.
- `GET /rooms/:roomId/board`: devuelve `PublicGameDTO`.
- `GET /rooms/:roomId/me`: devuelve `PrivatePlayerDTO` para la sesión actual.

Los errores de autorización, fase/reglas, revisión y duplicidad deben mapearse a respuestas HTTP diferenciadas sin filtrar secretos ni detalles internos.

## Límites conocidos

- No implementa autenticación ni recuperación de sesión.
- No implementa PostgreSQL, RLS, RPC ni transacciones.
- No implementa almacenamiento real de recibos idempotentes.
- No implementa detección/heartbeat de desconexión; `connected` debe proceder de presencia controlada por servidor.
- No implementa cierre de sala, reinicio de partida ni creación/unión al lobby.
- No incluye un mecanismo para recuperar la administración original cuando vuelve a conectarse.
- La capa no sustituye pruebas de integración, seguridad, concurrencia ni reconexión.

## Validación local

```bash
npm install
npm test
npm run typecheck
```
