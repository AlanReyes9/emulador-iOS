const { contextBridge, ipcRenderer } = require('electron');

const calls = ['init', 'connect', 'disconnect', 'bounds', 'visible', 'open', 'navigate', 'back', 'forward', 'reload', 'audit'];
const events = ['geo', 'health', 'page', 'load-error', 'closed'];

contextBridge.exposeInMainWorld('phone', {
  call: (name, arg) => (calls.includes(name) ? ipcRenderer.invoke(name, arg) : Promise.reject(new Error(name))),
  on: (name, listener) => { if (events.includes(name)) ipcRenderer.on(name, (_event, data) => listener(data)); },
});
