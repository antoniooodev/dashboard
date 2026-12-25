const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("formaDesktop", {
  settings: () => ipcRenderer.invoke("forma:settings"),
  start: (configuration) => ipcRenderer.invoke("forma:start", configuration),
});
