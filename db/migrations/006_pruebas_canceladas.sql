-- Reservas de prueba (PRUEBA-00, PRUEBA-01...), estado "cancelada" y protección contra borrado
alter table reservations add column if not exists is_test boolean not null default false;
create sequence if not exists reservation_test_seq minvalue 0 start with 0;
alter table reservations drop constraint if exists reservations_stage_check;
alter table reservations add constraint reservations_stage_check
  check (stage in ('open','assigned','waiting','picked','parked','enroute','returned','cancelled'));
-- Las reservas reales no se pueden eliminar (solo cambiar de estado). Las de prueba sí.
create or replace function reservations_no_delete() returns trigger language plpgsql as $$
begin
  if old.is_test then return old; end if;
  raise exception 'Las reservas no se pueden eliminar: cancélalas cambiando su estado.';
end $$;
drop trigger if exists reservations_no_delete on reservations;
create trigger reservations_no_delete before delete on reservations for each row execute function reservations_no_delete();