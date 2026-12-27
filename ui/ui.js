import { parsePaste, toUrl } from './input.js';

const $ = (id) => document.getElementById(id);
const form = $('form');
const APPS = [
  ['Safari', '◎', '#fff', '#0b63ce', null],
  ['YouTube', '▶', '#fff', '#d6201f', 'https://m.youtube.com/'],
  ['Instagram', 'I', '#c13584', '#fff', 'https://www.instagram.com/'],
  ['TikTok', '♪', '#111', '#fff', 'https://www.tiktok.com/'],
  ['Mapas', 'M', '#2f8f4e', '#fff', 'https://www.google.com/maps'],
  ['Mi IP', 'IP', '#33475b', '#fff', 'https://browserleaks.com/ip'],
  ['WebRTC', 'W', '#33475b', '#fff', 'https://browserleaks.com/webrtc'],
  ['Ubicación', 'U', '#33475b', '#fff', 'https://browserleaks.com/geo'],
];

let devices = {};
let connected = false;
let screen = 'home'; // home | web | failure
let failedUrl;
let timezone;

async function call(name, arg) {
  const { value, error } = await window.phone.call(name, arg);
  if (error) throw new Error(error);
  return value;
}

// ── Tamaño: el teléfono se reduce para caber y la página ocupa su hueco ──
function layout() {
  const device = devices[form.elements.device.value];
  if (!device) return;
  const width = device.width + 24;
  const height = device.height + 24;
  const stage = $('stage').getBoundingClientRect();
  const scale = Math.min(1, (stage.width - 32) / width, (stage.height - 32) / height);
  Object.assign($('phone').style, { width: `${width}px`, height: `${height}px`, transform: `translate(-50%, -50%) scale(${scale})` });
  if (!connected) return;
  const { x, y, width: w, height: h } = $('web').getBoundingClientRect();
  call('bounds', { x, y, width: w, height: h, scale }).catch(showError);
}

function show(next) {
  screen = next;
  $('home').hidden = next !== 'home';
  $('failure').hidden = next !== 'failure';
  if (next === 'home') $('url').value = '';
  call('visible', connected && next === 'web').catch(showError);
}

async function open(url) {
  if (!connected || !url) return;
  show('web');
  $('url').value = url;
  $('url').blur();
  await call('navigate', url).catch(showError);
}

function showError(error) {
  $('error').textContent = error?.message ?? '';
  $('error').hidden = !error;
}

function setHealth({ ok, message }) {
  $('health').textContent = ok ? 'Conectado' : `Sin respuesta. Navegación cortada: ${message}`;
  $('health').className = ok ? 'good' : 'bad-text';
  $('signal').textContent = ok ? 'Proxy' : 'Sin red';
}

function setGeo(geo) {
  timezone = geo.timezone;
  $('place').textContent = [geo.city, geo.country].filter(Boolean).join(', ') || 'Desconocido';
  $('ip').textContent = geo.ip;
  $('coords').textContent = `${geo.latitude.toFixed(4)}, ${geo.longitude.toFixed(4)}`;
  $('timezone').textContent = geo.timezone;
  $('locale').textContent = geo.locale;
  $('results').replaceChildren();
  tick();
}

function setConnected(value) {
  connected = value;
  $('phone').classList.toggle('off', !value);
  $('status').hidden = !value;
  $('connect').textContent = value ? 'Desconectar' : 'Conectar';
  $('connect').classList.toggle('primary', !value);
  $('url').disabled = $('reload').disabled = !value;
  for (const field of form.elements) if (field.id !== 'connect') field.disabled = value;
  if (!value) {
    timezone = undefined;
    $('signal').textContent = 'Sin proxy';
    $('back').disabled = $('forward').disabled = true;
  }
  show('home');
  layout();
}

function tick() {
  $('clock').textContent = connected || timezone
    ? new Intl.DateTimeFormat('es', { hour: 'numeric', minute: '2-digit', timeZone: timezone }).format() : '';
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  showError();
  const button = $('connect');
  if (connected) {
    setConnected(false);
    await call('disconnect').catch(showError);
    return;
  }
  const values = { ...Object.fromEntries(new FormData(form)), keepSession: form.elements.keepSession.checked };
  button.disabled = true;
  button.textContent = 'Conectando…';
  try {
    const geo = await call('connect', values);
    setConnected(true);
    setGeo(geo);
    setHealth({ ok: true });
  } catch (error) {
    button.textContent = 'Conectar';
    showError(error);
  } finally {
    button.disabled = false;
  }
});

$('paste').addEventListener('input', () => {
  const proxy = parsePaste($('paste').value);
  if (!proxy) return;
  for (const [name, value] of Object.entries(proxy)) form.elements[name].value = value;
  $('paste').value = '';
});

$('address').addEventListener('submit', (event) => { event.preventDefault(); open(toUrl($('url').value)); });
$('url').addEventListener('focus', () => $('url').select());
$('homebar').addEventListener('click', () => { if (connected) show('home'); });
$('retry').addEventListener('click', () => open(failedUrl));
for (const name of ['back', 'forward', 'reload']) {
  $(name).addEventListener('click', () => { show('web'); call(name).catch(showError); });
}

$('audit').addEventListener('click', async () => {
  $('audit').disabled = true;
  try {
    const items = await call('audit');
    $('results').replaceChildren(...items.map(({ name, ok, detail }) => {
      const li = document.createElement('li');
      li.className = ok === null ? '' : ok ? 'ok' : 'bad';
      const small = document.createElement('small');
      small.textContent = detail;
      li.append(name, small);
      return li;
    }));
  } catch (error) {
    showError(error);
  } finally {
    $('audit').disabled = false;
  }
});

window.phone.on('geo', setGeo);
window.phone.on('health', setHealth);
window.phone.on('closed', () => {
  setConnected(false);
  showError(new Error('El teléfono se cerró porque se perdió la protección. Vuelve a conectar.'));
});
window.phone.on('page', ({ url, canGoBack, canGoForward }) => {
  $('back').disabled = !canGoBack;
  $('forward').disabled = !canGoForward;
  if (screen === 'web' && document.activeElement !== $('url') && url !== 'about:blank') $('url').value = url;
});
window.phone.on('load-error', ({ url, description }) => {
  if (screen !== 'web') return;
  failedUrl = url;
  $('reason').textContent = `${new URL(url).hostname}: ${description}`;
  show('failure');
});

$('apps').append(...APPS.map(([name, glyph, background, color, url]) => {
  const button = document.createElement('button');
  const icon = document.createElement('i');
  icon.textContent = glyph;
  Object.assign(icon.style, { background, color });
  button.append(icon, name);
  button.addEventListener('click', () => (url ? open(url) : $('url').focus()));
  return button;
}));

addEventListener('resize', layout);
form.elements.device.addEventListener('change', layout);
setInterval(tick, 1000);

const init = await call('init');
devices = init.devices;
form.elements.device.append(...Object.entries(devices).map(([id, { name }]) => new Option(name, id)));
form.elements.device.value = init.defaultDevice;
for (const [name, value] of Object.entries(init.settings)) {
  const field = form.elements[name];
  if (field?.type === 'checkbox') field.checked = value;
  else if (field && value) field.value = value;
}
layout();
