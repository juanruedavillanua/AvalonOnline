# Casos de prueba automatizados del motor de reglas

La batería está en `test/rules.test.cjs` y se ejecuta con:

```bash
npm install
npm test
npm run typecheck
```

Se utiliza `node:test` (incluido en Node.js) y TypeScript para compilar el motor antes de ejecutar las pruebas. No se requiere Vitest.

## Cobertura ejecutada

- Tablas oficiales de tamaños de equipo para 5, 6, 7, 8, 9 y 10 jugadores.
- Distribución de bandos para todos los tamaños de partida.
- Umbral de fracaso de las cinco misiones, incluida la excepción de la cuarta misión con 7 o más jugadores.
- Comprobación real de uno y dos fracasos en la cuarta misión con 7, 8, 9 y 10 jugadores.
- Asignación exactamente única de personaje por jugador.
- Rechazo de roles desconocidos, nombres vacíos y parámetros fuera de rango.
- Validación del tamaño del equipo, IDs duplicados y jugadores desconocidos.
- Rechazo de votos de jugadores ajenos al equipo y de votos duplicados.
- Restricción de los jugadores del Bien a votar Éxito.
- Resolución bloqueada mientras falten votos y comprobación de que todos los votos pertenecen al equipo real.
- Recuento de éxitos y fracasos, victoria del Mal con tres misiones fallidas y activación del Asesino tras tres misiones exitosas.
- Cinco propuestas rechazadas consecutivas y reinicio del contador tras aprobar un equipo.
- Restricciones de conocimiento de Merlín, Percival, Oberón y el resto del Mal.
- Resolución del intento del Asesino: objetivo del Bien, identificación correcta de Merlín y victoria correspondiente.

## Resultado de la última ejecución

- **31 pruebas superadas.**
- **0 pruebas fallidas.**
- Compilación TypeScript estricta: correcta.

Estas pruebas son unitarias del motor; no equivalen a pruebas de integración, seguridad, concurrencia ni certificación de toda la aplicación.
