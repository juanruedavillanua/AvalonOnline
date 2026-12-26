-- Pruebas de integración pgTAP. Se ejecutan con `supabase test db`.
create extension if not exists pgtap with schema extensions;
begin;
select plan(10);

select has_schema('app_private', 'Existe el esquema privado');
select ok(
  (select count(*) = 19 from pg_tables where schemaname = 'app_private'),
  'El esquema contiene las 19 tablas esperadas (migraciones 001–005)'
);
select ok(
  (select count(*) = 19
   from pg_class c
   join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'app_private' and c.relkind = 'r'
     and c.relrowsecurity and c.relforcerowsecurity),
  'Todas las tablas activan y fuerzan RLS'
);
select ok(
  not exists (select 1 from pg_policies where schemaname = 'app_private'),
  'No hay políticas que den acceso directo a clientes'
);
select ok(not has_schema_privilege('anon', 'app_private', 'USAGE'), 'anon no tiene USAGE en app_private');
select ok(not has_schema_privilege('authenticated', 'app_private', 'USAGE'), 'authenticated no tiene USAGE en app_private');
select ok(not has_table_privilege('anon', 'app_private.rooms', 'SELECT'), 'anon no puede leer rooms');
select ok(not has_table_privilege('authenticated', 'app_private.rooms', 'SELECT'), 'authenticated no puede leer rooms');
select ok(has_schema_privilege('service_role', 'app_private', 'USAGE'), 'service_role tiene USAGE para backend privilegiado');
select ok(has_table_privilege('service_role', 'app_private.rooms', 'SELECT'), 'service_role tiene SELECT para backend privilegiado');

select * from finish();
rollback;
