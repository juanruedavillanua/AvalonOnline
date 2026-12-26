-- v0.8.0: snapshot privado requerido por el adaptador transaccional.
-- Contiene el GameState completo (incluidos roles y votos privados); permanece
-- en app_private, fuera de PostgREST y sujeto a RLS forzado.
begin;

alter table app_private.game_states
  add column if not exists state_payload jsonb;

comment on column app_private.game_states.state_payload is
  'Snapshot completo privado del motor. Solo lectura/escritura desde el backend SQL; nunca devolver directamente al cliente.';

commit;
