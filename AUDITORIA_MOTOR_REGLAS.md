# Auditoría del motor de reglas de Ávalon Online

**Fecha:** 26 de diciembre de 2026  
**Versión de origen:** v0.1  
**Versión resultante:** v0.3.0  
**Alcance:** inspección del código entregado, contraste reglamentario y pruebas unitarias automatizadas.

## 1. Material inspeccionado

El ZIP original contenía únicamente:

- `src/game/rules.ts`
- `src/game/rules.test-cases.md`

No incluía `package.json`, configuración de TypeScript, runner de pruebas ni suite ejecutable. El ZIP original se ha conservado sin modificar; los cambios se han realizado en una copia de trabajo.

## 2. Contraste con el reglamento

Se ha contrastado la lógica con el reglamento de Don Eskridge de *The Resistance: Avalon* y con la explicación de Dized para Oberón.

| Regla | Resultado |
|---|---|
| Jugadores de 5 a 10 | Coincide |
| Distribución Bien/Mal | Coincide en los seis tamaños |
| Tamaño de los cinco equipos | Coincide en los seis tamaños |
| Cuarta misión: dos fracasos con 7 o más jugadores | Coincide |
| Cinco equipos rechazados consecutivos | Coincide |
| Bien: solo Éxito; Mal: Éxito o Fracaso | Coincide |
| Tres misiones fallidas | Victoria del Mal |
| Tres misiones exitosas | Se activa el intento de asesinato |
| Merlín no ve a Mordred ni a Oberón | Coincide |
| Percival ve a Merlín y Morgana sin distinguirlos | Coincide |
| Oberón no conoce al resto del Mal y no es conocido por ellos | Coincide |

Fuentes consultadas:

- Reglamento: https://cdn.1j1ju.com/medias/a6/dc/c1-the-resistance-avalon-rulebook.pdf
- Dized, regla de Oberón: https://rules.dized.com/game/rZluqS52QmGdpoVxcmVLtg/kyuq11xwSK64FHOLrK_SQw/oberon

**Aclaración:** la exclusión de Oberón de la información de Merlín que aparecía en v0.1 es correcta y se ha mantenido. Oberón tampoco se revela a los demás jugadores del Mal.

## 3. Defectos encontrados y corregidos

1. **Asignaciones duplicadas:** `createGameState` comprobaba que las asignaciones apuntaran a jugadores existentes, pero no que cada jugador apareciese exactamente una vez. Podía dejar a un jugador sin personaje y duplicar otro.
2. **Roles desconocidos en tiempo de ejecución:** los tipos TypeScript no protegen datos externos en tiempo de ejecución. `getSide` y la validación de configuración ahora rechazan identificadores de rol no reconocidos.
3. **Votos ajenos al equipo:** `resolveMission` comprobaba solo el número de votos. Un voto de un ID ajeno podía sustituir al voto que faltaba de un participante. Ahora exige correspondencia exacta entre IDs votantes e integrantes del equipo, y valida los valores.
4. **Objetivo del Asesino:** `resolveAssassination` aceptaba señalar a un jugador del Mal. Ahora exige que el objetivo pertenezca al Bien.
5. **Parámetros del umbral de fracaso:** `getMissionFailThreshold` no rechazaba números de jugadores ni misiones fuera de rango. Ahora los valida.
6. **Datos básicos de jugador:** se rechazan identificadores y nombres vacíos al crear el estado.

## 4. Pruebas automatizadas

Se ha añadido:

- `package.json` con scripts de prueba y comprobación de tipos.
- `test/rules.test.cjs`, con 38 pruebas ejecutadas mediante `node:test` (31 originales y 7 nuevas para la revelación).
- `README.md` con instrucciones y límites conocidos.

Resultado de ejecución:

```text
31 tests
31 passed
0 failed
```

La compilación TypeScript en modo estricto también ha finalizado correctamente.

## 5. Funcionalidad que sigue pendiente

La auditoría no debe interpretarse como certificación completa del motor ni de la aplicación. La revelación secuencial se implementó posteriormente en la versión v0.3.0 (sección 6).

### Autorización de actores

Las funciones `proposeTeam`, `resolveTeamVote` y `resolveAssassination` no reciben una identidad de actor. La capa de API/servidor debe validar, respectivamente, que actúa el líder, el administrador autorizado y el Asesino. No se debe confiar en que la interfaz o el cliente cumplan esa restricción.

### Otras capas pendientes

- Presets y asignación aleatoria de personajes.
- DTOs separados para estado público y datos privados.
- API de servidor y validación de permisos por operación.
- Transacciones, concurrencia e idempotencia.
- Persistencia, RLS y pruebas de seguridad en Supabase.
- Pruebas de desconexión/reconexión y varios dispositivos.

## 6. Implementación posterior: MISSION_REVEAL

Se implementó el flujo secuencial en el motor puro:

- `beginMissionReveal`: exige todos los votos válidos del equipo, copia solo los valores, los mezcla y borra `privateMissionVotes`.
- `getMissionRevealView`: devuelve únicamente cartas ya reveladas y cantidad pendiente; no devuelve la baraja pendiente.
- `revealNextMissionCard`: revela exactamente una carta por llamada y no permite revelar después de agotar la baraja.
- `resolveRevealedMission`: solo resuelve cuando todas las cartas se han revelado y entonces calcula el agregado de la misión.

La baraja pendiente sigue dentro del `GameState` interno del servidor. `GameState` no es un DTO seguro para clientes: nunca debe serializarse íntegramente. La autorización del actor que solicita revelar cada carta sigue siendo responsabilidad de la API pendiente. La función de inicio exige que el servidor proporcione una fuente aleatoria criptográficamente segura; el motor valida el rango de cada valor aleatorio.

## 7. Estado final

**Motor v0.3.0:** correcciones de v0.2.0 más revelación secuencial; 38 pruebas unitarias superadas.  
**Reglas de equipos, bandos y umbral de cuarta misión:** contrastadas con el reglamento consultado.  
**Revelación anónima secuencial:** implementada en el motor puro; pendiente de integración y autorización en servidor.  
**Autorización de actores y seguridad de servidor:** pendiente de integración.  
**Supabase, RLS, concurrencia y pruebas reales:** no probados.

El siguiente trabajo recomendado es definir los contratos de servidor que aplican autorización e idempotencia antes de integrar el motor con Supabase.


## 7. Contratos de servidor — v0.4.0

Se añadió `src/game/server-contracts.ts`:
- Comandos tipados y autorización de líder, administrador, participante de misión y Asesino.
- Transferencia temporal de administración únicamente durante partida activa y si el administrador está desconectado.
- DTO público sin secretos ni votos individuales; personajes públicos solo al finalizar.
- DTO privado limitado al personaje y conocimiento del jugador autenticado.
- Control de revisión esperada para detectar escrituras obsoletas.

**Importante:** idempotencia y transacciones siguen siendo requisitos del adaptador de persistencia, no una funcionalidad ya desplegada. `GameCommandStore` es una interfaz conceptual. No hay integración Supabase/PostgreSQL, autenticación real, RLS ni pruebas de concurrencia.

Pruebas v0.4.0: 46 superadas, 0 fallidas. TypeScript estricto comprobado para `rules.ts` y `server-contracts.ts`.
