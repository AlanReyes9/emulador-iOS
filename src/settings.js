import fs from 'node:fs/promises';
import path from 'node:path';
import { app, safeStorage } from 'electron';

const file = () => path.join(app.getPath('userData'), 'proxy.json');

// En Linux sin llavero, Electron «cifra» con una clave fija: ahí no se guarda la contraseña.
const canEncrypt = () => safeStorage.isEncryptionAvailable()
  && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text');

export async function loadSettings() {
  try {
    const { secret, ...settings } = JSON.parse(await fs.readFile(file(), 'utf8'));
    if (secret && canEncrypt()) settings.password = safeStorage.decryptString(Buffer.from(secret, 'base64'));
    return settings;
  } catch {
    return {};
  }
}

export async function saveSettings({ password, ...settings }) {
  if (canEncrypt()) settings.secret = safeStorage.encryptString(password).toString('base64');
  await fs.writeFile(file(), JSON.stringify(settings), { mode: 0o600 });
}
