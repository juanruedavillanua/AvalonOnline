-- Migración 006: Permite autenticación propia (scrypt) y room_snapshots sin requerir filas previas en auth.users o app_private.rooms.
alter table app_private.user_profiles
  drop constraint if exists user_profiles_user_id_fkey;

alter table app_private.match_history
  drop constraint if exists match_history_room_id_fkey;
