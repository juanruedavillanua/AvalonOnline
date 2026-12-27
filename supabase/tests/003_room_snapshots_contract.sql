-- Pruebas pgTAP para migraciones 005 (room_snapshots) y 006 (perfiles standalone).
create extension if not exists pgtap with schema extensions;
begin;
select plan(8);

select has_table('app_private', 'room_snapshots', 'Existe la tabla privada room_snapshots');
select col_is_pk('app_private', 'room_snapshots', 'room_id', 'room_id es la clave primaria de room_snapshots');
select ok(
  (select c.relrowsecurity and c.relforcerowsecurity
   from pg_class c
   join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'app_private' and c.relname = 'room_snapshots'),
  'room_snapshots activa y fuerza RLS'
);
select ok(not has_table_privilege('anon', 'app_private.room_snapshots', 'SELECT'), 'anon no puede leer room_snapshots');
select ok(not has_table_privilege('authenticated', 'app_private.room_snapshots', 'SELECT'), 'authenticated no puede leer room_snapshots');
select ok(has_table_privilege('service_role', 'app_private.room_snapshots', 'SELECT'), 'service_role puede leer room_snapshots');
select ok(
  not exists (select 1 from pg_constraint where conname = 'user_profiles_user_id_fkey'),
  'La migración 006 elimina la FK de user_profiles a auth.users'
);
select ok(
  not exists (select 1 from pg_constraint where conname = 'match_history_room_id_fkey'),
  'La migración 006 elimina la FK de match_history a app_private.rooms'
);

select * from finish();
rollback;
