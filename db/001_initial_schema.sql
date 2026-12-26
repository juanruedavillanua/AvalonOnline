-- Ávalon Online — esquema inicial de persistencia (v0.5.0)
-- BORRADOR DE REVISIÓN: no ejecutar en un proyecto Supabase de producción.
-- Todas las tablas viven en un esquema NO expuesto por PostgREST.

begin;

create schema if not exists app_private;

revoke all on schema app_private from public, anon, authenticated;

create type app_private.room_status as enum ('LOBBY', 'ACTIVE', 'FINISHED', 'CANCELLED');
create type app_private.game_phase as enum (
  'LOBBY', 'READY', 'TEAM_PROPOSAL', 'TEAM_VOTE_RESULT',
  'MISSION_VOTING', 'MISSION_REVEAL', 'ASSASSINATION', 'FINISHED', 'CANCELLED'
);
create type app_private.role_id as enum (
  'MERLIN', 'PERCIVAL', 'LOYAL_SERVANT', 'ASSASSIN',
  'MORGANA', 'MORDRED', 'OBERON', 'MINION_OF_MORDRED'
);
create type app_private.vote_value as enum ('SUCCESS', 'FAIL');
create type app_private.mission_result as enum ('SUCCESS', 'FAIL');

create table app_private.rooms (
  id uuid primary key default gen_random_uuid(),
  room_code text not null unique check (room_code ~ '^[A-HJ-NP-Z2-9]{6}$'),
  status app_private.room_status not null default 'LOBBY',
  admin_player_id uuid,
  config jsonb not null default '{}'::jsonb,
  revision bigint not null default 0 check (revision >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_activity_at timestamptz not null default now()
);

create table app_private.players (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references app_private.rooms(id) on delete cascade,
  auth_user_id uuid not null references auth.users(id) on delete cascade,
  nickname text not null check (length(btrim(nickname)) between 1 and 24),
  nickname_key text not null,
  is_ready boolean not null default false,
  joined_at timestamptz not null default now(),
  unique (room_id, id),
  unique (room_id, auth_user_id),
  unique (room_id, nickname_key)
);

alter table app_private.rooms
  add constraint rooms_admin_player_fk
  foreign key (id, admin_player_id)
  references app_private.players(room_id, id)
  deferrable initially deferred;

-- Presencia temporal: el cliente no escribe esta tabla directamente.
-- La API/servidor actualiza leases tras verificar la sesión.
create table app_private.player_presence (
  room_id uuid not null,
  player_id uuid not null,
  lease_expires_at timestamptz not null,
  updated_at timestamptz not null default now(),
  primary key (room_id, player_id),
  foreign key (room_id, player_id)
    references app_private.players(room_id, id) on delete cascade
);

-- Estado de dominio no secreto. La propuesta activa se normaliza abajo.
create table app_private.game_states (
  room_id uuid primary key references app_private.rooms(id) on delete cascade,
  phase app_private.game_phase not null,
  leader_player_id uuid not null,
  mission_number smallint not null default 1 check (mission_number between 1 and 5),
  failed_team_proposals smallint not null default 0 check (failed_team_proposals between 0 and 5),
  current_proposal_number integer not null default 1 check (current_proposal_number >= 1),
  winner text check (winner in ('GOOD', 'EVIL')),
  updated_at timestamptz not null default now(),
  foreign key (room_id, leader_player_id)
    references app_private.players(room_id, id)
    deferrable initially deferred
);

create table app_private.player_secrets (
  room_id uuid not null,
  player_id uuid not null,
  role app_private.role_id not null,
  primary key (room_id, player_id),
  foreign key (room_id, player_id)
    references app_private.players(room_id, id) on delete cascade
);

create table app_private.team_proposals (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references app_private.rooms(id) on delete cascade,
  mission_number smallint not null check (mission_number between 1 and 5),
  proposal_number integer not null check (proposal_number >= 1),
  leader_player_id uuid not null,
  approved boolean,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (room_id, mission_number, proposal_number),
  unique (room_id, id),
  foreign key (room_id, leader_player_id)
    references app_private.players(room_id, id)
);

create table app_private.team_proposal_members (
  room_id uuid not null,
  proposal_id uuid not null,
  player_id uuid not null,
  primary key (room_id, proposal_id, player_id),
  foreign key (room_id, proposal_id)
    references app_private.team_proposals(room_id, id) on delete cascade,
  foreign key (room_id, player_id)
    references app_private.players(room_id, id)
);

create table app_private.missions (
  room_id uuid not null references app_private.rooms(id) on delete cascade,
  mission_number smallint not null check (mission_number between 1 and 5),
  proposal_id uuid not null,
  result app_private.mission_result,
  success_count smallint check (success_count >= 0),
  fail_count smallint check (fail_count >= 0),
  resolved_at timestamptz,
  primary key (room_id, mission_number),
  foreign key (room_id, proposal_id)
    references app_private.team_proposals(room_id, id)
);

create table app_private.mission_members (
  room_id uuid not null,
  mission_number smallint not null,
  player_id uuid not null,
  primary key (room_id, mission_number, player_id),
  foreign key (room_id, mission_number)
    references app_private.missions(room_id, mission_number) on delete cascade,
  foreign key (room_id, player_id)
    references app_private.players(room_id, id)
);

-- Votos identificables solo mientras se reciben. Se borran al iniciar revelación.
create table app_private.mission_votes (
  room_id uuid not null,
  mission_number smallint not null,
  player_id uuid not null,
  vote app_private.vote_value not null,
  submitted_at timestamptz not null default now(),
  primary key (room_id, mission_number, player_id),
  foreign key (room_id, mission_number, player_id)
    references app_private.mission_members(room_id, mission_number, player_id)
    on delete cascade
);

-- Baraja anónima: deliberadamente NO contiene player_id ni otra autoría.
create table app_private.mission_reveal_cards (
  room_id uuid not null,
  mission_number smallint not null,
  card_position smallint not null check (card_position >= 1),
  vote app_private.vote_value not null,
  revealed_at timestamptz,
  primary key (room_id, mission_number, card_position),
  foreign key (room_id, mission_number)
    references app_private.missions(room_id, mission_number) on delete cascade
);

-- Recibos idempotentes. response_payload solo es legible por el backend.
create table app_private.command_receipts (
  room_id uuid not null references app_private.rooms(id) on delete cascade,
  actor_player_id uuid not null,
  command_id uuid not null,
  request_hash bytea not null,
  result_revision bigint not null check (result_revision >= 0),
  response_payload jsonb not null,
  created_at timestamptz not null default now(),
  primary key (room_id, actor_player_id, command_id),
  foreign key (room_id, actor_player_id)
    references app_private.players(room_id, id)
);

-- Solo los roles opcionales únicos se restringen; puede haber varios
-- LOYAL_SERVANT y MINION_OF_MORDRED en una misma sala.
create unique index player_secrets_singleton_role_idx
  on app_private.player_secrets(room_id, role)
  where role in ('MERLIN', 'PERCIVAL', 'ASSASSIN', 'MORGANA', 'MORDRED', 'OBERON');

create index players_auth_user_idx on app_private.players(auth_user_id);
create index player_presence_expiry_idx on app_private.player_presence(lease_expires_at);
create index team_proposals_room_mission_idx on app_private.team_proposals(room_id, mission_number, proposal_number desc);
create index command_receipts_created_idx on app_private.command_receipts(created_at);

-- Defensa en profundidad: sin políticas, anon/authenticated no obtienen filas.
-- El backend privilegiado debe ser la única vía de acceso. service_role de
-- Supabase tiene BYPASSRLS: su secreto jamás puede llegar al navegador.
do $$
declare
  t record;
begin
  for t in
    select tablename
    from pg_tables
    where schemaname = 'app_private'
  loop
    execute format('alter table app_private.%I enable row level security', t.tablename);
    execute format('alter table app_private.%I force row level security', t.tablename);
  end loop;
end $$;

revoke all on all tables in schema app_private from public, anon, authenticated;
revoke all on all sequences in schema app_private from public, anon, authenticated;

commit;
