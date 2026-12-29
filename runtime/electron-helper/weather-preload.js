'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('petWeather', {
  toggle() { ipcRenderer.send('pet:weather-toggle'); },
  close() { ipcRenderer.send('pet:weather-close'); },
});