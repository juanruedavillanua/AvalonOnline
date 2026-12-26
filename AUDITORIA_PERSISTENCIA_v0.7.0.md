# Auditoría de persistencia — v0.7.0

## Alcance de esta entrega

Se añade una configuración local Supabase reproducible, se versionan las migraciones 001 y 002 bajo `supabase/migrations/` y se incorpora una suite pgTAP para inspeccionar los invariantes de seguridad del catálogo PostgreSQL.

## Qué sí queda preparado

- `app_private` permanece fuera de los esquemas publicados por PostgREST.
- Las migraciones anteriores se conservan sin cambios en `db/` y se copian a la ruta estándar de migraciones Supabase.
- Los comandos npm para iniciar, reiniciar, probar y detener el stack local quedan documentados.
- La suite pgTAP comprueba la existencia del esquema y las tablas, RLS activado/forzado, ausencia de políticas cliente y permisos básicos de roles.

## Qué no se ha podido validar aquí

En este entorno no están disponibles Docker, Supabase CLI ni PostgreSQL (`docker`, `supabase`, `psql`/`postgres`). Por ello no se ha iniciado el stack, no se han aplicado las migraciones y no se afirma que la suite pgTAP pase. Los tests TypeScript y los checks estáticos SQL no equivalen a ejecución real.

## Riesgos y trabajo pendiente

1. Revisar la suite pgTAP contra la versión exacta de Supabase CLI/PostgreSQL que se vaya a usar; la prueba de exposición toma como contrato el `config.toml` versionado.
2. Crear un rol SQL backend dedicado con privilegios mínimos y validar su conexión directa desde el servidor. No guardar su contraseña en el repositorio ni en el cliente.
3. Implementar transacciones completas por comando: idempotencia, lock/CAS de sala, expectedRevision, autorización, escritura del estado y recibo en una sola transacción.
4. Añadir pruebas concurrentes de doble envío, reintento con mismo commandId y mismo hash, reutilización de commandId con hash distinto, carreras de propuestas/votos y aislamiento entre salas.
5. Implementar el adaptador PostgreSQL real y pruebas de integración antes de conectar una interfaz.

**Estado:** infraestructura de pruebas preparada; ejecución de PostgreSQL/Supabase pendiente. No desplegado y sin conexión a servicios remotos.
