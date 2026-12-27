# Supabase local — Ávalon Online

Esta configuración es exclusivamente para desarrollo local y pruebas. No contiene credenciales ni apunta a un proyecto remoto.

## Requisitos

- Docker en ejecución.
- Supabase CLI instalado.
- Node.js 18 o superior y dependencias npm instaladas.

## Flujo local

Desde la raíz del proyecto:

```bash
npm install
npm run db:start
npm run db:reset
npm run db:test
npm run db:stop
```

`db:reset` destruye y reconstruye **la base local** usando las migraciones versionadas. No usarlo contra una base remota.

## Contrato de seguridad

`app_private` se excluye deliberadamente de `api.schemas` en `config.toml`. Por tanto, el backend no debe intentar acceder a este esquema mediante PostgREST/Supabase JS. El diseño previsto es una conexión PostgreSQL directa, exclusivamente del lado servidor, con un rol SQL dedicado de privilegios mínimos. La migración 002 concede permisos a `service_role` para el caso de uso backend privilegiado documentado, pero eso no publica el esquema en PostgREST ni convierte `service_role` en una conexión PostgreSQL directa.

Las pruebas pgTAP (`001`–`003`) comprueban los invariantes de esquema, RLS y permisos catalogados en una instancia Supabase local. La autorización por comando, el aislamiento entre usuarios, la idempotencia concurrente y la reconexión se cubren en la suite Node (`test/*.test.cjs`, incluida la integración serverless con almacén compartido).
