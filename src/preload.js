'use strict';
// The only bridge between the window and the app. The page gets these calls and nothing else.
const { contextBridge, ipcRenderer } = require('electron');

const calls = ['init', 'preview', 'save', 'start', 'stop', 'mode', 'wildrig:check', 'wildrig:update', 'test',
  'bench:start', 'bench:cancel', 'defender:status', 'defender:set', 'defender:skip', 'pool:refresh', 'open', 'app:update', 'quit'];
const events = ['status', 'output', 'sensors', 'bench'];

contextBridge.exposeInMainWorld('jam', {
  call: (name, arg) => (calls.includes(name) ? ipcRenderer.invoke(name, arg) : Promise.reject(new Error('Unknown call'))),
  on: (name, cb) => {
    if (!events.includes(name)) return () => {};
    const fn = (_e, payload) => cb(payload);
    ipcRenderer.on(name, fn);
    return () => ipcRenderer.removeListener(name, fn);
  },
});
