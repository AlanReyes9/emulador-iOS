import { parsePaste } from './input.js';

const $ = (id) => document.getElementById(id);
const form = $('form');
let state = 'off'; // off | starting | on | stopping

async function call(name, arg) {
  const { value, error } = await window.phone.call(name, arg);
  if (error) throw new Error(error);
  return value;
}

function showError(error) {
  $('error').textContent = error?.message ?? '';
  $('error').hidden = !error;
}

function showStep(text) {
  $('step').textContent = text ?? '';
  $('step').hidden = !text;
}

function setState(next) {
  state = next;
  const button = $('connect');
  button.textContent = { off: 'Encender teléfono', starting: 'Cancelar', on: 'Apagar teléfono', stopping: 'Apagando…' }[next];
  button.classList.toggle('primary', next === 'off');
  button.disabled = next === 'stopping';
  $('wipe').hidden = next !== 'off';
  $('status').hidden = next !== 'on';
  for (const field of form.elements) if (field.type !== 'submit') field.disabled = next !== 'off';
}

function setGeo(geo) {
  $('place').textContent = [geo.city, geo.country].filter(Boolean).join(', ') || 'Desconocido';
  $('ip').textContent = geo.ip;
  $('coords').textContent = `${geo.latitude.toFixed(4)}, ${geo.longitude.toFixed(4)}`;
  $('timezone').textContent = geo.timezone;
  $('locale').textContent = geo.locale;
  $('results').replaceChildren();
}

function setHealth({ ok, message }) {
  $('health').textContent = ok ? 'Conectado' : `Sin respuesta. Teléfono sin red: ${message}`;
  $('health').className = ok ? 'good' : 'bad-text';
}

const gigabytes = (bytes) => `${(bytes / 1e9).toFixed(1).replace('.', ',')} GB`;

async function showSetup() {
  $('setup').hidden = false;
  form.hidden = true;
  try {
    const { size, license } = await call('plan');
    $('size').textContent = gigabytes(size);
    $('license').value = license;
    $('install').disabled = false;
    $('install').textContent = 'Aceptar licencia e instalar';
  } catch (error) {
    showError(error);
    $('license').value = '';
    $('install').disabled = false;
    $('install').textContent = 'Reintentar';
  }
}

function showForm() {
  $('setup').hidden = true;
  form.hidden = false;
}

$('install').addEventListener('click', async () => {
  showError();
  if (!$('license').value) { showSetup(); return; }
  $('install').hidden = true;
  $('downloading').hidden = false;
  try {
    await call('install');
    showForm();
  } catch (error) {
    await showSetup();
    showError(error);
  } finally {
    $('install').hidden = false;
    $('downloading').hidden = true;
  }
});
$('cancel').addEventListener('click', () => call('cancel').catch(showError));

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  showError();
  if (state !== 'off') {
    setState('stopping');
    showStep();
    await call('stop').catch(showError);
    return;
  }
  const values = Object.fromEntries(new FormData(form));
  setState('starting');
  try {
    const geo = await call('start', values);
    setState('on');
    setGeo(geo);
    setHealth({ ok: true });
  } catch (error) {
    if (state !== 'stopping') showError(error);
    setState('off');
  }
  showStep();
});

$('paste').addEventListener('input', () => {
  const proxy = parsePaste($('paste').value);
  if (!proxy) return;
  for (const [name, value] of Object.entries(proxy)) form.elements[name].value = value;
  $('paste').value = '';
});

$('wipe').addEventListener('click', async () => {
  showError();
  if (await call('wipe').catch(showError)) showStep('Teléfono borrado. El próximo arranque será como nuevo.');
});

async function busy(button, text, work) {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = text;
  showError();
  try { await work(); } catch (error) { showError(error); }
  button.disabled = false;
  button.textContent = label;
}

$('audit').addEventListener('click', () => busy($('audit'), 'Comprobando…', async () => {
  const items = await call('audit');
  $('results').replaceChildren(...items.map(({ name, ok, detail }) => {
    const li = document.createElement('li');
    li.className = ok === null ? '' : ok ? 'ok' : 'bad';
    const small = document.createElement('small');
    small.textContent = detail;
    li.append(name, small);
    return li;
  }));
}));
$('apk').addEventListener('click', () => busy($('apk'), 'Instalando…', () => call('apk')));

window.phone.on('step', (text) => { if (state === 'starting') showStep(text); });
window.phone.on('geo', setGeo);
window.phone.on('health', setHealth);
window.phone.on('closed', () => { if (state !== 'starting') { setState('off'); showStep(); } });
window.phone.on('progress', ({ phase, done, total }) => {
  $('bar').value = done / total;
  $('progress').textContent = phase === 'unpack' ? 'Descomprimiendo…' : `${gigabytes(done)} de ${gigabytes(total)}`;
});

const { settings, installed } = await call('init');
for (const [name, value] of Object.entries(settings)) if (form.elements[name] && value) form.elements[name].value = value;
setState('off');
if (installed) showForm(); else showSetup();
