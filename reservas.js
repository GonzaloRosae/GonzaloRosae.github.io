'use strict';

/* ====================================================
   AGENDA PROPIA
   Habla con el script de Google que guarda las reservas en el calendario de
   Gonzalo (código e instrucciones en la carpeta _reservas del repositorio).
   La usan index.html y cita.html.
==================================================== */
const Reservas = (() => {
  // Dirección de la aplicación web de Apps Script. Termina en /exec
  const URL_AGENDA = 'https://script.google.com/macros/s/AKfycbzkso1xn0-CEG0CyCDaPYbhH-5QYlhit6vbj9A1eOGX4fjvQqnaBMvrxzfRJr9qbzJmYg/exec';

  const WHATSAPP = 'https://wa.me/34956079630?text=';
  const ZONA_GONZALO = 'Europe/Madrid';
  const DIAS_A_LA_VISTA = 8;

  let zona = ZONA_GONZALO;
  try { zona = Intl.DateTimeFormat().resolvedOptions().timeZone || ZONA_GONZALO; } catch (e) { /* se queda la de España */ }

  const formato = opciones => new Intl.DateTimeFormat('es-ES', { timeZone: zona, ...opciones });
  const fClave = formato({ year: 'numeric', month: '2-digit', day: '2-digit' });
  const fDia = formato({ weekday: 'short', day: 'numeric', month: 'short' });
  const fHora = formato({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const fLarga = formato({ weekday: 'long', day: 'numeric', month: 'long' });

  // ¿Coincide el reloj del visitante con el de España en esa fecha?
  function mismaHora(fecha) {
    return fHora.format(fecha) === new Intl.DateTimeFormat('es-ES',
      { timeZone: ZONA_GONZALO, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(fecha);
  }

  function cuando(fecha) {
    return `${fLarga.format(fecha)}, ${fHora.format(fecha)}` + (mismaHora(fecha) ? ' (hora de España)' : ' (tu hora local)');
  }

  /* --- Red --- */
  async function pedir(url, opciones, limite) {
    if (!URL_AGENDA) throw new Error('La agenda aún no tiene dirección');
    const control = new AbortController();
    const reloj = setTimeout(() => control.abort(), limite);
    try {
      const res = await fetch(url, { ...opciones, signal: control.signal });
      if (!res.ok) throw new Error('Respuesta ' + res.status);
      return await res.json();
    } finally {
      clearTimeout(reloj);
    }
  }

  const consultar = parametros => pedir(`${URL_AGENDA}?${new URLSearchParams(parametros)}`, {}, 25000);

  // Sin cabecera Content-Type: así el navegador lo manda como texto y Apps Script lo acepta
  const enviar = datos => pedir(URL_AGENDA, { method: 'POST', body: JSON.stringify(datos) }, 45000);

  let huecosPedidos = null;
  function pedirHuecos() {
    if (!huecosPedidos) {
      huecosPedidos = consultar({ accion: 'huecos' }).then(d => {
        if (!d.ok) throw new Error('Agenda: ' + d.error);
        return d.huecos.map(h => new Date(h));
      });
      huecosPedidos.catch(() => { huecosPedidos = null; });
    }
    return huecosPedidos;
  }

  /* --- DOM: todo con textContent, nunca con HTML montado a partir de datos --- */
  function crear(etiqueta, props, ...hijos) {
    const el = document.createElement(etiqueta);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (k in el && k !== 'list') el[k] = v; else el.setAttribute(k, v);
    });
    el.append(...hijos.filter(h => h !== null && h !== undefined));
    return el;
  }

  function enlaceWhatsApp(texto, mensaje, clase) {
    return crear('a', {
      href: WHATSAPP + encodeURIComponent(mensaje), target: '_blank', rel: 'noopener noreferrer',
      className: clase, 'data-track': 'agenda_prefiere_whatsapp'
    }, texto);
  }

  const MENSAJES = {
    ocupado: 'Ese hueco se acaba de ocupar. Elige otro, por favor.',
    repetida: 'Ya tienes una auditoría reservada con este correo. Para cambiarla, usa el enlace de la invitación que recibiste.',
    datos: 'Revisa el nombre y el correo: parece que falta algo.',
    limite: 'Hoy ya no puedo aceptar más reservas desde la web. Escríbeme por WhatsApp y lo cerramos.'
  };

  /* --- Agenda del modal --- */
  function montar(caja, { nivel, track, alConfirmar }) {
    const turno = {};               // si se vuelve a montar, lo que llegue tarde del anterior se ignora
    caja._turno = turno;
    const vigente = () => caja._turno === turno;
    let diaElegido = null;
    let verTodos = false;

    function cargar(aviso) {
      caja.setAttribute('aria-busy', 'true');
      caja.replaceChildren(
        crear('p', { className: 'agenda-zona', role: 'status' }, 'Buscando huecos libres…'),
        crear('div', { className: 'agenda-rejilla', 'aria-hidden': 'true' },
          ...Array.from({ length: 8 }, () => crear('span', { className: 'agenda-hueso' })))
      );
      pedirHuecos()
        .then(huecos => { if (vigente()) pintarHuecos(huecos, aviso); })
        .catch(() => { if (vigente()) { track('agenda_error', { paso: 'huecos' }); pintarFallo(); } });
    }

    function pintarFallo() {
      caja.removeAttribute('aria-busy');
      caja.replaceChildren(
        crear('p', { className: 'agenda-error', role: 'alert' }, 'Ahora mismo no puedo cargar mi agenda.'),
        enlaceWhatsApp('Reservar por WhatsApp', 'Hola, quiero reservar mi Auditoría de Acento gratuita.', 'btn btn-primary btn-block'),
        crear('button', { type: 'button', className: 'btn-linkish', onclick: () => cargar() }, 'Volver a intentarlo')
      );
    }

    function pintarHuecos(huecos, aviso) {
      caja.removeAttribute('aria-busy');
      const libres = huecos.filter(h => h > new Date());
      if (!libres.length) {
        caja.replaceChildren(
          crear('p', { role: 'status' }, 'No me quedan huecos libres estos días. Escríbeme y buscamos uno.'),
          enlaceWhatsApp('Buscar hueco por WhatsApp', 'Hola, quiero reservar mi Auditoría de Acento gratuita y no veo huecos en la web.', 'btn btn-primary btn-block')
        );
        return;
      }

      const dias = new Map();
      libres.forEach(h => {
        const clave = fClave.format(h);
        if (!dias.has(clave)) dias.set(clave, []);
        dias.get(clave).push(h);
      });
      if (!dias.has(diaElegido)) diaElegido = dias.keys().next().value;

      const claves = [...dias.keys()];
      const visibles = verTodos ? claves : claves.slice(0, DIAS_A_LA_VISTA);
      const repintar = selector => {
        pintarHuecos(huecos);
        const foco = caja.querySelector(selector);
        if (foco) foco.focus({ preventScroll: true });
      };

      const botonDia = clave => {
        const n = dias.get(clave).length;
        const elegido = clave === diaElegido;
        return crear('button', {
          type: 'button', className: 'option-btn' + (elegido ? ' selected' : ''), 'aria-pressed': String(elegido),
          onclick: () => { diaElegido = clave; repintar('.agenda-dias .selected'); }
        }, fDia.format(dias.get(clave)[0]).replace(',', ''), crear('small', {}, n === 1 ? '1 hueco' : `${n} huecos`));
      };
      const botonHora = h => crear('button', {
        type: 'button', className: 'option-btn', 'aria-label': cuando(h),
        onclick: () => { track('agenda_hueco_elegido'); pintarDatos(h); }
      }, fHora.format(h));

      caja.replaceChildren(
        aviso ? crear('p', { className: 'agenda-error', role: 'alert' }, aviso) : '',
        crear('fieldset', { className: 'agenda-dias' }, crear('legend', {}, 'Elige el día'),
          crear('div', { className: 'agenda-rejilla' }, ...visibles.map(botonDia)),
          visibles.length < claves.length ? crear('button', {
            type: 'button', className: 'btn-linkish',
            onclick: () => { verTodos = true; repintar(`.agenda-dias .option-btn:nth-child(${DIAS_A_LA_VISTA + 1})`); }
          }, 'Ver más días') : null),
        crear('fieldset', {}, crear('legend', {}, 'Elige la hora'),
          crear('div', { className: 'agenda-rejilla' }, ...dias.get(diaElegido).map(botonHora))),
        crear('p', { className: 'agenda-zona' }, libres.every(mismaHora)
          ? 'Horas de España peninsular.' : `Horas en tu zona horaria (${zona.replace(/_/g, ' ')}).`),
        enlaceWhatsApp('¿Prefieres avisarme por WhatsApp?', 'Hola, quiero reservar mi Auditoría de Acento gratuita.', 'btn-linkish')
      );
    }

    function pintarDatos(hueco) {
      // Identifica esta solicitud: si se corta la conexión y se reenvía, no se crean dos citas
      const rid = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
      const nombre = crear('input', { type: 'text', id: 'agNombre', name: 'name', autocomplete: 'name', maxLength: 80, required: true });
      const correo = crear('input', { type: 'email', id: 'agCorreo', name: 'email', autocomplete: 'email', maxLength: 120, required: true });
      const trampa = crear('input', { type: 'text', name: 'web', tabIndex: -1, autocomplete: 'off' });
      const error = crear('p', { className: 'agenda-error hidden', role: 'alert' });
      const boton = crear('button', { type: 'submit', className: 'btn btn-primary btn-block' }, 'Confirmar mi auditoría');
      const volver = crear('button', { type: 'button', className: 'btn-linkish', onclick: () => cargar() }, '← Elegir otra hora');

      const fallar = (...contenido) => {
        error.replaceChildren(...contenido);
        error.classList.remove('hidden');
        boton.disabled = volver.disabled = false;
        boton.textContent = 'Confirmar mi auditoría';
      };

      const form = crear('form', {
        noValidate: true,
        onsubmit: async e => {
          e.preventDefault();
          if (boton.disabled) return;
          error.classList.add('hidden');
          const datos = { accion: 'reservar', inicio: hueco.toISOString(), nombre: nombre.value.trim(),
            correo: correo.value.trim(), nivel, rid, web: trampa.value };
          if (!datos.nombre) { fallar('Escribe tu nombre para que sepa con quién hablo.'); nombre.focus(); return; }
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(datos.correo)) { fallar('Revisa el correo: parece que falta algo.'); correo.focus(); return; }

          boton.disabled = volver.disabled = true;
          boton.textContent = 'Reservando…';
          let r;
          try {
            r = await enviar(datos).catch(() => enviar(datos));   // un solo reintento, con el mismo identificador
          } catch (err) { r = { ok: false, error: 'red' }; }
          if (!vigente()) return;

          if (r.ok) {
            huecosPedidos = null;
            track('auditoria_reservada');
            pintarHecho(r, datos.correo);
          } else if (r.error === 'ocupado') {
            track('agenda_error', { paso: 'ocupado' });
            huecosPedidos = null;
            cargar(MENSAJES.ocupado);
          } else {
            track('agenda_error', { paso: r.error });
            fallar(MENSAJES[r.error] || 'No he podido confirmar la reserva. Inténtalo otra vez o ',
              MENSAJES[r.error] && r.error !== 'limite' ? '' : enlaceWhatsApp(r.error === 'limite' ? ' Abrir WhatsApp' : 'escríbeme por WhatsApp',
                `Hola, quiero reservar mi Auditoría de Acento el ${cuando(hueco)}.`, 'dq-link'));
          }
        }
      },
        crear('p', { className: 'agenda-cuando' }, cuando(hueco)),
        crear('div', { className: 'field-group' }, crear('label', { htmlFor: 'agNombre' }, 'Tu nombre'), nombre),
        crear('div', { className: 'field-group' }, crear('label', { htmlFor: 'agCorreo' }, 'Tu correo (te llegará la invitación)'), correo),
        crear('div', { className: 'agenda-trampa', 'aria-hidden': 'true' }, crear('label', {}, 'No rellenes este campo', trampa)),
        crear('p', { className: 'agenda-nota' }, 'Uso estos datos solo para gestionar tu cita. ',
          crear('a', { href: './privacidad.html', target: '_blank', rel: 'noopener' }, 'Política de privacidad')),
        error, boton, volver);
      caja.replaceChildren(form);
      nombre.focus({ preventScroll: true });
    }

    function pintarHecho(r, correo) {
      caja.replaceChildren(crear('div', { className: 'agenda-hecho' },
        crear('p', { className: 'agenda-cuando' }, cuando(new Date(r.inicio))),
        crear('p', {}, `Te he enviado la invitación a ${correo}. Si no la ves en unos minutos, mira en la carpeta de spam.`),
        r.meet ? crear('p', {}, 'Enlace de la videollamada: ', crear('a', { href: r.meet, target: '_blank', rel: 'noopener noreferrer' }, r.meet.replace('https://', ''))) : null,
        crear('p', {}, '¿Te surge algo? ', crear('a', { href: './cita.html#' + r.t, target: '_blank', rel: 'noopener' }, 'Cambia o cancela la cita aquí'), '.')
      ));
      alConfirmar();
    }

    cargar();
  }

  /* --- cita.html: ver y cancelar una cita con el enlace de la invitación --- */
  async function montarCita(caja) {
    const t = location.hash.slice(1);
    const estado = (...hijos) => caja.replaceChildren(...hijos);
    const inicio = () => crear('a', { href: './index.html', className: 'btn btn-primary' }, 'Volver a la web');
    const fallo = () => estado(
      crear('p', { role: 'alert' }, 'Ahora mismo no puedo consultar la cita. Vuelve a intentarlo en un momento o escríbeme.'),
      crear('div', { className: 'cita-acciones' },
        crear('button', { type: 'button', className: 'btn btn-primary', onclick: () => montarCita(caja) }, 'Volver a intentarlo'),
        enlaceWhatsApp('Escribir por WhatsApp', 'Hola, quiero cambiar o cancelar mi Auditoría de Acento.', 'btn btn-ghost')));
    const noExiste = () => estado(
      crear('p', { role: 'status' }, 'Esta cita ya no está activa: se ha cancelado o ya ha pasado.'),
      crear('div', { className: 'cita-acciones' }, inicio()));

    estado(crear('p', { role: 'status' }, 'Buscando tu cita…'));
    if (!/^[0-9a-f]{32}$/.test(t)) { noExiste(); return; }

    let cita;
    try { cita = await consultar({ accion: 'cita', t }); } catch (e) { fallo(); return; }
    if (cita.error === 'no_existe') { noExiste(); return; }
    if (!cita.ok) { fallo(); return; }

    const boton = crear('button', {
      type: 'button', className: 'btn btn-primary',
      onclick: async () => {
        boton.disabled = true;
        boton.textContent = 'Cancelando…';
        let r;
        try { r = await enviar({ accion: 'cancelar', t }); } catch (e) { r = { ok: false }; }
        if (r.ok || r.error === 'no_existe') {
          estado(crear('p', { role: 'status' }, 'Cita cancelada. Si quieres otra hora, resérvala desde la web.'),
            crear('div', { className: 'cita-acciones' }, inicio()));
        } else fallo();
      }
    }, 'Cancelar esta cita');
    estado(
      crear('p', {}, 'Tienes una Auditoría de Acento el ', crear('strong', {}, cuando(new Date(cita.inicio))), '.'),
      crear('p', {}, 'Para cambiar la hora, cancela esta cita y reserva otro hueco desde la web.'),
      crear('div', { className: 'cita-acciones' }, boton));
  }

  return { precargar: () => { pedirHuecos().catch(() => { }); }, montar, montarCita, enviar };
})();

const cajaCita = document.getElementById('cita');
if (cajaCita) Reservas.montarCita(cajaCita);
