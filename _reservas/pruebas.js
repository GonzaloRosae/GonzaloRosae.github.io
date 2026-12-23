'use strict';
// Ejecutar con: node --test _reservas/pruebas.js
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const simular = require('./simulador.js');

const LUNES = Date.parse('2027-01-11T09:00:00+01:00');
const HORA = 3600e3;
const rid = () => crypto.randomBytes(16).toString('hex');
const nueva = op => { const s = simular({ ahora: LUNES, ...op }); s.instalar(); s.ntfy.length = 0; s.correos.length = 0; return s; };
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

  const marzo = simular({ ahora: Date.parse('2027-03-25T09:00:00+01:00') }); marzo.instalar();
  const m = marzo.get({ accion: 'huecos' }).huecos;
  assert.ok(m.includes('2027-03-26T09:00:00.000Z'));           // viernes 10:00 en invierno
  assert.ok(m.includes('2027-03-29T08:00:00.000Z'));           // lunes 10:00 ya en verano
  assert.equal(new Set(m).size, m.length);
});

test('reservar crea la cita, avisa por ntfy sin datos personales y manda correo', () => {
  const s = nueva();
  const r = s.post(pedir('2027-01-12T09:00:00.000Z'));
  assert.ok(r.ok && r.meet && r.t);
  assert.equal(s.eventos.length, 1);
  assert.equal(s.eventos[0].opciones.sendUpdates, 'all');
  assert.equal(s.ntfy[0].priority, 5);
  assert.match(s.ntfy[0].message, /^Martes 12 de enero a las 10:00/);
  assert.ok(!/ana/i.test(JSON.stringify(s.ntfy)));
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
  assert.equal(s.eventos.length, 1);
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

test('repite el aviso cada hora de día hasta pulsar «Enterado»', () => {
  const s = nueva();
  s.post(pedir('2027-01-15T09:00:00.000Z'));
  s.vigilar(); assert.equal(s.ntfy.length, 1);
  s.reloj += HORA; s.vigilar(); assert.equal(s.ntfy.length, 2);
  s.reloj = Date.parse('2027-01-12T02:00:00+01:00'); s.vigilar(); assert.equal(s.ntfy.length, 2);
  s.reloj = Date.parse('2027-01-12T09:05:00+01:00'); s.vigilar(); assert.equal(s.ntfy.length, 3);
  const url = new URL(s.ntfy[2].actions[0].url);
  assert.ok(s.get(Object.fromEntries(url.searchParams)).ok);
  s.reloj += 5 * HORA; s.vigilar(); assert.equal(s.ntfy.length, 3);
  assert.equal(s.avisos().length, 0);
});

test('nunca repite más de seis veces', () => {
  const s = nueva();
  s.post(pedir('2027-01-29T09:00:00.000Z'));
  for (let i = 0; i < 100; i++) { s.reloj += HORA; s.vigilar(); }
  assert.equal(s.ntfy.length, 7);
  assert.equal(s.avisos().length, 0);
});

test('si ntfy falla, suena Google Calendar y se reintenta', () => {
  const s = nueva({ ntfy: 429 });
  s.eventos.length = 0; s.ntfy.length = 0;
  assert.ok(s.post(pedir('2027-01-12T09:00:00.000Z')).ok);
  const alarma = () => s.eventos.filter(e => e.summary.startsWith('🔔'));
  assert.equal(alarma().length, 1);
  s.reloj += 5 * 60e3; s.vigilar();
  assert.equal(alarma().length, 1);
  s.estadoNtfy = 200; s.vigilar(); s.vigilar();
  assert.equal(s.ntfy.length, 3);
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
  assert.equal(s.avisos().length, 0);
  assert.equal(s.ntfy.at(-1).title, 'Auditoría cancelada');
});

test('avisa una sola vez si el alumno rechaza la invitación', () => {
  const s = nueva();
  s.post(pedir('2027-01-15T09:00:00.000Z'));
  s.eventos[0].attendees[0].responseStatus = 'declined';
  s.vigilar(); s.vigilar();
  assert.equal(s.ntfy.filter(n => /no puede venir/.test(n.title)).length, 1);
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
