import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { parseProxy } from '../proxy.js';
import { loadSettings, saveSettings } from '../settings.js';
import { Device, wipe } from './device.js';
import { install, isInstalled, planInstall } from './sdk.js';

app.setName('Emulador Android');
if (!app.requestSingleInstanceLock()) app.quit();

const sdk = () => path.join(app.getPath('userData'), 'sdk');
const home = () => path.join(app.getPath('userData'), 'telefono');
let window;
let device;
let plan;
let download;

const send = (channel, data) => { if (window && !window.isDestroyed()) window.webContents.send(channel, data); };

async function start(form) {
  if (device) throw new Error('El teléfono ya está encendido.');
  if (!isInstalled(sdk())) throw new Error('Primero hay que instalar Android.');
  const proxy = parseProxy(form);
  const next = new Device({ sdk: sdk(), home: home() });
  device = next;
  for (const name of ['step', 'geo', 'health']) next.on(name, (data) => send(name, data));
  next.on('closed', () => { if (device === next) device = undefined; send('closed'); });
  const geo = await next.start(proxy);
  await saveSettings(proxy);
  return geo;
}

async function installAndroid() {
  if (download) throw new Error('Ya se está descargando.');
  if (!plan) throw new Error('Falta aceptar la licencia.');
  download = new AbortController();
  let last = 0;
  try {
    await install(sdk(), plan, {
      signal: download.signal,
      onProgress: (progress) => {
        if (progress.phase === 'download' && Date.now() - last < 200) return;
        last = Date.now();
        send('progress', progress);
      },
    });
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('Descarga cancelada.');
    throw error;
  } finally {
    download = undefined;
    plan = undefined;
  }
}

const actions = {
  init: async () => ({ settings: await loadSettings(), installed: isInstalled(sdk()) }),
  plan: async () => { plan = await planInstall(sdk()); return { size: plan.size, license: plan.license }; },
  install: installAndroid,
  cancel: () => download?.abort(),
  start,
  stop: () => device?.close(),
  audit: () => device?.audit(),
  apk: async () => {
    if (!device) return false;
    const { filePaths: [file] } = await dialog.showOpenDialog(window, { filters: [{ name: 'App de Android', extensions: ['apk'] }] });
    if (!file) return false;
    await device.installApk(file);
    return true;
  },
  wipe: async () => {
    if (device) throw new Error('Apaga el teléfono antes de borrarlo.');
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning', message: '¿Borrar el teléfono?', detail: 'Se perderán las apps instaladas, las cuentas y los archivos. No se puede deshacer.',
      buttons: ['Cancelar', 'Borrar'], defaultId: 0, cancelId: 0,
    });
    if (response !== 1) return false;
    await wipe(home());
    return true;
  },
};
for (const [name, fn] of Object.entries(actions)) {
  ipcMain.handle(name, async (event, arg) => {
    if (event.sender !== window.webContents) return { error: 'No permitido.' };
    try { return { value: await fn(arg) }; } catch (error) { return { error: error.message }; }
  });
}

app.on('second-instance', () => { window?.show(); });
app.whenReady().then(() => {
  window = new BrowserWindow({
    width: 400, height: 860, minWidth: 360, minHeight: 500, title: 'Emulador Android', backgroundColor: '#ffffff', autoHideMenuBar: true,
    webPreferences: { preload: path.join(import.meta.dirname, 'preload.cjs'), sandbox: true, spellcheck: false },
  });
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.loadFile(path.join(import.meta.dirname, '../../ui/android.html'));
});

// Al salir se apaga Android de forma ordenada, y nunca queda encendido sin control.
app.on('window-all-closed', () => app.quit());
app.on('before-quit', (event) => {
  download?.abort();
  if (!device) return;
  event.preventDefault();
  device.close().then(() => app.quit());
});
