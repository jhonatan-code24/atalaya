// Panel de valets. El admin también puede tomar y atender reservas como un valet.
// GET → {open, mine, all (solo admin)} | POST {action: take | release | set (to), code}
const { wrap, send, HttpError } = require('../lib/http');
const { session } = require('../lib/auth');
const db = require('../lib/db');
const R = require('../lib/reservations');
const { active, ATALAYA_CONFIG } = require('../lib/config');
const { sendCustody } = require('../lib/email');
const { nowLocal } = require('../lib/pricing');
const { notifyN8n } = require('../lib/n8n');

const q = (sql, args) => db().query(sql, args);
const SEL = `select ${R.COLS} from reservations`;
// Los datos del cliente (nombre, teléfono, placa) solo se ven cuando la reserva ya fue tomada (el admin los ve siempre)
const view = (r, names, reveal, me) => ({
    ...R.dto(r), paymentDetail: undefined, placa: undefined, valet: names[r.assigned_to] || null, mine: !!me && r.assigned_to === me,
    ...(reveal ? { cliente: r.customer_name, telefono: r.customer_phone, placa: r.plate } : {})
});

// El admin se registra en "staff" como aprobado (sin contraseña propia) para poder tener reservas asignadas
let adminRowId;
async function adminId(email) {
    if (!adminRowId) adminRowId = (await q(`insert into staff (name, email, phone, pass_hash, status) values ('Administrador', $1, '-', '!', 'approved')
    on conflict (email) do update set status = 'approved' returning id`, [email])).rows[0].id;
    return adminRowId;
}

module.exports = wrap(['GET', 'POST'], async (req, res) => {
    const s = await session(req, ['valet', 'admin']), adm = s.role === 'admin', me = adm ? await adminId(s.email) : s.id;

    if (req.method === 'GET') {
        const names = Object.fromEntries((await q('select id, name from staff')).rows.map(x => [x.id, x.name])), now = nowLocal(active().timeZone);
        const open = (await q(`${SEL} where stage = 'open' and status in ('confirmed','pending') and recogida >= $1 order by entrega asc limit 100`, [now])).rows;
        const mine = (await q(`${SEL} where assigned_to = $1 order by (stage = 'returned'), entrega asc limit 100`, [me])).rows;
        const out = { open: open.map(r => view(r, names, adm, me)), mine: mine.map(r => view(r, names, true, me)) };
        if (adm) out.all = (await q(`${SEL} order by entrega desc limit 200`)).rows.map(r => view(r, names, true, me));
        return send(res, 200, out);
    }

    const { action, to } = req.body || {}, code = String((req.body || {}).code || '').toUpperCase();
    const ORDER = ['assigned', 'waiting', 'picked', 'parked', 'enroute', 'returned']; // el último = carro entregado → reserva completada
    const LOG = st => `stage_log = stage_log || jsonb_build_array(jsonb_build_object('stage', ${st}::text, 'at', now()))`;
    let r;
    if (action === 'take') { // atómico: si otro la tomó antes, no actualiza nada
        r = (await q(`update reservations set assigned_to = $2::uuid, stage = 'assigned', assigned_at = now(), ${LOG("'assigned'")}, updated_at = now() where code = $1 and stage = 'open' and status in ('confirmed','pending') returning ${R.COLS}`, [code, me])).rows[0];
        if (!r) throw new HttpError(409, 'Otro valet ya tomó esta reserva.');
    } else if (action === 'release') { // el valet solo antes de empezar; el admin en cualquier momento (menos si ya se entregó)
        r = (await q(`update reservations set assigned_to = null, stage = 'open', assigned_at = null, ${LOG("'open'")}, updated_at = now() where code = $1 and stage in ('assigned','waiting','picked','parked','enroute') and ($3::boolean or (assigned_to = $2::uuid and stage = 'assigned')) returning ${R.COLS}`, [code, me, adm])).rows[0];
        if (!r) throw new HttpError(409, 'No se puede liberar: la reserva ya avanzó o cambió. Actualiza la lista.');
    } else if (action === 'set') { // solo al estado siguiente o al anterior (para corregir un error), y solo en reservas propias
        const i = ORDER.indexOf(to), cur = (await q('select stage from reservations where code = $1 and assigned_to = $2::uuid', [code, me])).rows[0], j = cur ? ORDER.indexOf(cur.stage) : -1;
        if (i < 0 || j < 0 || cur.stage === 'returned' || Math.abs(i - j) !== 1) throw new HttpError(409, 'Cambio de estado no permitido. Actualiza la lista.');
        r = (await q(`update reservations set stage = $3::text, ${LOG('$3')},
        status = case when $3::text = 'returned' then 'completed' else status end,
        payment_status = case when $3::text = 'returned' and payment_method = 'cash' then 'paid' else payment_status end,
        paid_at = case when $3::text = 'returned' and payment_method = 'cash' then now() else paid_at end, updated_at = now()
        where code = $1 and stage = $2 and assigned_to = $4::uuid returning ${R.COLS}`, [code, cur.stage, to, me])).rows[0];
        if (!r) throw new HttpError(409, 'La reserva cambió de estado. Actualiza la lista.');
    } else if (action === 'cancel') { // "cancelada por el cliente": solo antes de recoger el vehículo (el admin también si aún no se tomó). Es un estado: no se borra nada
        r = (await q(`update reservations set stage = 'cancelled', status = 'cancelled', ${LOG("'cancelled'")}, updated_at = now() where code = $1 and ((assigned_to = $2::uuid and stage in ('assigned','waiting')) or ($3::boolean and stage in ('open','assigned','waiting'))) returning ${R.COLS}`, [code, me, adm])).rows[0];
        if (!r) throw new HttpError(409, 'Solo se puede cancelar antes de recoger el vehículo. Actualiza la lista.');
    } else if (action === 'reopen' && adm) { // el admin puede reactivar una cancelación hecha por error
        r = (await q(`update reservations set stage = 'open', status = 'confirmed', assigned_to = null, assigned_at = null, ${LOG("'open'")}, updated_at = now() where code = $1 and stage = 'cancelled' returning ${R.COLS}`, [code])).rows[0];
        if (!r) throw new HttpError(409, 'La reserva no está cancelada.');
    } else throw new HttpError(400, 'Acción no válida.');

    const ev = { take: 'reservation.assigned', release: 'reservation.released', cancel: 'reservation.cancelled', reopen: 'reservation.reopened' }[action] || (to === 'returned' ? 'reservation.completed' : 'reservation.stage');
    const mail = action === 'set' && ATALAYA_CONFIG.notifyStages.includes(to); // correo al cliente cuando el vehículo queda en custodia
    await Promise.all([notifyN8n(ev, { ...R.full(r), valet: s.name }), mail ? sendCustody(r, ATALAYA_CONFIG.profiles[r.profile] || active()) : null]);
    send(res, 200, { ok: true, reservation: view(r, { [r.assigned_to]: s.name }, true, me) });
});