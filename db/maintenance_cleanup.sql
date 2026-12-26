-- Mantenimiento operativo de app_private (ejecutar periódicamente en servidor).
-- NO borra partidas ni historial; solo limpia artefactos efímeros caducados.

begin;

-- Recibos idempotentes con más de 24 horas (ajustable según política de reintentos).
delete from app_private.command_receipts
 where created_at < now() - interval '24 hours';

-- Sesiones revocadas o expiradas hace más de 7 días.
delete from app_private.user_sessions
 where (expires_at < now() - interval '7 days')
    or (revoked_at is not null and revoked_at < now() - interval '7 days');

-- Tokens de recuperación de contraseña usados o caducados hace más de 24 horas.
delete from app_private.password_reset_tokens
 where (expires_at < now() - interval '24 hours')
    or (used_at is not null and used_at < now() - interval '24 hours');

commit;
