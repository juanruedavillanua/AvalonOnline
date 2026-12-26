-- Pruebas pgTAP para migración 004 (usuarios, perfiles, sesiones, historial).
create extension if not exists pgtap with schema extensions;
begin;
select plan(8);

select ok(
  (select count(*) = 6
   from pg_tables
   where schemaname = 'app_private'
     and tablename in ('user_profiles','user_credentials','user_sessions','password_reset_tokens','match_history','match_history_players')),
  'Existen las 6 tablas de usuarios e historial'
);
select ok(
  (select count(*) = 6
   from pg_class c
   join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'app_private' and c.relkind = 'r'
     and c.relname in ('user_profiles','user_credentials','user_sessions','password_reset_tokens','match_history','match_history_players')
     and c.relrowsecurity and c.relforcerowsecurity),
  'Las 6 tablas nuevas activan y fuerzan RLS'
);
select ok(not has_table_privilege('anon', 'app_private.user_credentials', 'SELECT'), 'anon no puede leer credenciales');
select ok(not has_table_privilege('authenticated', 'app_private.user_credentials', 'SELECT'), 'authenticated no puede leer credenciales');
select ok(not has_table_privilege('anon', 'app_private.user_sessions', 'SELECT'), 'anon no puede leer sesiones');
select ok(not has_table_privilege('authenticated', 'app_private.user_sessions', 'SELECT'), 'authenticated no puede leer sesiones');
select ok(has_table_privilege('service_role', 'app_private.user_profiles', 'SELECT'), 'service_role puede leer perfiles');
select ok(has_table_privilege('service_role', 'app_private.match_history', 'INSERT'), 'service_role puede registrar historial');

select * from finish();
rollback;
