// Correos al cliente (Gmail + contraseña de aplicación). Si el envío falla, la reserva NO se cancela.
const { ATALAYA_CONFIG: CFG } = require('./config');
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const BRAND = 'Valetexpress'; // nombre que ve el cliente
let tx;
const transport = () => tx || (tx = require('nodemailer').createTransport({ service: 'gmail', auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD } }));
const fmt = (r, p) => ({
    money: n => new Intl.NumberFormat(p.locale, { style: 'currency', currency: r.currency, minimumFractionDigits: p.decimals, maximumFractionDigits: p.decimals }).format(n),
    when: v => new Intl.DateTimeFormat(p.locale, { dateStyle: 'full', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(v + ':00Z'))
});

// Estructura común: título, código, datos, aviso de retrasos y contacto por WhatsApp
function layout(r, p, { title, intro, rows, notes = [] }) {
    const { money } = fmt(r, p), base = (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, ''), wa = 'https://wa.me/' + CFG.contact.whatsapp, num = CFG.contact.display;
    const late = `Cada día de retraso en la recogida cuesta ${money(p.lateFee)} y debes avisarnos por WhatsApp al ${num}.`;
    const tr = ([k, v]) => `<tr><td style="padding:10px 0;border-bottom:1px solid #e6ebf3;color:#66748a;font-size:13px;width:38%;vertical-align:top">${esc(k)}</td><td style="padding:10px 0;border-bottom:1px solid #e6ebf3;font-size:15px;color:#1c2a3f">${esc(v).replace(/\n/g, '<br>')}</td></tr>`;
    const html = `<div style="background:#f3f6fb;padding:24px 12px;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:14px;overflow:hidden">
<div style="background:#0b1f3a;padding:22px 26px;color:#fff;font-size:22px;font-weight:bold">${BRAND} <span style="color:#f5a524">·</span> <span style="font-size:13px;font-weight:normal;opacity:.8">${esc(p.place)}</span></div>
<div style="padding:26px">
<h2 style="margin:0 0 6px;color:#0b1f3a">${esc(title)}</h2>
<p style="margin:0 0 16px;color:#1c2a3f">${esc(intro)}</p>
<div style="background:#0b1f3a;color:#f5a524;font-size:24px;font-weight:bold;letter-spacing:2px;text-align:center;padding:14px;border-radius:10px;margin-bottom:18px">${esc(r.code)}</div>
<table style="width:100%;border-collapse:collapse">${rows.map(tr).join('')}</table>
${notes.map(n => `<p style="background:#fff6e2;border-radius:10px;padding:12px;color:#1c2a3f;font-size:14px;margin:14px 0 0">${esc(n)}</p>`).join('')}
<p style="background:#fff6e2;border-radius:10px;padding:12px;color:#1c2a3f;font-size:14px;margin:14px 0 0">⏰ ${esc(late)}</p>
<p style="color:#66748a;font-size:13px;margin:18px 0 0">Consulta el estado de tu reserva con tu código en “Mi reserva”${base ? ` (<a href="${esc(base)}/#reservas" style="color:#0b1f3a">${esc(base)}</a>)` : ''}. Con este correo también puedes cambiar la terminal de recogida.</p>
<p style="margin:16px 0 0"><a href="${wa}" style="display:inline-block;background:#25d366;color:#fff;text-decoration:none;font-weight:bold;padding:11px 18px;border-radius:10px">💬 Hablar con un asesor · ${esc(num)}</a></p>
</div></div>
<p style="text-align:center;color:#8a97ab;font-size:12px;margin:14px 0 0">${BRAND} · ${esc(p.airport)}</p></div>`;
    const text = [title, `Código: ${r.code}`, '', intro, '', ...rows.map(([k, v]) => `${k}: ${v.replace(/\n/g, ' · ')}`), '', ...notes, late,
        '', `Consulta el estado con tu código en "Mi reserva"${base ? ': ' + base + '/#reservas' : ''}. WhatsApp del asesor: ${wa}`].join('\n');
    return { html, text, prefix: r.is_test ? '[PRUEBA] ' : '' };
}
const parkName = (r, p) => (p.parking.find(x => x.id === r.parking) || {}).name || '';

// 1) Al hacer la reserva
function confirmation(r, p) {
    const { money, when } = fmt(r, p), extras = r.extras || [];
    const notes = ['🅿️ Pagas directamente en el aparcamiento al recoger tu vehículo.'].concat(p.extras.filter(x => x.note && extras.some(e => e.id === x.id)).map(x => '• ' + x.note));
    const L = layout(r, p, {
        title: '¡Reserva confirmada!', intro: `Hola ${r.customer_name}, ya tenemos tu reserva. Presenta este código al valet:`, notes, rows: [
            ['Entrega del vehículo', when(r.entrega) + '\n' + r.term_entrega], ['Recogida del vehículo', when(r.recogida) + '\n' + r.term_recogida],
            ['Vehículo', `${r.vehicle} · ${r.plate}`], ['Tipo de parking', parkName(r, p)], r.flight && ['Vuelo', r.flight],
            extras.length && ['Servicios adicionales', extras.map(e => e.name).join('\n')], ['Total a pagar', money(+r.amount)]].filter(Boolean)
    });
    return { subject: `${L.prefix}Reserva confirmada ${r.code} · ${BRAND}`, html: L.html, text: L.text };
}
// 2) Cuando el valet recibe el vehículo y queda bajo custodia (ver notifyStages en la configuración)
function custody(r, p) {
    const { when } = fmt(r, p);
    const L = layout(r, p, {
        title: 'Tu vehículo está bajo nuestra custodia', intro: `Hola ${r.customer_name}, nuestro valet ya recibió tu vehículo y queda bajo custodia de ${BRAND} en el parking. ¡Buen viaje!`, rows: [
            ['Vehículo', `${r.vehicle} · ${r.plate}`], ['Tipo de parking', parkName(r, p)], ['Recogida programada', when(r.recogida) + '\n' + r.term_recogida]]
    });
    return { subject: `${L.prefix}Tu vehículo está bajo custodia · ${r.code}`, html: L.html, text: L.text };
}
async function deliver(to, m) {
    if (!process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD) return false;
    try {
        await Promise.race([transport().sendMail({ from: `"${BRAND}" <${process.env.GMAIL_USER}>`, to, subject: m.subject, html: m.html, text: m.text }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('tiempo de espera agotado')), 8000))]);
        return true;
    } catch (e) { console.error('email:', e.message); return false; }
}
module.exports = { sendConfirmation: (r, p) => deliver(r.customer_email, confirmation(r, p)), sendCustody: (r, p) => deliver(r.customer_email, custody(r, p)), build: confirmation, buildCustody: custody };