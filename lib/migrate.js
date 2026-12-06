// Aplica las migraciones pendientes la primera vez que arranca cada instancia.
// Importante: el pooler de Supabase (puerto 6543) no admite bloqueos de sesión (pg_advisory_lock): pueden quedar colgados y dejar
// las peticiones esperando. Por eso se usa una transacción con bloqueo "xact" y, si todo está aplicado, solo hace UNA consulta rápida.
const db = require('./db');
const MIGRATIONS = require('./schema');
let done;
async function run() {
    const seen = await db().query('select name from schema_migrations').then(r => new Set(r.rows.map(x => x.name)), () => null);
    if (seen && MIGRATIONS.every(m => seen.has(m.name))) return; // camino rápido: nada que aplicar
    const c = await db().connect();
    try {
        await c.query('begin');
        await c.query('select pg_advisory_xact_lock(727272)'); // una instancia a la vez; se libera sola al terminar la transacción
        await c.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
        const done_ = new Set((await c.query('select name from schema_migrations')).rows.map(r => r.name));
        for (const m of MIGRATIONS) if (!done_.has(m.name)) { await c.query(m.sql); await c.query('insert into schema_migrations (name) values ($1)', [m.name]); }
        await c.query('commit');
    } catch (e) { await c.query('rollback').catch(() => { }); throw e; }
    finally { c.release(); }
}
module.exports = () => done || (done = run().catch(e => { done = null; throw e; }));