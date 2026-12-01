const $ = id => document.getElementById(id);
const platforms = {
  tiktok: { name: 'TikTok', badge: 'TT' },
  youtube: { name: 'YouTube', badge: 'YT' },
  twitch: { name: 'Twitch', badge: 'TW' },
  kick: { name: 'Kick', badge: 'K' }
};
const sites = Object.keys(platforms);
const sample = [
  ['tiktok', 'Lucía', '¡Saludos desde Valencia!'],
  ['youtube', 'Mario', '¿Puedes repetir el último paso?'],
  ['twitch', 'Noa', 'Primera vez por aquí. ¡Buenas!'],
  ['kick', 'Alex', 'Se escucha perfecto.']
];
const speaking = window.speechSynthesis;
const queue = [];
const MAX_QUEUE = 8;
const oldMessages = new Map();
const sources = new Map();
let current;
let utterance;
let clip;
let clipUrl;
let clipRequest;
let streamVoice = false;
let windowsVoices;
let voiceListRequested = false;
let desktopMode = false;
let speechStarted;
let speechDeadline;
let autopilot = false;
let demoTimers = [];
let filter = '';
let activeDialog;
let dialogVersion = 0;
let serverOnline = false;
let demoOnly = false;
let kickPort = 3001;
let voiceError = '';

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function control(text, className) {
  const button = element('button', text, className);
  button.type = 'button';
  return button;
}

function external(text, url) {
  const link = element('a', text);
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function useAudioPlayer() {
  return streamVoice && $('audio-mode').value === 'windows';
}

function canSpeak() {
  return useAudioPlayer() || Boolean(speaking);
}

function updateSpeechStatus() {
  $('skip').disabled = !current;
  $('stop-reading').disabled = !current && !autopilot && !queue.length;
  if (!canSpeak()) {
    $('voice-status').textContent = 'Este navegador no ofrece texto a voz.';
  } else if (voiceError) {
    $('voice-status').textContent = voiceError;
  } else if (current) {
    const next = queue.length ? ` · ${queue.length} en cola` : '';
    $('voice-status').textContent = `Leyendo a ${current.author}${next}`;
  } else {
    $('voice-status').textContent = autopilot ? 'Voz activa · esperando comentarios' : 'Voz desactivada';
  }
}

function cancelCurrent() {
  current = undefined;
  utterance = undefined;
  clearTimeout(speechStarted);
  clearTimeout(speechDeadline);
  speaking?.cancel();
  clipRequest?.abort();
  clipRequest = undefined;
  if (clip) {
    clip.pause();
    clip.removeAttribute('src');
    clip = undefined;
  }
  if (clipUrl) {
    URL.revokeObjectURL(clipUrl);
    clipUrl = undefined;
  }
}

function completeReading(error) {
  if (error) {
    voiceError = error;
    queue.length = 0;
  }
  cancelCurrent();
  speakNext();
}

async function playStreamVoice(text, speed, locale, voice) {
  const request = new AbortController();
  clipRequest = request;
  const isCurrent = () => clipRequest === request;
  speechDeadline = setTimeout(() => {
    if (isCurrent()) completeReading('La salida de audio tardó demasiado. Vuelve a probar.');
  }, 65000);
  try {
    const response = await fetch('/api/voice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, speed, locale, ...(voice ? { voice } : {}) }),
      signal: request.signal
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || 'No se pudo generar el audio.');
    }
    const audio = await response.blob();
    if (!isCurrent()) return;
    showVoiceLocale(locale, response.headers.get('Content-Language'));
    clipUrl = URL.createObjectURL(audio);
    clip = new Audio(clipUrl);
    clip.addEventListener('ended', () => { if (isCurrent()) completeReading(); }, { once: true });
    clip.addEventListener('error', () => {
      if (isCurrent()) completeReading('No se pudo reproducir el audio.');
    }, { once: true });
    await clip.play();
  } catch (error) {
    if (isCurrent()) {
      completeReading(error.name === 'NotAllowedError' ? 'Presiona Probar voz para permitir el audio en esta pestaña.' : error.message);
    }
  }
}

function matchesLocale(language, locale) {
  const languageTag = language.toLowerCase();
  return locale === 'es-419'
    ? languageTag.startsWith('es-') && !languageTag.startsWith('es-es')
    : languageTag === locale.toLowerCase();
}

function showVoiceLocale(locale, actual) {
  const note = $('voice-locale-note');
  note.hidden = !actual || matchesLocale(actual, locale);
  if (!note.hidden) {
    note.textContent = `No hay una voz disponible para el idioma seleccionado. Se usó ${actual}. Puedes instalar otra voz en Windows.`;
  }
}

function textWithoutEmoji(value) {
  return value
    .replace(/[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|[\u200D\uFE0E\uFE0F\u{E0020}-\u{E007F}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

function speakableName(value = '') {
  const name = textWithoutEmoji(value.normalize('NFKC'))
    .replace(/[^\p{L}\p{M}\p{N}'’ -]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return /[\p{L}\p{N}]/u.test(name) ? Array.from(name).slice(0, 60).join('') : '';
}

function speakNext() {
  if (!canSpeak() || current || !queue.length) return updateSpeechStatus();
  current = queue.shift();
  const author = current.test || !$('read-author').checked
    ? ''
    : speakableName(current.author) || speakableName(current.authorHandle) || 'Un espectador';
  const text = (author ? `${author} dice: ` : '') + current.spokenText.slice(0, 420);
  const speed = Number($('rate').value);
  const locale = $('voice-locale').value;
  if (useAudioPlayer()) {
    void playStreamVoice(text, speed, locale, $('voice').value);
    updateSpeechStatus();
    return;
  }
  const line = new SpeechSynthesisUtterance(text);
  line.rate = speed;
  const voices = speaking.getVoices().filter(voice => voice.localService);
  const selected = voices.find(voice => voice.voiceURI === $('voice').value);
  const preferred = locale === 'es-419' ? 'es-mx' : 'es-es';
  const voice = selected
    ?? voices.find(voice => voice.lang.toLowerCase() === preferred)
    ?? voices.find(voice => matchesLocale(voice.lang, locale))
    ?? voices.find(voice => /^es(?:-|$)/i.test(voice.lang));
  if (voice) line.voice = voice;
  showVoiceLocale(locale, selected ? undefined : voice?.lang);
  line.lang = voice?.lang ?? preferred;
  utterance = line;
  function finished(event) {
    if (utterance !== line) return;
    completeReading(event.type === 'error' ? 'La voz falló. Prueba otra voz del navegador.' : undefined);
  }
  line.onstart = () => clearTimeout(speechStarted);
  line.onend = finished;
  line.onerror = finished;
  speechStarted = setTimeout(() => {
    voiceError = 'La voz no arrancó. Presiona Probar voz o elige otra voz.';
    queue.length = 0;
    cancelCurrent();
    updateSpeechStatus();
  }, 5000);
  speechDeadline = setTimeout(() => { cancelCurrent(); speakNext(); }, 60000);
  speaking.speak(line);
  updateSpeechStatus();
}

function enqueue(message, priority = false) {
  if (!canSpeak()) return;
  const spokenText = textWithoutEmoji(message.text);
  if (!spokenText) return;
  const reading = { ...message, spokenText };
  voiceError = '';
  if (priority) {
    cancelCurrent();
    queue.unshift(reading);
    if (queue.length > MAX_QUEUE) queue.pop();
  } else {
    if (queue.length >= MAX_QUEUE) queue.shift();
    queue.push(reading);
  }
  speakNext();
}

function addVoiceGroup(select, label, voices) {
  if (!voices.length) return;
  const group = element('optgroup');
  group.label = label;
  for (const voice of voices) group.append(new Option(voice.label, voice.value));
  select.append(group);
}

function syncVoices() {
  const select = $('voice');
  const previous = select.value;
  const locale = $('voice-locale').value;
  select.replaceChildren(new Option('Automática · voz del sistema', ''));
  if (useAudioPlayer()) {
    const installed = windowsVoices?.installed ?? [];
    const integrated = windowsVoices?.integrated ?? [];
    addVoiceGroup(select, 'Voces de Windows', installed.filter(voice => matchesLocale(voice.locale, locale))
      .map(voice => ({ label: `${voice.name} (${voice.locale})`, value: voice.id })));
    addVoiceGroup(select, 'Voces latinoamericanas integradas (sintéticas)', integrated.filter(voice => voice.locale === locale)
      .map(voice => ({ label: voice.name, value: voice.id })));
  } else {
    const voices = speaking?.getVoices().filter(voice => voice.localService) ?? [];
    for (const voice of voices) select.add(new Option(`${voice.name} (${voice.lang})`, voice.voiceURI));
  }
  if ([...select.options].some(option => option.value === previous)) select.value = previous;
}

async function loadWindowsVoices() {
  if (voiceListRequested) return;
  voiceListRequested = true;
  try {
    const response = await fetch('/api/voices');
    if (!response.ok) throw new Error();
    windowsVoices = await response.json();
    syncVoices();
  } catch {
    voiceListRequested = false;
  }
}

function setAutopilot(enabled) {
  autopilot = enabled;
  voiceError = '';
  $('toggle-voice').setAttribute('aria-pressed', String(enabled));
  $('toggle-voice').textContent = enabled ? 'Desactivar voz' : 'Activar voz';
}

function stopReading() {
  setAutopilot(false);
  queue.length = 0;
  cancelCurrent();
  updateSpeechStatus();
}

$('stop-reading').addEventListener('click', stopReading);
$('toggle-voice').addEventListener('click', () => {
  if (autopilot) return stopReading();
  setAutopilot(true);
  enqueue({ author: 'Live Voz', text: 'Lectura automática activada.', test: true }, true);
});
$('test-voice').addEventListener('click', () => enqueue({
  author: 'Prueba', text: 'Hola. Así se escucharán los comentarios de tu directo.', test: true
}, true));
$('skip').addEventListener('click', () => { cancelCurrent(); speakNext(); });
$('rate').addEventListener('input', () => {
  $('rate-value').textContent = `${Number($('rate').value).toLocaleString('es')}×`;
});
speaking?.addEventListener('voiceschanged', syncVoices);
syncVoices();
function updateAudioMode() {
  const routed = useAudioPlayer();
  $('audio-help').hidden = !routed;
  $('audio-mode').options[1].disabled = !streamVoice;
  for (const id of ['toggle-voice', 'test-voice', 'rate', 'read-author', 'voice-locale']) $(id).disabled = !canSpeak();
  $('voice').disabled = !canSpeak();
  syncVoices();
  if (routed) void loadWindowsVoices();
  for (const read of $('messages').querySelectorAll('button')) read.disabled = !canSpeak();
  updateSpeechStatus();
}
for (const control of ['audio-mode', 'voice-locale']) {
  $(control).addEventListener('change', () => {
    queue.length = 0;
    voiceError = '';
    $('voice-locale-note').hidden = true;
    $('voice').value = '';
    cancelCurrent();
    updateAudioMode();
  });
}
updateAudioMode();

const timeFormat = new Intl.DateTimeFormat('es', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
function messageNode(message) {
  const row = element('li', '', 'message');
  row.dataset.id = message.id;
  const body = element('div');
  const header = element('header');
  const badge = element('span', platforms[message.platform].name, 'platform-name');
  badge.dataset.platform = message.platform;
  const time = element('time', timeFormat.format(message.time));
  time.dateTime = new Date(message.time).toISOString();
  header.append(badge, element('strong', message.author), time);
  if (message.demo) header.append(element('span', 'Prueba', 'sample'));
  if (message.historical) header.append(element('span', 'Anterior', 'sample'));
  body.append(header, element('p', message.text));
  const read = control('Leer', 'quiet');
  read.disabled = !canSpeak();
  read.setAttribute('aria-label', `Leer comentario de ${message.author}`);
  read.addEventListener('click', () => enqueue(message, true));
  row.append(body, read);
  return row;
}

function updateFeed() {
  const rows = [...oldMessages.values()].filter(message => !filter || message.platform === filter);
  const feed = $('feed');
  const shouldScroll = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60;
  const list = $('messages');
  const existing = new Map([...list.children].map(node => [node.dataset.id, node]));
  const wanted = new Set(rows.map(message => message.id));
  for (const [id, node] of existing) {
    if (!wanted.has(id)) node.remove();
  }
  rows.forEach((message, index) => {
    const node = existing.get(message.id) ?? messageNode(message);
    const position = list.children[index] ?? null;
    if (node !== position) list.insertBefore(node, position);
  });
  $('empty').hidden = rows.length > 0;
  $('message-count').textContent = `${rows.length} ${rows.length === 1 ? 'mensaje' : 'mensajes'}`;
  if (shouldScroll) feed.scrollTop = feed.scrollHeight;
}

function add(message, aloud = true) {
  if (!platforms[message.platform] || oldMessages.has(message.id)) return;
  oldMessages.set(message.id, message);
  if (oldMessages.size > 200) oldMessages.delete(oldMessages.keys().next().value);
  if (autopilot && aloud && !message.historical) enqueue(message);
}

for (const id of ['', ...sites]) {
  const chip = control(platforms[id]?.name ?? 'Todos');
  chip.setAttribute('aria-pressed', String(id === filter));
  chip.dataset.filter = id;
  chip.addEventListener('click', () => {
    filter = id;
    for (const button of $('filters').children) button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
    updateFeed();
  });
  $('filters').append(chip);
}

function stopDemo() {
  for (const timer of demoTimers) clearTimeout(timer);
  demoTimers = [];
  $('demo').textContent = 'Simular chat';
}
$('demo').addEventListener('click', () => {
  if (demoTimers.length) return stopDemo();
  $('demo').textContent = 'Detener simulación';
  demoTimers = sample.map(([platform, author, text], index) => setTimeout(() => {
    add({ id: crypto.randomUUID(), platform, author, text, time: Date.now(), demo: true });
    updateFeed();
    if (index === sample.length - 1) stopDemo();
  }, index * 1600));
});

const specs = {
  tiktok: {
    fields: [['channel', 'Enlace del LIVE de TikTok', 'text', 'https://www.tiktok.com/@usuario/live']],
    help: 'Pega el enlace de un LIVE público o escribe el @usuario.'
  },
  youtube: {
    fields: [['video', 'Enlace del directo', 'text', 'https://www.youtube.com/live/…'], ['key', 'Clave de la API', 'password', 'YouTube Data API v3']],
    link: ['Abrir Google Cloud Console', 'https://console.cloud.google.com/apis/library/youtube.googleapis.com'],
    help: 'Activa YouTube Data API v3 en Google Cloud y crea una clave. Usa un vídeo en directo con chat activo.'
  },
  twitch: {
    fields: [['channel', 'Enlace del LIVE de Twitch', 'text', 'https://www.twitch.tv/canal']],
    help: 'Pega el enlace del canal mientras transmite. Live Voz lee el chat público como invitado.'
  },
  kick: {
    fields: [['channel', 'Canal', 'text', 'nombre-del-canal'], ['clientId', 'Client ID', 'text', 'ID de tu aplicación'], ['secret', 'Client secret', 'password', 'Secreto de tu aplicación']],
    link: ['Abrir configuración para desarrolladores', 'https://kick.com/settings/developer'],
    help: ''
  }
};

async function api(action, id, fields = {}) {
  const response = await fetch(`/api/${action}/${id}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
}

function drawSource(id, info) {
  const source = sources.get(id);
  source.dataset.state = info.state;
  source.querySelector('.detail').textContent = info.detail;
  const button = source.querySelector('button');
  const active = ['live', 'waiting'].includes(info.state);
  button.disabled = !serverOnline || demoOnly;
  button.textContent = active ? 'Detener' : 'Conectar';
  button.setAttribute('aria-label', `${button.textContent} ${platforms[id].name}`);
  button.onclick = active
    ? () => api('disconnect', id).catch(error => drawSource(id, { state: 'error', detail: error.message }))
    : () => openDialog(id);
  source.querySelector('a')?.remove();
  if (info.authorize) source.append(external('Autorizar en Twitch ↗', info.authorize));
  const count = [...sources.values()].filter(item => item.dataset.state === 'live').length;
  $('connected-count').textContent = `${count} ${count === 1 ? 'conectada' : 'conectadas'}`;
}

for (const id of sites) {
  const platform = platforms[id];
  const row = element('div', '', 'source');
  const badge = element('span', platform.badge, 'source-badge');
  badge.dataset.platform = id;
  badge.setAttribute('aria-hidden', 'true');
  const info = element('div');
  const detail = element('small');
  detail.append(element('i', '', 'state-dot'), element('span', '', 'detail'));
  info.append(element('strong', platform.name), detail);
  row.append(badge, info, control('Conectar', 'quiet'));
  $('sources').append(row);
  sources.set(id, row);
  drawSource(id, { state: 'off', detail: 'Sin conexión' });
}

function openDialog(id) {
  activeDialog = id;
  dialogVersion++;
  $('connection-title').textContent = `Conectar ${platforms[id].name}`;
  $('form-error').textContent = '';
  const spec = specs[id];
  const parent = $('connection-fields');
  parent.replaceChildren();
  for (const [name, title, type, placeholder, options] of spec.fields) {
    const label = element('label', title, 'dialog-field');
    const input = element(type === 'select' ? 'select' : 'input');
    input.name = name;
    input.required = true;
    if (type === 'select') {
      for (const [value, text] of options) input.add(new Option(text, value));
    } else {
      input.type = type;
      input.placeholder = placeholder;
      input.autocomplete = 'off';
      input.spellcheck = false;
    }
    label.append(input);
    parent.append(label);
  }
  const help = element('p', spec.help, 'dialog-help');
  parent.append(help);
  if (spec.link) {
    const linkWrapper = element('p', '', 'dialog-help');
    linkWrapper.append(external(...spec.link));
    parent.append(linkWrapper);
  }
  if (id === 'kick') {
    help.textContent = `En Kick, activa Subscribe to events y apunta el webhook HTTPS al puerto local ${kickPort}, ruta /kick/webhook. La guía incluida explica cómo usar un túnel.`;
  }
  $('connection').showModal();
}
$('close').addEventListener('click', () => $('connection').close());
async function submitConnection(button, config) {
  const version = dialogVersion;
  const dialog = $('connection');
  button.disabled = true;
  try {
    await api('connect', activeDialog, config);
    if (version === dialogVersion && dialog.open) dialog.close();
  } catch (error) {
    if (version === dialogVersion && dialog.open) $('form-error').textContent = error.message || 'No se pudo conectar.';
  } finally {
    button.disabled = false;
  }
}
$('connection-form').addEventListener('submit', event => {
  event.preventDefault();
  void submitConnection(event.submitter, Object.fromEntries(new FormData(event.currentTarget)));
});

const stream = new EventSource('/events');
function showServer(connected) {
  serverOnline = connected;
  $('server').dataset.online = String(connected);
  $('server').lastElementChild.textContent = connected ? 'Panel conectado' : 'Reconectando con el panel';
  for (const source of sources.values()) source.querySelector('button').disabled = !connected || demoOnly;
}
stream.addEventListener('open', () => showServer(true));
stream.addEventListener('error', () => showServer(false));
stream.addEventListener('snapshot', event => {
  const data = JSON.parse(event.data);
  demoOnly = data.demoOnly;
  streamVoice = data.streamVoice;
  if (data.desktop && !desktopMode) {
    desktopMode = true;
    if (streamVoice) $('audio-mode').value = 'windows';
    $('audio-help').textContent = 'En el mezclador de Windows, envía Live Voz a CABLE Input. En OBS o TikTok LIVE Studio, captura CABLE Output.';
  }
  if (!streamVoice) $('audio-mode').value = 'browser';
  updateAudioMode();
  kickPort = data.kickPort;
  $('demo-notice').hidden = !demoOnly;
  for (const id of sites) drawSource(id, data.statuses[id]);
  for (const message of data.history) add(message, false);
  updateFeed();
});
stream.addEventListener('status', event => {
  const info = JSON.parse(event.data);
  drawSource(info.id, info);
});
stream.addEventListener('message', event => { add(JSON.parse(event.data)); updateFeed(); });
