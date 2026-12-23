'use strict';
// Ejecutar con: node --test _reservas/pruebas.js
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const simular = require('./simulador.js');

const LUNES = Date.parse('2027-01-11T09:00:00+01:00');
const HORA = 3600e3;
const rid = () => crypto.randomBytes(16).toString('hex');
const CHAT = 777;
const CLAVE = '123456789:' + 'A'.repeat(35);
const OTRA = '987654321:' + 'B'.repeat(35);
const BOTS = { [CLAVE]: { id: 1, username: 'uno_bot' }, [OTRA]: { id: 2, username: 'dos_bot' } };
const HOLA = { update_id: 1, message: { chat: { id: CHAT, type: 'private', first_name: 'Gonzalo' } } };
const nueva = op => {
  const s = simular({ ahora: LUNES, ...op });
  s.props.TELEGRAM_TOKEN = CLAVE;
  Object.assign(s.bots, BOTS);
  s.recibidos.push(HOLA);
  s.instalar();
  s.primerAviso = s.enviados[0];
  s.enviados.length = 0; s.correos.length = 0;
  return s;
};
const pulsar = (s, mensaje, de = CHAT) => s.recibidos.push({
  update_id: s.recibidos.length + 1,
  callback_query: { id: 'q', from: { id: de }, data: mensaje.reply_markup.inline_keyboard[0][0].callback_data, message: { message_id: 5, text: mensaje.text } }
});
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

test('reservar crea la cita, avisa por Telegram sin datos personales y manda correo', () => {
  const s = nueva();
  const r = s.post(pedir('2027-01-12T09:00:00.000Z'));
  assert.ok(r.ok && r.meet && r.t);
  assert.equal(s.eventos.length, 1);
  assert.equal(s.eventos[0].opciones.sendUpdates, 'all');
  assert.equal(s.enviados[0].chat_id, String(CHAT));
  assert.match(s.enviados[0].text, /Martes 12 de enero a las 10:00/);
  assert.ok(!/ana/i.test(JSON.stringify(s.enviados)));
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
  s.vigilar(); assert.equal(s.enviados.length, 1);
  s.reloj += HORA; s.vigilar(); assert.equal(s.enviados.length, 2);
  s.reloj = Date.parse('2027-01-12T02:00:00+01:00'); s.vigilar(); assert.equal(s.enviados.length, 2);
  pulsar(s, s.enviados[1], 999);                               // otra persona no puede silenciarlo
  s.reloj = Date.parse('2027-01-12T09:05:00+01:00'); s.vigilar(); assert.equal(s.enviados.length, 3);
  pulsar(s, s.enviados[2]);
  s.reloj += 5 * HORA; s.vigilar(); assert.equal(s.enviados.length, 3);
  assert.match(s.editados[0].text, /✅ Enterado/);
  assert.equal(s.avisos().length, 0);
});

test('nunca repite más de seis veces', () => {
  const s = nueva();
  s.post(pedir('2027-01-29T09:00:00.000Z'));
  for (let i = 0; i < 100; i++) { s.reloj += HORA; s.vigilar(); }
  assert.equal(s.enviados.length, 7);
  assert.equal(s.avisos().length, 0);
});

test('si Telegram falla, suena Google Calendar y se reintenta sin filtrar la clave', () => {
  const s = nueva();
  s.telegramVa = 'lanza';
  assert.ok(s.post(pedir('2027-01-12T09:00:00.000Z')).ok);
  const alarmas = () => s.eventos.filter(e => e.summary.startsWith('🔔')).length;
  assert.equal(alarmas(), 1);
  s.reloj += 5 * 60e3; s.vigilar();
  assert.equal(alarmas(), 1);
  s.telegramVa = true; s.vigilar(); s.vigilar();
  assert.equal(s.enviados.length, 1);
  assert.ok(!s.registro.join().includes(CLAVE));
});

test('instalar conecta Telegram solo, o prueba con Google Calendar si no está', () => {
  const s = nueva();
  assert.match(s.primerAviso.text, /Prueba de la agenda/);
  assert.equal(s.props.TELEGRAM_CHAT, String(CHAT));
  assert.equal(s.eventos.length, 0);
  const sin = simular({ ahora: LUNES }); sin.props.TEMA_NTFY = 'viejo'; sin.instalar(); sin.instalar();
  assert.equal(sin.eventos.length, 2);
  assert.equal(sin.disparadores.length, 1);
  assert.ok(!('TEMA_NTFY' in sin.props));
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
  assert.equal(s.avisos().length, 0);
  assert.equal(s.enviados.at(-1).text.split('\n')[0], '🔔 Auditoría cancelada');
});

test('avisa una sola vez si el alumno rechaza la invitación', () => {
  const s = nueva();
  s.post(pedir('2027-01-15T09:00:00.000Z'));
  s.eventos[0].attendees[0].responseStatus = 'declined';
  s.vigilar(); s.vigilar();
  assert.equal(s.enviados.filter(n => /no puede venir/.test(n.text)).length, 1);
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

test('instalar explica por qué no conecta Telegram, sin enseñar la clave', () => {
  const con = (clave, props = {}, bots = BOTS) => {
    const s = simular({ ahora: LUNES, codigo: c => c.replace("TELEGRAM_TOKEN: ''", 'TELEGRAM_TOKEN: ' + JSON.stringify(clave)) });
    Object.assign(s.bots, bots); Object.assign(s.props, props);
    return s;
  };
  const registro = s => { s.instalar(); const t = s.registro.join('\n'); assert.ok(!t.includes(CLAVE) && !t.includes(OTRA)); return t; };

  assert.match(registro(con('')), /Falta la clave/);
  assert.match(registro(con('123:corta')), /no tiene la forma/);
  assert.match(registro(con(CLAVE, {}, {})), /responde a getMe: Unauthorized/);
  assert.match(registro(con(CLAVE)), /t\.me\/uno_bot, escríbele/);

  // La clave nueva del código sustituye a la guardada y olvida el chat del bot anterior
  const cambio = con(` Use this token: ${OTRA}\n`, { TELEGRAM_TOKEN: CLAVE, TELEGRAM_BOT: '1', TELEGRAM_CHAT: '5', TELEGRAM_LEIDO: '900' });
  cambio.recibidos.push(HOLA);
  assert.match(registro(cambio), /enviado desde @dos_bot/);
  assert.equal(cambio.props.TELEGRAM_CHAT, String(CHAT));
  assert.ok(!('TELEGRAM_LEIDO' in cambio.props));

  // Al actualizar desde la versión anterior, un chat ya conectado se conserva
  assert.match(registro(con('', { TELEGRAM_TOKEN: CLAVE, TELEGRAM_CHAT: String(CHAT), TELEGRAM_LEIDO: '900' })), /enviado desde @uno_bot/);

  // Una clave revocada que se quedó en el código no pisa a la que funciona
  const vieja = con(CLAVE, { TELEGRAM_TOKEN: OTRA }, { [OTRA]: BOTS[OTRA] });
  vieja.recibidos.push(HOLA);
  assert.match(registro(vieja), /enviado desde @dos_bot/);
  assert.equal(vieja.props.TELEGRAM_TOKEN, OTRA);
});
