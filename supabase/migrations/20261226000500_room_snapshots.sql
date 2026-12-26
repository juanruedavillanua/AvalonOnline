-- Migración 005: Snapshots transaccionales de salas y partidas para ejecución serverless (Vercel).
-- Mantiene intactas las tablas de 001–004 y protege los datos en app_private con RLS forzado.

create table if not exists app_private.room_snapshots (
  room_id uuid primary key,
  room_code text not null unique,
  status text not null check (status in ('LOBBY', 'ACTIVE', 'FINISHED', 'CANCELLED')),
  participant_user_ids uuid[] not null default '{}',
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  version bigint not null default 0 check (version >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_activity_at timestamptz not null default now(),
  constraint room_snapshots_code_check check (room_code ~ '^[A-HJ-NP-Z2-9]{6}$')
);

create index if not exists room_snapshots_users_gin_idx
  on app_private.room_snapshots using gin (participant_user_ids);

create index if not exists room_snapshots_last_activity_idx
  on app_private.room_snapshots (last_activity_at desc);

alter table app_private.room_snapshots enable row level security;
alter table app_private.room_snapshots force row level security;
revoke all on table app_private.room_snapshots from public, anon, authenticated;
grant select, insert, update, delete on table app_private.room_snapshots to service_role;
