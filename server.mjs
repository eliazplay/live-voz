import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { randomUUID, verify } from 'node:crypto';
import { ProviderError, tiktokDirect, youtube, twitch, twitchGuest, kick } from './providers.mjs';

import { latinVoices, listWindowsVoices, synthesize, windowsVoiceAvailable } from './voice.mjs';

const port = Number(process.env.LIVE_VOZ_PORT ?? 3000);
const kickPort = Number(process.env.LIVE_VOZ_KICK_PORT ?? 3001);
const host = process.env.LIVE_VOZ_HOST ?? '127.0.0.1';
const demoOnly = process.env.LIVE_VOZ_DEMO_ONLY === '1';
const desktopToken = process.env.LIVE_VOZ_DESKTOP_TOKEN;
const platformIds = ['tiktok', 'youtube', 'twitch', 'kick'];
const statuses = Object.fromEntries(platformIds.map(id => [id, { state: 'off', detail: 'Sin conexión' }]));
const jobs = new Map();
const clients = new Set();
const history = [];
const seen = new Set();
let kickSubscription;
let activeSyntheses = 0;
let windowsVoiceList;

const assets = new Map(await Promise.all([
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
  ['/styles.css', 'styles.css', 'text/css; charset=utf-8']
].map(async ([route, file, type]) => [route, { type, data: await readFile(new URL('./public/' + file, import.meta.url)) }])));

function data(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function emit(type, payload, sockets = clients) {
  const event = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const socket of sockets) {
    if (socket.writableLength > 256000) socket.destroy();
    else socket.write(event);
  }
}

function status(id, state, detail, authorize) {
  const previous = statuses[id];
  if (previous.state === state && previous.detail === detail && previous.authorize === authorize) return;
  statuses[id] = { state, detail, authorize };
  emit('status', { id, ...statuses[id] });
}

function addMessage(platform, author, text, providerId, sentAt, { historical = false, authorHandle } = {}) {
  if (typeof text !== 'string' || !text.trim()) return false;
  const id = `${platform}:${providerId ?? randomUUID()}`;
  if (seen.has(id)) return false;
  seen.add(id);
  if (seen.size > 2000) seen.delete(seen.values().next().value);
  const parsedDate = sentAt ? new Date(sentAt).getTime() : NaN;
  const message = {
    id, platform,
    author: String(author || authorHandle || 'Anónimo').slice(0, 100),
    ...(authorHandle ? { authorHandle: String(authorHandle).slice(0, 100) } : {}),
    text: text.trim().slice(0, 1500),
    time: Number.isFinite(parsedDate) ? parsedDate : Date.now(),
    ...(historical ? { historical: true } : {})
  };
  history.push(message);
  if (history.length > 200) history.shift();
  emit('message', message);
  return true;
}

async function readBody(req, max = 16384) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > max) throw new Error('Solicitud demasiado grande');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function field(config, key, label, pattern, optional = false) {
  const value = typeof config[key] === 'string' ? config[key].trim() : '';
  if ((!value && !optional) || (value && !pattern.test(value))) throw new ProviderError(`Revisa el campo «${label}».`);
  return value;
}

function youtubeId(input) {
  const idPattern = /^[\w-]{11}$/;
  if (idPattern.test(input)) return input;
  try {
    const url = new URL(input);
    if (!['https:', 'http:'].includes(url.protocol)) return;
    if (url.hostname === 'youtu.be') return url.pathname.split('/')[1];
    if (['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(url.hostname)) {
      return url.searchParams.get('v') ?? url.pathname.match(/^\/live\/([\w-]+)\/?$/)?.[1];
    }
  } catch {}
}

function liveChannel(input, platform) {
  const tiktok = platform === 'TikTok';
  if (tiktok && /^@?[\w.]{1,40}$/.test(input)) return input.replace(/^@/, '');
  try {
    const url = new URL(input);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error();
    if (tiktok && ['tiktok.com', 'www.tiktok.com'].includes(url.hostname)) {
      const match = url.pathname.match(/^\/@([\w.]{1,40})(?:\/live)?\/?$/);
      if (match) return match[1];
    }
    if (!tiktok && ['twitch.tv', 'www.twitch.tv', 'm.twitch.tv'].includes(url.hostname)) {
      const match = url.pathname.match(/^\/([a-z0-9_]{1,25})\/?$/i);
      const reserved = ['videos', 'directory', 'downloads', 'settings', 'search', 'subscriptions', 'turbo', 'wallet'];
      if (match && !reserved.includes(match[1].toLowerCase())) return match[1].toLowerCase();
    }
  } catch {}
  throw new ProviderError(`Pega un enlace válido del LIVE de ${platform}.`);
}

function connector(id, config) {
  const token = /^[\w.+/=:-]{4,512}$/;
  const channel = /^[\w.-]{1,60}$/;
  switch (id) {
    case 'tiktok':
      return [tiktokDirect, {
        channel: liveChannel(field(config, 'channel', 'Enlace del LIVE', /^.{1,800}$/), 'TikTok')
      }];
    case 'youtube': {
      const video = youtubeId(field(config, 'video', 'Enlace del directo', /^.{1,800}$/)) ?? '';
      if (!/^[\w-]{11}$/.test(video)) throw new ProviderError('Pega un enlace válido del directo de YouTube.');
      return [youtube, { video, key: field(config, 'key', 'Clave de la API', token) }];
    }
    case 'twitch':
      if (!config.clientId) return [twitchGuest, {
        channel: liveChannel(field(config, 'channel', 'Enlace del LIVE', /^.{1,800}$/), 'Twitch')
      }];
      return [twitch, {
        channel: field(config, 'channel', 'Canal', channel, true),
        clientId: field(config, 'clientId', 'Client ID', token)
      }];
    case 'kick':
      return [kick, {
        channel: field(config, 'channel', 'Canal', channel),
        clientId: field(config, 'clientId', 'Client ID', token),
        secret: field(config, 'secret', 'Client secret', /^\S{4,512}$/)
      }];
  }
}

function stop(id) {
  jobs.get(id)?.abort();
  jobs.delete(id);
  if (id === 'kick') kickSubscription = undefined;
  status(id, 'off', 'Sin conexión');
}

function start(id, rawConfig) {
  const [connect, config] = connector(id, rawConfig);
  stop(id);
  const job = new AbortController();
  jobs.set(id, job);
  const current = () => jobs.get(id) === job && !job.signal.aborted;
  const context = {
    signal: job.signal,
    state: (...params) => { if (current()) status(id, ...params); },
    message: (...params) => current() && addMessage(id, ...params)
  };
  status(id, 'waiting', 'Conectando…');
  connect(config, context).then(result => {
    if (!current()) return;
    if (id === 'kick') {
      kickSubscription = result;
      status(id, 'waiting', 'Suscrito. Esperando el primer mensaje de Kick.');
    } else {
      jobs.delete(id);
    }
  }).catch(error => {
    if (!current()) return;
    jobs.delete(id);
    status(id, 'error', error instanceof ProviderError ? error.message : 'La conexión falló. Revisa tu conexión a Internet y vuelve a intentar.');
  });
}

const panel = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; media-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  if (host === '127.0.0.1' && ![`127.0.0.1:${req.socket.localPort}`, `localhost:${req.socket.localPort}`].includes(req.headers.host)) {
    return data(res, 403, { error: 'Abre la dirección local indicada en la consola.' });
  }
  if (desktopToken && req.headers['x-live-voz-desktop'] !== desktopToken) {
    return data(res, 403, { error: 'Abre la ventana de Live Voz.' });
  }
  if (req.method === 'GET') {
    const asset = assets.get(req.url);
    if (asset) {
      res.writeHead(200, { 'Content-Type': asset.type, 'Cache-Control': 'no-cache' });
      return res.end(asset.data);
    }
    if (req.url === '/api/voices') {
      if (demoOnly || !windowsVoiceAvailable || req.headers['sec-fetch-site'] === 'cross-site') return data(res, 403, {});
      windowsVoiceList ??= listWindowsVoices().catch(() => []);
      return data(res, 200, { integrated: latinVoices, installed: await windowsVoiceList });
    }
    if (req.url === '/events') {
      if (clients.size >= 24) return data(res, 503, { error: 'Demasiadas pestañas abiertas.' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
      clients.add(res);
      emit('snapshot', { statuses, history, kickPort, demoOnly, desktop: Boolean(desktopToken), streamVoice: windowsVoiceAvailable && !demoOnly }, [res]);
      const heartbeat = setInterval(() => res.write(': conectado\n\n'), 15000);
      res.on('close', () => { clearInterval(heartbeat); clients.delete(res); });
      return;
    }
  }
  if (req.method === 'POST' && req.url === '/api/voice') {
    if (demoOnly || !windowsVoiceAvailable || req.headers['sec-fetch-site'] === 'cross-site' || !req.headers['content-type']?.startsWith('application/json')) {
      return data(res, 403, { error: 'El audio para streaming se genera en la app local de Windows.' });
    }
    if (activeSyntheses >= 3) return data(res, 429, { error: 'Hay varias lecturas en curso. Prueba de nuevo.' });
    const abort = new AbortController();
    res.once('close', () => abort.abort());
    activeSyntheses++;
    try {
      const { text, speed, locale = 'es-419', voice = '' } = JSON.parse(await readBody(req, 5000)) ?? {};
      if (typeof text !== 'string' || !text.trim() || text.length > 500 || !Number.isFinite(speed) || speed < 0.7 || speed > 1.5 || !['es-419', 'es-ES'].includes(locale)) {
        return data(res, 400, { error: 'Solicitud de voz no válida.' });
      }
      const validVoice = voice === '' || (typeof voice === 'string' && (
        latinVoices.some(item => item.id === voice && item.locale === locale) || /^system:[^\x00-\x1f]{1,160}$/.test(voice)
      ));
      if (!validVoice) return data(res, 400, { error: 'Selecciona una voz disponible para ese idioma.' });
      const { wav, voiceLocale } = await synthesize(text, speed, locale, abort.signal, voice);
      res.writeHead(200, {
        'Content-Type': 'audio/wav', 'Content-Length': wav.length, 'Cache-Control': 'no-store',
        ...(voiceLocale ? { 'Content-Language': voiceLocale } : {})
      });
      return res.end(wav);
    } catch {
      if (!abort.signal.aborted) return data(res, 503, { error: 'No se pudo generar el audio. Prueba otra voz disponible.' });
    } finally {
      activeSyntheses--;
    }
    return;
  }
  const action = req.url.match(/^\/api\/(connect|disconnect)\/(tiktok|youtube|twitch|kick)$/);
  if (req.method === 'POST' && action) {
    if (demoOnly || req.headers['sec-fetch-site'] === 'cross-site' || !req.headers['content-type']?.startsWith('application/json')) {
      return data(res, 403, { error: 'Abre la versión local para conectar tus directos.' });
    }
    try {
      if (action[1] === 'connect') {
        if (action[2] === 'kick' && !webhook.listening) {
          throw new ProviderError(`El puerto ${kickPort} de Kick está ocupado. Cierra la otra app que lo usa y reinicia Live Voz.`);
        }
        start(action[2], JSON.parse(await readBody(req)));
      } else {
        stop(action[2]);
      }
      return data(res, 202, { ok: true });
    } catch (error) {
      return data(res, 400, { error: error instanceof ProviderError ? error.message : 'Solicitud no válida.' });
    }
  }
  return data(res, 404, { error: 'Ruta no encontrada.' });
});

const webhook = http.createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/kick/webhook') return data(res, 404, {});
  const sub = kickSubscription;
  if (!sub) return data(res, 204, {});
  const headers = req.headers;
  const messageId = headers['kick-event-message-id'];
  const timestamp = headers['kick-event-message-timestamp'];
  const signature = headers['kick-event-signature'];
  if (headers['kick-event-subscription-id'] !== sub.id || headers['kick-event-type'] !== 'chat.message.sent') return data(res, 204, {});
  if (!messageId || !signature || !Number.isFinite(Date.parse(timestamp)) || Math.abs(Date.now() - Date.parse(timestamp)) > 300000) {
    return data(res, 401, {});
  }
  try {
    const raw = await readBody(req, 65536);
    const signed = Buffer.concat([Buffer.from(`${messageId}.${timestamp}.`), raw]);
    if (!verify('sha256', signed, sub.publicKey, Buffer.from(signature, 'base64'))) return data(res, 401, {});
    const event = JSON.parse(raw);
    if (sub === kickSubscription && Number(event.broadcaster?.user_id) === Number(sub.broadcaster)) {
      status('kick', 'live', 'Recibiendo comentarios.');
      addMessage('kick', event.sender?.username, event.content, event.message_id ?? messageId, event.created_at ?? timestamp);
    }
    return data(res, 204, {});
  } catch {
    return data(res, 400, {});
  }
});

export const panelUrl = await new Promise((resolve, reject) => {
  panel.once('error', reject);
  panel.listen(port, host, () => {
    panel.removeListener('error', reject);
    const localUrl = `http://127.0.0.1:${panel.address().port}`;
    console.log(`Live Voz: ${localUrl}`);
    if (!desktopToken && process.platform === 'win32' && process.argv.includes('--open')) {
      execFile('rundll32.exe', ['url.dll,FileProtocolHandler', localUrl]);
    }
    resolve(localUrl);
  });
});
if (!demoOnly) {
  webhook.listen(kickPort, '127.0.0.1');
  webhook.on('error', () => console.error(`Kick necesita el puerto local ${kickPort}. Ciérralo o cambia LIVE_VOZ_KICK_PORT.`));
}
