const { contextBridge, ipcRenderer } = require("electron");
// The main process answers only the page of the dashboard.
contextBridge.exposeInMainWorld("formaUpdates", {
  read: () => ipcRenderer.invoke("forma:update-state"),
  check: () => ipcRenderer.invoke("forma:update-check"),
  install: () => ipcRenderer.invoke("forma:update-install"),
  automatic: (on) => ipcRenderer.invoke("forma:update-automatic", on === true),
  follow: (listener) => {
    ipcRenderer.on("forma:update-state", (_event, state) => listener(state));
  },
});
contextBridge.exposeInMainWorld("formaDemo", {
  read: () => ipcRenderer.invoke("forma:demo"),
  welcome: (on) => ipcRenderer.invoke("forma:demo-welcome", on === true),
});
contextBridge.exposeInMainWorld("formaPrivacy", {
  read: () => ipcRenderer.invoke("forma:privacy"),
  hide: (on) => ipcRenderer.invoke("forma:privacy-hide", on === true),
});
