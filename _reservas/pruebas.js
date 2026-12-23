'use strict';
// Ejecutar con: node --test _reservas/pruebas.js
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const simular = require('./simulador.js');

const LUNES = Date.parse('2027-01-11T09:00:00+01:00');
const HORA = 3600e3;
const rid = () => crypto.randomBytes(16).toString('hex');
const nueva = op => {
  const s = simular({ ahora: LUNES, ...op });
  s.instalar();
  s.eventos.length = 0; s.correos.length = 0;
  return s;
};
const pedir = (inicio, extra) => ({ accion: 'reservar', inicio, nombre: 'Ana', correo: 'ana@example.com', nivel: 'c1', rid: rid(), web: '', ...extra });

test('los huecos respetan horario, antelación, margen y cambio de hora', () => {
  const s = nueva();
  s.ocupado.push({ start: '2027-01-12T17:00:00+01:00', end: '2027-01-12T17:30:00+01:00' });
  const h = s.get({ accion: 'huecos' }).huecos;
  assert.equal(h[0], '2027-01-12T09:00:00.000Z');              // martes 10:00, con más de 24 h
  assert.ok(h.includes('2027-01-12T15:00:00.000Z'));           // 16:00
  assert.ok(!h.includes('2027-01-12T15:59:00.000Z'));
  ['16:00', '16:30'].forEach(u => assert.ok(!h.includes(`2027-01-12T${u}:00.000Z`)));   // 17:00 ocupado y 17:30 sin margen
  assert.ok(!h.some(x => [0, 6].includes(new Date(x).getUTCDay())));

  const marzo = simular({ ahora: Date.parse('2027-03-25T09:00:00+01:00') }); marzo.props.FESTIVOS = '12-25'; marzo.instalar();
  const m = marzo.get({ accion: 'huecos' }).huecos;
  assert.ok(m.includes('2027-03-29T08:00:00.000Z'));           // lunes 10:00 ya en verano
  assert.equal(new Set(m).size, m.length);
});

test('reservar crea la cita, hace sonar Google Calendar y manda correo', () => {
  const s = nueva();
  const r = s.post(pedir('2027-01-12T09:00:00.000Z'));
  assert.ok(r.ok && r.meet && r.t);
  assert.equal(s.eventos.length, 2);
  assert.equal(s.eventos[0].opciones.sendUpdates, 'all');
  assert.equal(s.alarmas()[0].summary, '🔔 Nueva auditoría reservada');
  assert.match(s.alarmas()[0].description, /^Martes 12 de enero a las 10:00/);
  assert.equal(s.alarmas()[0].transparency, 'transparent');    // la alarma no ocupa hueco
  assert.match(s.correos[0].body, /ana@example\.com/);
  assert.ok(!s.get({ accion: 'huecos' }).huecos.includes('2027-01-12T09:00:00.000Z'));
});

test('no hay dobles reservas ni citas duplicadas', () => {
  const s = nueva();
  const p = pedir('2027-01-12T09:00:00.000Z');
  const a = s.post(p);
  assert.deepEqual(s.post(p), a);                              // reenvío de la misma solicitud
  assert.equal(s.post(pedir(p.inicio, { correo: 'b@example.com' })).error, 'ocupado');
  assert.equal(s.post(pedir('2027-01-13T09:00:00.000Z', { correo: 'ANA@example.com' })).error, 'repetida');
  assert.equal(s.eventos.length - s.alarmas().length, 1);
});

test('rechaza datos falsos, huecos inventados y robots', () => {
  const s = nueva();
  const ok = '2027-01-12T09:00:00.000Z';
  assert.equal(s.post(pedir(ok, { correo: 'x' })).error, 'datos');
  assert.equal(s.post(pedir(ok, { nombre: ' ' })).error, 'datos');
  assert.equal(s.post(pedir('mañana')).error, 'datos');
  assert.equal(s.post(pedir(ok, { web: 'spam' })).error, 'datos');
  assert.equal(s.post('{roto').error, 'datos');
  assert.equal(s.post(pedir('2027-01-12T03:00:00.000Z')).error, 'ocupado');
  assert.equal(s.post(pedir('2027-01-11T09:30:00.000Z')).error, 'ocupado');   // hoy: sin antelación
  s.post(pedir(ok, { nombre: '<b>Ana</b>\nBcc: x' }));
  assert.ok(!/[<>\n]/.test(s.eventos[0].summary));
});

test('no ofrece festivos ni días cerrados', () => {
  const dias = s => new Set(s.get({ accion: 'huecos' }).huecos.map(h => h.slice(0, 10)));
  const navidad = nueva({ ahora: Date.parse('2026-12-23T12:00:00+01:00') });
  navidad.props.DIAS_CERRADOS = '2026-12-24, 2026-12-28..2026-12-30';
  const d = dias(navidad);
  ['2026-12-24', '2026-12-25', '2026-12-28', '2026-12-30', '2027-01-01', '2027-01-06'].forEach(x => assert.ok(!d.has(x), x));
  assert.ok(d.has('2026-12-31') && d.has('2027-01-05'));
  const pascua = dias(nueva({ ahora: Date.parse('2027-03-20T12:00:00+01:00') }));
  assert.ok(!pascua.has('2027-03-26') && pascua.has('2027-03-25'));
  const p28 = dias(nueva({ ahora: Date.parse('2028-04-05T12:00:00+02:00') }));
  assert.ok(!p28.has('2028-04-14') && p28.has('2028-04-13'));
});

test('si falla el correo, la reserva sigue en pie; en la lista de espera se avisa del fallo', () => {
  const s = nueva();
  s.correoFalla = true;
  assert.ok(s.post(pedir('2027-01-12T09:00:00.000Z')).ok);
  assert.equal(s.post({ accion: 'lista', nombre: 'Leo', correo: 'leo@example.com', consentimiento: true }).ok, false);
});

test('cancelar libera el hueco y deja de insistir', () => {
  const s = nueva();
  const r = s.post(pedir('2027-01-12T09:00:00.000Z'));
  assert.equal(s.get({ accion: 'cita', t: r.t }).inicio, '2027-01-12T09:00:00.000Z');
  assert.equal(s.post({ accion: 'cancelar', t: rid() }).error, 'no_existe');
  assert.ok(s.post({ accion: 'cancelar', t: r.t }).ok);
  assert.equal(s.get({ accion: 'cita', t: r.t }).error, 'no_existe');
  assert.ok(s.get({ accion: 'huecos' }).huecos.includes('2027-01-12T09:00:00.000Z'));
  assert.equal(s.alarmas().at(-1).summary, '🔔 Auditoría cancelada');
});

test('avisa una sola vez si el alumno rechaza la invitación', () => {
  const s = nueva();
  s.post(pedir('2027-01-15T09:00:00.000Z'));
  s.eventos[0].attendees[0].responseStatus = 'declined';
  s.vigilar(); s.vigilar();
  assert.equal(s.alarmas().filter(a => /no puede venir/.test(a.summary)).length, 1);
});

test('si no puede leer el calendario no ofrece huecos y avisa una vez', () => {
  const s = nueva();
  s.calendarioFalla = true;
  assert.equal(s.get({ accion: 'huecos' }).error, 'interno');
  s.get({ accion: 'huecos' });
  assert.equal(s.correos.length, 1);
});

test('hay un tope diario común a reservas y lista de espera', () => {
  const s = nueva();
  const alta = i => s.post({ accion: 'lista', nombre: 'P', correo: `p${i}@example.com`, consentimiento: true });
  for (let i = 0; i < 15; i++) assert.ok(alta(i).ok);
  assert.equal(alta(15).error, 'limite');
  assert.equal(s.post({ accion: 'lista', nombre: 'P', correo: 'z@example.com' }).error, 'datos');
  s.reloj += 24 * HORA;
  assert.ok(alta(16).ok);
});

test('cierra horas sueltas y el día anterior a cada examen del calendario', () => {
  const s = nueva();
  s.props.DIAS_CERRADOS = '2027-01-13 12:15-13:15, 2027-01-18';
  s.examenes.push(
    { summary: 'Examen de fonética', start: { dateTime: '2027-01-21T12:00:00+01:00' } },
    { summary: 'EXÁMENES finales', start: { date: '2027-01-26' } },
    { summary: 'Comprar libro', description: 'para el examen', start: { date: '2027-01-15' } });
  const h = s.get({ accion: 'huecos' }).huecos;
  const hay = f => h.includes(new Date(f + ':00+01:00').toISOString());
  const dia = d => h.some(x => x.startsWith(d));
  assert.ok(hay('2027-01-13T11:30') && !hay('2027-01-13T12:00') && !hay('2027-01-13T12:30') && hay('2027-01-13T16:00'));
  assert.ok(!dia('2027-01-18') && !dia('2027-01-20') && dia('2027-01-21'));
  assert.ok(!dia('2027-01-25') && !dia('2027-01-26'));
  assert.ok(dia('2027-01-14') && dia('2027-01-15'));
});

test('un cierre mal escrito se detecta al instalar', () => {
  const s = nueva();
  ['2027-1-5', '2027-01-05 14:00-12:00', '2027-01-09..2027-01-05'].forEach(x => {
    s.props.DIAS_CERRADOS = x;
    assert.throws(() => s.instalar(), /DIAS_CERRADOS mal escrito/);
  });
});

test('instalar limpia los restos de Telegram y ntfy y no duplica la vigilancia', () => {
  const s = simular({ ahora: LUNES });
  Object.assign(s.props, { TELEGRAM_TOKEN: 'x', TEMA_NTFY: 'x', aviso_1: '{}', HORARIO: 'L 10:00-11:00' });
  s.instalar(); s.instalar();
  assert.ok(!Object.keys(s.props).some(k => /TELEGRAM|NTFY|aviso_/.test(k)));
  assert.equal(s.props.HORARIO, 'L 10:00-11:00');
  assert.equal(s.disparadores.length, 1);
});
