-- Ávalon Online — usuarios, perfiles, sesiones, recuperación, historial y estadísticas (v0.11.0)
-- Migración aditiva: NO modifica 001, 002 ni 003.
-- Todas las tablas residen en app_private (excluido de PostgREST, RLS forzado).
-- Compatible con auth.users de Supabase; en modo local standalone el backend
-- crea el registro de identidad correspondiente en auth.users o usa un adaptador.

begin;

create table if not exists app_private.user_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text unique check (email is null or email = lower(btrim(email))),
  display_name text not null check (length(btrim(display_name)) between 2 and 24),
  avatar_id text not null default 'knight-blue' check (length(avatar_id) between 1 and 40),
  locale text not null default 'es' check (locale ~ '^[a-z]{2}(-[A-Z]{2})?$'),
  preferences jsonb not null default '{"soundEnabled":true,"animationsEnabled":true,"reducedMotion":false}'::jsonb
    check (jsonb_typeof(preferences) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Credenciales aisladas de perfiles para evitar lecturas accidentales de hashes.
create table if not exists app_private.user_credentials (
  user_id uuid primary key references app_private.user_profiles(user_id) on delete cascade,
  password_hash text not null check (length(password_hash) >= 64),
  password_updated_at timestamptz not null default now()
);

-- Solo se almacena SHA-256 (32 bytes) del token de sesión opaco, nunca el token en claro.
create table if not exists app_private.user_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app_private.user_profiles(user_id) on delete cascade,
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

-- Tokens de recuperación de contraseña de un solo uso (solo hash SHA-256).
create table if not exists app_private.password_reset_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app_private.user_profiles(user_id) on delete cascade,
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists app_private.match_history (
  id uuid primary key default gen_random_uuid(),
  room_id uuid references app_private.rooms(id) on delete set null,
  room_code text check (room_code is null or room_code ~ '^[A-HJ-NP-Z2-9]{6}$'),
  player_count smallint not null check (player_count between 5 and 10),
  winner text not null check (winner in ('GOOD', 'EVIL')),
  assassination_correct boolean,
  ended_reason text not null check (
    ended_reason in ('MISSIONS_EVIL', 'FIVE_REJECTIONS', 'ASSASSINATION_SUCCESS', 'ASSASSINATION_FAILED')
  ),
  started_at timestamptz,
  finished_at timestamptz not null default now()
);

create table if not exists app_private.match_history_players (
  match_id uuid not null references app_private.match_history(id) on delete cascade,
  user_id uuid not null references app_private.user_profiles(user_id) on delete cascade,
  nickname text not null check (length(btrim(nickname)) between 1 and 24),
  role app_private.role_id not null,
  side text not null check (side in ('GOOD', 'EVIL')),
  won boolean not null,
  primary key (match_id, user_id)
);

create index if not exists user_sessions_user_idx on app_private.user_sessions(user_id);
create index if not exists user_sessions_expires_idx on app_private.user_sessions(expires_at);
create index if not exists password_reset_tokens_user_idx on app_private.password_reset_tokens(user_id);
create index if not exists match_history_finished_idx on app_private.match_history(finished_at desc);
create index if not exists match_history_players_user_idx on app_private.match_history_players(user_id);

-- Defensa en profundidad: RLS activado y forzado sin políticas para clientes.
do $$
declare
  t text;
begin
  foreach t in array array[
    'user_profiles',
    'user_credentials',
    'user_sessions',
    'password_reset_tokens',
    'match_history',
    'match_history_players'
  ]
  loop
    execute format('alter table app_private.%I enable row level security', t);
    execute format('alter table app_private.%I force row level security', t);
    execute format('revoke all on table app_private.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on table app_private.%I to service_role', t);
  end loop;
end $$;

commit;
