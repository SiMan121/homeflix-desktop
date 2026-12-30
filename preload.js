'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Lets the Settings screen open the normal Windows "choose a folder" dialog.
contextBridge.exposeInMainWorld('homeflix', {
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
});
