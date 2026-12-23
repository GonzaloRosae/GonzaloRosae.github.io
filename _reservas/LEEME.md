# Agenda de auditorías

Sustituye a Calendly. La web enseña los huecos (`reservas.js`), y `Codigo.gs`, que se ejecuta gratis en la cuenta de Google de Gonzalo (Google Apps Script), guarda la cita en Google Calendar, invita al alumno con enlace de Meet y avisa a Gonzalo.

Esta carpeta empieza por guion bajo para que GitHub Pages no la publique en la web. El repositorio sí es público: **no escribas aquí la clave de Telegram**.

## Cómo te enteras de una reserva

1. Mensaje de tu bot de Telegram. Se repite cada hora, de 9 a 22 h y hasta 6 veces, hasta que pulsas «Enterado».
2. Si Telegram falla o no está conectado, se crea un evento 🔔 en Google Calendar que suena a los pocos minutos, y Telegram se reintenta cada 5 minutos.
3. Un correo con los datos y la cita en tu calendario, con recordatorios 24 horas, 1 hora y 10 minutos antes.

También avisa de cancelaciones, invitaciones rechazadas, altas en la lista de espera y errores de la propia agenda.

## Instalación

1. Entra en <https://script.google.com> con gonzalorosae@gmail.com y crea un proyecto nuevo.
2. Borra lo que haya en `Código.gs`, pega el contenido de `Codigo.gs` y guarda.
3. En el menú de la izquierda, Servicios > + > **Google Calendar API** > Añadir.
4. En Telegram, abre [@BotFather](https://t.me/BotFather), envía `/newbot` y sigue los pasos. Abre tu bot nuevo y mándale «hola». Pega la clave que te ha dado BotFather entre las comillas de `TELEGRAM_TOKEN`, al principio del código, y guarda.
5. Arriba, elige la función `instalar` y pulsa Ejecutar. Google pide permisos y avisa de que no ha verificado la aplicación, porque es tuya: Configuración avanzada > Ir al proyecto.
6. Comprueba el registro de ejecución y que te ha llegado el aviso de prueba.
7. Implementar > Nueva implementación > tipo **Aplicación web**. Ejecutar como: **Yo**. Quién tiene acceso: **Cualquier usuario**.
8. Copia la dirección que termina en `/exec` en `URL_AGENDA`, dentro de `reservas.js`.

## Cambiar horario y ajustes

En el proyecto de Apps Script, Configuración del proyecto > Propiedades de la secuencia de comandos. Se aplica en un minuto, sin volver a implementar.

| Propiedad | Qué es | Ejemplo |
| --- | --- | --- |
| `HORARIO` | Días y franjas, hora de España | `L 10:00-13:00 16:00-20:00; X 17:00-19:00` |
| `ANTELACION_HORAS` | Antelación mínima | `24` |
| `DIAS_VISTA` | Días en adelante que se ofrecen | `21` |
| `CADA_MIN`, `DURACION_MIN`, `MARGEN_MIN` | Frecuencia de huecos, duración y aire entre eventos | `30`, `15`, `10` |
| `CALENDARIOS` | Calendarios que te ocupan | `primary,otro@gmail.com` |
| `DIAS_CERRADOS` | Días, tramos u horas sueltas sin agenda | `2027-03-05, 2027-08-01..2027-08-31, 2027-03-08 12:00-14:00` |
| `FESTIVOS` | Festivos fijos, mes y día. Viernes Santo se calcula solo | `01-01 12-25` |

También puedes bloquear días desde el móvil: crea en Google Calendar un evento de esos días marcado como **Ocupado** (los de todo el día se crean como «Disponible»).

Los exámenes se cierran solos: si apuntas en uno de los `CALENDARIOS` un evento con «examen» en el título, la agenda cierra sus horas y todo el día anterior.

Si cambias de bot o revocas la clave, pon la nueva en la propiedad `TELEGRAM_TOKEN`, escribe «hola» al bot y ejecuta `instalar`. El registro dice qué falla si no conecta.

## Cambiar el código

Pega la versión nueva y ve a Implementar > **Gestionar implementaciones** > lápiz > Versión: nueva. Si creas una implementación nueva, cambia la dirección y la web deja de funcionar.

Pruebas: `node --test _reservas/pruebas.js`

## Por qué no ntfy

ntfy.sh limita los mensajes gratuitos por dirección IP, también con cuenta y token, y los scripts de Google salen por direcciones compartidas que suelen tener el cupo agotado (error 429).
