// The seam: the page learns it is in the desk app before its own script runs, and makes its own
// <webview partition="persist:blank"> where it would make a frame. Beside that, two things cross:
// screenShot, a picture of this window for the agent's `screen`, and closePopup, which closes a sign-in window over one web view.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('blankShell', {
  kind: 'electron',
  screenShot: () => ipcRenderer.invoke('screen'),
  closePopup: id => ipcRenderer.send('close-popup', id),
});
