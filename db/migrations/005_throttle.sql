-- Ventana de 15 min para el límite de intentos (login y consulta de reservas)
alter table login_throttle add column if not exists updated_at timestamptz not null default now();