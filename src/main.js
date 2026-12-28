import fs from 'node:fs/promises';
import path from 'node:path';
import { app, BrowserWindow, ipcMain, safeStorage } from 'electron';
import { DEFAULT_DEVICE, DEVICES } from './devices.js';
import { lockDownProcess, Phone } from './phone.js';
import { parseProxy } from './proxy.js';

lockDownProcess();

const root = path.join(import.meta.dirname, '..');
const settingsFile = () => path.join(app.getPath('userData'), 'proxy.json');
let window;
let phone;
let connecting;

const send = (channel, data) => { if (window && !window.isDestroyed()) window.webContents.send(channel, data); };

// En Linux sin llavero, Electron «cifra» con una clave fija: ahí no se guarda la contraseña.
const canEncrypt = () => safeStorage.isEncryptionAvailable()
  && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text');

async function loadSettings() {
  try {
    const { secret, ...settings } = JSON.parse(await fs.readFile(settingsFile(), 'utf8'));
    if (secret && canEncrypt()) settings.password = safeStorage.decryptString(Buffer.from(secret, 'base64'));
    return settings;
  } catch {
    return {};
  }
}

async function saveSettings({ password, ...settings }) {
  if (canEncrypt()) settings.secret = safeStorage.encryptString(password).toString('base64');
  await fs.writeFile(settingsFile(), JSON.stringify(settings), { mode: 0o600 });
}

async function disconnect() {
  const old = phone;
  phone = undefined;
  if (!old) return;
  if (!window.isDestroyed()) for (const { view } of old.tabs.values()) window.contentView.removeChildView(view);
  await old.close();
}

async function connect(form) {
  const proxy = parseProxy(form);
  const device = DEVICES[form.device] ?? DEVICES[DEFAULT_DEVICE];
  await disconnect();
  const next = await Phone.connect({ proxy, device, keepSession: !!form.keepSession });
  if (window.isDestroyed()) return next.close();
  phone = next;
  const attach = (view) => {
    if (window.contentView.children.includes(view)) return;
    view.setVisible(false); // lo muestra la interfaz cuando ya tiene su tamaño
    window.contentView.addChildView(view);
  };
  attach(next.view);
  next.on('app', attach);
  for (const name of ['geo', 'health', 'page', 'load-error', 'closed']) {
    next.on(name, (data) => { if (phone === next) send(name, data); });
  }
  await saveSettings({ ...proxy, device: form.device, keepSession: !!form.keepSession });
  return next.geo;
}

// Los errores viajan como datos para que la interfaz muestre solo el mensaje.
const handle = (channel, fn) => ipcMain.handle(channel, async (event, arg) => {
  if (event.sender !== window.webContents) return { error: 'No permitido.' };
  try {
    return { value: await fn(arg) };
  } catch (error) {
    return { error: error.message };
  }
});

handle('init', async () => ({ devices: DEVICES, defaultDevice: DEFAULT_DEVICE, settings: await loadSettings() }));
handle('connect', async (form) => {
  if (connecting) throw new Error('Ya se está conectando.');
  connecting = true;
  try { return await connect(form); } finally { connecting = false; }
});
handle('disconnect', disconnect);
handle('bounds', (bounds) => phone?.setBounds(bounds));
handle('visible', (visible) => phone?.current.setActive(visible));
handle('open', ({ id, url }) => phone?.openApp(id, url));
handle('navigate', (url) => phone?.navigate(url));
handle('back', () => phone?.view.webContents.navigationHistory.goBack());
handle('forward', () => phone?.view.webContents.navigationHistory.goForward());
handle('reload', () => phone?.view.webContents.reload());
handle('audit', () => phone?.audit());

app.whenReady().then(() => {
  window = new BrowserWindow({
    width: 1080, height: 940, minWidth: 760, minHeight: 600,
    title: 'Emulador iOS', backgroundColor: '#e9ebee', autoHideMenuBar: true,
    webPreferences: { preload: path.join(import.meta.dirname, 'preload.cjs'), sandbox: true, spellcheck: false },
  });
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.loadFile(path.join(root, 'ui/index.html'));
});
app.on('window-all-closed', async () => {
  await phone?.close();
  app.quit();
});
