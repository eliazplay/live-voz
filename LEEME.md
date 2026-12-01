# Live Voz

Live Voz reúne los chats de TikTok LIVE, YouTube, Twitch y Kick en un panel local. Pulsa **Activar voz** para que lea los comentarios nuevos o **Leer** para escuchar un mensaje concreto. El panel tiene una cola de hasta ocho mensajes pendientes, un selector de voz, un control de velocidad y una opción para omitir el nombre del usuario. Si la cola se llena, se descarta la lectura pendiente más antigua y el comentario sigue visible en el panel.

## Iniciar

Si descargaste **Live-Voz-Windows-x64.zip** desde GitHub Actions, extráelo y ejecuta Iniciar-Live-Voz.cmd. El ZIP incluye Node.js y todas las dependencias.

Para ejecutar el código fuente:

1. Instala [Node.js 22 o superior](https://nodejs.org/) y extrae el ZIP.
2. En Windows, haz doble clic en `Iniciar-Live-Voz.cmd`. En macOS o Linux, abre una terminal en la carpeta y ejecuta `npm install` y luego `npm start`.
3. Abre [el panel local](http://127.0.0.1:3000) en Chrome o Edge. Déjalo abierto para oír los mensajes. Usa **Probar voz** y **Simular chat** para probar el panel sin conectar cuentas.

Si no oyes la prueba, selecciona una voz del sistema y revisa el volumen del navegador. La disponibilidad de voces depende del sistema operativo y el navegador. Si retransmites el audio del ordenador, quienes ven el directo también pueden oír la lectura.

## Enviar la voz a OBS y TikTok LIVE Studio en Windows

En Live Voz, selecciona **Salida de voz → Audio para OBS y TikTok LIVE Studio**. Este modo genera cada lectura con las voces instaladas en Windows y la reproduce como audio normal del navegador. Si tienes una voz en español instalada, Live Voz la elige automáticamente.

### Enviar solo la voz a ambos programas

1. Instala [VB-CABLE](https://vb-audio.com/Cable/) en tu PC. Reinicia Windows si el instalador lo solicita.
2. Abre Live Voz en un navegador dedicado, por ejemplo Edge si usas Chrome para las demás pestañas. Pulsa **Probar voz** para que el navegador aparezca en el mezclador. En **Configuración de Windows → Sistema → Sonido → Mezclador de volumen**, elige **CABLE Input** como dispositivo de salida de ese navegador. [Mezclador de Windows](https://support.microsoft.com/es-es/windows/hardware/audio/corregir-que-el-audio-de-la-aplicaci%C3%B3n-no-funcione-mientras-los-sonidos-del-sistema-funcionan-en-windows)
3. En **OBS**, añade una fuente **Captura de entrada de audio** y selecciona **CABLE Output**. [Fuentes de audio de OBS](https://obsproject.com/kb/audio-sources/)
4. En **TikTok LIVE Studio**, abre el **Mezclador de audio** y añade o selecciona **CABLE Output** como entrada de micrófono. Si tu versión permite varias entradas, conserva tu micrófono habitual en una entrada aparte. Si ofrece una sola y quieres mezclar ambas voces, configura un mezclador virtual como [Voicemeeter](https://vb-audio.com/Voicemeeter/) y selecciona su salida de mezcla como micrófono.
5. Pulsa **Probar voz** de nuevo y comprueba que se mueve el medidor del programa en el que vas a emitir. Mantén Live Voz abierto. Para oírte por auriculares mientras usas el cable, activa la monitorización en OBS hacia tus auriculares, con el nivel bajo para empezar.

Si solo usas **OBS**, también puedes usar **Captura de audio de aplicación** y seleccionar la ventana del navegador de Live Voz. Evita capturar simultáneamente esa misma voz en la fuente de escritorio para que no se oiga dos veces. [Captura por aplicación en OBS](https://obsproject.com/kb/application-audio-capture-guide)

## Conectar chats reales

### TikTok LIVE

- **Conexión directa.** Inicia un directo público y escribe tu usuario de TikTok y una clave de [Euler Stream](https://www.eulerstream.com/). Live Voz usa un [conector comunitario](https://github.com/zerodytrash/TikTok-Live-Connector). Su funcionamiento depende de TikTok y del proveedor de la clave.
- **Con TikFinity.** En Windows, abre TikFinity Desktop en el mismo ordenador y conéctalo al directo. En Live Voz, selecciona **Con TikFinity para Windows**. [Documentación de la API local](https://tikfinity.zerody.one/es/tiktok/dapi)

### YouTube

Activa [YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com) en un proyecto de Google Cloud y crea una clave de API limitada a esa API. En el panel pega la clave y la URL del vídeo en directo. El directo debe tener chat activo y accesible con la clave. Live Voz consulta los mensajes siguiendo el intervalo que devuelve YouTube. Se aplica la cuota de tu proyecto. [Documentación de YouTube](https://developers.google.com/youtube/data/live/reference/rest/v3/liveChatMessages/list)

### Twitch

Registra una aplicación de tipo **Public** en [la consola de Twitch](https://dev.twitch.tv/console/apps). Puedes indicar `http://localhost` como URL de redirección al crearla. Copia el **Client ID** al panel. Deja **Canal** vacío si quieres leer tu propio chat. Pulsa **Conectar** y abre **Autorizar en Twitch**. Se solicita únicamente permiso de lectura de chat. [Autorización de Twitch](https://dev.twitch.tv/docs/authentication/getting-tokens-oauth/#device-code-grant-flow)

### Kick

1. Registra una app en [Kick Developer](https://kick.com/settings/developer) y activa **Subscribe to events**.
2. Con Live Voz abierto, crea un túnel HTTPS al puerto local de webhooks. Por ejemplo, con cloudflared instalado, ejecuta `cloudflared tunnel --url http://127.0.0.1:3001`. Mantén el túnel abierto mientras dure el directo.
3. Activa los webhooks en la app de Kick y guarda la URL HTTPS del túnel con `/kick/webhook` al final.
4. En Live Voz, introduce tu canal, **Client ID** y **Client secret**. Envía un comentario desde el chat para comprobar la entrega.

El panel usa el puerto 3000 y el receptor de Kick usa el 3001. Usa el puerto del receptor para el túnel. Puedes cambiar los puertos con las variables `LIVE_VOZ_PORT` y `LIVE_VOZ_KICK_PORT`. Si cambia la URL del túnel, actualízala en Kick. El botón **Detener** bloquea la recepción en Live Voz. Puedes deshabilitar los webhooks desde Kick cuando termines. [Documentación de Kick](https://github.com/KickEngineering/KickDevDocs/blob/main/events/introduction.md)

Las claves y las autorizaciones están en memoria durante la sesión. Al cerrar el proceso hay que introducirlas de nuevo. El panel conserva en memoria los últimos 200 mensajes durante la sesión.
