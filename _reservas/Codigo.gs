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
  FESTIVOS: '01-01 01-06 05-01 08-15 10-12 11-01 12-06 12-08 12-25',   // mes-día. Viernes Santo se calcula solo
  // Días, tramos u horas sueltas, separados por comas: 2027-03-05, 2027-08-01..2027-08-31, 2027-03-08 12:00-14:00
  DIAS_CERRADOS: '',
  TELEGRAM_TOKEN: '',        // la clave que da @BotFather. No la publiques.
  TELEGRAM_CHAT: ''          // lo rellena instalar() cuando le has escrito a tu bot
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
    if (clave !== 'TELEGRAM_TOKEN' && !props.getProperty(clave)) props.setProperty(clave, AJUSTES_INICIALES[clave]);
  });
  ['TEMA_NTFY', 'NTFY_TOKEN', 'URL_AGENDA'].forEach(vieja => props.deleteProperty(vieja));

  leerHorario_(ajuste_('HORARIO'));   // falla aquí si el horario está mal escrito

  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === 'vigilar') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('vigilar').timeBased().everyMinutes(5).create();

  const prueba = { titulo: 'Prueba de la agenda', texto: 'Si lees esto en el móvil, los avisos funcionan.' };
  const conexion = conectarTelegram_();
  const estado = conexion.ok ? enviarTelegram_(prueba) : conexion;
  if (!estado.ok) avisarPorCalendario_(prueba);
  MailApp.sendEmail(ajuste_('CORREO'), 'Prueba de la agenda de auditorías', 'La agenda puede enviarte correos.');

  const huecos = calcularHuecos_(new Date());
  console.log(estado.ok ? 'TELEGRAM: aviso de prueba enviado desde @' + conexion.bot + '.'
    : 'TELEGRAM: sin conectar. ' + estado.detalle + ' Mientras tanto, los avisos salen por Google Calendar: '
      + 'en unos 3 minutos debería sonar uno de prueba.');
  console.log('Días y horas cerrados: ' + (ajuste_('DIAS_CERRADOS') || 'ninguno'));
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
  leerCierres_(ajuste_('DIAS_CERRADOS')).filter(c => c.horas).forEach(c => {
    const [inicio, fin] = c.horas.map(h => Utilities.parseDate(c.desde + ' ' + h, ZONA, 'yyyy-MM-dd HH:mm').getTime());
    ocupado.push({ inicio, fin });
  });
  const examenes = diasDeExamen_(ahora, hasta);
  const hoy = Utilities.formatDate(ahora, ZONA, 'yyyy-MM-dd').split('-').map(Number);
  const huecos = [];

  for (let i = 0; i <= dias; i++) {
    // Fecha de calendario pura (en UTC), para que el cambio de hora no salte ni repita días
    const dia = new Date(Date.UTC(hoy[0], hoy[1] - 1, hoy[2] + i));
    const letra = DIAS[(dia.getUTCDay() + 6) % 7];
    const texto = dia.toISOString().slice(0, 10);
    if (cerrado_(texto) || examenes[texto]) continue;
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

/* Festivos nacionales, Viernes Santo y los días que hayas cerrado tú. Recibe y compara fechas aaaa-mm-dd */
function cerrado_(fecha) {
  if (ajuste_('FESTIVOS').split(/[\s,]+/).indexOf(fecha.slice(5)) >= 0) return true;
  if (fecha === viernesSanto_(Number(fecha.slice(0, 4)))) return true;
  return leerCierres_(ajuste_('DIAS_CERRADOS')).some(c => !c.horas && fecha >= c.desde && fecha <= c.hasta);
}

function leerCierres_(texto) {
  return texto.split(/[,;\n]/).map(t => t.trim()).filter(Boolean).map(tramo => {
    const m = /^(\d{4}-\d\d-\d\d)(?:\s*\.\.\s*(\d{4}-\d\d-\d\d)|\s+(\d\d:\d\d)-(\d\d:\d\d))?$/.exec(tramo);
    if (!m || (m[2] && m[2] < m[1]) || (m[3] && m[4] <= m[3])) throw new Error('DIAS_CERRADOS mal escrito en «' + tramo + '»');
    return { desde: m[1], hasta: m[2] || m[1], horas: m[3] ? [m[3], m[4]] : null };
  });
}

/* Exámenes apuntados en tus calendarios (cualquier evento con «examen» en el título): cierra el día
   anterior y, si el evento es de todo el día, también ese día. Las horas del examen ya salen ocupadas. */
function diasDeExamen_(desde, hasta) {
  const dias = {};
  ajuste_('CALENDARIOS').split(',').map(s => s.trim()).filter(Boolean).forEach(id => {
    const eventos = Calendar.Events.list(id, {
      q: 'examen', timeMin: desde.toISOString(), timeMax: new Date(hasta.getTime() + 24 * HORA).toISOString(),
      singleEvents: true, maxResults: 250
    }).items || [];
    eventos.filter(e => /ex[aá]men/i.test(e.summary || '')).forEach(e => {
      const dia = e.start.date || Utilities.formatDate(new Date(e.start.dateTime), ZONA, 'yyyy-MM-dd');
      dias[new Date(Date.parse(dia + 'T00:00:00Z') - 24 * HORA).toISOString().slice(0, 10)] = true;
      if (e.start.date) dias[dia] = true;
    });
  });
  return dias;
}

/* Dos días antes del Domingo de Pascua (algoritmo gregoriano anónimo) */
function viernesSanto_(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  return new Date(Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1 - 2)).toISOString().slice(0, 10);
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
    repetir: true, hasta: inicio.getTime(), cita: privado_(evento).t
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
    titulo: 'Auditoría cancelada', texto: 'Era ' + fechaLarga_(inicio) + '. El hueco vuelve a estar libre.'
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
   Ningún aviso lleva datos del alumno: Telegram es un servicio ajeno.
   Los pendientes se guardan en las propiedades del script y vigilar()
   los reintenta o los repite hasta que se pulsa «Enterado».
==================================================== */
function avisar_(a) {
  const aviso = {
    id: codigo_(), titulo: a.titulo, texto: a.texto, repetir: !!a.repetir,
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
  const estado = enviarTelegram_(aviso);
  if (estado.ok) {
    aviso.veces++;
    aviso.ultimo = Date.now();
  } else {
    console.warn('Telegram no ha aceptado el aviso: ' + estado.detalle);
    if (!aviso.enCalendario) aviso.enCalendario = intentar_(() => avisarPorCalendario_(aviso));
  }
  if (estado.ok && !aviso.repetir) props.deleteProperty(clave);
  else if (aviso.veces > 1 && props.getProperty(clave) === null) return;   // «Enterado» llegó mientras tanto
  else props.setProperty(clave, JSON.stringify(aviso));
}

function enviarTelegram_(aviso) {
  const chat = ajuste_('TELEGRAM_CHAT');
  if (!chat) return { ok: false, detalle: 'Falta conectar tu chat: escribe a tu bot y ejecuta instalar.' };
  const cuerpo = { chat_id: chat, text: '🔔 ' + aviso.titulo + '\n' + aviso.texto };
  if (aviso.repetir) {
    cuerpo.text += '\n\nTe lo recordaré cada hora hasta que pulses «Enterado». Puedo tardar 5 minutos en confirmarlo.';
    cuerpo.reply_markup = { inline_keyboard: [[{ text: 'Enterado', callback_data: aviso.id }]] };
  }
  return telegram_('sendMessage', cuerpo);
}

function telegram_(metodo, cuerpo, otraClave) {
  const token = otraClave || claveTelegram_(ajuste_('TELEGRAM_TOKEN'));
  if (!token) return { ok: false, detalle: 'Falta la clave, o no tiene la forma 123456789:AAE...' };
  try {
    const r = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/' + metodo, {
      method: 'post', contentType: 'application/json', payload: JSON.stringify(cuerpo), muteHttpExceptions: true
    });
    const d = JSON.parse(r.getContentText());
    return { ok: d.ok === true, resultado: d.result, detalle: d.ok ? '' : 'Telegram responde a ' + metodo + ': ' + d.description + '.' };
  } catch (err) {
    return { ok: false, detalle: String(err).split(token).join('***') };   // la clave nunca debe acabar en un registro
  }
}

/* Saca la clave aunque se haya copiado con espacios o con la frase de BotFather */
function claveTelegram_(texto) {
  const m = /\d{5,}:[\w-]{30,}/.exec(texto || '');
  return m ? m[0] : '';
}

/* Comprueba la clave y averigua cuál es tu chat a partir del mensaje que le has mandado al bot.
   Una clave escrita en el código sustituye a la guardada, pero solo si Telegram la acepta:
   así una clave revocada que se quedó en el código no pisa a la buena. */
function conectarTelegram_() {
  const props = PropertiesService.getScriptProperties();
  const escrita = claveTelegram_(AJUSTES_INICIALES.TELEGRAM_TOKEN);
  const guardada = claveTelegram_(props.getProperty('TELEGRAM_TOKEN'));
  if (AJUSTES_INICIALES.TELEGRAM_TOKEN && !escrita) {
    console.warn('TELEGRAM: la clave del código no tiene la forma 123456789:AAE... Cópiala entera de BotFather.');
  }
  let yo = null;
  if (escrita && escrita !== guardada) {
    yo = telegram_('getMe', {}, escrita);
    if (yo.ok || !guardada) props.setProperty('TELEGRAM_TOKEN', escrita);
    if (!yo.ok) {
      console.warn('TELEGRAM: la clave del código no vale. ' + yo.detalle);
      yo = null;
    }
  }
  if (!yo) yo = telegram_('getMe', {});
  if (!yo.ok) return { ok: false, detalle: 'La clave guardada no funciona. ' + yo.detalle };

  // Si has cambiado de bot, el chat y los mensajes leídos del anterior ya no sirven
  const id = String(yo.resultado.id);
  const anterior = props.getProperty('TELEGRAM_BOT');
  if (anterior && anterior !== id) {
    props.setProperty('TELEGRAM_CHAT', '');
    props.deleteProperty('TELEGRAM_LEIDO');
  }
  props.setProperty('TELEGRAM_BOT', id);
  const bot = yo.resultado.username;
  if (ajuste_('TELEGRAM_CHAT')) return { ok: true, bot };

  const r = telegram_('getUpdates', { timeout: 0 });
  if (!r.ok) return { ok: false, detalle: 'La clave de @' + bot + ' vale, pero no puedo leer sus mensajes. ' + r.detalle };
  const mensaje = r.resultado.map(u => u.message).filter(m => m && m.chat.type === 'private').pop();
  if (!mensaje) {
    return {
      ok: false,
      detalle: 'La clave vale, pero @' + bot + ' no tiene mensajes tuyos de las últimas 24 horas. '
        + 'Abre https://t.me/' + bot + ', escríbele «hola» y ejecuta instalar otra vez.'
    };
  }
  props.setProperty('TELEGRAM_CHAT', String(mensaje.chat.id));
  return { ok: true, bot };
}

/* Recoge las pulsaciones de «Enterado» */
function leerEnterados_() {
  const props = PropertiesService.getScriptProperties();
  const chat = ajuste_('TELEGRAM_CHAT');
  if (!chat) return;
  const r = telegram_('getUpdates', { offset: Number(props.getProperty('TELEGRAM_LEIDO') || 0), timeout: 0 });
  (r.resultado || []).forEach(u => {
    props.setProperty('TELEGRAM_LEIDO', String(u.update_id + 1));
    const pulsado = u.callback_query;
    if (!pulsado || String(pulsado.from.id) !== chat || !/^[0-9a-f]{32}$/.test(pulsado.data || '')) return;
    props.deleteProperty('aviso_' + pulsado.data);
    telegram_('answerCallbackQuery', { callback_query_id: pulsado.id });
    if (pulsado.message) {
      telegram_('editMessageText', {
        chat_id: chat, message_id: pulsado.message.message_id,
        text: String(pulsado.message.text || '').split('\n\n')[0] + '\n\n✅ Enterado, no insisto más.'
      });
    }
  });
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
  intentar_(leerEnterados_);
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
      texto: 'Ha rechazado la invitación de ' + fechaLarga_(inicioDe_(c)) + '. Borra el evento para liberar el hueco.'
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
