/**
 * AGENDA DE AUDITORÍAS DE gonzalorosae.es
 *
 * Se ejecuta en Google Apps Script, dentro de la cuenta de Google de Gonzalo.
 * Ofrece los huecos libres, guarda cada reserva en Google Calendar con enlace de
 * Meet, invita al alumno y avisa a Gonzalo hasta que pulsa «Enterado».
 *
 * Instalación y mantenimiento: LEEME.md, en esta misma carpeta.
 *
 * Los ajustes de abajo solo son los valores iniciales. Al ejecutar instalar() se
 * copian a «Configuración del proyecto > Propiedades de la secuencia de comandos»,
 * y a partir de ahí se cambian allí, sin tocar el código ni volver a implementar.
 */
const AJUSTES_INICIALES = {
  // Días: L M X J V S D. Varias franjas separadas por espacios; días separados por punto y coma.
  HORARIO: 'L 10:00-13:00 16:00-20:00; M 10:00-13:00 16:00-20:00; X 10:00-13:00 16:00-20:00; '
    + 'J 10:00-13:00 16:00-20:00; V 10:00-13:00',
  DURACION_MIN: '15',        // lo que dura la auditoría
  CADA_MIN: '30',            // cada cuánto empieza un hueco
  MARGEN_MIN: '10',          // aire antes y después de tus otros eventos
  ANTELACION_HORAS: '24',    // nadie puede reservar con menos antelación
  DIAS_VISTA: '21',          // hasta cuántos días en adelante se puede reservar
  CALENDARIOS: 'primary',    // calendarios que te ocupan, separados por comas
  MAX_AL_DIA: '15',          // tope diario de solicitudes, contra abusos
  CORREO: 'gonzalorosae@gmail.com',
  WEB: 'https://gonzalorosae.es',
  TEMA_NTFY: '',             // si está vacío, instalar() inventa uno. No lo publiques.
  NTFY_TOKEN: ''             // opcional: token de una cuenta gratuita de ntfy
};

const ZONA = 'Europe/Madrid';
const MINUTO = 60 * 1000;
const HORA = 60 * MINUTO;
const REPETIR_CADA = HORA;     // si no pulsas «Enterado», el aviso se repite
const MAX_REPETICIONES = 6;
const DIAS = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
const DIAS_LARGOS = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto',
  'septiembre', 'octubre', 'noviembre', 'diciembre'];

/* ====================================================
   INSTALACIÓN: ejecútala una vez a mano desde el editor
==================================================== */
function instalar() {
  if (typeof Calendar === 'undefined') {
    throw new Error('Falta un paso: en el menú de la izquierda, Servicios > + > Google Calendar API > Añadir.');
  }
  const props = PropertiesService.getScriptProperties();
  Object.keys(AJUSTES_INICIALES).forEach(clave => {
    if (props.getProperty(clave) === null) props.setProperty(clave, AJUSTES_INICIALES[clave]);
  });
  if (!props.getProperty('TEMA_NTFY')) props.setProperty('TEMA_NTFY', 'auditorias-' + codigo_());

  leerHorario_(ajuste_('HORARIO'));   // falla aquí si el horario está mal escrito

  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === 'vigilar') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('vigilar').timeBased().everyMinutes(5).create();

  const estado = enviarNtfy_({
    titulo: 'Prueba de la agenda',
    texto: 'Si lees esto en el móvil, los avisos funcionan.'
  });
  MailApp.sendEmail(ajuste_('CORREO'), 'Prueba de la agenda de auditorías',
    'La agenda puede enviarte correos. Tema de ntfy: ' + ajuste_('TEMA_NTFY'));

  const huecos = calcularHuecos_(new Date());
  console.log('Tema de ntfy: ' + ajuste_('TEMA_NTFY'));
  console.log(estado.ok ? 'Aviso de prueba enviado a ntfy.'
    : 'ntfy no ha aceptado el aviso (' + estado.detalle + '). Se usará Google Calendar como aviso de reserva.');
  console.log(huecos.length + ' huecos libres. Los primeros: '
    + (huecos.slice(0, 5).map(fechaLarga_).join(' | ') || 'ninguno'));
}

/* ====================================================
   PUERTA DE ENTRADA
==================================================== */
function doGet(e) {
  return atender_(e, () => {
    const p = (e && e.parameter) || {};
    if (p.accion === 'huecos') {
      return {
        ok: true,
        duracion: Number(ajuste_('DURACION_MIN')),
        huecos: huecosParaLaWeb_()
      };
    }
    if (p.accion === 'cita') {
      const cita = buscarCita_(p.t);
      return cita ? { ok: true, inicio: inicioDe_(cita).toISOString() } : { ok: false, error: 'no_existe' };
    }
    if (p.accion === 'enterado') {
      if (/^[0-9a-f]{32}$/.test(p.id || '')) {
        PropertiesService.getScriptProperties().deleteProperty('aviso_' + p.id);
      }
      return { ok: true };
    }
    return { ok: false, error: 'accion' };
  });
}

function doPost(e) {
  return atender_(e, () => {
    let d;
    try { d = JSON.parse(e.postData.contents); } catch (err) { d = null; }
    if (!d || typeof d !== 'object') return { ok: false, error: 'datos' };
    if (d.web) return { ok: false, error: 'datos' };   // campo trampa: solo lo rellenan los robots
    if (d.accion === 'reservar') return reservar_(d);
    if (d.accion === 'cancelar') return cancelar_(d);
    if (d.accion === 'lista') return apuntarLista_(d);
    return { ok: false, error: 'accion' };
  });
}

function atender_(e, hacer) {
  let respuesta;
  try {
    recordarUrl_();
    respuesta = hacer();
  } catch (err) {
    console.error(err && err.stack ? err.stack : String(err));
    avisarError_(err);
    respuesta = { ok: false, error: 'interno' };
  }
  return ContentService.createTextOutput(JSON.stringify(respuesta))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ====================================================
   HUECOS
==================================================== */
function calcularHuecos_(ahora) {
  const duracion = Number(ajuste_('DURACION_MIN')) * MINUTO;
  const paso = Number(ajuste_('CADA_MIN'));
  const margen = Number(ajuste_('MARGEN_MIN')) * MINUTO;
  const dias = Number(ajuste_('DIAS_VISTA'));
  const horario = leerHorario_(ajuste_('HORARIO'));
  const desde = new Date(ahora.getTime() + Number(ajuste_('ANTELACION_HORAS')) * HORA);
  const hasta = new Date(ahora.getTime() + (dias + 1) * 24 * HORA);

  const ocupado = leerOcupado_(new Date(desde.getTime() - margen), new Date(hasta.getTime() + margen));
  const hoy = Utilities.formatDate(ahora, ZONA, 'yyyy-MM-dd').split('-').map(Number);
  const huecos = [];

  for (let i = 0; i <= dias; i++) {
    // Fecha de calendario pura (en UTC), para que el cambio de hora no salte ni repita días
    const dia = new Date(Date.UTC(hoy[0], hoy[1] - 1, hoy[2] + i));
    const letra = DIAS[(dia.getUTCDay() + 6) % 7];
    const texto = dia.toISOString().slice(0, 10);
    (horario[letra] || []).forEach(([abre, cierra]) => {
      for (let m = abre; m * MINUTO + duracion <= cierra * MINUTO; m += paso) {
        const inicio = Utilities.parseDate(texto + ' ' + dos_(Math.floor(m / 60)) + ':' + dos_(m % 60),
          ZONA, 'yyyy-MM-dd HH:mm');
        const fin = inicio.getTime() + duracion;
        if (inicio < desde) continue;
        const choca = ocupado.some(o => inicio.getTime() < o.fin + margen && fin > o.inicio - margen);
        if (!choca) huecos.push(inicio);
      }
    });
  }
  return huecos;
}

/* La lista que ve el visitante se guarda un minuto para no consultar el calendario en cada visita.
   Al reservar siempre se vuelve a comprobar en directo. */
function huecosParaLaWeb_() {
  const cache = CacheService.getScriptCache();
  const guardado = cache.get('huecos');
  if (guardado) return JSON.parse(guardado);
  const huecos = calcularHuecos_(new Date()).map(h => h.toISOString());
  cache.put('huecos', JSON.stringify(huecos), 60);
  return huecos;
}

function leerOcupado_(desde, hasta) {
  const ids = ajuste_('CALENDARIOS').split(',').map(s => s.trim()).filter(Boolean);
  const res = Calendar.Freebusy.query({
    timeMin: desde.toISOString(), timeMax: hasta.toISOString(), timeZone: ZONA, items: ids.map(id => ({ id }))
  });
  const ocupado = [];
  Object.keys(res.calendars).forEach(id => {
    const cal = res.calendars[id];
    // Mejor no ofrecer nada que ofrecer huecos sin saber si estás libre
    if (cal.errors && cal.errors.length) throw new Error('No puedo leer el calendario ' + id);
    (cal.busy || []).forEach(b => ocupado.push({ inicio: Date.parse(b.start), fin: Date.parse(b.end) }));
  });
  return ocupado;
}

function leerHorario_(texto) {
  const horario = {};
  String(texto).split(';').map(s => s.trim()).filter(Boolean).forEach(parte => {
    const trozos = parte.split(/\s+/);
    const letra = trozos.shift().toUpperCase();
    if (DIAS.indexOf(letra) < 0 || !trozos.length) throw new Error('HORARIO mal escrito en «' + parte + '»');
    horario[letra] = trozos.map(franja => {
      const m = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(franja);
      const abre = m && Number(m[1]) * 60 + Number(m[2]);
      const cierra = m && Number(m[3]) * 60 + Number(m[4]);
      if (!m || cierra <= abre || cierra > 24 * 60) throw new Error('HORARIO mal escrito en «' + franja + '»');
      return [abre, cierra];
    });
  });
  return horario;
}

/* ====================================================
   RESERVAR, CANCELAR Y LISTA DE ESPERA
==================================================== */
function reservar_(d) {
  const nombre = limpiar_(d.nombre, 80);
  const correo = limpiar_(d.correo, 120).toLowerCase();
  const nivel = /^(b2|c1|c2)$/i.test(d.nivel || '') ? String(d.nivel).toUpperCase() : 'sin indicar';
  const inicio = new Date(d.inicio);
  if (!nombre || !correoValido_(correo) || isNaN(inicio) || !/^[0-9a-f]{32}$/.test(d.rid || '')) {
    return { ok: false, error: 'datos' };
  }

  // El cerrojo garantiza que dos personas no se queden el mismo hueco
  const cerrojo = LockService.getScriptLock();
  cerrojo.waitLock(20000);
  let evento;
  try {
    const citas = citasFuturas_();
    // Misma solicitud repetida (por ejemplo, se cortó la conexión): devolvemos la cita que ya existe
    const misma = citas.find(c => privado_(c).rid === d.rid);
    if (misma) return resumen_(misma);
    if (citas.some(c => privado_(c).correo === correo && !rechazada_(c))) return { ok: false, error: 'repetida' };
    if (!calcularHuecos_(new Date()).some(h => h.getTime() === inicio.getTime())) {
      return { ok: false, error: 'ocupado' };
    }
    if (!contar_()) return { ok: false, error: 'limite' };
    evento = crearCita_({ nombre, correo, nivel, inicio, rid: d.rid });
    CacheService.getScriptCache().remove('huecos');
  } finally {
    cerrojo.releaseLock();
  }

  // La cita ya está guardada: un fallo al avisar no debe parecerle un fallo al alumno
  intentar_(() => avisar_({
    titulo: 'Nueva auditoría reservada',
    texto: mayuscula_(fechaLarga_(inicio)) + '. Los datos están en tu calendario y en tu correo.',
    dia: inicio, repetir: true, hasta: inicio.getTime(), cita: privado_(evento).t
  }));
  intentar_(() => MailApp.sendEmail({
    to: ajuste_('CORREO'), replyTo: correo,
    subject: 'Nueva auditoría: ' + fechaLarga_(inicio),
    body: 'Nombre: ' + nombre + '\nCorreo: ' + correo + '\nNivel: ' + nivel
      + '\nCuándo: ' + fechaLarga_(inicio) + '\nVideollamada: ' + (evento.hangoutLink || 'sin enlace, créalo tú')
      + '\n\nSi necesitas moverla, cámbiala en Google Calendar y elige enviar la actualización al invitado.'
  }));
  return resumen_(evento);
}

function crearCita_(c) {
  const t = codigo_();
  const gestion = ajuste_('WEB') + '/cita.html#' + t;
  return Calendar.Events.insert({
    summary: 'Auditoría de Acento · ' + c.nombre + ' y Gonzalo Rosae',
    description: 'Auditoría de Acento gratuita con Gonzalo Rosae, por videollamada.\n\n'
      + 'Nivel de inglés: ' + c.nivel + '\n\n'
      + '¿No puedes venir? Cancela o cambia la cita aquí: <a href="' + gestion + '">' + gestion + '</a>',
    start: { dateTime: c.inicio.toISOString(), timeZone: ZONA },
    end: {
      dateTime: new Date(c.inicio.getTime() + Number(ajuste_('DURACION_MIN')) * MINUTO).toISOString(),
      timeZone: ZONA
    },
    attendees: [{ email: c.correo, displayName: c.nombre }],
    guestsCanInviteOthers: false,
    reminders: {
      useDefault: false,
      overrides: [{ method: 'popup', minutes: 24 * 60 }, { method: 'popup', minutes: 60 }, { method: 'popup', minutes: 10 }]
    },
    conferenceData: {
      createRequest: { requestId: c.rid, conferenceSolutionKey: { type: 'hangoutsMeet' } }
    },
    extendedProperties: { private: { auditoria: '1', t: t, rid: c.rid, correo: c.correo } }
  }, 'primary', { conferenceDataVersion: 1, sendUpdates: 'all' });
}

function cancelar_(d) {
  const cita = buscarCita_(d.t);
  if (!cita) return { ok: false, error: 'no_existe' };
  const inicio = inicioDe_(cita);
  const invitado = (cita.attendees || []).find(a => !a.self) || {};
  Calendar.Events.remove('primary', cita.id, { sendUpdates: 'all' });
  CacheService.getScriptCache().remove('huecos');
  intentar_(() => olvidarAvisosDe_(d.t));
  intentar_(() => avisar_({
    titulo: 'Auditoría cancelada', texto: 'Era ' + fechaLarga_(inicio) + '. El hueco vuelve a estar libre.', dia: inicio
  }));
  intentar_(() => MailApp.sendEmail(ajuste_('CORREO'), 'Auditoría cancelada: ' + fechaLarga_(inicio),
    (invitado.displayName || 'El alumno') + ' (' + (invitado.email || 'sin correo') + ') ha cancelado desde la web.'));
  return { ok: true };
}

function apuntarLista_(d) {
  const nombre = limpiar_(d.nombre, 80);
  const correo = limpiar_(d.correo, 120).toLowerCase();
  if (!nombre || !correoValido_(correo) || d.consentimiento !== true) return { ok: false, error: 'datos' };
  if (!contar_()) return { ok: false, error: 'limite' };
  // Aquí el correo es el único registro, así que si falla hay que decírselo a la persona
  MailApp.sendEmail({
    to: ajuste_('CORREO'), replyTo: correo, subject: 'Lista de espera: ' + nombre,
    body: 'Nombre: ' + nombre + '\nCorreo: ' + correo + '\nTemporada: ' + limpiar_(d.temporada, 60)
      + '\nAceptó la política de privacidad el ' + new Date().toISOString()
  });
  intentar_(() => avisar_({
    titulo: 'Nueva persona en la lista de espera', texto: 'Tienes los datos en tu correo.',
    repetir: true, hasta: Date.now() + 24 * HORA
  }));
  return { ok: true };
}

/* ====================================================
   AVISOS A GONZALO
   Ningún aviso lleva datos del alumno: ntfy es un servicio ajeno.
   Los pendientes se guardan en las propiedades del script y vigilar()
   los reintenta o los repite hasta que se pulsa «Enterado».
==================================================== */
function avisar_(a) {
  const aviso = {
    id: codigo_(), titulo: a.titulo, texto: a.texto, repetir: !!a.repetir,
    dia: a.dia ? Utilities.formatDate(a.dia, ZONA, 'yyyy/M/d') : '',
    cita: a.cita || '', hasta: a.hasta || Date.now() + 6 * HORA, veces: 0, ultimo: 0, enCalendario: false
  };
  lanzar_(aviso);
}

/* Si la cita se cancela, deja de insistir en que hay una reserva nueva */
function olvidarAvisosDe_(t) {
  const props = PropertiesService.getScriptProperties();
  const todas = props.getProperties();
  Object.keys(todas).forEach(k => {
    if (k.indexOf('aviso_') === 0 && JSON.parse(todas[k]).cita === t) props.deleteProperty(k);
  });
}

function lanzar_(aviso) {
  const props = PropertiesService.getScriptProperties();
  const clave = 'aviso_' + aviso.id;
  props.setProperty(clave, JSON.stringify(aviso));   // antes de enviar, por si algo se corta a medias
  const estado = enviarNtfy_(aviso);
  if (estado.ok) {
    aviso.veces++;
    aviso.ultimo = Date.now();
  } else {
    console.warn('ntfy no ha aceptado el aviso: ' + estado.detalle);
    if (!aviso.enCalendario) aviso.enCalendario = intentar_(() => avisarPorCalendario_(aviso));
  }
  if (estado.ok && !aviso.repetir) props.deleteProperty(clave);
  else if (aviso.veces > 1 && props.getProperty(clave) === null) return;   // «Enterado» llegó mientras tanto
  else props.setProperty(clave, JSON.stringify(aviso));
}

function enviarNtfy_(aviso) {
  const hora = Number(Utilities.formatDate(new Date(), ZONA, 'H'));
  const cuerpo = {
    topic: ajuste_('TEMA_NTFY'), title: aviso.titulo, message: aviso.texto,
    priority: hora >= 9 && hora < 22 ? 5 : 4, tags: ['calendar']
  };
  if (aviso.dia) cuerpo.click = 'https://calendar.google.com/calendar/r/day/' + aviso.dia;
  const url = PropertiesService.getScriptProperties().getProperty('URL_AGENDA');
  if (aviso.repetir && url) {
    cuerpo.actions = [{
      action: 'http', label: 'Enterado', method: 'GET', clear: true,
      url: url + '?accion=enterado&id=' + aviso.id
    }];
  }
  const opciones = {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(cuerpo), muteHttpExceptions: true
  };
  const token = ajuste_('NTFY_TOKEN');
  if (token) opciones.headers = { Authorization: 'Bearer ' + token };
  try {
    const r = UrlFetchApp.fetch('https://ntfy.sh/', opciones);
    const estado = r.getResponseCode();
    return { ok: estado >= 200 && estado < 300, detalle: 'respuesta ' + estado };
  } catch (err) {
    return { ok: false, detalle: String(err) };
  }
}

/* Plan B sin terceros: un evento inmediato que hace sonar la app de Google Calendar */
function avisarPorCalendario_(aviso) {
  const inicio = new Date(Date.now() + 5 * MINUTO);
  Calendar.Events.insert({
    summary: '🔔 ' + aviso.titulo, description: aviso.texto, transparency: 'transparent',
    start: { dateTime: inicio.toISOString(), timeZone: ZONA },
    end: { dateTime: new Date(inicio.getTime() + 15 * MINUTO).toISOString(), timeZone: ZONA },
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 2 }, { method: 'popup', minutes: 0 }] }
  }, 'primary', { sendUpdates: 'none' });
}

/* Se ejecuta sola cada 5 minutos */
function vigilar() {
  const todas = PropertiesService.getScriptProperties().getProperties();
  const ahora = Date.now();
  const hora = Number(Utilities.formatDate(new Date(), ZONA, 'H'));
  Object.keys(todas).filter(k => k.indexOf('aviso_') === 0).forEach(clave => {
    const aviso = JSON.parse(todas[clave]);
    if (ahora > aviso.hasta || aviso.veces > MAX_REPETICIONES) {
      PropertiesService.getScriptProperties().deleteProperty(clave);
    } else if (aviso.veces === 0) {
      lanzar_(aviso);                                                   // nunca llegó a salir
    } else if (hora >= 9 && hora < 22 && ahora - aviso.ultimo >= REPETIR_CADA) {
      lanzar_(aviso);                                                   // salió, pero no lo has visto
    }
  });

  // Alumnos que responden «No» a la invitación en vez de cancelar desde la web
  citasFuturas_().filter(c => rechazada_(c) && !privado_(c).avisado).forEach(c => {
    Calendar.Events.patch({ extendedProperties: { private: { avisado: '1' } } }, 'primary', c.id, { sendUpdates: 'none' });
    avisar_({
      titulo: 'Un alumno no puede venir',
      texto: 'Ha rechazado la invitación de ' + fechaLarga_(inicioDe_(c)) + '. Borra el evento para liberar el hueco.',
      dia: inicioDe_(c)
    });
  });
}

function avisarError_(err) {
  intentar_(() => {
    const props = PropertiesService.getScriptProperties();
    if (Date.now() - Number(props.getProperty('ULTIMO_ERROR') || 0) < 6 * HORA) return;
    props.setProperty('ULTIMO_ERROR', String(Date.now()));
    intentar_(() => MailApp.sendEmail(ajuste_('CORREO'), 'La agenda de la web ha fallado',
      'Error: ' + (err && err.stack ? err.stack : err)));
    avisar_({ titulo: 'La agenda de la web ha fallado', texto: 'Tienes el detalle en tu correo.' });
  });
}

/* ====================================================
   UTILIDADES
==================================================== */
function ajuste_(clave) {
  const v = PropertiesService.getScriptProperties().getProperty(clave);
  return v === null ? AJUSTES_INICIALES[clave] : v;
}

function recordarUrl_() {
  const url = ScriptApp.getService().getUrl();
  const props = PropertiesService.getScriptProperties();
  if (url && /\/exec$/.test(url) && props.getProperty('URL_AGENDA') !== url) props.setProperty('URL_AGENDA', url);
}

/* Tope diario común a reservas y lista de espera. Devuelve false si ya se ha alcanzado */
function contar_() {
  const props = PropertiesService.getScriptProperties();
  const hoy = Utilities.formatDate(new Date(), ZONA, 'yyyy-MM-dd');
  const [dia, n] = (props.getProperty('CONTADOR') || '').split('|');
  const llevamos = dia === hoy ? Number(n) : 0;
  if (llevamos >= Number(ajuste_('MAX_AL_DIA'))) return false;
  props.setProperty('CONTADOR', hoy + '|' + (llevamos + 1));
  if (llevamos + 1 === Number(ajuste_('MAX_AL_DIA'))) {
    intentar_(() => avisar_({ titulo: 'Tope diario de la agenda alcanzado', texto: 'Hoy no se admiten más solicitudes. Revisa si son reales.' }));
  }
  return true;
}

function citasFuturas_() {
  return Calendar.Events.list('primary', {
    privateExtendedProperty: 'auditoria=1', timeMin: new Date().toISOString(), singleEvents: true, maxResults: 250
  }).items || [];
}

function buscarCita_(t) {
  if (!/^[0-9a-f]{32}$/.test(t || '')) return null;
  return citasFuturas_().find(c => privado_(c).t === t && inicioDe_(c) > new Date()) || null;
}

function resumen_(cita) {
  return { ok: true, inicio: inicioDe_(cita).toISOString(), meet: cita.hangoutLink || '', t: privado_(cita).t };
}

function privado_(cita) { return (cita.extendedProperties && cita.extendedProperties.private) || {}; }
function inicioDe_(cita) { return new Date(cita.start.dateTime); }
function rechazada_(cita) { return (cita.attendees || []).some(a => !a.self && a.responseStatus === 'declined'); }
function codigo_() { return Utilities.getUuid().replace(/-/g, ''); }
function dos_(n) { return ('0' + n).slice(-2); }
function mayuscula_(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
function limpiar_(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max); }
function correoValido_(c) { return /^[^\s@,;:"()\[\]\\]+@[^\s@,;:"()\[\]\\]+\.[^\s@,;:"()\[\]\\]+$/.test(c); }

function intentar_(hacer) {
  try { hacer(); return true; } catch (err) { console.error(err && err.stack ? err.stack : String(err)); return false; }
}

function fechaLarga_(f) {
  const [y, m, d, h] = Utilities.formatDate(f, ZONA, 'yyyy-MM-dd-HH:mm').split('-');
  const semana = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d))).getUTCDay();
  return DIAS_LARGOS[(semana + 6) % 7] + ' ' + Number(d) + ' de ' + MESES[Number(m) - 1] + ' a las ' + h + ' (hora de España)';
}
