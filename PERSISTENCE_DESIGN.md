# Ávalon Online — persistencia v0.5.0

Este paquete parte del motor y contratos v0.4.0 y añade un diseño de persistencia PostgreSQL/Supabase.

## Contenido

- `src/game/`: motor y contratos v0.4.0, sin cambios funcionales. El paquete se etiqueta v0.5.0 por el nuevo diseño de persistencia.
- `db/001_initial_schema.sql`: esquema relacional candidato; no ejecutado.
- `PERSISTENCE_DESIGN.md`: arquitectura, separación de datos, RLS y protocolo transaccional.
- `AUDITORIA_PERSISTENCIA_v0.5.0.md`: límites y riesgos abiertos.

## Validación del motor

```bash
npm install
npm test
npm run typecheck
```

Estas pruebas validan únicamente el motor/contratos TypeScript heredados. No validan el SQL ni Supabase.

**Advertencia:** no ejecutar la migración en producción. Primero debe revisarse y probarse en una instancia local/de desarrollo con políticas, funciones RPC y pruebas de seguridad completas.


## v0.6.0 — revisión del esquema

Se añade `db/002_hardening.sql` para endurecer permisos del rol backend y
constraints locales. Requiere aplicar primero `db/001_initial_schema.sql`.
`npm run test:sql-contract` ejecuta comprobaciones estáticas del contrato SQL;
no analiza ni ejecuta SQL contra PostgreSQL.

**No se incluyen todavía RPC de comandos ni un adaptador PostgreSQL real.**
No aplicar estas migraciones en producción. La validación real requiere
PostgreSQL/Supabase local, que no está disponible en este entorno.
