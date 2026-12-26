const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const initial = fs.readFileSync(path.join(__dirname, '../db/001_initial_schema.sql'), 'utf8');
const hardening = fs.readFileSync(path.join(__dirname, '../db/002_hardening.sql'), 'utf8');

test('el esquema inicial guarda los votos y las cartas sin mezclarlos', () => {
  assert.match(initial, /create table app_private\.mission_votes/i);
  assert.match(initial, /create table app_private\.mission_reveal_cards/i);
  const reveal = initial.split(/create table app_private\.mission_reveal_cards/i)[1].split(/;/)[0];
  assert.doesNotMatch(reveal, /player_id/i);
});

test('las tablas privadas fuerzan RLS y no conceden acceso a clientes', () => {
  assert.match(initial, /enable row level security/i);
  assert.match(initial, /force row level security/i);
  assert.match(initial, /revoke all on all tables in schema app_private from public, anon, authenticated/i);
  assert.doesNotMatch(initial, /create policy/i);
});

test('el backend recibe permisos explícitos sin concederlos a clientes', () => {
  assert.match(hardening, /grant usage on schema app_private to service_role/i);
  assert.match(hardening, /grant select, insert, update, delete on all tables in schema app_private to service_role/i);
  assert.doesNotMatch(hardening, /grant .* to (public|anon|authenticated)/i);
});

test('se refuerzan recibos, apodos y campos de resolución', () => {
  assert.match(hardening, /octet_length\(request_hash\) = 32/i);
  assert.match(hardening, /jsonb_typeof\(response_payload\) = 'object'/i);
  assert.match(hardening, /players_nickname_key_check/i);
  assert.match(hardening, /team_proposals_resolution_pair_check/i);
  assert.match(hardening, /missions_resolution_fields_check/i);
  assert.match(hardening, /game_states_winner_phase_check/i);
});


test('las migraciones Supabase coinciden con las migraciones fuente', () => {
  const migration1 = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261226000100_initial_schema.sql'), 'utf8');
  const migration2 = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261226000200_hardening.sql'), 'utf8');
  assert.equal(migration1, initial);
  assert.equal(migration2, hardening);
});

test('PostgREST no expone el esquema privado', () => {
  const config = fs.readFileSync(path.join(__dirname, '../supabase/config.toml'), 'utf8');
  const apiSection = config.split('[api]')[1].split('\n[')[0];
  assert.match(apiSection, /schemas\s*=\s*\["public", "graphql_public"\]/);
  assert.doesNotMatch(apiSection, /app_private/);
});

test('la migración v0.8 añade un snapshot privado sin exponerlo por PostgREST', () => {
  const migration = fs.readFileSync(path.join(__dirname, '../db/003_command_snapshot.sql'), 'utf8');
  const supabaseMigration = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261226000300_command_snapshot.sql'), 'utf8');
  const config = fs.readFileSync(path.join(__dirname, '../supabase/config.toml'), 'utf8');
  assert.equal(migration, supabaseMigration);
  assert.match(migration, /alter table app_private\.game_states[\s\S]*add column if not exists state_payload jsonb/i);
  assert.match(config.split('[api]')[1].split('\n[')[0], /schemas\s*=\s*\["public", "graphql_public"\]/);
});

test('el adaptador agrupa bloqueo, recibo, snapshot y commit en una transacción', () => {
  const adapter = fs.readFileSync(path.join(__dirname, '../src/persistence/postgres-game-command-adapter.ts'), 'utf8');
  assert.match(adapter, /begin/i);
  assert.match(adapter, /for update/i);
  assert.match(adapter, /command_receipts/i);
  assert.match(adapter, /state_payload\s*=\s*\$8::jsonb/i);
  assert.match(adapter, /commit/i);
  assert.match(adapter, /rollback/i);
  assert.match(adapter, /decode\(\$4, 'hex'\)/i);
});

test('el inicializador persiste sala, miembros, secretos y snapshot dentro de BEGIN/COMMIT', () => {
  const initializer = fs.readFileSync(path.join(__dirname, '../src/persistence/postgres-game-initializer.ts'), 'utf8');
  assert.match(initializer, /insert into app_private\.rooms/i);
  assert.match(initializer, /insert into app_private\.players/i);
  assert.match(initializer, /insert into app_private\.player_secrets/i);
  assert.match(initializer, /insert into app_private\.player_presence/i);
  assert.match(initializer, /insert into app_private\.game_states/i);
  assert.match(initializer, /state_payload/i);
  assert.match(initializer, /BEGIN[\s\S]*COMMIT[\s\S]*ROLLBACK/i);
  assert.match(initializer, /validateRoleSetup/i);
});
