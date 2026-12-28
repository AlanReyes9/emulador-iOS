const { contextBridge, ipcRenderer } = require('electron');

const calls = ['init', 'plan', 'install', 'cancel', 'start', 'stop', 'audit', 'apk', 'wipe'];
const events = ['step', 'geo', 'health', 'progress', 'closed'];

contextBridge.exposeInMainWorld('phone', {
  call: (name, arg) => (calls.includes(name) ? ipcRenderer.invoke(name, arg) : Promise.reject(new Error(name))),
  on: (name, listener) => { if (events.includes(name)) ipcRenderer.on(name, (_event, data) => listener(data)); },
});
