'use strict';
/* Imita los servicios de Google que usa Codigo.gs para poder probarlo en el ordenador */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

module.exports = function crearSimulador({ ahora, telegram = true, codigo = x => x } = {}) {
  const s = { registro: [], llamadas: [], bots: {}, props: {}, eventos: [], correos: [], enviados: [], editados: [], recibidos: [], ocupado: [], disparadores: [], examenes: [], cache: {}, reloj: ahora || Date.now(), telegramVa: telegram, correoFalla: false };
  const RealDate = Date;
  class Fecha extends RealDate {
    constructor(...a) { a.length ? super(...a) : super(s.reloj); }
    static now() { return s.reloj; }
  }
  const partes = (f, zona) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: zona, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(f).map(p => [p.type, p.value]));
  const formatDate = (f, zona, patron) => {
    const p = partes(f, zona);
    return patron.replace(/yyyy|MM|dd|HH|mm|M|d|H/g, k => ({
      yyyy: p.year, MM: p.month, dd: p.day, HH: p.hour, mm: p.minute, M: String(+p.month), d: String(+p.day), H: String(+p.hour)
    })[k]);
  };
  const parseDate = (texto, zona) => {
    const utc = RealDate.parse(texto.replace(' ', 'T') + 'Z');
    let t = utc;
    for (let i = 0; i < 2; i++) t = utc - (RealDate.parse(formatDate(new RealDate(t), zona, 'yyyy-MM-ddTHH:mm') + 'Z') - t);
    return new Fecha(t);
  };
  const props = {
    getProperty: k => (k in s.props ? s.props[k] : null),
    setProperty: (k, v) => { s.props[k] = String(v); },
    deleteProperty: k => { delete s.props[k]; },
    getProperties: () => ({ ...s.props })
  };
  const contexto = {
    console: { log: t => s.registro.push(t), warn: t => s.registro.push(t), error: t => s.registro.push(t) }, Date: Fecha,
    PropertiesService: { getScriptProperties: () => props },
    CacheService: { getScriptCache: () => ({ get: k => s.cache[k] || null, put: (k, v) => { s.cache[k] = v; }, remove: k => { delete s.cache[k]; } }) },
    LockService: { getScriptLock: () => ({ waitLock() { }, releaseLock() { } }) },
    Utilities: { getUuid: () => crypto.randomUUID(), formatDate, parseDate },
    MailApp: {
      sendEmail(a, asunto, cuerpo) {
        if (s.correoFalla) throw new Error('correo caído');
        s.correos.push(typeof a === 'object' ? a : { to: a, subject: asunto, body: cuerpo });
      }
    },
    UrlFetchApp: {
      fetch(url, o) {
        const metodo = url.split('/').pop();
        const cuerpo = JSON.parse(o.payload);
        if (s.telegramVa === 'lanza') throw new Error('Sin conexión con ' + url);
        const clave = url.split('/bot')[1].split('/')[0];
        s.llamadas.push(metodo);
        let d = { ok: true, result: true };
        if (!s.telegramVa) d = { ok: false, description: 'Too Many Requests' };
        else if (!s.bots[clave]) d = { ok: false, description: 'Unauthorized' };
        else if (metodo === 'getMe') d.result = s.bots[clave];
        else if (metodo === 'sendMessage') s.enviados.push(cuerpo);
        else if (metodo === 'editMessageText') s.editados.push(cuerpo);
        else if (metodo === 'getUpdates') d.result = s.recibidos.filter(u => u.update_id >= (cuerpo.offset || 0));
        return { getContentText: () => JSON.stringify(d) };
      }
    },
    ScriptApp: {
      getProjectTriggers: () => s.disparadores, deleteTrigger: t => { s.disparadores = s.disparadores.filter(x => x !== t); },
      newTrigger: f => ({ timeBased: () => ({ everyMinutes: () => ({ create: () => s.disparadores.push({ getHandlerFunction: () => f }) }) }) })
    },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: t => ({ setMimeType: () => t }) },
    Calendar: {
      Freebusy: {
        query: q => ({
          calendars: Object.fromEntries(q.items.map(i => [i.id, s.calendarioFalla ? { errors: [{ reason: 'notFound' }] } : {
            busy: [...s.ocupado, ...s.eventos.filter(e => e.transparency !== 'transparent')
              .map(e => ({ start: e.start.dateTime, end: e.end.dateTime }))]
          }]))
        })
      },
      Events: {
        insert(e, cal, o) {
          const ev = { ...JSON.parse(JSON.stringify(e)), id: crypto.randomUUID(), opciones: o };
          if (o.conferenceDataVersion) ev.hangoutLink = 'https://meet.google.com/abc-defg-hij';
          s.eventos.push(ev);
          return ev;
        },
        list: (cal, o) => ({
          items: o.q ? s.examenes : s.eventos.filter(e => e.extendedProperties && RealDate.parse(e.end.dateTime) > s.reloj)
        }),
        remove(cal, id) { s.eventos = s.eventos.filter(e => e.id !== id); },
        patch(c, cal, id) { Object.assign(s.eventos.find(e => e.id === id).extendedProperties.private, c.extendedProperties.private); }
      }
    }
  };
  vm.createContext(contexto);
  vm.runInContext(codigo(fs.readFileSync(path.join(__dirname, 'Codigo.gs'), 'utf8')), contexto);
  return Object.assign(s, {
    get: p => JSON.parse(contexto.doGet({ parameter: p })),
    post: d => JSON.parse(contexto.doPost({ postData: { contents: typeof d === 'string' ? d : JSON.stringify(d) } })),
    instalar: () => contexto.instalar(), vigilar: () => contexto.vigilar(),
    avisos: () => Object.keys(s.props).filter(k => k.startsWith('aviso_'))
  });
};
