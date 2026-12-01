import { app, BrowserWindow, dialog, shell } from 'electron';
import { randomUUID } from 'node:crypto';

const smoke = process.argv.includes('--smoke-test');
const allowedLinks = new Set([
  'www.twitch.tv', 'dev.twitch.tv', 'kick.com', 'console.cloud.google.com'
]);

function openExternal(url) {
  const target = new URL(url);
  if (target.protocol === 'https:' && !target.username && !target.password && allowedLinks.has(target.hostname)) {
    void shell.openExternal(target.href).catch(() => {});
  }
}

async function start() {
  const token = randomUUID();
  process.env.LIVE_VOZ_DESKTOP_TOKEN = token;
  process.env.LIVE_VOZ_PORT = '0';
  process.env.LIVE_VOZ_HOST = '127.0.0.1';
  process.env.LIVE_VOZ_DEMO_ONLY = '0';
  if (smoke) process.env.LIVE_VOZ_KICK_PORT = '0';
  const { panelUrl } = await import('./server.mjs');
  if (smoke && (await fetch(panelUrl)).status !== 403) throw new Error('El panel aceptó una petición externa.');

  const window = new BrowserWindow({
    title: 'Live Voz',
    width: 1200,
    height: 900,
    minWidth: 390,
    minHeight: 470,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#111318',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      partition: 'live-voz'
    }
  });

  window.webContents.session.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = new URL(details.url).origin === panelUrl
      ? { ...details.requestHeaders, 'X-Live-Voz-Desktop': token }
      : details.requestHeaders;
    callback({ requestHeaders: headers });
  });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  for (const event of ['will-navigate', 'will-redirect']) {
    window.webContents.on(event, (request, url) => {
      const target = request.url ?? url;
      if (!target || new URL(target).origin !== panelUrl) request.preventDefault();
    });
  }
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.webContents.on('render-process-gone', () => {
    if (smoke) app.exit(1);
    else {
      dialog.showErrorBox('Live Voz', 'Se cerró la interfaz. Abre Live Voz de nuevo.');
      app.quit();
    }
  });

  await window.loadURL(panelUrl);
  if (smoke) {
    const ready = await window.webContents.executeJavaScript(`
      new Promise(resolve => {
        const deadline = Date.now() + 10000;
        const timer = setInterval(() => {
          const connected = document.querySelector('#server')?.dataset.online === 'true';
          const enabled = !document.querySelector('#audio-mode option[value="windows"]')?.disabled;
          if ((connected && enabled) || Date.now() > deadline) {
            clearInterval(timer);
            resolve({ connected, enabled, title: document.title });
          }
        }, 50);
      })
    `);
    if (!ready.connected || !ready.enabled || !ready.title.startsWith('Live Voz')) throw new Error('El panel de escritorio no se conectó.');
    const voiceIssue = await window.webContents.executeJavaScript(`
      (async () => {
        if (document.querySelector('#audio-mode').value !== 'windows') return 'salida de Windows ausente';
        if (document.querySelector('#voice-locale').value !== 'es-419') return 'preferencia latinoamericana ausente';
        if (!document.querySelector('#voice-locale option[value="es-ES"]')) return 'opción de español de España ausente';
        const catalog = await (await fetch('/api/voices')).json();
        if (catalog.integrated?.length !== 10) return 'faltan voces latinoamericanas integradas';
        const digests = new Set();
        for (const voice of [{ id: '' }, ...catalog.integrated]) {
          const response = await fetch('/api/voice', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: 'María dice: Hola desde Live Voz.', speed: 1, locale: 'es-419', voice: voice.id })
          });
          if (!response.ok) return voice.id + ' HTTP ' + response.status + ' ' + await response.text();
          if (!response.headers.get('Content-Language')) return 'idioma efectivo sin identificar';
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.length <= 44 || String.fromCharCode(...bytes.slice(8, 12)) !== 'WAVE') return 'audio WAV inválido';
          if (voice.id) digests.add(Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).join(','));
        }
        return digests.size === 10 ? '' : 'las variantes integradas no son distintas';
      })()
    `);
    if (voiceIssue) throw new Error(`La ventana no pudo generar la voz de Windows. ${voiceIssue}`);
    app.exit(0);
    return;
  }
  window.show();
  app.on('second-instance', () => {
    if (window.isMinimized()) window.restore();
    window.focus();
  });
}

if (!smoke && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setAppUserModelId('com.livevoz.desktop');
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(start).catch(error => {
    if (smoke) console.error(error);
    else dialog.showErrorBox('Live Voz', error.message);
    app.exit(1);
  });
}
