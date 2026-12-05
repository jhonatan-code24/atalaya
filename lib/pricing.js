const ms = v => Date.parse(v + ':00Z'); // 'YYYY-MM-DDTHH:mm' tratado como hora local de la sede
const nowLocal = tz => new Date().toLocaleString('sv-SE', { timeZone: tz }).slice(0, 16).replace(' ', 'T');

// Cálculo oficial por días de 24 h iniciados: total = first + step × (días − 1)  →  21, 26, 31, 36... €
function quote(cfg, p, { entrega, recogida, extras = [], parking }) {
    const park = p.parking.find(x => x.id === parking), mins = (ms(recogida) - ms(entrega)) / 60000;
    const days = Math.max(1, Math.ceil(mins / 1440)), f = 10 ** p.decimals, rd = x => Math.round(x * f) / f;
    const money = n => new Intl.NumberFormat(p.locale, { style: 'currency', currency: p.currency, minimumFractionDigits: p.decimals, maximumFractionDigits: p.decimals }).format(n);
    const extraDays = days - 1, lines = [{ label: `${park.name} · primer día`, amount: park.first }];
    if (extraDays) lines.push({ label: `${extraDays} ${extraDays === 1 ? 'día adicional' : 'días adicionales'} × ${money(park.step)}`, amount: park.step * extraDays });
    const ex = p.extras.filter(x => Array.isArray(extras) && extras.includes(x.id)), valetFee = p.valetFee || 0;
    const total = rd(lines.reduce((s, l) => s + l.amount, 0) + valetFee + ex.reduce((s, x) => s + x.price, 0));
    const dd = Math.floor(mins / 1440), hh = Math.floor(mins % 1440 / 60), mm = Math.round(mins % 60);
    return {
        lines, extras: ex, valetFee, total, currency: p.currency, days, parking: park.id,
        dur: [dd && dd + ' d', hh && hh + ' h', mm && mm + ' min'].filter(Boolean).join(' ')
    };
}
// Lo que ve el cliente: solo el total (nunca el desglose por día)
const publicQuote = ({ lines, ...q }) => q;
module.exports = { quote, publicQuote, ms, nowLocal };