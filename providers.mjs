import { setTimeout as sleep } from 'node:timers/promises';

export class ProviderError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProviderError';
  }
}

async function request(base, { signal, query, ...options } = {}) {
  const url = new URL(base);
  if (query) url.search = new URLSearchParams(query);
  const timeout = AbortSignal.timeout(15000);
  const response = await fetch(url, {
    ...options,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  });
  const body = await response.json().catch(() => ({}));
  return { response, body };
}

export async function api(service, url, options) {
  const { response, body } = await request(url, options);
  if (!response.ok) {
    throw new ProviderError(`${service} respondió con HTTP ${response.status}. Revisa la configuración y los permisos.`);
  }
  return body;
}

function waitForSocket(url, signal, handle, onOpen = () => {}) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const socket = new WebSocket(url);
    const opening = setTimeout(() => finish(new Error('Tiempo de conexión agotado')), 15000);
    function finish(error) {
      clearTimeout(opening);
      signal.removeEventListener('abort', abort);
      if (socket.readyState < WebSocket.CLOSING) socket.close();
      if (error) reject(error);
      else resolve();
    }
    function abort() { finish(signal.reason); }
    signal.addEventListener('abort', abort, { once: true });
    socket.addEventListener('open', () => { clearTimeout(opening); onOpen(); });
    socket.addEventListener('error', () => finish(new Error('Error en WebSocket')));
    socket.addEventListener('close', () => finish());
    let pending = Promise.resolve();
    socket.addEventListener('message', ({ data }) => {
      pending = pending.then(() => {
        if (signal.aborted || socket.readyState !== WebSocket.OPEN) return;
        return handle(JSON.parse(data), socket);
      }).catch(finish);
    });
  });
}

export async function tiktokBridge(config, ctx) {
  let opened = false;
  try {
    await waitForSocket('ws://127.0.0.1:21213/', ctx.signal, entry => {
      if (entry.event === 'streamEnd') {
        ctx.state('waiting', 'Inicia otro directo y conéctalo en TikFinity.');
        return;
      }
      if (entry.event !== 'chat') return;
      const data = entry.data;
      if (!data) return;
      ctx.state('live', 'Recibiendo comentarios.');
      ctx.message(data.nickname ?? data.uniqueId, data.comment, data.msgId);
    }, () => {
      opened = true;
      ctx.state('waiting', 'Conectado a TikFinity. Esperando comentarios.');
    });
  } catch (error) {
    if (ctx.signal.aborted) throw error;
    if (error instanceof ProviderError) throw error;
    throw new ProviderError(opened ? 'Se perdió la conexión con TikFinity.' : 'Abre TikFinity para Windows y conecta allí tu directo.');
  }
  throw new ProviderError('Se cerró la conexión con TikFinity. Vuelve a conectar.');
}

export async function tiktokDirect(config, ctx) {
  const lib = await import('tiktok-live-connector').catch(() => {
    throw new ProviderError('Falta el conector de TikTok. Ejecuta npm install en la carpeta de la app.');
  });
  ctx.signal.throwIfAborted();
  const connection = new lib.TikTokLiveConnection(config.channel, {
    processInitialData: true,
    enableExtendedGiftInfo: false
  });
  await new Promise((resolve, reject) => {
    let settled = false;
    let connected = false;
    let receivedLiveComment = false;
    let waitForComment;
    const timeout = setTimeout(() => finish(new ProviderError('TikTok tardó en responder. Comprueba que el LIVE siga activo e intenta de nuevo.')), 25000);
    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(waitForComment);
      ctx.signal.removeEventListener('abort', onAbort);
      Promise.resolve().then(() => connection.disconnect()).catch(() => {});
      if (error) reject(error);
      else resolve();
    }
    function onAbort() { finish(ctx.signal.reason); }
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    connection.once(lib.ControlEvent.WEBSOCKET_CONNECTED, () => { connected = true; });
    connection.on(lib.WebcastEvent.CHAT, data => {
      const author = data.user?.nickname || data.nickname || data.user?.uniqueId || data.uniqueId;
      const upstreamId = [data.common?.msgId, data.msgId]
        .find(value => value != null && !['', '0'].includes(String(value)));
      const accepted = ctx.message(author, data.comment, upstreamId, undefined, { historical: !connected });
      if (accepted && connected && !receivedLiveComment) {
        receivedLiveComment = true;
        clearTimeout(waitForComment);
        ctx.state('live', `Recibiendo comentarios de @${config.channel}.`);
      }
    });
    connection.on(lib.WebcastEvent.STREAM_END, () => finish(new ProviderError('El directo de TikTok terminó.')));
    connection.on(lib.ControlEvent.DISCONNECTED, () => finish(new ProviderError('TikTok se desconectó. Vuelve a conectar.')));
    connection.on(lib.ControlEvent.ERROR, () => {});
    connection.connect().then(() => {
      if (settled) return Promise.resolve(connection.disconnect()).catch(() => {});
      clearTimeout(timeout);
      connected = true;
      if (!receivedLiveComment) {
        ctx.state('waiting', `Conectado a @${config.channel}. Esperando comentarios nuevos…`);
        waitForComment = setTimeout(() => {
          ctx.state('waiting', 'Aún no llegan comentarios nuevos. Si aparecen en TikTok, prueba la conexión con TikFinity.');
        }, 20000);
      }
    }).catch(error => {
      if (error instanceof lib.UserOfflineError) {
        finish(new ProviderError(`@${config.channel} no está transmitiendo en TikTok.`));
      } else if (error instanceof lib.SignatureRateLimitError || error?.response?.status === 429) {
        finish(new ProviderError('Se alcanzó el límite de conexiones anónimas. Espera un momento e intenta de nuevo.'));
      } else {
        finish(new ProviderError('No se pudo conectar. Confirma el @usuario y que su LIVE sea público y esté activo.'));
      }
    });
  });
}

export async function youtube(config, ctx) {
  const base = 'https://www.googleapis.com/youtube/v3';
  const headers = { 'x-goog-api-key': config.key };
  const lookup = await api('YouTube', base + '/videos', {
    signal: ctx.signal, headers, query: { id: config.video, part: 'liveStreamingDetails' }
  });
  const liveChatId = lookup.items?.[0]?.liveStreamingDetails?.activeLiveChatId;
  if (!liveChatId) throw new ProviderError('Este vídeo no tiene un chat de directo activo.');
  let pageToken;
  let first = true;
  while (!ctx.signal.aborted) {
    const query = { liveChatId, part: 'id,snippet,authorDetails', maxResults: '200' };
    if (pageToken) query.pageToken = pageToken;
    const { response, body } = await request(base + '/liveChat/messages', { headers, query, signal: ctx.signal });
    if (response.status === 429 || body.error?.errors?.some(item => item.reason === 'rateLimitExceeded')) {
      ctx.state('waiting', 'YouTube ha limitado las consultas. Reintentando…');
      await sleep(15000, undefined, { signal: ctx.signal });
      continue;
    }
    if (!response.ok) {
      if (body.error?.errors?.some(item => item.reason === 'liveChatEnded')) {
        ctx.state('off', 'El directo de YouTube terminó.');
        return;
      }
      throw new ProviderError(`YouTube respondió con HTTP ${response.status}. Revisa la clave y la cuota de la API.`);
    }
    ctx.state('live', 'Recibiendo nuevos comentarios.');
    if (!first) {
      for (const item of body.items ?? []) {
        if (item.snippet?.type === 'textMessageEvent') {
          ctx.message(item.authorDetails?.displayName, item.snippet.textMessageDetails?.messageText, item.id, item.snippet.publishedAt);
        }
      }
    }
    first = false;
    if (body.offlineAt) {
      ctx.state('off', 'El directo de YouTube terminó.');
      return;
    }
    pageToken = body.nextPageToken ?? pageToken;
    await sleep(Math.max(1000, body.pollingIntervalMillis || 5000), undefined, { signal: ctx.signal });
  }
}

export async function twitch(config, ctx) {
  const authBase = 'https://id.twitch.tv/oauth2';
  const scope = 'user:read:chat';
  const form = params => ({
    method: 'POST', signal: ctx.signal, body: new URLSearchParams(params)
  });
  const device = await api('Twitch', authBase + '/device', form({ client_id: config.clientId, scopes: scope }));
  const authUrl = new URL(device.verification_uri);
  if (authUrl.origin !== 'https://www.twitch.tv') throw new ProviderError('No se pudo abrir la autorización de Twitch.');
  ctx.state('waiting', `Autoriza la lectura con el código ${device.user_code}.`, authUrl.href);
  const deadline = Date.now() + device.expires_in * 1000;
  let interval = Math.max(5, device.interval || 5);
  let credentials;
  while (Date.now() < deadline) {
    await sleep(interval * 1000, undefined, { signal: ctx.signal });
    const result = await request(authBase + '/token', form({
      client_id: config.clientId,
      scopes: scope,
      device_code: device.device_code,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
    }));
    if (result.body.access_token) {
      credentials = result.body;
      break;
    }
    if (result.body.message === 'authorization_pending') continue;
    if (result.body.message === 'slow_down') {
      interval += 5;
      continue;
    }
    break;
  }
  if (!credentials) throw new ProviderError('La autorización de Twitch no se completó. Vuelve a conectar.');
  const helix = 'https://api.twitch.tv/helix';
  const headers = { Authorization: `Bearer ${credentials.access_token}`, 'Client-Id': config.clientId };
  let expiresAt = Date.now() + credentials.expires_in * 1000;
  let lastValidation = 0;
  let validation;
  async function checkToken() {
    if (Date.now() - lastValidation < 3500000) return;
    if (validation) return validation;
    validation = (async () => {
      if (Date.now() + 3600000 >= expiresAt) {
        credentials = await api('Twitch', authBase + '/token', form({
          client_id: config.clientId,
          grant_type: 'refresh_token',
          refresh_token: credentials.refresh_token
        }));
        expiresAt = Date.now() + credentials.expires_in * 1000;
        headers.Authorization = `Bearer ${credentials.access_token}`;
      }
      const user = await api('Twitch', authBase + '/validate', {
        headers: { Authorization: `OAuth ${credentials.access_token}` }, signal: ctx.signal
      });
      lastValidation = Date.now();
      return user;
    })();
    try { return await validation; }
    finally { validation = undefined; }
  }
  const user = await checkToken();
  const channel = config.channel ? await api('Twitch', helix + '/users', {
    headers, signal: ctx.signal, query: { login: config.channel }
  }) : { data: [{ id: user.user_id, login: user.login }] };
  const broadcaster = channel.data?.[0];
  if (!broadcaster) throw new ProviderError('No se encontró el canal de Twitch.');
  const initialUrl = 'wss://eventsub.wss.twitch.tv/ws';
  let failures = 0;

  async function session(endpoint, previous) {
    let next;
    let watchdog;
    let connected = false;
    let keepalive = 20000;
    const controller = new AbortController();
    const signal = AbortSignal.any([ctx.signal, controller.signal]);
    function resetWatchdog() {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => controller.abort(new Error('Twitch keepalive')), keepalive);
    }
    resetWatchdog();
    try {
      await waitForSocket(endpoint, signal, async entry => {
        resetWatchdog();
        switch (entry.metadata.message_type) {
          case 'session_welcome': {
            keepalive = ((entry.payload.session.keepalive_timeout_seconds ?? 30) + 5) * 1000;
            resetWatchdog();
            if (previous) {
              previous.abort(new Error('Twitch handoff'));
            } else {
              await api('Twitch', helix + '/eventsub/subscriptions', {
                method: 'POST',
                headers: { ...headers, 'Content-Type': 'application/json' },
                signal,
                body: JSON.stringify({
                  type: 'channel.chat.message', version: '1',
                  condition: { broadcaster_user_id: broadcaster.id, user_id: user.user_id },
                  transport: { method: 'websocket', session_id: entry.payload.session.id }
                })
              });
            }
            connected = true;
            ctx.state('live', `Escuchando a ${broadcaster.login}.`);
            break;
          }
          case 'notification': {
            const event = entry.payload.event;
            ctx.message(event.chatter_user_name, event.message?.text, event.message_id, entry.metadata.message_timestamp);
            break;
          }
          case 'session_reconnect': {
            const url = new URL(entry.payload.session.reconnect_url);
            if (!next && url.origin === 'wss://eventsub.wss.twitch.tv') {
              next = session(url.href, controller).then(value => ({ value }), error => ({ error }));
            }
            break;
          }
          case 'revocation':
            throw new ProviderError('Twitch retiró el permiso de lectura. Conecta y autoriza de nuevo.');
        }
        await checkToken();
      });
    } catch (error) {
      if (ctx.signal.aborted || error instanceof ProviderError) throw error;
    } finally {
      clearTimeout(watchdog);
    }
    const result = await next;
    if (result?.error) throw result.error;
    return connected || result?.value;
  }

  while (!ctx.signal.aborted) {
    await checkToken();
    if (await session(initialUrl)) failures = 0;
    if (++failures > 4) throw new ProviderError('Twitch no pudo restablecer la conexión.');
    ctx.state('waiting', 'Reconectando con Twitch…');
    await sleep(failures * 2000, undefined, { signal: ctx.signal });
  }
}

export async function kick(config, ctx) {
  const { access_token: token } = await api('Kick', 'https://id.kick.com/oauth/token', {
    method: 'POST',
    signal: ctx.signal,
    body: new URLSearchParams({
      grant_type: 'client_credentials', client_id: config.clientId, client_secret: config.secret
    })
  });
  const base = 'https://api.kick.com/public/v1';
  const headers = { Authorization: `Bearer ${token}` };
  const lookup = await api('Kick', base + '/channels', {
    headers, signal: ctx.signal, query: { slug: config.channel }
  });
  const channel = lookup.data?.[0];
  if (!channel?.broadcaster_user_id) throw new ProviderError('No se encontró el canal de Kick.');
  const subscriptionsUrl = base + '/events/subscriptions';
  const key = await api('Kick', base + '/public-key', { signal: ctx.signal });
  const result = await api('Kick', subscriptionsUrl, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    signal: ctx.signal,
    body: JSON.stringify({
      broadcaster_user_id: channel.broadcaster_user_id,
      events: [{ name: 'chat.message.sent', version: 1 }],
      method: 'webhook'
    })
  });
  let id = result.data?.find(item => item.name === 'chat.message.sent' && item.subscription_id)?.subscription_id;
  if (!id) {
    const previous = await api('Kick', subscriptionsUrl, {
      headers, signal: ctx.signal, query: { broadcaster_user_id: channel.broadcaster_user_id }
    });
    id = previous.data?.find(item => item.event === 'chat.message.sent' && item.method === 'webhook')?.id;
  }
  if (!id || !key.data?.public_key) throw new ProviderError('Kick no confirmó la suscripción. Revisa el webhook y el permiso Subscribe to events.');
  return { id, broadcaster: channel.broadcaster_user_id, publicKey: key.data.public_key };
}
