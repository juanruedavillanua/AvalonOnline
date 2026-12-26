-- Ávalon Online — endurecimiento del esquema candidato v0.6.0
-- Requiere haber aplicado db/001_initial_schema.sql en una base desechable.
-- No crea RPC ni sustituye las validaciones de dominio del servidor.
begin;

-- El esquema app_private no debe añadirse a los esquemas expuestos por
-- PostgREST. Estos permisos son para el rol backend privilegiado únicamente.
grant usage on schema app_private to service_role;
grant select, insert, update, delete on all tables in schema app_private to service_role;
grant usage, select, update on all sequences in schema app_private to service_role;

-- Las tablas futuras creadas por el propietario de las migraciones también
-- quedan accesibles al rol backend. Ejecutar esta migración con ese propietario.
alter default privileges in schema app_private
  grant select, insert, update, delete on tables to service_role;
alter default privileges in schema app_private
  grant usage, select, update on sequences to service_role;

-- Hash SHA-256 binario y respuesta JSON objeto: evita recibos mal formados.
alter table app_private.command_receipts
  add constraint command_receipts_sha256_check
  check (octet_length(request_hash) = 32),
  add constraint command_receipts_response_object_check
  check (jsonb_typeof(response_payload) = 'object');

-- La clave normalizada debe corresponder al apodo. La normalización Unicode
-- adicional, si se desea, debe hacerse de forma idéntica en la API.
alter table app_private.players
  add constraint players_nickname_key_check
  check (nickname_key = lower(btrim(nickname)));

-- Una propuesta no puede estar resuelta sin resultado ni tener resultado
-- mientras siga abierta.
alter table app_private.team_proposals
  add constraint team_proposals_resolution_pair_check
  check (
    (approved is null and resolved_at is null)
    or
    (approved is not null and resolved_at is not null)
  );

-- Resultado y contadores de misión se escriben como una unidad lógica.
alter table app_private.missions
  add constraint missions_resolution_fields_check
  check (
    (result is null and success_count is null and fail_count is null and resolved_at is null)
    or
    (result is not null and success_count is not null and fail_count is not null and resolved_at is not null)
  );

-- No se permiten contadores agregados negativos ni sumas sin sentido.
alter table app_private.missions
  add constraint missions_counts_nonnegative_check
  check (
    (success_count is null and fail_count is null)
    or
    (success_count >= 0 and fail_count >= 0)
  );

-- El ganador solo puede existir en estado FINISHED; FINISHED requiere ganador.
alter table app_private.game_states
  add constraint game_states_winner_phase_check
  check (
    (phase = 'FINISHED' and winner is not null)
    or
    (phase <> 'FINISHED' and winner is null)
  );

commit;
